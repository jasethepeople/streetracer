import RAPIER from '@dimforge/rapier3d-compat';
import type { CarState, LonLat, PlayerInput, Point2, WheelState } from '@openstreet-racer/shared';
import type { ChunkGeometry, TileCell } from '@openstreet-racer/world';
import { lonLatToLocalMeters } from '@openstreet-racer/world';

const WHEEL_RADIUS = 0.36;
const WHEEL_REST_LENGTH = 0.24;
const CHASSIS_START_HEIGHT = 0.9;
const MAX_FORWARD_SPEED = 36;
const MAX_REVERSE_SPEED = 6;
const FRONT_WHEELS = [0, 1];
const REAR_WHEELS = [2, 3];

export class RapierVehicle {
  private readonly world: RAPIER.World;
  private readonly ground: RAPIER.RigidBody;
  private readonly chassis: RAPIER.RigidBody;
  private readonly controller: RAPIER.DynamicRayCastVehicleController;
  private readonly chunkBodies = new Map<string, RAPIER.RigidBody>();
  private origin: LonLat;

  private constructor(world: RAPIER.World, origin: LonLat) {
    this.world = world;
    this.origin = { ...origin };
    this.world.timestep = 1 / 60;
    const groundBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(20_000, 0.15, 20_000).setTranslation(0, -0.15, 0).setFriction(1.1),
      groundBody,
    );
    this.ground = groundBody;

    const chassisDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, CHASSIS_START_HEIGHT, 0)
      .setRotation({ x: 0, y: 1, z: 0, w: 0 })
      .setAdditionalMass(950)
      .setLinearDamping(0.08)
      .setAngularDamping(1.4)
      .lockRotations();
    this.chassis = this.world.createRigidBody(chassisDesc);
    this.chassis.setEnabledRotations(false, true, false, true);
    this.chassis.enableCcd(true);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.92, 0.32, 1.88).setFriction(0.7),
      this.chassis,
    );

    this.controller = this.world.createVehicleController(this.chassis);
    const wheels = [
      { x: -0.82, z: 1.2 },
      { x: 0.82, z: 1.2 },
      { x: -0.82, z: -1.2 },
      { x: 0.82, z: -1.2 },
    ];
    for (const [index, wheel] of wheels.entries()) {
      this.controller.addWheel(
        { x: wheel.x, y: -0.16, z: wheel.z },
        { x: 0, y: -1, z: 0 },
        { x: -1, y: 0, z: 0 },
        WHEEL_REST_LENGTH,
        WHEEL_RADIUS,
      );
      this.controller.setWheelSuspensionStiffness(index, 38);
      this.controller.setWheelSuspensionCompression(index, 5.2);
      this.controller.setWheelSuspensionRelaxation(index, 3.8);
      this.controller.setWheelMaxSuspensionTravel(index, 0.32);
      this.controller.setWheelMaxSuspensionForce(index, 9_000);
      this.controller.setWheelFrictionSlip(index, 5.2);
      this.controller.setWheelSideFrictionStiffness(index, 1.4);
    }
  }

  static async create(origin: LonLat): Promise<RapierVehicle> {
    await RAPIER.init();
    return new RapierVehicle(new RAPIER.World({ x: 0, y: -9.81, z: 0 }), origin);
  }

  step(input: PlayerInput, deltaSeconds: number): CarState {
    const delta = clamp(deltaSeconds, 0, 1 / 30);
    const speed = this.controller.currentVehicleSpeed();
    let engineForce = 0;
    let braking = 0;

    if (input.brake > 0) {
      if (speed > 0.45) braking = clamp(input.brake, 0, 1) * 1_600;
      else engineForce = -clamp(input.brake, 0, 1) * 2_200;
    } else if (input.throttle > 0) {
      if (speed < -0.45) braking = clamp(input.throttle, 0, 1) * 1_200;
      else engineForce = clamp(input.throttle, 0, 1) * 2_700;
    }

    if (speed >= MAX_FORWARD_SPEED && engineForce > 0) engineForce = 0;
    if (speed <= -MAX_REVERSE_SPEED && engineForce < 0) engineForce = 0;
    const handbrake = clamp(input.handbrake, 0, 1);
    for (const wheel of FRONT_WHEELS) {
      this.controller.setWheelSteering(wheel, -clamp(input.steer, -1, 1) * 0.48);
      this.controller.setWheelEngineForce(wheel, engineForce * 0.3);
      this.controller.setWheelBrake(wheel, braking + handbrake * 450);
    }
    for (const wheel of REAR_WHEELS) {
      this.controller.setWheelSteering(wheel, 0);
      this.controller.setWheelEngineForce(wheel, engineForce * 0.7);
      this.controller.setWheelBrake(wheel, braking + handbrake * 1_800);
    }

    this.world.timestep = delta;
    this.controller.updateVehicle(delta);
    this.world.step();
    this.chassis.wakeUp();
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
      position: { x: translation.x, y: -translation.z },
      velocity: { x: velocity.x, y: -velocity.z },
      altitudeMeters: translation.y,
      verticalVelocityMetersPerSecond: velocity.y,
      wheels: this.readWheelStates(),
      headingRadians,
      speedMetersPerSecond,
    };
  }

  placeAt(position: Point2, headingRadians: number): void {
    const yaw = Math.PI - headingRadians;
    this.chassis.setTranslation({ x: position.x, y: CHASSIS_START_HEIGHT, z: -position.y }, true);
    this.chassis.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.wakeUp();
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
    this.placeAt({ x: 0, y: 0 }, 0);
    for (let wheel = 0; wheel < this.controller.numWheels(); wheel += 1) {
      this.controller.setWheelEngineForce(wheel, 0);
      this.controller.setWheelBrake(wheel, 0);
      this.controller.setWheelSteering(wheel, 0);
    }
  }

  private readWheelStates(): WheelState[] {
    return Array.from({ length: this.controller.numWheels() }, (_, index) => {
      const connection = this.controller.wheelChassisConnectionPointCs(index);
      return {
        position: {
          x: connection?.x ?? 0,
          y:
            (connection?.y ?? -0.16) -
            (this.controller.wheelSuspensionLength(index) ?? WHEEL_REST_LENGTH),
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

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : 0;
}

function normalizeAngle(value: number): number {
  const fullTurn = 2 * Math.PI;
  return ((value % fullTurn) + fullTurn) % fullTurn;
}
