import { expect, it } from 'vitest';
import { tileCellAt } from '@openstreet-racer/world';
import { RapierVehicle } from '@openstreet-racer/vehicle/rapier';

const DT = 1 / 60;
const origin = tileCellAt({ longitude: -104.99, latitude: 39.74 });
const inp = (o: Partial<{ steer: number; throttle: number; brake: number; handbrake: number }>) =>
  ({ steer: 0, throttle: 0, brake: 0, handbrake: 0, ...o });

it('probe: drift slip angle trace', async () => {
  const car = await RapierVehicle.create(origin.center, 'sedan');
  try {
    let pose = car.snapshot();
    for (let i = 0; i < 300; i++) pose = car.step(inp({ throttle: 1 }), DT);
    car.placeAt({ x: -600, y: 0 }, 0);
    pose = car.snapshot();
    for (let i = 0; i < 150; i++) pose = car.step(inp({ throttle: 1 }), DT);
    const v0 = pose.speedMetersPerSecond;
    for (let i = 0; i < 180; i++) {
      const input = i < 90
        ? inp({ steer: 0.8, throttle: 0.5, handbrake: 1 })
        : inp({ steer: -0.5, throttle: 0.8 });
      const prevHeading = pose.headingRadians;
      pose = car.step(input, DT);
      if (i % 15 === 0) {
        let dv = pose.headingRadians - Math.atan2(pose.velocity.x, pose.velocity.y);
        while (dv > Math.PI) dv -= 2 * Math.PI;
        while (dv < -Math.PI) dv += 2 * Math.PI;
        console.log(
          i < 90 ? 'HB' : 'RS', 'step', i,
          'speed', pose.speedMetersPerSecond.toFixed(1),
          'slipAngle(rad)', dv.toFixed(2),
          'traction.slip', car.getTractionState()?.slipAmount.toFixed(2),
          'sliding', String(car.getTractionState()?.sliding),
          'dHdg', ((pose.headingRadians - prevHeading + Math.PI * 3) % (Math.PI * 2) - Math.PI).toFixed(2),
        );
      }
    }
    console.log('entry speed', v0.toFixed(1));
    expect(true).toBe(true);
  } finally {
    car.dispose();
  }
});
