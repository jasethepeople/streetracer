import { expect, it } from 'vitest';
import { tileCellAt } from '@openstreet-racer/world';
import { RapierVehicle } from './rapier-vehicle';
import { VEHICLE_CATALOG } from './catalog';

const DT = 1/60;
const origin = tileCellAt({ longitude: -104.99, latitude: 39.74 });
const SIXTY = 60*0.44704;
const THROTTLE = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };

it('measures', async () => {
  for (const v of VEHICLE_CATALOG) {
    const veh = await RapierVehicle.create(origin.center, v.id);
    let z = NaN, top = 0, pose = veh.snapshot();
    for (let s = 0; s < 3600; s++) {
      pose = veh.step(THROTTLE, DT);
      top = Math.max(top, pose.speedMetersPerSecond);
      if (Number.isNaN(z) && pose.speedMetersPerSecond >= SIXTY) z = (s+1)*DT;
    }
    veh.dispose();
    console.log(`${v.id}: 0-60=${z.toFixed(2)}s top=${top.toFixed(1)}m/s`);
  }
  expect(true).toBe(true);
});
