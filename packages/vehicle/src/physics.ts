import type { Point2 } from '@openstreet-racer/shared';

export interface VehicleState {
  position: Point2;
  headingRadians: number;
  speedMetersPerSecond: number;
}

export interface DriveInput {
  throttle: number;
  steering: number;
}

export function createVehicleState(): VehicleState {
  return {
    position: { x: 0, y: 0 },
    headingRadians: 0,
    speedMetersPerSecond: 0,
  };
}

export function stepVehicle(
  state: VehicleState,
  input: DriveInput,
  deltaSeconds: number,
): VehicleState {
  const delta = clamp(deltaSeconds, 0, 0.05);
  const throttle = clamp(input.throttle, -1, 1);
  const steering = clamp(input.steering, -1, 1);
  const opposingInput = state.speedMetersPerSecond * throttle < 0;
  const acceleration = throttle * (opposingInput ? 16 : throttle < 0 ? 6 : 9);
  let speed = state.speedMetersPerSecond + acceleration * delta;

  if (Math.abs(throttle) < 0.01) speed *= Math.exp(-1.5 * delta);
  speed = clamp(speed, -5, 16);

  const speedRatio = Math.min(Math.abs(speed) / 8, 1);
  const turnRate = steering * (0.12 + speedRatio * 1.2) * Math.sign(speed || 1);
  const headingRadians = wrapRadians(state.headingRadians + turnRate * delta);
  const distance = speed * delta;

  return {
    position: {
      x: state.position.x + Math.sin(headingRadians) * distance,
      y: state.position.y + Math.cos(headingRadians) * distance,
    },
    headingRadians,
    speedMetersPerSecond: speed,
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function wrapRadians(angle: number): number {
  const fullTurn = 2 * Math.PI;
  return ((angle % fullTurn) + fullTurn) % fullTurn;
}
