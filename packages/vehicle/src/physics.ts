import type { CarState, PlayerInput } from '@openstreet-racer/shared';
import { getVehicleDefinition, STARTING_VEHICLE_ID } from './catalog';
import {
  advanceSteeringAngle,
  computeDriveForces,
  HANDBRAKE_DECEL_MPS2,
  handbrakeSteeringScale,
  rearGripMultiplier,
  resistiveForce,
  steeringAngleRadians,
} from './driving-model';

export type VehicleState = CarState;
export type DriveInput = PlayerInput;

/**
 * Deterministic fixed-step vehicle model. This is the server-side authority:
 * for the same input sequence it must track the client's Rapier raycast
 * vehicle (see driving-model.ts and the agreement tests) while staying a
 * plain-data, WASM-free simulation.
 */

/** Lateral acceleration the tires can sustain before the model gives up grip. */
const LATERAL_GRIP_ACCEL_PER_GRIP = 9.0;
/** How fast the velocity direction snaps to the heading under full grip (rad/s). */
const FULL_GRIP_ALIGNMENT_RATE = 14;
/** Velocity-alignment rate while the rear tires are sliding (handbrake drift). */
const DRIFT_ALIGNMENT_RATE = 1.4;

export function createVehicleState(
  id = 'player',
  vehicleId = STARTING_VEHICLE_ID,
  damage = 0,
): VehicleState {
  const vehicle = getVehicleDefinition(vehicleId);
  const { dimensions } = vehicle;
  const wheels =
    vehicle.visual === 'motorbike'
      ? [
          { x: 0, z: dimensions.wheelbase / 2 },
          { x: 0, z: -dimensions.wheelbase / 2 },
        ]
      : [
          { x: -dimensions.track / 2, z: dimensions.wheelbase / 2 },
          { x: dimensions.track / 2, z: dimensions.wheelbase / 2 },
          { x: -dimensions.track / 2, z: -dimensions.wheelbase / 2 },
          { x: dimensions.track / 2, z: -dimensions.wheelbase / 2 },
        ];
  return {
    id,
    vehicleId: vehicle.id,
    damage: clamp(damage, 0, 100),
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    altitudeMeters: 0.86,
    verticalVelocityMetersPerSecond: 0,
    wheels: wheels.map(({ x, z }) => ({
      position: { x, y: -dimensions.height * 0.35, z },
      rotationRadians: 0,
      steeringRadians: 0,
    })),
    headingRadians: 0,
    speedMetersPerSecond: 0,
  };
}

export function stepVehicle(
  state: VehicleState,
  input: DriveInput,
  deltaSeconds: number,
): VehicleState {
  const delta = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, 0.05);
  const handbrake = clamp(input.handbrake, 0, 1);
  const vehicle = getVehicleDefinition(state.vehicleId);
  const handling = vehicle.handling;
  const damage = clamp(state.damage ?? 0, 0, 100);
  const damageFactor = 1 - damage * 0.0045;
  const steeringFactor = 1 - damage * 0.0025;
  let speed = state.speedMetersPerSecond;

  // The smoothed steering lives in the front wheels' steeringRadians so the
  // state stays plain data (serializable over the network, no hidden fields).
  const previousSteering = state.wheels[0]?.steeringRadians ?? 0;
  const smoothed = advanceSteeringAngle(
    -previousSteering,
    steeringAngleRadians(input.steer, speed, handling) *
      handbrakeSteeringScale(input.handbrake) *
      steeringFactor,
    delta,
    handling,
  );
  const steerAngle = smoothed;

  // Longitudinal: engine (with taper), brakes, engine braking, drag.
  const drive = computeDriveForces(input, speed, handling, damageFactor);
  speed += (drive.engineForce / handling.massKg) * delta;
  speed = moveTowardZero(speed, (drive.brakeForce / handling.massKg) * delta);
  speed = moveTowardZero(speed, (resistiveForce(speed, handling) / handling.massKg) * delta);
  if (handbrake > 0) speed = moveTowardZero(speed, HANDBRAKE_DECEL_MPS2 * handbrake * delta);
  speed = clamp(speed, -handling.maxReverseMps, handling.maxSpeedMps);

  // Lateral: kinematic steering (bicycle model) capped by the front tires'
  // grip budget, with the velocity direction tracking the heading no faster
  // than the (handbrake-reduced) rear grip allows. While the rear slides the
  // heading runs ahead of the velocity: a drift.
  const fullGripAccel = handling.grip * LATERAL_GRIP_ACCEL_PER_GRIP;
  const rearGripAccel = fullGripAccel * rearGripMultiplier(handbrake, handling);
  const headingRadians = wrapRadians(
    state.headingRadians +
      yawRateAt(speed, steerAngle, vehicle.dimensions.wheelbase, fullGripAccel) * delta,
  );
  const velocityHeading = velocityDirection(state.velocity, headingRadians);
  const alignmentRate =
    FULL_GRIP_ALIGNMENT_RATE - handbrake * (FULL_GRIP_ALIGNMENT_RATE - DRIFT_ALIGNMENT_RATE);
  const maxSlipRate = rearGripAccel / Math.max(Math.abs(speed), 2);
  const driftRate = Math.min(alignmentRate, maxSlipRate);
  const alignedHeading = rotateToward(velocityHeading, headingRadians, driftRate * delta);
  const velocity = {
    x: Math.sin(alignedHeading) * speed,
    y: Math.cos(alignedHeading) * speed,
  };

  const frontWheels = vehicle.visual === 'motorbike' ? 1 : 2;
  const wheels = state.wheels.map((wheel, index) => ({
    ...wheel,
    steeringRadians: index < frontWheels ? -steerAngle : 0,
  }));

  return {
    ...state,
    position: {
      x: state.position.x + velocity.x * delta,
      y: state.position.y + velocity.y * delta,
    },
    velocity,
    altitudeMeters: state.altitudeMeters,
    verticalVelocityMetersPerSecond: state.verticalVelocityMetersPerSecond,
    wheels,
    headingRadians,
    speedMetersPerSecond: speed,
  };
}

/** Kinematic yaw rate from the bicycle model, capped by the tire grip budget. */
function yawRateAt(
  speed: number,
  steerAngle: number,
  wheelbase: number,
  gripAccel: number,
): number {
  if (Math.abs(speed) < 0.15) return 0;
  const kinematic = (speed * Math.tan(steerAngle)) / wheelbase;
  const maxRate = gripAccel / Math.abs(speed);
  return clamp(kinematic, -maxRate, maxRate);
}

function velocityDirection(velocity: { x: number; y: number }, fallback: number): number {
  if (Math.hypot(velocity.x, velocity.y) < 0.1) return fallback;
  return Math.atan2(velocity.x, velocity.y);
}

function rotateToward(from: number, to: number, maxStep: number): number {
  let diff = to - from;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;
  if (Math.abs(diff) <= maxStep) return to;
  return from + Math.sign(diff) * maxStep;
}

function moveTowardZero(value: number, amount: number): number {
  if (value > 0) return Math.max(0, value - amount);
  if (value < 0) return Math.min(0, value + amount);
  return 0;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : 0;
}

function wrapRadians(angle: number): number {
  const fullTurn = 2 * Math.PI;
  return ((angle % fullTurn) + fullTurn) % fullTurn;
}
