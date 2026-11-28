import { describe, it } from 'vitest';
import { RapierVehicle } from '/home/workspace/Projects/OpenStreetRacer/packages/vehicle/src/rapier-vehicle';
const DT = 1/60;
const NEUTRAL = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const THROTTLE = { ...NEUTRAL, throttle: 1 };
describe('probe', () => {
  it('measures slip', async () => {
    const vehicle = await RapierVehicle.create({ longitude: -104.9903, latitude: 39.7392 }, 'sedan');
    const slipAngle = (handbrake: number) => {
      vehicle.placeAt({ x: -600, y: 0 }, 0);
      let pose = vehicle.snapshot();
      for (let step = 0; step < 2400; step += 1) {
        const speed = pose.speedMetersPerSecond;
        const input = speed < 19.7 ? THROTTLE : speed > 20.3 ? { ...NEUTRAL, brake: 0.4 } : NEUTRAL;
        pose = vehicle.step(input, DT);
      }
      let maxSlip = 0;
      for (let step = 0; step < 180; step += 1) {
        pose = vehicle.step({ steer: 1, throttle: 0.5, brake: 0, handbrake }, DT);
        const forward = { x: Math.sin(pose.headingRadians), y: Math.cos(pose.headingRadians) };
        const forwardSpeed = pose.velocity.x * forward.x + pose.velocity.y * forward.y;
        const lateralSpeed = pose.velocity.x * forward.y - pose.velocity.y * forward.x;
        if (Math.abs(forwardSpeed) > 1) {
          maxSlip = Math.max(maxSlip, Math.abs((Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) * 180) / Math.PI));
        }
      }
      return maxSlip;
    };
    const grip = slipAngle(0);
    const drift = slipAngle(1);
    console.log(`RESULT grip=${grip.toFixed(2)} drift=${drift.toFixed(2)} ratio=${(drift/grip).toFixed(2)}`);
    vehicle.dispose();
  }, 60_000);
});
