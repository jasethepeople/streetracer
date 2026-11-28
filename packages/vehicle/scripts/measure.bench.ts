import { afterAll, describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import type { CarState, PlayerInput } from '@openstreet-racer/shared';
import { RapierVehicle } from '../src/rapier-vehicle';
import { createVehicleState, stepVehicle, type DriveInput, type VehicleState } from '../src/physics';
import { VEHICLE_CATALOG } from '../src/catalog';

const MPS_PER_MPH = 0.44704;
const SIXTY_MPH_MPS = 60 * MPS_PER_MPH;
const DT = 1 / 60;
const LAP_RADIUS = 55;
const LAP_CENTER = { x: 0, y: LAP_RADIUS };
const LAP_TARGET_LATERAL_ACCEL = 5.5;
const LAP_MAX_SPEED_FRACTION = 0.92;
const CRUISE_SPEED_MPS = 20;

const THROTTLE: PlayerInput = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };
const COAST: PlayerInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };

interface VehicleMetrics {
  zeroTo60MphSeconds: number | null;
  topSpeedMps: number;
  lapTimeSeconds: number | null;
  steeringResponseMilliseconds: number | null;
  steadyStateTurnRateRadiansPerSecond: number;
  driftSlipDegrees: number;
  gripSlipDegrees: number;
}

interface ImplementationMetrics {
  rapier: Record<string, VehicleMetrics>;
  stepper: Record<string, VehicleMetrics>;
}

const NEUTRAL: DriveInput = COAST;

function angleDiff(from: number, to: number): number {
  let diff = to - from;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;
  return diff;
}

function forwardOfHeading(headingRadians: number): { x: number; y: number } {
  return { x: Math.sin(headingRadians), y: Math.cos(headingRadians) };
}

function cruiseInput(speed: number): PlayerInput {
  if (speed < CRUISE_SPEED_MPS - 0.3) return THROTTLE;
  if (speed > CRUISE_SPEED_MPS + 0.3) return { steer: 0, throttle: 0, brake: 0.4, handbrake: 0 };
  return COAST;
}

function lapInput(car: CarLike, topSpeedMps: number): PlayerInput {
  const relative = { x: car.position.x - LAP_CENTER.x, y: car.position.y - LAP_CENTER.y };
  const angle = Math.atan2(relative.x, relative.y);
  const lookahead = Math.max(8, car.speedMetersPerSecond * 0.9);
  const targetAngle = angle + lookahead / LAP_RADIUS;
  const target = {
    x: LAP_CENTER.x + Math.sin(targetAngle) * LAP_RADIUS,
    y: LAP_CENTER.y + Math.cos(targetAngle) * LAP_RADIUS,
  };
  const desired = Math.atan2(target.x - car.position.x, target.y - car.position.y);
  const steer = Math.max(-1, Math.min(1, 2.2 * angleDiff(car.headingRadians, desired)));
  const targetSpeed = Math.min(
    topSpeedMps * LAP_MAX_SPEED_FRACTION,
    Math.sqrt(LAP_TARGET_LATERAL_ACCEL * LAP_RADIUS),
  );
  if (car.speedMetersPerSecond < targetSpeed - 0.5) return { steer, throttle: 1, brake: 0, handbrake: 0 };
  if (car.speedMetersPerSecond > targetSpeed + 1.5) return { steer, throttle: 0, brake: 0.55, handbrake: 0 };
  return { steer, throttle: 0.35, brake: 0, handbrake: 0 };
}

interface CarLike {
  position: { x: number; y: number };
  headingRadians: number;
  speedMetersPerSecond: number;
}

function lapProgress(car: CarLike): number {
  const relative = { x: car.position.x - LAP_CENTER.x, y: car.position.y - LAP_CENTER.y };
  return Math.atan2(relative.x, relative.y);
}

async function measureRapier(vehicleId: string): Promise<VehicleMetrics> {
  const origin = { longitude: -104.99, latitude: 39.74 };
  const vehicle = await RapierVehicle.create(origin, vehicleId);
  try {
    const zeroToSixty = (() => {
      let pose = vehicle.snapshot();
      for (let step = 0; step < 3600; step += 1) {
        pose = vehicle.step(THROTTLE, DT);
        if (pose.speedMetersPerSecond >= SIXTY_MPH_MPS) return (step + 1) * DT;
      }
      void pose;
      return null;
    })();

    let pose = vehicle.snapshot();
    let topSpeed = 0;
    for (let step = 0; step < 3600; step += 1) {
      pose = vehicle.step(THROTTLE, DT);
      topSpeed = Math.max(topSpeed, pose.speedMetersPerSecond);
    }

    const steering = measureRapierSteering(vehicle, topSpeed);
    const drift = measureRapierDrift(vehicle, topSpeed);

    const lapTime = await measureRapierLap(vehicleId, topSpeed);
    return {
      zeroTo60MphSeconds: zeroToSixty,
      topSpeedMps: topSpeed,
      lapTimeSeconds: lapTime,
      steeringResponseMilliseconds: steering.responseMs,
      steadyStateTurnRateRadiansPerSecond: steering.steadyTurnRate,
      driftSlipDegrees: drift.drift,
      gripSlipDegrees: drift.grip,
    };
  } finally {
    vehicle.dispose();
  }
}

function measureRapierSteering(vehicle: RapierVehicle, topSpeed: number): {
  responseMs: number | null;
  steadyTurnRate: number;
} {
  vehicle.placeAt({ x: -400, y: 0 }, 0);
  let pose = vehicle.snapshot();
  for (let step = 0; step < 2400; step += 1) pose = vehicle.step(cruiseInput(pose.speedMetersPerSecond), DT);
  if (Math.abs(pose.speedMetersPerSecond - CRUISE_SPEED_MPS) > 3 || topSpeed < CRUISE_SPEED_MPS) {
    return { responseMs: null, steadyTurnRate: 0 };
  }
  const rates: number[] = [];
  let previousHeading = pose.headingRadians;
  const input = { steer: 1, throttle: 0.6, brake: 0, handbrake: 0 };
  for (let step = 0; step < 240; step += 1) {
    pose = vehicle.step(input, DT);
    rates.push(angleDiff(previousHeading, pose.headingRadians) / DT);
    previousHeading = pose.headingRadians;
  }
  const steady = average(rates.slice(90, 150));
  if (!Number.isFinite(steady) || Math.abs(steady) < 0.02) return { responseMs: null, steadyTurnRate: steady };
  const target = steady * 0.9;
  const index = rates.findIndex((rate) => Math.abs(rate) >= Math.abs(target));
  return { responseMs: index < 0 ? null : (index + 1) * DT * 1_000, steadyTurnRate: steady };
}

function measureRapierDrift(vehicle: RapierVehicle, topSpeed: number): { drift: number; grip: number } {
  if (topSpeed < CRUISE_SPEED_MPS) return { drift: 0, grip: 0 };
  const run = (handbrake: number) => {
    vehicle.placeAt({ x: -800, y: 0 }, 0);
    let pose = vehicle.snapshot();
    for (let step = 0; step < 2400; step += 1) pose = vehicle.step(cruiseInput(pose.speedMetersPerSecond), DT);
    let maxSlip = 0;
    const input = { steer: 1, throttle: 0.5, brake: 0, handbrake };
    for (let step = 0; step < 180; step += 1) {
      pose = vehicle.step(input, DT);
      maxSlip = Math.max(maxSlip, slipAngleDegrees(pose));
    }
    return maxSlip;
  };
  return { grip: run(0), drift: run(1) };
}

function slipAngleDegrees(pose: CarState): number {
  const forward = forwardOfHeading(pose.headingRadians);
  const forwardSpeed = pose.velocity.x * forward.x + pose.velocity.y * forward.y;
  const lateralSpeed = pose.velocity.x * forward.y - pose.velocity.y * forward.x;
  if (Math.abs(forwardSpeed) < 1) return 0;
  return Math.abs((Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) * 180) / Math.PI);
}

async function measureRapierLap(vehicleId: string, topSpeed: number): Promise<number | null> {
  const origin = { longitude: -104.99, latitude: 39.74 };
  const vehicle = await RapierVehicle.create(origin, vehicleId);
  try {
    let pose = vehicle.snapshot();
    let previousAngle = lapProgress(pose);
    let progress = 0;
    for (let step = 0; step < 12_000; step += 1) {
      pose = vehicle.step(lapInput(pose, topSpeed), DT);
      const angle = lapProgress(pose);
      const delta = angleDiff(previousAngle, angle);
      progress += delta;
      previousAngle = angle;
      if (progress >= 2 * Math.PI && step > 240) return (step + 1) * DT;
    }
    return null;
  } finally {
    vehicle.dispose();
  }
}

function measureStepper(vehicleId: string): VehicleMetrics {
  let state: VehicleState = createVehicleState('player', vehicleId);

  const zeroToSixty = (() => {
    for (let step = 0; step < 3600; step += 1) {
      state = stepVehicle(state, THROTTLE, DT);
      if (state.speedMetersPerSecond >= SIXTY_MPH_MPS) return (step + 1) * DT;
    }
    return null;
  })();

  let topSpeed = 0;
  for (let step = 0; step < 3600; step += 1) {
    state = stepVehicle(state, THROTTLE, DT);
    topSpeed = Math.max(topSpeed, state.speedMetersPerSecond);
  }

  const steering = (() => {
    state = createVehicleState('player', vehicleId);
    for (let step = 0; step < 2400; step += 1) state = stepVehicle(state, cruiseInput(state.speedMetersPerSecond), DT);
    if (Math.abs(state.speedMetersPerSecond - CRUISE_SPEED_MPS) > 3 || topSpeed < CRUISE_SPEED_MPS) {
      return { responseMs: null, steadyTurnRate: 0 };
    }
    const rates: number[] = [];
    let previousHeading = state.headingRadians;
    const input = { steer: 1, throttle: 0.6, brake: 0, handbrake: 0 } as DriveInput;
    for (let step = 0; step < 240; step += 1) {
      state = stepVehicle(state, input, DT);
      rates.push(angleDiff(previousHeading, state.headingRadians) / DT);
      previousHeading = state.headingRadians;
    }
    const steady = average(rates.slice(90, 150));
    if (!Number.isFinite(steady) || Math.abs(steady) < 0.02) return { responseMs: null, steadyTurnRate: steady };
    const index = rates.findIndex((rate) => Math.abs(rate) >= Math.abs(steady * 0.9));
    return { responseMs: index < 0 ? null : (index + 1) * DT * 1_000, steadyTurnRate: steady };
  })();

  const lapTime = (() => {
    state = createVehicleState('player', vehicleId);
    let previousAngle = lapProgress(state);
    let progress = 0;
    for (let step = 0; step < 12_000; step += 1) {
      state = stepVehicle(state, lapInput(state, topSpeed), DT);
      const angle = lapProgress(state);
      progress += angleDiff(previousAngle, angle);
      previousAngle = angle;
      if (progress >= 2 * Math.PI && step > 240) return (step + 1) * DT;
    }
    return null;
  })();

  return {
    zeroTo60MphSeconds: zeroToSixty,
    topSpeedMps: topSpeed,
    lapTimeSeconds: lapTime,
    steeringResponseMilliseconds: steering.responseMs,
    steadyStateTurnRateRadiansPerSecond: steering.steadyTurnRate,
    driftSlipDegrees: 0,
    gripSlipDegrees: 0,
  };
}

function average(values: readonly number[]): number {
  if (!values.length) return Number.NaN;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

const outputPath = process.env.BENCH_OUTPUT ?? '';
let rapierResults: Record<string, VehicleMetrics> = {};
let stepperResults: Record<string, VehicleMetrics> = {};

describe('vehicle benchmark', () => {
  it('measures all vehicles on the fixed test loop', async () => {
    for (const vehicle of VEHICLE_CATALOG) {
      rapierResults[vehicle.id] = await measureRapier(vehicle.id);
      stepperResults[vehicle.id] = measureStepper(vehicle.id);
    }
    const report: ImplementationMetrics = { rapier: rapierResults, stepper: stepperResults };
    if (outputPath) writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
  }, 900_000);

  afterAll(() => {
    rapierResults = {};
    stepperResults = {};
    void NEUTRAL;
  });
});
