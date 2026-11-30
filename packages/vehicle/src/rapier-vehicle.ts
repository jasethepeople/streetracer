import RAPIER from '@dimforge/rapier3d-compat';
import type { CarState, LonLat, PlayerInput, Point2, WheelState } from '@openstreet-racer/shared';
import type { ChunkGeometry, TileCell } from '@openstreet-racer/world';
import { lonLatToLocalMeters } from '@openstreet-racer/world';

import { getVehicleDefinition, STARTING_VEHICLE_ID, type VehicleDefinition } from './catalog';
import {
  advanceSteeringAngle,
  brakeImpulseDistribution,
  computeDriveForces,
  HANDBRAKE_DECEL_MPS2,
  handbrakeSteeringScale,
  rearGripMultiplier,
  resistiveForce,
  steeringAngleRadians,
} from './driving-model';

const MINIMUM_CHASSIS_START_HEIGHT = 0.5;
/** Spawn probe: sphere radius (m) tested against building colliders. */
const CLEAR_SPAWN_PROBE_RADIUS = 1.1;
/** Spawn escape rings (m) when the requested spot is inside geometry. */
const CLEAR_SPAWN_RING_RADII: readonly number[] = [2, 4, 7, 11, 16, 24];
/** Damage immunity window (ms) right after a spawn, so solver settling
 * never counts as a crash. */
const SPAWN_GRACE_MS = 2_500;
const GRAVITY = 9.81;
/** Cosmetic body-roll cap: radians per second squared of roll at full demand. */
const MAX_ROLL_ACCEL = 0.7;
/** Body roll soft-stop angle: roll torque fades out past this lean. */
const MAX_BODY_ROLL_RADIANS = 0.16;
/** Grip assist: lateral-velocity bleed rate (1/s) and cap (m/s^2). */
const GRIP_ASSIST_RATE = 6.5;
const GRIP_ASSIST_MAX_ACCEL = 13;
/** Fraction of grip assist kept at full handbrake so drifts survive. */
const GRIP_ASSIST_HANDBRAKE_FLOOR = 0.12;
/** Lateral speed (m/s) below which the grip assist stays idle. */
const GRIP_ASSIST_MIN_SPEED = 1.5;
/** Yaw assist: proportional gain toward the kinematic yaw target. */
const YAW_ASSIST_GAIN = 5;
/** Fraction of yaw assist kept at full handbrake (slide rotation). */
const YAW_ASSIST_HANDBRAKE_FLOOR = 0.15;
/** Bike-lean PD gains, scaled by the chassis roll inertia. */
const BIKE_LEAN_PROPORTIONAL_GAIN = 34;
const BIKE_LEAN_DERIVATIVE_GAIN = 6.5;
const BIKE_MAX_LEAN_RADIANS = 0.55;

export interface TractionState {
  /** Burnout ratio 0..1: wheelspin from power or a handbrake launch. */
  burnout: number;
  /** True while the chassis slides laterally (drift). */
  sliding: boolean;
  /** Lateral slip ratio 0..1, normalised to about 1 g of cornering. */
  slipAmount: number;
  /** Approximate driven-wheel spin in radians per second. */
  wheelSpinRadiansPerSecond: number;
}

export class RapierVehicle {
  private readonly world: RAPIER.World;
  private readonly ground: RAPIER.RigidBody;
  private chassis: RAPIER.RigidBody;
  private controller: RAPIER.DynamicRayCastVehicleController;
  private readonly chunkBodies = new Map<string, RAPIER.RigidBody>();
  private origin: LonLat;
  private definition: VehicleDefinition;
  private frontWheels: readonly number[] = [];
  private rearWheels: readonly number[] = [];
  private damage = 0;
  private traction: TractionState | null = null;
  /** True when no wheel is touching the ground (jumps, launches). */
  isAirborne(): boolean {
    const wheelCount = this.controller.numWheels();
    for (let wheel = 0; wheel < wheelCount; wheel += 1) {
      if (this.controller.wheelIsInContact(wheel)) return false;
    }
    return wheelCount > 0;
  }

  getTractionState(): TractionState | null {
    return this.traction;
  }
  private lastImpactAtMs = 0;
  private simulatedTimeMs = 0;
  private lastSpawnAtMs = 0;
  private firstPlayerMoveAtMs = -1;
  private roadAligned = false;
  private spawnProtectionUntilMs = 0;
  private steeringState = 0;
  private handlingExtras: VehicleDefinition['handling'];

  /** Invoked when the chassis takes a hard collision (impact speed delta in m/s). */
  onImpact: ((impactMetersPerSecond: number) => void) | null = null;

  private constructor(world: RAPIER.World, origin: LonLat, vehicleId: string) {
    this.world = world;
    this.origin = { ...origin };
    this.definition = getVehicleDefinition(vehicleId);
    this.handlingExtras = this.definition.handling;
    this.world.timestep = 1 / 60;
    const groundBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(20_000, 0.15, 20_000).setTranslation(0, -0.15, 0).setFriction(1.1),
      groundBody,
    );
    this.ground = groundBody;
    const rig = this.createVehicleRig();
    this.chassis = rig.chassis;
    this.controller = rig.controller;
    this.frontWheels = rig.frontWheels;
    this.rearWheels = rig.rearWheels;
  }

  static async create(origin: LonLat, vehicleId = STARTING_VEHICLE_ID): Promise<RapierVehicle> {
    await RAPIER.init();
    return new RapierVehicle(new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 }), origin, vehicleId);
  }

  step(input: PlayerInput, deltaSeconds: number): CarState {
    const delta = clamp(deltaSeconds, 0, 1 / 30) || 1 / 60;
    if (!this.roadAligned) {
      const moving = Math.abs(input.steer) > 0.05 || input.throttle > 0.05 || input.brake > 0.05;
      if (moving && this.firstPlayerMoveAtMs < 0) this.firstPlayerMoveAtMs = this.simulatedTimeMs;
      if (this.firstPlayerMoveAtMs >= 0) {
        this.spawnProtectionUntilMs = Math.min(
          this.spawnProtectionUntilMs,
          this.firstPlayerMoveAtMs + 3_000,
        );
      }
    }
    // Rapier's addForce/addTorque persist across steps, so per-step forces
    // (drag, body-language torques) must start from a clean slate.
    this.chassis.resetForces(true);
    this.chassis.resetTorques(true);
    const velocity = this.chassis.linvel();
    const rotation = this.chassis.rotation();
    const forward = rotateVector(rotation, 0, 0, 1);
    const speed = velocity.x * forward.x + velocity.z * forward.z;
    const damageFactor = 1 - this.damage * 0.0045;
    const steeringFactor = 1 - this.damage * 0.0025;
    const handling = this.handlingExtras;
    const mass = handling.massKg;
    const { dimensions } = this.definition;

    // 1. Steering: smooth ramp in/out, speed-sensitive lock, return to center.
    this.steeringState = advanceSteeringAngle(
      this.steeringState,
      steeringAngleRadians(input.steer, speed, handling) *
        handbrakeSteeringScale(input.handbrake) *
        steeringFactor,
      delta,
      handling,
    );
    const steerAngle = this.steeringState;
    for (const wheel of this.frontWheels) this.controller.setWheelSteering(wheel, -steerAngle);

    // 2. Drive forces: engine taper, brake, reverse, engine braking.
    const drive = computeDriveForces(input, speed, handling, damageFactor);
    const frontSplit = handling.driveSplitFront;
    const frontEnginePerWheel = (drive.engineForce * frontSplit) / this.frontWheels.length;
    const rearEnginePerWheel = (drive.engineForce * (1 - frontSplit)) / this.rearWheels.length;
    const brakeImpulse = brakeImpulseDistribution(
      drive.brakeForce,
      delta,
      handling.brakeBiasFront,
      this.frontWheels.length,
      this.rearWheels.length,
    );
    const handbrake = clamp(input.handbrake, 0, 1);
    const handbrakeRearImpulse =
      (mass * HANDBRAKE_DECEL_MPS2 * handbrake * delta) / this.rearWheels.length;
    const rearGrip = handling.grip * rearGripMultiplier(handbrake, handling);

    for (const wheel of this.frontWheels) {
      this.controller.setWheelEngineForce(wheel, frontEnginePerWheel);
      this.controller.setWheelBrake(wheel, brakeImpulse.frontPerWheel);
      this.controller.setWheelFrictionSlip(wheel, handling.grip);
    }
    for (const wheel of this.rearWheels) {
      this.controller.setWheelEngineForce(wheel, rearEnginePerWheel);
      this.controller.setWheelBrake(wheel, brakeImpulse.rearPerWheel + handbrakeRearImpulse);
      this.controller.setWheelFrictionSlip(wheel, rearGrip);
    }

    // Traction signal for visual effects: lateral slip from body-frame
    // velocity, burnout from handbrake+throttle launches and heavy
    // low-speed wheelspin.
    const right = rotateVector(rotation, 1, 0, 0);
    const lateralVelocity = velocity.x * right.x + velocity.z * right.z;
    const slipAmount = clamp(Math.abs(lateralVelocity) / 6, 0, 1);
    const burnoutFromHandbrake = handbrake * input.throttle;
    const burnoutFromLaunch =
      input.throttle > 0.85 && speed < 3 ? (input.throttle - 0.85) / 0.15 : 0;
    const burnout = clamp(Math.max(burnoutFromHandbrake, burnoutFromLaunch), 0, 1);
    this.traction = {
      burnout,
      sliding: slipAmount >= 0.28,
      slipAmount,
      wheelSpinRadiansPerSecond: burnout > 0 ? burnout * 90 : 0,
    };

    const anyWheelInContact = Array.from({ length: this.controller.numWheels() }, (_, wheel) =>
      this.controller.wheelIsInContact(wheel),
    ).some(Boolean);

    // 3a. Grip assist: bleed lateral velocity so the chassis bites into
    // corners instead of skating on top of the tire-friction model. Fades
    // toward a small floor while the handbrake is held so drifts survive.
    if (anyWheelInContact && Math.abs(lateralVelocity) > GRIP_ASSIST_MIN_SPEED) {
      const assistScale = 1 - handbrake * (1 - GRIP_ASSIST_HANDBRAKE_FLOOR);
      const lateralAccel =
        Math.min(Math.abs(lateralVelocity) * GRIP_ASSIST_RATE, GRIP_ASSIST_MAX_ACCEL) * assistScale;
      const bleed = Math.sign(lateralVelocity) * lateralAccel * mass;
      this.chassis.addForce({ x: -right.x * bleed, y: 0, z: -right.z * bleed }, true);
    }

    // 3b. Yaw assist (cars): drive the yaw rate toward the kinematic target
    // implied by the steering angle, so the nose follows the front wheels
    // instead of spinning out. Weakened under handbrake so slide rotation
    // is still possible; also acts as spin recovery when sliding straight.
    if (anyWheelInContact && this.definition.visual !== 'motorbike') {
      const up = rotateVector(rotation, 0, 1, 0);
      const angvel = this.chassis.angvel();
      const yawRate = angvel.x * up.x + angvel.y * up.y + angvel.z * up.z;
      const absoluteSpeed = Math.max(Math.abs(speed), 1);
      const maxRate = (handling.grip * GRAVITY) / absoluteSpeed;
      const kinematicRate = -(speed * Math.tan(steerAngle)) / dimensions.wheelbase;
      const targetYawRate = clamp(kinematicRate, -maxRate, maxRate);
      const assistScale = 1 - handbrake * (1 - YAW_ASSIST_HANDBRAKE_FLOOR);
      const yawError = (targetYawRate - yawRate) * assistScale;
      const yawInertia = boxAngularInertia(handling, dimensions).y;
      const torque = clamp(yawError * YAW_ASSIST_GAIN, -8, 8) * yawInertia;
      this.chassis.addTorque({ x: up.x * torque, y: up.y * torque, z: up.z * torque }, true);
    }

    // 3. Aerodynamic drag and rolling resistance, mirrored by the stepper.
    const resistive = resistiveForce(speed, handling);
    if (resistive > 0) {
      const horizontal = Math.hypot(velocity.x, velocity.z);
      if (horizontal > 0.01) {
        this.chassis.addForce(
          {
            x: (-resistive * velocity.x) / horizontal,
            y: 0,
            z: (-resistive * velocity.z) / horizontal,
          },
          true,
        );
      }
    }

    // 3b. Speed downforce: presses the tires into the road as speed rises so
    // high-speed cornering feels planted instead of floaty. Rapier-side only
    // (the planar stepper has no vertical axis); capped at 1.2x weight.
    const downforce =
      Math.min(handling.downforcePerSpeedSquared ?? 0, mass * GRAVITY * 1.2) * speed * speed;
    if (downforce > 1) this.chassis.addForce({ x: 0, y: -downforce, z: 0 }, true);

    // 4. Body language: dive under braking, squat on launch, lean in corners.
    //    Rapier's controller applies tire impulses near the center of mass
    //    (roll influence is hard-coded), so visible roll and pitch need a
    //    small torque shim on top of the suspension.
    this.applyBodyLanguageTorques(speed, drive, rotation, anyWheelInContact);

    // 5. Physics step.
    const speedBeforeStep = Math.hypot(this.chassis.linvel().x, this.chassis.linvel().z);
    this.world.timestep = delta;
    this.controller.updateVehicle(delta);
    this.world.step();
    this.recordImpact(speedBeforeStep);
    this.chassis.wakeUp();
    this.simulatedTimeMs += delta * 1_000;
    return this.snapshot();
  }

  snapshot(): CarState {
    const translation = this.chassis.translation();
    const velocity = this.chassis.linvel();
    const rotation = this.chassis.rotation();
    const forwardX = 2 * (rotation.x * rotation.z + rotation.w * rotation.y);
    const forwardZ = 1 - 2 * (rotation.x * rotation.x + rotation.y * rotation.y);
    const yaw = Math.atan2(forwardX, forwardZ);
    const headingRadians = normalizeAngle(Math.PI - yaw);
    const speedMetersPerSecond = velocity.x * forwardX + velocity.z * forwardZ;
    return {
      id: 'player',
      vehicleId: this.definition.id,
      damage: this.damage,
      position: { x: translation.x, y: -translation.z },
      velocity: { x: velocity.x, y: -velocity.z },
      altitudeMeters: translation.y,
      verticalVelocityMetersPerSecond: velocity.y,
      wheels: this.readWheelStates(),
      headingRadians,
      speedMetersPerSecond,
    };
  }

  switchVehicle(vehicleId: string): CarState {
    const nextDefinition = getVehicleDefinition(vehicleId);
    if (nextDefinition.id === this.definition.id) return this.snapshot();
    const previous = this.snapshot();
    this.world.removeVehicleController(this.controller);
    this.world.removeRigidBody(this.chassis);
    this.definition = nextDefinition;
    this.handlingExtras = nextDefinition.handling;
    const rig = this.createVehicleRig();
    this.chassis = rig.chassis;
    this.controller = rig.controller;
    this.frontWheels = rig.frontWheels;
    this.rearWheels = rig.rearWheels;
    this.steeringState = 0;
    this.placeAt(previous.position, previous.headingRadians);
    return this.snapshot();
  }

  setDamage(value: number): void {
    this.damage = clamp(value, 0, 100);
  }

  repair(): CarState {
    this.damage = 0;
    return this.snapshot();
  }

  placeAt(position: Point2, headingRadians: number, fromRoadAlignment = false): void {
    const yaw = Math.PI - headingRadians;
    const spawn = this.findClearSpawn(position);
    this.chassis.setTranslation({ x: spawn.x, y: this.startHeight(), z: -spawn.y }, true);
    this.chassis.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steeringState = 0;
    this.lastSpawnAtMs = this.simulatedTimeMs;
    if (fromRoadAlignment) {
      this.roadAligned = true;
      this.spawnProtectionUntilMs = this.simulatedTimeMs + SPAWN_GRACE_MS;
    }
    this.chassis.wakeUp();
  }

  /**
   * Nudges a spawn point out of any building collider: OSM footprints
   * sometimes overlap road centerlines, and spawning inside one made the
   * solver eject the car with wreck-level impacts. Rings of candidate
   * offsets are tested with a sphere probe until one is collision-free
   * (the ground plane is excluded from the probe).
   */
  private findClearSpawn(position: Point2): Point2 {
    const height = this.startHeight();
    const probe = new RAPIER.Ball(CLEAR_SPAWN_PROBE_RADIUS);
    const rotation = { x: 0, y: 0, z: 0, w: 1 };
    const clear = (x: number, y: number): boolean => {
      const center = { x, y: height + CLEAR_SPAWN_PROBE_RADIUS * 0.5, z: -y };
      return (
        this.world.intersectionWithShape(
          center,
          rotation,
          probe,
          undefined,
          undefined,
          undefined,
          this.ground,
        ) === null
      );
    };
    if (clear(position.x, position.y)) return position;
    for (const ring of CLEAR_SPAWN_RING_RADII) {
      for (let spoke = 0; spoke < 8; spoke += 1) {
        const angle = (spoke / 8) * Math.PI * 2;
        const candidate = {
          x: position.x + Math.cos(angle) * ring,
          y: position.y + Math.sin(angle) * ring,
        };
        if (clear(candidate.x, candidate.y)) return candidate;
      }
    }
    return position;
  }

  addChunk(cell: TileCell, geometry: ChunkGeometry): void {
    this.removeChunk(cell.key);
    if (geometry.buildings.indices.length < 3) return;
    const offset = lonLatToLocalMeters(cell.center, this.origin);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(offset.x, 0, -offset.y),
    );
    const collider = RAPIER.ColliderDesc.trimesh(
      geometry.buildings.positions,
      geometry.buildings.indices,
    )
      .setFriction(0.65)
      .setRestitution(0.02);
    this.world.createCollider(collider, body);
    this.chunkBodies.set(cell.key, body);
  }

  removeChunk(key: string): void {
    const body = this.chunkBodies.get(key);
    if (!body) return;
    this.world.removeRigidBody(body);
    this.chunkBodies.delete(key);
  }

  shiftOrigin(shift: Point2, nextOrigin: LonLat): void {
    this.world.bodies.forEach((body) => {
      if (body === this.ground) return;
      const current = body.translation();
      body.setTranslation({ x: current.x - shift.x, y: current.y, z: current.z + shift.y }, true);
    });
    this.origin = { ...nextOrigin };
  }

  reset(origin: LonLat): void {
    for (const key of this.chunkBodies.keys()) this.removeChunk(key);
    this.origin = { ...origin };
    this.roadAligned = false;
    this.firstPlayerMoveAtMs = -1;
    this.spawnProtectionUntilMs = this.simulatedTimeMs + 30_000;
    this.placeAt({ x: 0, y: 0 }, 0);
    for (let wheel = 0; wheel < this.controller.numWheels(); wheel += 1) {
      this.controller.setWheelEngineForce(wheel, 0);
      this.controller.setWheelBrake(wheel, 0);
      this.controller.setWheelSteering(wheel, 0);
    }
  }

  private createVehicleRig(): {
    chassis: RAPIER.RigidBody;
    controller: RAPIER.DynamicRayCastVehicleController;
    frontWheels: number[];
    rearWheels: number[];
  } {
    const { dimensions, handling, visual } = this.definition;
    const chassis = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, this.startHeight(), 0)
        .setRotation({ x: 0, y: 1, z: 0, w: 0 })
        .setLinearDamping(0)
        .setAngularDamping(handling.angularDamping)
        .setAdditionalMassProperties(
          handling.massKg,
          { x: 0, y: -handling.centerOfMassDropMeters, z: 0 },
          boxAngularInertia(handling, dimensions),
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    );
    chassis.enableCcd(true);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(
        dimensions.width * 0.5,
        Math.max(0.24, dimensions.height * 0.27),
        dimensions.length * 0.5,
      ).setFriction(0.7),
      chassis,
    );
    const controller = this.world.createVehicleController(chassis);
    const frontWheels: number[] = [];
    const rearWheels: number[] = [];
    const wheelPairs =
      visual === 'motorbike'
        ? [
            { x: 0, z: dimensions.wheelbase * 0.5, axle: frontWheels },
            { x: 0, z: -dimensions.wheelbase * 0.5, axle: rearWheels },
          ]
        : [
            { x: -dimensions.track * 0.5, z: dimensions.wheelbase * 0.5, axle: frontWheels },
            { x: dimensions.track * 0.5, z: dimensions.wheelbase * 0.5, axle: frontWheels },
            { x: -dimensions.track * 0.5, z: -dimensions.wheelbase * 0.5, axle: rearWheels },
            { x: dimensions.track * 0.5, z: -dimensions.wheelbase * 0.5, axle: rearWheels },
          ];
    for (const wheel of wheelPairs) {
      const index = controller.numWheels();
      controller.addWheel(
        { x: wheel.x, y: -dimensions.height * 0.14, z: wheel.z },
        { x: 0, y: -1, z: 0 },
        { x: -1, y: 0, z: 0 },
        handling.suspensionRestLengthMeters,
        dimensions.wheelRadius,
      );
      wheel.axle.push(index);
      controller.setWheelSuspensionStiffness(index, handling.suspensionStiffness);
      controller.setWheelSuspensionCompression(index, handling.suspensionCompressionDamping);
      controller.setWheelSuspensionRelaxation(index, handling.suspensionRelaxationDamping);
      controller.setWheelMaxSuspensionTravel(index, handling.suspensionTravelMeters);
      controller.setWheelMaxSuspensionForce(index, handling.massKg * GRAVITY * 0.55);
      controller.setWheelFrictionSlip(index, handling.grip);
      controller.setWheelSideFrictionStiffness(index, 1.0);
    }
    return { chassis, controller, frontWheels, rearWheels };
  }

  /**
   * Applies cosmetic roll/pitch torques (cars) or the bike's self-balancing
   * lean (motorbikes). Tire impulses in Rapier's controller are applied close
   * to the center of mass, so the chassis alone barely leans; these small
   * torques restore the visible body language and keep two-wheel vehicles up.
   */
  private applyBodyLanguageTorques(
    speed: number,
    drive: { engineForce: number; brakeForce: number },
    rotation: RAPIER.Rotation,
    inContact: boolean,
  ): void {
    if (!inContact) return;
    const handling = this.handlingExtras;
    const mass = handling.massKg;
    const { dimensions } = this.definition;
    const angvel = this.chassis.angvel();
    const forward = rotateVector(rotation, 0, 0, 1);
    const up = rotateVector(rotation, 0, 1, 0);
    const right = rotateVector(rotation, 1, 0, 0);
    const rollInertia = boxRollInertia(mass, dimensions, handling.centerOfMassDropMeters);
    const yawRate = angvel.x * up.x + angvel.y * up.y + angvel.z * up.z;
    const lateralAccel = speed * yawRate;

    const localTorqueX = 0;
    let localTorqueZ: number;

    if (this.definition.visual === 'motorbike') {
      // Self-balancing lean: the bike tips into corners and holds itself up.
      const targetRoll = clamp(
        (-lateralAccel / GRAVITY) * 0.9,
        -BIKE_MAX_LEAN_RADIANS,
        BIKE_MAX_LEAN_RADIANS,
      );
      const currentRoll = Math.asin(clamp(right.y, -1, 1));
      const rollRate = angvel.x * forward.x + angvel.y * forward.y + angvel.z * forward.z;
      const correction =
        BIKE_LEAN_PROPORTIONAL_GAIN * (targetRoll - currentRoll) -
        BIKE_LEAN_DERIVATIVE_GAIN * rollRate;
      localTorqueZ = correction * rollInertia;
    } else {
      const rollAngle = Math.asin(clamp(right.y, -1, 1));
      const rollDemand = clamp(lateralAccel / 9, -1, 1);
      const rollSoftStop = Math.max(0, 1 - Math.abs(rollAngle) / MAX_BODY_ROLL_RADIANS);
      localTorqueZ = rollDemand * rollSoftStop * MAX_ROLL_ACCEL * rollInertia;
      // Pitch (dive/squat) comes from the controller's own contact-point
      // impulses, so no extra torque is applied on the pitch axis.
    }

    if (localTorqueX === 0 && localTorqueZ === 0) return;
    const worldTorque = {
      x: right.x * localTorqueX + forward.x * localTorqueZ,
      y: right.y * localTorqueX + forward.y * localTorqueZ,
      z: right.z * localTorqueX + forward.z * localTorqueZ,
    };
    this.chassis.addTorque(worldTorque, true);
  }

  private recordImpact(speedBeforeStep: number): void {
    const velocity = this.chassis.linvel();
    const speedAfterStep = Math.hypot(velocity.x, velocity.z);
    const impact = speedBeforeStep - speedAfterStep;
    if (
      speedBeforeStep < 7 ||
      impact < 3.2 ||
      this.simulatedTimeMs - this.lastImpactAtMs < 1_200 ||
      this.simulatedTimeMs - this.lastSpawnAtMs < SPAWN_GRACE_MS ||
      this.simulatedTimeMs < this.spawnProtectionUntilMs
    )
      return;
    this.damage = Math.min(100, this.damage + clamp((impact - 2.4) * 2.2, 4, 22));
    console.log(
      'OSR-DEBUG impact',
      impact.toFixed(1),
      'damage',
      this.damage.toFixed(0),
      'speedBefore',
      speedBeforeStep.toFixed(1),
    );
    this.lastImpactAtMs = this.simulatedTimeMs;
    this.onImpact?.(impact);
  }

  private startHeight(): number {
    const { dimensions, handling } = this.definition;
    const wheelCount = this.definition.visual === 'motorbike' ? 2 : 4;
    const staticCompression = GRAVITY / wheelCount / handling.suspensionStiffness;
    const rideHeight =
      dimensions.height * 0.14 +
      handling.suspensionRestLengthMeters +
      dimensions.wheelRadius -
      staticCompression +
      0.02;
    return Math.max(MINIMUM_CHASSIS_START_HEIGHT, rideHeight);
  }

  private readWheelStates(): WheelState[] {
    return Array.from({ length: this.controller.numWheels() }, (_, index) => {
      const connection = this.controller.wheelChassisConnectionPointCs(index);
      return {
        position: {
          x: connection?.x ?? 0,
          y:
            (connection?.y ?? -0.16) -
            (this.controller.wheelSuspensionLength(index) ??
              handlingRestLength(this.handlingExtras)),
          z: connection?.z ?? 0,
        },
        rotationRadians: this.controller.wheelRotation(index) ?? 0,
        steeringRadians: this.controller.wheelSteering(index) ?? 0,
      };
    });
  }

  get chunkCount(): number {
    return this.chunkBodies.size;
  }

  dispose(): void {
    this.world.free();
    this.chunkBodies.clear();
  }
}

function handlingRestLength(handling: VehicleDefinition['handling']): number {
  return handling.suspensionRestLengthMeters;
}

/**
 * Rapier's `suspension_stiffness` is mass-normalized (force per unit chassis
 * mass), so a box-shaped rigid body gets the right angular inertia from its
 * dimensions plus the center-of-mass drop (parallel-axis theorem).
 */
function boxAngularInertia(
  handling: VehicleDefinition['handling'],
  dimensions: VehicleDefinition['dimensions'],
): RAPIER.Vector {
  const { massKg } = handling;
  const drop = handling.centerOfMassDropMeters;
  const shift = massKg * drop * drop;
  return {
    x: (massKg / 12) * (dimensions.height ** 2 + dimensions.length ** 2) + shift,
    y: (massKg / 12) * (dimensions.width ** 2 + dimensions.length ** 2) + shift,
    z: (massKg / 12) * (dimensions.width ** 2 + dimensions.height ** 2),
  };
}

function boxRollInertia(
  massKg: number,
  dimensions: VehicleDefinition['dimensions'],
  drop: number,
): number {
  return (massKg / 12) * (dimensions.width ** 2 + dimensions.height ** 2) + massKg * drop * drop;
}

function rotateVector(
  rotation: RAPIER.Rotation,
  x: number,
  y: number,
  z: number,
): { x: number; y: number; z: number } {
  const qv = { x: rotation.x, y: rotation.y, z: rotation.z };
  const qw = rotation.w;
  const v = { x, y, z };
  const t = cross(qv, v);
  const u = cross(qv, t);
  return {
    x: v.x + 2 * (qw * t.x + u.x),
    y: v.y + 2 * (qw * t.y + u.y),
    z: v.z + 2 * (qw * t.z + u.z),
  };
}

function cross(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : 0;
}

function normalizeAngle(value: number): number {
  const fullTurn = 2 * Math.PI;
  return ((value % fullTurn) + fullTurn) % fullTurn;
}
