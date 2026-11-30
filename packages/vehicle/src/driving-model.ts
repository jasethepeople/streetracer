import type { PlayerInput } from '@openstreet-racer/shared';

/**
 * Shared driving model. Both the deterministic stepper (packages/vehicle
 * physics stepper used server-side) and the Rapier raycast vehicle on the
 * client drive their engine, brake, steering, and grip values from these
 * functions so the two sides track the same response for the same inputs.
 */

export interface DriveForces {
  /** Signed longitudinal engine force in newtons (negative = reverse push). */
  readonly engineForce: number;
  /** Brake force in newtons applied against motion. */
  readonly brakeForce: number;
  /** True when the current input asks for reverse. */
  readonly reversing: boolean;
}

export interface BrakeImpulseDistribution {
  readonly frontPerWheel: number;
  readonly rearPerWheel: number;
}

export function brakeImpulseDistribution(
  brakeForce: number,
  deltaSeconds: number,
  frontBias: number,
  frontWheelCount: number,
  rearWheelCount: number,
): BrakeImpulseDistribution {
  const totalImpulse = Math.max(0, brakeForce) * Math.max(0, deltaSeconds);
  const bias = clamp(frontBias, 0.5, 0.85);
  const frontWheels = Math.max(1, Math.floor(frontWheelCount));
  const rearWheels = Math.max(1, Math.floor(rearWheelCount));
  return {
    frontPerWheel: (totalImpulse * bias) / frontWheels,
    rearPerWheel: (totalImpulse * (1 - bias)) / rearWheels,
  };
}

export interface DrivingHandling {
  readonly engineForce: number;
  readonly brakeForce: number;
  readonly maxSpeedMps: number;
  readonly maxReverseMps: number;
  readonly steeringRadians: number;
  readonly grip: number;
  readonly steerFullLockSpeedMps?: number;
  readonly steerFalloffSpeedMps: number;
  readonly steerFalloffPower: number;
  readonly engineTaperExponent: number;
  readonly dragCoefficient: number;
  readonly rollingResistance: number;
  readonly handbrakeGripFactor: number;
  /** Downforce, in newtons per (m/s)^2 of speed (0 disables). Rapier-side only. */
  readonly downforcePerSpeedSquared?: number;
  /** Multiplier on the low-speed launch boost (0 disables, e.g. motorbikes). */
  readonly launchBoostScale?: number;
}

export const MAX_STEER_INPUT = 1;

/** Fallback full-lock plateau when a handling profile omits the field. */
export const DEFAULT_STEER_FULL_LOCK_SPEED_MPS = 8;

/**
 * Steering lock available at a given speed. Full lock below the full-lock
 * plateau speed, then progressively less as speed rises, following
 * lock(speed) = 1 / (1 + ((speed - plateau) / falloffSpeed) ^ falloffPower).
 */
export function steeringLockFraction(
  speedMetersPerSecond: number,
  handling: DrivingHandling,
): number {
  const speed = Math.abs(speedMetersPerSecond);
  const plateau = handling.steerFullLockSpeedMps ?? DEFAULT_STEER_FULL_LOCK_SPEED_MPS;
  if (speed <= plateau) return 1;
  const ratio = (speed - plateau) / handling.steerFalloffSpeedMps;
  return 1 / (1 + Math.pow(ratio, handling.steerFalloffPower));
}

/** Steering angle in radians for a normalized steer input at a given speed. */
export function steeringAngleRadians(
  steerInput: number,
  speedMetersPerSecond: number,
  handling: DrivingHandling,
): number {
  return (
    clamp(steerInput, -MAX_STEER_INPUT, MAX_STEER_INPUT) *
    handling.steeringRadians *
    steeringLockFraction(speedMetersPerSecond, handling)
  );
}

/**
 * Advance the smoothed steering angle toward the requested lock. The wheel
 * ramps in and out smoothly and returns to center faster than it turns in,
 * which keeps keyboard input from snapping the front wheels. Both the
 * Rapier vehicle and the deterministic stepper call this every step.
 */
export function advanceSteeringAngle(
  currentRadians: number,
  targetRadians: number,
  deltaSeconds: number,
  handling: DrivingHandling & {
    steerRateRadiansPerSecond: number;
    steerReturnRateRadiansPerSecond: number;
  },
): number {
  const lock = handling.steeringRadians;
  const current = clamp(currentRadians, -lock, lock);
  const target = clamp(targetRadians, -lock, lock);
  const delta = target - current;
  if (Math.abs(delta) < 1e-6) return target;
  const returning =
    Math.sign(delta) !== Math.sign(current || delta) || Math.abs(target) < Math.abs(current);
  const rate = returning
    ? handling.steerReturnRateRadiansPerSecond
    : handling.steerRateRadiansPerSecond;
  const step = rate * Math.max(0, deltaSeconds);
  if (Math.abs(delta) <= step) return target;
  return current + Math.sign(delta) * step;
}

/** Extra engine force at low speed (launch feel), fading out by LAUNCH_BOOST_SPEED_MPS. */
export const LAUNCH_BOOST = 0.22;
export const LAUNCH_BOOST_SPEED_MPS = 12;

export const HANDBRAKE_DECEL_MPS2 = 1.0;

export function handbrakeSteeringScale(handbrake: number): number {
  return 1 - clamp(handbrake, 0, 1) * 0.5;
}

/** Engine force with launch boost, taper toward top speed, plus drag. */
export function forwardDriveForce(
  throttle: number,
  speedMetersPerSecond: number,
  handling: DrivingHandling,
): number {
  const speed = Math.max(0, speedMetersPerSecond);
  const ratio = speed / handling.maxSpeedMps;
  const taper = Math.max(0, 1 - Math.pow(ratio, handling.engineTaperExponent));
  const launch =
    1 +
    LAUNCH_BOOST *
      (handling.launchBoostScale ?? 1) *
      (1 - Math.min(speed / LAUNCH_BOOST_SPEED_MPS, 1));
  const engine = clamp(throttle, 0, 1) * handling.engineForce * taper * launch;
  return engine;
}

/**
 * Resistive force at a given speed (quadratic drag + rolling resistance).
 * Applied to the chassis in the Rapier simulation and subtracted in the
 * deterministic stepper, so both sides decelerate identically when coasting.
 */
export function resistiveForce(speedMetersPerSecond: number, handling: DrivingHandling): number {
  const speed = Math.abs(speedMetersPerSecond);
  return handling.dragCoefficient * speed * speed + handling.rollingResistance * speed;
}

/**
 * Compute the drive forces for one step from the driver input and current
 * forward speed. Forward throttle tapers toward top speed, the brake slows
 * the car and then drives reverse, releasing the throttle applies engine
 * braking, and the handbrake is handled by the grip path (drift), not here.
 */
export function computeDriveForces(
  input: PlayerInput,
  speedMetersPerSecond: number,
  handling: DrivingHandling,
  damageFactor = 1,
): DriveForces {
  const throttle = clamp(input.throttle, 0, 1);
  const brake = clamp(input.brake, 0, 1);
  const engine = forwardDriveForce(throttle, speedMetersPerSecond, handling) * damageFactor;

  if (brake > 0 && speedMetersPerSecond > 0.4) {
    return { engineForce: 0, brakeForce: brake * handling.brakeForce, reversing: false };
  }
  if (throttle > 0 && speedMetersPerSecond < -0.4) {
    // Throttle while rolling backwards: brake first, like tapping the pedal.
    return { engineForce: 0, brakeForce: throttle * handling.brakeForce * 0.7, reversing: false };
  }
  if (brake > 0) {
    // Standing start: the brake pedal reverses, like a real automatic.
    return {
      engineForce: -brake * handling.engineForce * 0.45 * damageFactor,
      brakeForce: 0,
      reversing: true,
    };
  }
  if (throttle > 0) {
    return { engineForce: engine, brakeForce: 0, reversing: false };
  }
  // Coast: engine braking through the brake path; drag is applied separately.
  return { engineForce: 0, brakeForce: handling.engineForce * 0.03, reversing: false };
}

/**
 * Rear-axle lateral grip multiplier. Holding the handbrake cuts rear grip so
 * the back of the car steps out and the vehicle can drift; releasing it
 * restores full grip.
 */
export function rearGripMultiplier(handbrake: number, handling: DrivingHandling): number {
  const amount = clamp(handbrake, 0, 1);
  return 1 - amount * (1 - handling.handbrakeGripFactor);
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : 0;
}
