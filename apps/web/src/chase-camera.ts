import type { CarState } from '@openstreet-racer/shared';

/**
 * Chase-camera feel, computed as pure math so it can be unit-tested without
 * a WebGL context: speed-scaled field of view, look-ahead that points where
 * the car is going, and follow lag that trails on hard acceleration.
 */

export interface ChaseCameraTuning {
  /** Field of view at a standstill, in degrees. */
  baseFovDegrees: number;
  /** Extra field of view at full speed factor. */
  speedFovDegrees: number;
  /** Speed (m/s) at which the FOV reaches its widest value. */
  speedForFullFovMps: number;
  /** Camera follow rate (per second) when not accelerating hard. */
  baseFollowRate: number;
  /** Follow rate while pinning the throttle (camera trails). */
  acceleratingFollowRate: number;
  /** Longitudinal acceleration (m/s^2) that produces the full trail effect. */
  accelForFullTrailMps: number;
  /** Distance behind the car at a standstill, in meters. */
  baseDistanceMeters: number;
  /** Extra distance pulled back at full speed factor. */
  speedDistanceMeters: number;
  /** Look-ahead distance at rest, in meters. */
  baseLookAheadMeters: number;
  /** Additional look-ahead per meter per second of speed. */
  lookAheadPerSpeedMeters: number;
  /** Smoothing rate for the acceleration estimate (per second). */
  accelSmoothingRate: number;
}

export const CHASE_CAMERA_TUNING: ChaseCameraTuning = {
  baseFovDegrees: 62,
  speedFovDegrees: 16,
  speedForFullFovMps: 55,
  baseFollowRate: 5.5,
  acceleratingFollowRate: 3,
  accelForFullTrailMps: 6,
  baseDistanceMeters: 11.5,
  speedDistanceMeters: 2.2,
  baseLookAheadMeters: 5,
  lookAheadPerSpeedMeters: 0.25,
  accelSmoothingRate: 6,
};

export interface ChaseCameraState {
  /** Longitudinal acceleration estimate, smoothed (m/s^2, + = accelerating). */
  smoothedAcceleration: number;
  /** Previous forward speed, used to estimate acceleration (m/s). */
  lastSpeedMetersPerSecond: number;
  fovDegrees: number;
  /** Signed distance behind the car along its facing direction (negative = behind). */
  distanceMeters: number;
  lookAheadMeters: number;
  followRate: number;
}

export function createChaseCameraState(): ChaseCameraState {
  return {
    smoothedAcceleration: 0,
    lastSpeedMetersPerSecond: 0,
    fovDegrees: CHASE_CAMERA_TUNING.baseFovDegrees,
    distanceMeters: CHASE_CAMERA_TUNING.baseDistanceMeters,
    lookAheadMeters: CHASE_CAMERA_TUNING.baseLookAheadMeters,
    followRate: CHASE_CAMERA_TUNING.baseFollowRate,
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : minimum;
}

export interface ChaseCameraInput {
  /** Forward speed in meters per second (signed). */
  speedMetersPerSecond: number;
  /** Measured longitudinal acceleration for this frame (m/s^2). */
  accelerationMetersPerSecondSquared: number;
  deltaSeconds: number;
}

/**
 * Advance the chase-camera state one frame. Deterministic pure function of
 * its inputs, so tests can drive it with synthetic frame sequences.
 */
export function updateChaseCamera(input: ChaseCameraInput, state: ChaseCameraState): ChaseCameraState {
  const tuning = CHASE_CAMERA_TUNING;
  const dt = clamp(input.deltaSeconds, 0, 0.25);
  const blend = clamp(dt * tuning.accelSmoothingRate, 0, 1);
  state.smoothedAcceleration +=
    (input.accelerationMetersPerSecondSquared - state.smoothedAcceleration) * blend;

  const speedFactor = clamp(Math.abs(input.speedMetersPerSecond) / tuning.speedForFullFovMps, 0, 1);
  const trail = clamp(state.smoothedAcceleration / tuning.accelForFullTrailMps, 0, 1);

  state.fovDegrees =
    tuning.baseFovDegrees + tuning.speedFovDegrees * speedFactor;
  state.distanceMeters =
    tuning.baseDistanceMeters + tuning.speedDistanceMeters * speedFactor;
  state.lookAheadMeters =
    tuning.baseLookAheadMeters + tuning.lookAheadPerSpeedMeters * Math.abs(input.speedMetersPerSecond);
  state.followRate =
    tuning.baseFollowRate - trail * (tuning.baseFollowRate - tuning.acceleratingFollowRate);
  return state;
}

/**
 * Convenience wrapper used by the renderer: measures longitudinal
 * acceleration from successive plain-data car states, then advances the
 * chase-camera feel state.
 */
export function advanceChaseCameraFromCar(
  player: CarState,
  state: ChaseCameraState,
  deltaSeconds: number,
): ChaseCameraState {
  const previousSpeed = state.lastSpeedMetersPerSecond;
  const dt = clamp(deltaSeconds, 0, 0.25);
  const acceleration =
    dt > 0 ? (player.speedMetersPerSecond - previousSpeed) / dt : 0;
  state.lastSpeedMetersPerSecond = player.speedMetersPerSecond;
  return updateChaseCamera(
    {
      speedMetersPerSecond: player.speedMetersPerSecond,
      accelerationMetersPerSecondSquared: clamp(acceleration, -12, 12),
      deltaSeconds: dt,
    },
    state,
  );
}
