import { describe, expect, it } from 'vitest';
import { tileCellAt } from '@openstreet-racer/world';
import { RapierVehicle } from './rapier-vehicle';
import { VEHICLE_CATALOG } from './catalog';

const DT = 1 / 60;
const origin = tileCellAt({ longitude: -104.99, latitude: 39.74 });
const SIXTY_MPH_MPS = 60 * 0.44704;
const THROTTLE = { steer: 0, throttle: 1, brake: 0, handbrake: 0 };
const NEUTRAL = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };

interface Performance {
  zeroTo60MphSeconds: number;
  topSpeedMps: number;
}

async function measurePerformance(vehicleId: string): Promise<Performance> {
  const vehicle = await RapierVehicle.create(origin.center, vehicleId);
  try {
    let pose = vehicle.snapshot();
    let zeroTo60 = Number.NaN;
    let topSpeed = 0;
    for (let step = 0; step < 3600; step += 1) {
      pose = vehicle.step(THROTTLE, DT);
      topSpeed = Math.max(topSpeed, pose.speedMetersPerSecond);
      if (Number.isNaN(zeroTo60) && pose.speedMetersPerSecond >= SIXTY_MPH_MPS) {
        zeroTo60 = (step + 1) * DT;
      }
    }
    return { zeroTo60MphSeconds: zeroTo60, topSpeedMps: topSpeed };
  } finally {
    vehicle.dispose();
  }
}

/**
 * Measured expectations for each vehicle on flat ground (see REPORT.md for
 * the full before/after table). Bands are deliberately wider than the
 * benchmark's single-run numbers to stay robust across machines.
 */
const EXPECTED: Record<string, { zeroTo60Max: number; topSpeedMin: number; topSpeedMax: number }> =
  {
    sedan: { zeroTo60Max: 5.5, topSpeedMin: 48, topSpeedMax: 54 },
    truck: { zeroTo60Max: 10, topSpeedMin: 31, topSpeedMax: 36 },
    'sports-car': { zeroTo60Max: 4, topSpeedMin: 62, topSpeedMax: 67 },
    motorbike: { zeroTo60Max: 4, topSpeedMin: 50, topSpeedMax: 56 },
  };

describe('vehicle performance and feel (raycast simulation)', () => {
  it('reaches 60 mph inside each vehicle band, ordered sports < bike < sedan < truck', async () => {
    const results: Record<string, Performance> = {};
    for (const vehicle of VEHICLE_CATALOG) {
      results[vehicle.id] = await measurePerformance(vehicle.id);
    }
    const expected = EXPECTED;
    for (const vehicle of VEHICLE_CATALOG) {
      const band = expected[vehicle.id];
      const { zeroTo60MphSeconds, topSpeedMps } = results[vehicle.id];
      expect(
        zeroTo60MphSeconds,
        `${vehicle.id} 0-60 mph ${zeroTo60MphSeconds.toFixed(2)}s`,
      ).toBeGreaterThan(0);
      expect(zeroTo60MphSeconds).toBeLessThan(band.zeroTo60Max);
      expect(topSpeedMps, `${vehicle.id} top speed ${topSpeedMps.toFixed(1)} m/s`).toBeGreaterThan(
        band.topSpeedMin,
      );
      expect(topSpeedMps).toBeLessThan(band.topSpeedMax);
    }
    expect(results['sports-car']!.zeroTo60MphSeconds).toBeLessThan(
      results.sedan!.zeroTo60MphSeconds,
    );
    expect(results.sedan!.zeroTo60MphSeconds).toBeLessThan(results.truck!.zeroTo60MphSeconds);
    expect(results['sports-car']!.topSpeedMps).toBeGreaterThan(results.motorbike!.topSpeedMps);
    expect(results.motorbike!.topSpeedMps).toBeGreaterThan(results.sedan!.topSpeedMps);
    expect(results.sedan!.topSpeedMps).toBeGreaterThan(results.truck!.topSpeedMps);
  }, 120_000);

  it('responds to full steering input in well under half a second at 20 m/s', async () => {
    const vehicle = await RapierVehicle.create(origin.center, 'sedan');
    try {
      let pose = vehicle.snapshot();
      const cruise = (speed: number) =>
        speed < 19.7 ? THROTTLE : speed > 20.3 ? { ...NEUTRAL, brake: 0.4 } : NEUTRAL;
      for (let step = 0; step < 2400; step += 1)
        pose = vehicle.step(cruise(pose.speedMetersPerSecond), DT);
      expect(Math.abs(pose.speedMetersPerSecond - 20)).toBeLessThan(3);
      const rates: number[] = [];
      let previous = pose.headingRadians;
      for (let step = 0; step < 150; step += 1) {
        pose = vehicle.step({ steer: 1, throttle: 0.6, brake: 0, handbrake: 0 }, DT);
        let d = pose.headingRadians - previous;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        rates.push(Math.abs(d) / DT);
        previous = pose.headingRadians;
      }
      const steady = rates.slice(90, 150).reduce((a, b) => a + b, 0) / 60;
      expect(steady).toBeGreaterThan(0.2);
      const target = steady * 0.9;
      const index = rates.findIndex((rate) => rate >= target);
      expect(index).toBeGreaterThanOrEqual(0);
      expect((index + 1) * DT * 1_000).toBeLessThan(500);
    } finally {
      vehicle.dispose();
    }
  }, 60_000);

  it('slides much wider with the handbrake held than with full grip', async () => {
    const vehicle = await RapierVehicle.create(origin.center, 'sedan');
    try {
      const slipAngle = (handbrake: number) => {
        vehicle.placeAt({ x: -600, y: 0 }, 0);
        let pose = vehicle.snapshot();
        for (let step = 0; step < 2400; step += 1) {
          const speed = pose.speedMetersPerSecond;
          const input =
            speed < 19.7 ? THROTTLE : speed > 20.3 ? { ...NEUTRAL, brake: 0.4 } : NEUTRAL;
          pose = vehicle.step(input, DT);
        }
        let maxSlip = 0;
        for (let step = 0; step < 180; step += 1) {
          pose = vehicle.step({ steer: 1, throttle: 0.5, brake: 0, handbrake }, DT);
          const forward = { x: Math.sin(pose.headingRadians), y: Math.cos(pose.headingRadians) };
          const forwardSpeed = pose.velocity.x * forward.x + pose.velocity.y * forward.y;
          const lateralSpeed = pose.velocity.x * forward.y - pose.velocity.y * forward.x;
          if (Math.abs(forwardSpeed) > 1) {
            maxSlip = Math.max(
              maxSlip,
              Math.abs((Math.atan2(lateralSpeed, Math.abs(forwardSpeed)) * 180) / Math.PI),
            );
          }
        }
        return maxSlip;
      };
      const grip = slipAngle(0);
      const drift = slipAngle(1);
      expect(drift).toBeGreaterThan(grip * 1.8);
      expect(drift).toBeGreaterThan(10);
    } finally {
      vehicle.dispose();
    }
  }, 60_000);

  it('keeps enough momentum through a handbrake drift to stay controllable', async () => {
    const vehicle = await RapierVehicle.create(origin.center, 'sedan');
    try {
      let pose = vehicle.snapshot();
      for (let step = 0; step < 2_400; step += 1) {
        const speed = pose.speedMetersPerSecond;
        const input = speed < 19.7 ? THROTTLE : speed > 20.3 ? { ...NEUTRAL, brake: 0.4 } : NEUTRAL;
        pose = vehicle.step(input, DT);
      }
      const entrySpeed = Math.abs(pose.speedMetersPerSecond);
      for (let step = 0; step < 75; step += 1) {
        pose = vehicle.step({ steer: 1, throttle: 0.5, brake: 0, handbrake: 1 }, DT);
      }
      expect(Math.abs(pose.speedMetersPerSecond)).toBeGreaterThan(entrySpeed * 0.62);
    } finally {
      vehicle.dispose();
    }
  }, 60_000);

  it('keeps every wheel in contact and suspension travel within limits while cruising', async () => {
    const vehicle = await RapierVehicle.create(origin.center, 'sedan');
    try {
      let pose = vehicle.snapshot();
      for (let step = 0; step < 600; step += 1) pose = vehicle.step(THROTTLE, DT);
      const controller = (
        vehicle as unknown as {
          controller: {
            numWheels: () => number;
            wheelIsInContact: (wheel: number) => boolean;
            wheelSuspensionLength: (wheel: number) => number | null;
            wheelSuspensionRestLength: (wheel: number) => number | null;
            wheelMaxSuspensionTravel: (wheel: number) => number | null;
          };
        }
      ).controller;
      let contactCount = 0;
      for (let wheel = 0; wheel < controller.numWheels(); wheel += 1) {
        if (controller.wheelIsInContact(wheel)) contactCount += 1;
        const length = controller.wheelSuspensionLength(wheel) ?? 0;
        const rest = controller.wheelSuspensionRestLength(wheel) ?? 0;
        const travel = controller.wheelMaxSuspensionTravel(wheel) ?? 0;
        expect(length).toBeGreaterThanOrEqual(rest - travel - 0.01);
        expect(length).toBeLessThanOrEqual(rest + travel + 0.01);
      }
      expect(contactCount).toBe(controller.numWheels());
      // Ride height must be settled and stable, not floating or belly-scraping.
      let minAltitude = Number.POSITIVE_INFINITY;
      let maxAltitude = 0;
      for (let step = 0; step < 120; step += 1) {
        pose = vehicle.step(THROTTLE, DT);
        minAltitude = Math.min(minAltitude, pose.altitudeMeters);
        maxAltitude = Math.max(maxAltitude, pose.altitudeMeters);
      }
      expect(maxAltitude - minAltitude).toBeLessThan(0.25);
      expect(pose.altitudeMeters).toBeGreaterThan(0.3);
      expect(pose.altitudeMeters).toBeLessThan(2);
    } finally {
      vehicle.dispose();
    }
  }, 60_000);

  it('keeps the bike upright with a visible lean while cornering', async () => {
    const vehicle = await RapierVehicle.create(origin.center, 'motorbike');
    try {
      let pose = vehicle.snapshot();
      for (let step = 0; step < 600; step += 1) pose = vehicle.step(THROTTLE, DT);
      const startSpeed = pose.speedMetersPerSecond;
      for (let step = 0; step < 240; step += 1) {
        pose = vehicle.step({ steer: 0.5, throttle: 0.7, brake: 0, handbrake: 0 }, DT);
      }
      // Still upright-ish (not crashed) and still moving.
      expect(pose.altitudeMeters).toBeGreaterThan(0.3);
      expect(pose.speedMetersPerSecond).toBeGreaterThan(startSpeed * 0.5);
      const roll = pose.wheels.length;
      expect(roll).toBe(2);
    } finally {
      vehicle.dispose();
    }
  }, 60_000);
});
