import { describe, expect, it } from 'vitest';
import { getVehicleDefinition } from './catalog';
import {
  advanceSteeringAngle,
  brakeImpulseDistribution,
  computeDriveForces,
  handbrakeSteeringScale,
  LAUNCH_BOOST,
  rearGripMultiplier,
  resistiveForce,
  steeringAngleRadians,
  steeringLockFraction,
} from './driving-model';
import { createVehicleState, stepVehicle } from './physics';

const DT = 1 / 60;

describe('service-brake bias', () => {
  it('keeps total braking impulse constant while assigning the requested front bias', () => {
    const distribution = brakeImpulseDistribution(2_000, 0.1, 0.65, 2, 2);
    expect(distribution.frontPerWheel * 2).toBeCloseTo(130, 8);
    expect(distribution.rearPerWheel * 2).toBeCloseTo(70, 8);
    expect(distribution.frontPerWheel * 2 + distribution.rearPerWheel * 2).toBeCloseTo(200, 8);
  });

  it('shares a bike brake bias across its single front and rear wheel', () => {
    const distribution = brakeImpulseDistribution(1_000, 0.1, 0.64, 1, 1);
    expect(distribution.frontPerWheel).toBeCloseTo(64, 8);
    expect(distribution.rearPerWheel).toBeCloseTo(36, 8);
  });
});

describe('handbrake steering assist', () => {
  it('softens steering in proportion to handbrake input without removing control', () => {
    expect(handbrakeSteeringScale(0)).toBe(1);
    expect(handbrakeSteeringScale(0.5)).toBe(0.75);
    expect(handbrakeSteeringScale(1)).toBe(0.5);
  });
});

describe('driving model building blocks', () => {
  it('gives full steering lock at low speed and progressively less at high speed', () => {
    const sedan = getVehicleDefinition('sedan').handling;
    const low = steeringAngleRadians(1, 5, sedan);
    const mid = steeringAngleRadians(1, 20, sedan);
    const high = steeringAngleRadians(1, 45, sedan);
    expect(low).toBeCloseTo(sedan.steeringRadians, 5);
    expect(mid).toBeLessThan(low);
    expect(high).toBeLessThan(mid * 0.75);
    expect(steeringLockFraction(0, sedan)).toBe(1);
  });

  it('ramps steering in smoothly and returns to center faster than it turns in', () => {
    const sedan = getVehicleDefinition('sedan').handling;
    let angle = 0;
    let stepsToLock = 0;
    while (Math.abs(angle - steeringAngleRadians(1, 0, sedan)) > 1e-4 && stepsToLock < 600) {
      angle = advanceSteeringAngle(angle, steeringAngleRadians(1, 0, sedan), DT, sedan);
      stepsToLock += 1;
    }
    expect(stepsToLock).toBeGreaterThan(5);
    expect(stepsToLock).toBeLessThan(120);
    let stepsToCenter = 0;
    while (Math.abs(angle) > 1e-4 && stepsToCenter < 600) {
      angle = advanceSteeringAngle(angle, 0, DT, sedan);
      stepsToCenter += 1;
    }
    expect(stepsToCenter).toBeGreaterThan(0);
    expect(stepsToCenter).toBeLessThan(stepsToLock);
  });

  it('tapers engine force toward top speed so acceleration fades instead of snapping off', () => {
    const sedan = getVehicleDefinition('sedan').handling;
    const neutral = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };
    const atRest = computeDriveForces(neutral, 0, sedan).engineForce;
    const atHalf = computeDriveForces(neutral, sedan.maxSpeedMps / 2, sedan).engineForce;
    const atMax = computeDriveForces(neutral, sedan.maxSpeedMps, sedan).engineForce;
    expect(atRest).toBeCloseTo(
      sedan.engineForce * (1 + LAUNCH_BOOST * (sedan.launchBoostScale ?? 1)),
      0,
    );
    expect(atHalf).toBeLessThan(atRest);
    expect(atHalf).toBeGreaterThan(atRest * 0.3);
    expect(atMax).toBeCloseTo(0, 6);
  });

  it('applies engine braking when the throttle is released instead of free rolling', () => {
    const sedan = getVehicleDefinition('sedan').handling;
    const coast = computeDriveForces({ steer: 0, throttle: 0, brake: 0, handbrake: 0 }, 20, sedan);
    expect(coast.brakeForce).toBeGreaterThan(0);
    expect(coast.engineForce).toBe(0);
    expect(resistiveForce(20, sedan)).toBeGreaterThan(resistiveForce(10, sedan));
  });

  it('cuts rear lateral grip while the handbrake is held and restores it on release', () => {
    const sedan = getVehicleDefinition('sedan').handling;
    expect(rearGripMultiplier(0, sedan)).toBe(1);
    expect(rearGripMultiplier(1, sedan)).toBeCloseTo(sedan.handbrakeGripFactor, 10);
    expect(rearGripMultiplier(0.5, sedan)).toBeCloseTo(
      1 - 0.5 * (1 - sedan.handbrakeGripFactor),
      10,
    );
  });

  it('lets the stepper settle at a drag-limited top speed instead of a hard clamp', () => {
    let state = createVehicleState('player', 'sports-car');
    for (let step = 0; step < 3600; step += 1) {
      state = stepVehicle(state, { steer: 0, throttle: 1, brake: 0, handbrake: 0 }, DT);
    }
    const handling = getVehicleDefinition('sports-car').handling;
    expect(state.speedMetersPerSecond).toBeGreaterThan(handling.maxSpeedMps * 0.8);
    expect(state.speedMetersPerSecond).toBeLessThan(handling.maxSpeedMps);
    // The same throttle held forever must not keep accelerating.
    let again = createVehicleState('player', 'sports-car');
    for (let step = 0; step < 7200; step += 1) {
      again = stepVehicle(again, { steer: 0, throttle: 1, brake: 0, handbrake: 0 }, DT);
    }
    expect(again.speedMetersPerSecond).toBeLessThan(handling.maxSpeedMps);
  });
});
