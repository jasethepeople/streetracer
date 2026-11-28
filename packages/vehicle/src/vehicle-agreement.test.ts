import { describe, expect, it } from 'vitest';
import { tileCellAt } from '@openstreet-racer/world';
import type { CarState, PlayerInput } from '@openstreet-racer/shared';
import { RapierVehicle } from './rapier-vehicle';
import { createVehicleState, stepVehicle, type DriveInput, type VehicleState } from './physics';

const DT = 1 / 60;
const origin = tileCellAt({ longitude: -104.99, latitude: 39.74 });

const THROTTLE: PlayerInput = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };
const BRAKE: PlayerInput = { steer: 0, throttle: 0, brake: 1, handbrake: 0 };
const NEUTRAL: PlayerInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };

const CARS = ['sedan', 'truck', 'sports-car'] as const;

/**
 * Tolerances between the client's Rapier rigid-body simulation and the
 * server's plain-data deterministic stepper. The stepper is a simplified
 * model of the same driving model, so agreement is asserted within bounds
 * measured from the two implementations (see REPORT.md).
 */
const TOLERANCES = {
  straight: { speed: 0.5, position: 2.5, heading: 0.05 },
  braking: { speed: 0.6, position: 4.5, heading: 0.05 },
  turn: { speed: 7, position: 20, heading: 0.95 },
};

function diff(a: number, b: number): number {
  return Math.abs(a - b);
}

function headingDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

function stateError(
  rapier: CarState,
  stepper: VehicleState,
  rapierOriginOffset: { x: number; y: number },
): {
  speed: number;
  position: number;
  heading: number;
} {
  return {
    speed: diff(rapier.speedMetersPerSecond, stepper.speedMetersPerSecond),
    position: Math.hypot(
      rapier.position.x - rapierOriginOffset.x - stepper.position.x,
      rapier.position.y - rapierOriginOffset.y - stepper.position.y,
    ),
    heading: headingDiff(rapier.headingRadians, stepper.headingRadians),
  };
}

type Script = { name: string; build: (step: number) => DriveInput; steps: number };

const SCRIPTS: Script[] = [
  { name: 'straight', steps: 600, build: () => THROTTLE },
  {
    name: 'braking',
    steps: 600,
    build: (step) => (step < 360 ? THROTTLE : BRAKE),
  },
  {
    name: 'turn',
    steps: 480,
    build: (step) => (step < 120 ? THROTTLE : { steer: 0.4, throttle: 0.6, brake: 0, handbrake: 0 }),
  },
];

describe('client/server vehicle agreement', () => {
  for (const vehicleId of CARS) {
    it(`tracks the deterministic stepper for the ${vehicleId} on scripted inputs`, async () => {
      const rapier = await RapierVehicle.create(origin.center, vehicleId);
      try {
        let rapierPose = rapier.snapshot();
        let stepperState = createVehicleState('player', vehicleId);
        for (const [scriptIndex, script] of SCRIPTS.entries()) {
          // Start each script from the same rest state on both sides, on a
          // private stretch of ground so scripts never share momentum.
          rapier.placeAt({ x: -2_000 - scriptIndex * 500, y: 0 }, 0);
          for (let step = 0; step < 90; step += 1) rapierPose = rapier.step(NEUTRAL, DT);
          stepperState = createVehicleState('player', vehicleId);
          let maxError = { speed: 0, position: 0, heading: 0 };
          for (let step = 0; step < script.steps; step += 1) {
            const input = script.build(step);
            rapierPose = rapier.step(input, DT);
            stepperState = stepVehicle(stepperState, input, DT);
            const error = stateError(rapierPose, stepperState, {
              x: -2_000 - scriptIndex * 500,
              y: 0,
            });
            maxError = {
              speed: Math.max(maxError.speed, error.speed),
              position: Math.max(maxError.position, error.position),
              heading: Math.max(maxError.heading, error.heading),
            };
          }
          const bounds = TOLERANCES[script.name as keyof typeof TOLERANCES];
          expect(
            maxError.speed,
            `${vehicleId} ${script.name}: speed error ${maxError.speed.toFixed(2)} m/s`,
          ).toBeLessThanOrEqual(bounds.speed);
          expect(
            maxError.position,
            `${vehicleId} ${script.name}: position error ${maxError.position.toFixed(1)} m`,
          ).toBeLessThanOrEqual(bounds.position);
          expect(
            maxError.heading,
            `${vehicleId} ${script.name}: heading error ${maxError.heading.toFixed(2)} rad`,
          ).toBeLessThanOrEqual(bounds.heading);
        }
      } finally {
        rapier.dispose();
      }
    }, 60_000);
  }

  it('runs the Rapier client deterministically: identical inputs give identical state', async () => {
    const run = async () => {
      const vehicle = await RapierVehicle.create(origin.center, 'sedan');
      try {
        let pose = vehicle.snapshot();
        for (let step = 0; step < 900; step += 1) {
          const steer = Math.sin(step / 60) * 0.7;
          const input: PlayerInput = {
            steer,
            throttle: step % 4 === 0 ? 1 : 0.35,
            brake: step % 121 === 0 ? 1 : 0,
            handbrake: step % 173 === 0 ? 1 : 0,
          };
          pose = vehicle.step(input, DT);
        }
        return JSON.stringify(pose);
      } finally {
        vehicle.dispose();
      }
    };
    const first = await run();
    const second = await run();
    expect(first).toBe(second);
  }, 60_000);

  it('runs the deterministic stepper deterministically: identical inputs give identical state', () => {
    const run = () => {
      let state = createVehicleState('player', 'sedan');
      for (let step = 0; step < 900; step += 1) {
        const steer = Math.sin(step / 60) * 0.7;
        const input: DriveInput = {
          steer,
          throttle: step % 4 === 0 ? 1 : 0.35,
          brake: step % 121 === 0 ? 1 : 0,
          handbrake: step % 173 === 0 ? 1 : 0,
        };
        state = stepVehicle(state, input, DT);
      }
      return JSON.stringify(state);
    };
    expect(run()).toBe(run());
  });
});
