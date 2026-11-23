import type { CarState, PlayerInput } from '@openstreet-racer/shared';

export type VehicleState = CarState;
export type DriveInput = PlayerInput;

export function createVehicleState(id = 'player'): VehicleState {
  return {
    id,
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    altitudeMeters: 0.86,
    verticalVelocityMetersPerSecond: 0,
    wheels: [
      { position: { x: -0.82, y: -0.4, z: 1.2 }, rotationRadians: 0, steeringRadians: 0 },
      { position: { x: 0.82, y: -0.4, z: 1.2 }, rotationRadians: 0, steeringRadians: 0 },
      { position: { x: -0.82, y: -0.4, z: -1.2 }, rotationRadians: 0, steeringRadians: 0 },
      { position: { x: 0.82, y: -0.4, z: -1.2 }, rotationRadians: 0, steeringRadians: 0 },
    ],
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
  const throttle = clamp(input.throttle, 0, 1);
  const steering = clamp(input.steer, -1, 1);
  const brake = clamp(input.brake, 0, 1);
  const handbrake = clamp(input.handbrake, 0, 1);
  let speed = state.speedMetersPerSecond;

  if (brake > 0) {
    speed =
      speed > 0.5
        ? Math.max(0, speed - brake * 22 * delta)
        : Math.max(-5, speed - brake * 4 * delta);
  } else if (throttle > 0) {
    speed =
      speed < 0
        ? Math.min(0, speed + throttle * 16 * delta)
        : Math.min(16, speed + throttle * 9 * delta);
  } else if (handbrake === 0) {
    speed *= Math.exp(-1.5 * delta);
  }

  speed = moveTowardZero(speed, handbrake * 32 * delta);
  speed = clamp(speed, -5, 16);

  const speedRatio = Math.min(Math.abs(speed) / 8, 1);
  const turnRate = steering * (0.12 + speedRatio * 1.2) * Math.sign(speed || 1);
  const headingRadians = wrapRadians(state.headingRadians + turnRate * delta);
  const velocity = {
    x: Math.sin(headingRadians) * speed,
    y: Math.cos(headingRadians) * speed,
  };

  return {
    id: state.id,
    position: {
      x: state.position.x + velocity.x * delta,
      y: state.position.y + velocity.y * delta,
    },
    velocity,
    altitudeMeters: state.altitudeMeters,
    verticalVelocityMetersPerSecond: state.verticalVelocityMetersPerSecond,
    wheels: state.wheels,
    headingRadians,
    speedMetersPerSecond: speed,
  };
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
