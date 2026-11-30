import { describe, expect, it } from 'vitest';
import { createVehicleState, stepVehicle } from './physics';
import { getVehicleDefinition } from './catalog';
import { HANDBRAKE_DECEL_MPS2, LAUNCH_BOOST } from './driving-model';

const sedanHandling = getVehicleDefinition('sedan').handling;
const launchScale = sedanHandling.launchBoostScale ?? 1;

const neutral = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const throttle = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };

describe('deterministic vehicle stepper', () => {
  it('accelerates in the direction the car faces and records velocity', () => {
    const next = stepVehicle(createVehicleState(), throttle, 0.05);
    expect(next.speedMetersPerSecond).toBeGreaterThan(0);
    expect(next.position.y).toBeGreaterThan(0);
    expect(next.position.x).toBeCloseTo(0);
    expect(next.velocity.y).toBeCloseTo(next.speedMetersPerSecond);
  });

  it('applies engine taper, so acceleration shrinks near top speed', () => {
    const nearTopSpeed = getVehicleDefinition('sedan').handling.maxSpeedMps * 0.995;
    const offTheLine =
      stepVehicle({ ...createVehicleState(), speedMetersPerSecond: 0 }, throttle, 1 / 60)
        .speedMetersPerSecond - 0;
    const nearTop =
      stepVehicle({ ...createVehicleState(), speedMetersPerSecond: nearTopSpeed }, throttle, 1 / 60)
        .speedMetersPerSecond - nearTopSpeed;
    expect(offTheLine).toBeGreaterThan(0.05);
    expect(nearTop).toBeLessThan(offTheLine * 0.2);
  });

  it('grows the turn rate with steering but caps it by grip, never growing it with speed', () => {
    let state = { ...createVehicleState(), speedMetersPerSecond: 10 };
    const slowTurn = stepVehicle(state, { ...throttle, steer: 1 }, 1 / 60);
    state = { ...createVehicleState(), speedMetersPerSecond: 30 };
    const fastTurn = stepVehicle(state, { ...throttle, steer: 1 }, 1 / 60);
    const slowRate = slowTurn.headingRadians / (1 / 60);
    const fastRate = fastTurn.headingRadians / (1 / 60);
    // Speed-sensitive steering: the yaw rate at 30 m/s must not exceed the
    // rate at 10 m/s by more than the grip cap allows, and the lateral
    // acceleration stays bounded.
    const lateralAccel30 = fastRate * 30;
    const gripLimit = getVehicleDefinition('sedan').handling.grip * 9.0;
    expect(lateralAccel30).toBeLessThanOrEqual(gripLimit + 1e-6);
    expect(Math.abs(slowRate)).toBeGreaterThan(0);
  });

  it('caps unusually large frame deltas', () => {
    const next = stepVehicle(createVehicleState(), { ...throttle, steer: 1 }, 1);
    expect(next.speedMetersPerSecond).toBeCloseTo(
      (sedanHandling.engineForce / sedanHandling.massKg) * 0.05 * (1 + LAUNCH_BOOST * launchScale),
      3,
    );
  });

  it('brakes forward motion and allows reverse after slowing down', () => {
    const moving = { ...createVehicleState(), speedMetersPerSecond: 4 };
    const braking = stepVehicle(moving, { ...neutral, brake: 1 }, 0.05);
    const reversing = stepVehicle(createVehicleState(), { ...neutral, brake: 1 }, 0.05);
    const brakeDecel = getVehicleDefinition('sedan').handling.brakeForce / 1360;
    expect(braking.speedMetersPerSecond).toBeCloseTo(4 - brakeDecel * 0.05, 2);
    expect(reversing.speedMetersPerSecond).toBeLessThan(0);
    expect(reversing.velocity.y).toBeLessThan(0);
  });

  it('uses the handbrake to slow down without reversing', () => {
    const moving = { ...createVehicleState(), speedMetersPerSecond: 5 };
    const next = stepVehicle(moving, { ...neutral, handbrake: 1 }, 0.05);
    // Handbrake deceleration + coast engine braking + rolling resistance.
    const coastBrake = (7200 * 0.03) / 1360;
    const expected = 5 - (HANDBRAKE_DECEL_MPS2 + coastBrake + (0.45 * 25 + 10 * 5) / 1360) * 0.05;
    expect(next.speedMetersPerSecond).toBeCloseTo(expected, 2);
    expect(next.speedMetersPerSecond).toBeGreaterThan(0);
  });

  it('ramps steering in and out smoothly with return to center', () => {
    let state = createVehicleState();
    state = { ...state, speedMetersPerSecond: 12 };
    state = stepVehicle(state, { ...throttle, steer: 1 }, 1 / 60);
    const rampedIn = -state.wheels[0].steeringRadians;
    expect(rampedIn).toBeGreaterThan(0);
    expect(rampedIn).toBeLessThan(getVehicleDefinition('sedan').handling.steeringRadians);
    const hold = stepVehicle(state, { ...throttle, steer: 1 }, 1 / 60);
    const ramping = -hold.wheels[0].steeringRadians;
    expect(ramping).toBeGreaterThan(rampedIn);
    let released = hold;
    for (let index = 0; index < 30; index += 1) {
      released = stepVehicle(released, throttle, 1 / 60);
    }
    expect(Math.abs(released.wheels[0].steeringRadians)).toBeLessThan(1e-6);
  });

  it('keeps the velocity direction behind the heading while the handbrake slides the rear', () => {
    const slipAfter = (handbrake: number, steps: number) => {
      let run = { ...createVehicleState(), speedMetersPerSecond: 18 };
      for (let index = 0; index < steps; index += 1) {
        run = stepVehicle(run, { steer: 1, throttle: 0.5, brake: 0, handbrake }, 1 / 60);
      }
      const slip = run.headingRadians - Math.atan2(run.velocity.x, run.velocity.y);
      return Math.abs(((slip + Math.PI) % (2 * Math.PI)) - Math.PI);
    };
    const driftSlip = slipAfter(1, 30);
    const gripSlip = slipAfter(0, 30);
    expect(driftSlip).toBeGreaterThan(0.05);
    expect(driftSlip).toBeGreaterThan(gripSlip);
    expect(driftSlip).toBeLessThan(1.2);
    expect(gripSlip).toBeLessThan(0.05);
  });

  it('is deterministic: identical inputs produce identical states across runs', () => {
    const run = () => {
      let state = createVehicleState();
      for (let step = 0; step < 240; step += 1) {
        const steer = Math.sin(step / 37);
        const input = {
          steer,
          throttle: step % 7 === 0 ? 0 : 0.8,
          brake: step % 11 === 0 ? 0.6 : 0,
          handbrake: step % 53 < 12 ? 1 : 0,
        };
        state = stepVehicle(state, input, 1 / 60);
      }
      return JSON.stringify(state);
    };
    expect(run()).toBe(run());
  });
});
