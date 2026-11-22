import { describe, expect, it } from 'vitest';
import { createVehicleState, stepVehicle } from './physics';

describe('arcade vehicle', () => {
  it('accelerates in the direction the car faces', () => {
    const next = stepVehicle(createVehicleState(), { throttle: 1, steering: 0 }, 0.05);
    expect(next.speedMetersPerSecond).toBeGreaterThan(0);
    expect(next.position.y).toBeGreaterThan(0);
    expect(next.position.x).toBeCloseTo(0);
  });

  it('turns and caps unusually large frame deltas', () => {
    const next = stepVehicle(createVehicleState(), { throttle: 1, steering: 1 }, 1);
    expect(next.speedMetersPerSecond).toBeCloseTo(0.45);
    expect(next.headingRadians).toBeGreaterThan(0);
  });
});
