import { describe, expect, it } from 'vitest';
import {
  CHASE_CAMERA_TUNING,
  createChaseCameraState,
  updateChaseCamera,
  type ChaseCameraState,
} from './chase-camera';

const DT = 1 / 60;

function run(frames: readonly { speed: number; accel: number }[]): ChaseCameraState {
  const state = createChaseCameraState();
  for (const frame of frames) {
    updateChaseCamera(
      {
        speedMetersPerSecond: frame.speed,
        accelerationMetersPerSecondSquared: frame.accel,
        deltaSeconds: DT,
      },
      state,
    );
  }
  return state;
}

describe('chase camera feel', () => {
  it('widens the field of view with speed', () => {
    const still = run([{ speed: 0, accel: 0 }]);
    const fast = run([{ speed: 55, accel: 0 }]);
    expect(still.fovDegrees).toBeCloseTo(CHASE_CAMERA_TUNING.baseFovDegrees, 5);
    expect(fast.fovDegrees).toBeCloseTo(
      CHASE_CAMERA_TUNING.baseFovDegrees + CHASE_CAMERA_TUNING.speedFovDegrees,
      5,
    );
    const mid = run([{ speed: 27.5, accel: 0 }]);
    expect(mid.fovDegrees).toBeGreaterThan(still.fovDegrees);
    expect(mid.fovDegrees).toBeLessThan(fast.fovDegrees);
  });

  it('pulls back and looks further ahead as speed rises', () => {
    const still = run([{ speed: 0, accel: 0 }]);
    const fast = run([{ speed: 55, accel: 0 }]);
    expect(fast.distanceMeters).toBeGreaterThan(still.distanceMeters);
    expect(fast.lookAheadMeters).toBeGreaterThan(still.lookAheadMeters);
    expect(fast.lookAheadMeters).toBeCloseTo(
      CHASE_CAMERA_TUNING.baseLookAheadMeters +
        CHASE_CAMERA_TUNING.lookAheadPerSpeedMeters * 55,
      5,
    );
  });

  it('trails on hard acceleration and recovers when it ends', () => {
    const cruising = run(Array.from({ length: 60 }, () => ({ speed: 20, accel: 0 })));
    expect(cruising.followRate).toBeCloseTo(CHASE_CAMERA_TUNING.baseFollowRate, 5);
    const flooring = run([
      { speed: 20, accel: 0 },
      ...Array.from({ length: 60 }, () => ({ speed: 25, accel: 7 })),
    ]);
    expect(flooring.smoothedAcceleration).toBeGreaterThan(5);
    expect(flooring.followRate).toBeCloseTo(CHASE_CAMERA_TUNING.acceleratingFollowRate, 5);
    const settled = run([
      ...Array.from({ length: 60 }, () => ({ speed: 25, accel: 7 })),
      ...Array.from({ length: 120 }, () => ({ speed: 25, accel: 0 })),
    ]);
    expect(settled.followRate).toBeCloseTo(CHASE_CAMERA_TUNING.baseFollowRate, 3);
  });

  it('braking dives the estimate negative without flipping the trail effect', () => {
    const braking = run(Array.from({ length: 60 }, () => ({ speed: 20, accel: -8 })));
    expect(braking.smoothedAcceleration).toBeLessThan(-5);
    // The trail effect keys on forward acceleration only; the follow rate
    // stays at its base while braking, so the camera keeps up during dives.
    expect(braking.followRate).toBeCloseTo(CHASE_CAMERA_TUNING.baseFollowRate, 5);
  });

  it('is deterministic for identical frame sequences', () => {
    const frames = Array.from({ length: 300 }, (_, index) => ({
      speed: Math.sin(index / 20) * 30,
      accel: Math.cos(index / 11) * 9,
    }));
    expect(JSON.stringify(run(frames))).toBe(JSON.stringify(run(frames)));
  });
});
