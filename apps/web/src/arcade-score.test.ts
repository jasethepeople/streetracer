import { describe, expect, it } from 'vitest';
import type { AmbientActorState } from '@openstreet-racer/shared';
import { localMetersToLonLat } from '@openstreet-racer/world';
import {
  arcadeMilestone,
  AIR_POINTS_PER_SECOND,
  ESCAPE_POINTS_PER_STAR,
  AirScoreTracker,
  DriftScoreTracker,
  EscapeScoreTracker,
  RAMPAGE_ACTIVATION_BONUS,
  RAMPAGE_DURATION_SECONDS,
  RAMPAGE_SMASHES_REQUIRED,
  RAMPAGE_TICK_POINTS,
  type RampageScoreEvent,
  RampageTracker,
  SmashScoreTracker,
  SpeedScoreTracker,
  type SpeedScoreEvent,
  MIN_PEDESTRIAN_IMPACT_SPEED_MPS,
  NearMissScoreTracker,
  PedestrianScoreTracker,
  pedestrianImpactPoints,
  RewardStreak,
  sweptVehicleClearanceMeters,
  sweptVehicleContainsPoint,
} from './arcade-score';

const ORIGIN = { longitude: -104.9903, latitude: 39.7392 };

function actor(
  id: string,
  x: number,
  y: number,
  kind: AmbientActorState['kind'] = 'pedestrian',
): AmbientActorState {
  return {
    id,
    kind,
    position: localMetersToLonLat({ x, y }, ORIGIN),
    headingRadians: 0,
    speedMetersPerSecond: 1.3,
  };
}

function player(
  x: number,
  y: number,
  speedMetersPerSecond: number,
  headingRadians = 0,
  vehicleId = 'sedan',
) {
  return {
    vehicleId,
    position: { x, y },
    speedMetersPerSecond,
    headingRadians,
  };
}

describe('arcade air scoring', () => {
  it('ignores tiny hops and slow crawls', () => {
    const tracker = new AirScoreTracker();
    expect(tracker.update({ speedMetersPerSecond: 5 }, true, 1)).toBeNull();
    expect(tracker.update({ speedMetersPerSecond: 20 }, true, 1.05)).toBeNull();
    expect(tracker.update({ speedMetersPerSecond: 20 }, false, 1.2)).toBeNull();
    expect(tracker.totalScore).toBe(0);
  });

  it('banks airtime on landing with combo chaining', () => {
    const tracker = new AirScoreTracker();
    let time = 0;
    tracker.update({ speedMetersPerSecond: 20 }, true, time);
    time += 0.6;
    const first = tracker.update({ speedMetersPerSecond: 20 }, false, time);
    expect(first?.airTimeSeconds).toBeCloseTo(0.6, 5);
    expect(first?.combo).toBe(1);
    expect(first?.points).toBe(Math.round(0.6 * 220));

    tracker.update({ speedMetersPerSecond: 20 }, true, time + 0.1);
    time += 0.8;
    const second = tracker.update({ speedMetersPerSecond: 20 }, false, time);
    expect(second?.combo).toBe(2);
    expect(second?.points).toBe(Math.round(second!.airTimeSeconds * AIR_POINTS_PER_SECOND * 2));
    expect(second?.totalScore).toBe(tracker.totalScore);
  });

  it('ignores slow launches and resets with the run', () => {
    const tracker = new AirScoreTracker();
    tracker.update({ speedMetersPerSecond: 3 }, true, 0);
    tracker.update({ speedMetersPerSecond: 3 }, false, 1.4);
    expect(tracker.totalScore).toBe(0);
    tracker.update({ speedMetersPerSecond: 18 }, true, 2);
    tracker.update({ speedMetersPerSecond: 18 }, false, 2.7);
    expect(tracker.totalScore).toBeGreaterThan(0);
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
  });

  it('banks a hop that speeds up mid-air instead of only counting takeoff speed', () => {
    const tracker = new AirScoreTracker();
    tracker.update({ speedMetersPerSecond: 3 }, true, 0);
    tracker.update({ speedMetersPerSecond: 3 }, true, 0.5);
    tracker.update({ speedMetersPerSecond: 16 }, true, 1);
    tracker.update({ speedMetersPerSecond: 16 }, true, 1.6);
    const landing = tracker.update({ speedMetersPerSecond: 16 }, false, 1.8);
    expect(landing?.airTimeSeconds).toBeCloseTo(0.8, 5);
    expect(landing?.points).toBe(Math.round(0.8 * 220));
  });
});

describe('arcade pedestrian scoring', () => {
  it('scores a moving hit once, with a speed-based score and combo multiplier', () => {
    const tracker = new PedestrianScoreTracker();
    const pedestrian = actor('person-a', 0, 0);
    const first = tracker.update(player(0, 0, 10), [pedestrian], ORIGIN, 1);
    const second = tracker.update(player(0, 0, 10), [pedestrian], ORIGIN, 1.2);

    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      actorId: 'person-a',
      points: pedestrianImpactPoints(10, 1),
      totalScore: pedestrianImpactPoints(10, 1),
      combo: 1,
    });
    expect(second).toEqual([]);
    expect(tracker.totalScore).toBe(first[0]!.points);
  });

  it('sweeps the car between frames so fast motion cannot tunnel past a pedestrian', () => {
    const tracker = new PedestrianScoreTracker();
    const pedestrian = actor('person-b', 0, 0);
    tracker.update(player(-10, 0, 30, Math.PI / 2), [pedestrian], ORIGIN, 0.1);
    const hit = tracker.update(player(10, 0, 30, Math.PI / 2), [pedestrian], ORIGIN, 0.2);

    expect(hit).toHaveLength(1);
    expect(hit[0]?.speedMetersPerSecond).toBe(30);
  });

  it('requires a pedestrian and at least the arcade impact speed', () => {
    const tracker = new PedestrianScoreTracker();
    expect(
      tracker.update(
        player(0, 0, MIN_PEDESTRIAN_IMPACT_SPEED_MPS - 0.1),
        [actor('slow', 0, 0)],
        ORIGIN,
        1,
      ),
    ).toEqual([]);
    expect(tracker.update(player(0, 0, 20), [actor('car', 0, 0, 'vehicle')], ORIGIN, 1)).toEqual(
      [],
    );
  });

  it('keeps car-width checks tight and accounts for a motorbike footprint', () => {
    expect(
      sweptVehicleContainsPoint({ x: 0, y: 0 }, { x: 0, y: 0 }, 0, { x: 1.3, y: 0 }, 4.2, 1.84),
    ).toBe(false);
    expect(
      sweptVehicleContainsPoint({ x: 0, y: 0 }, { x: 0, y: 0 }, 0, { x: 0.5, y: 0 }, 2.2, 0.9),
    ).toBe(true);
    expect(
      sweptVehicleContainsPoint({ x: 0, y: 0 }, { x: 0, y: 0 }, 0, { x: 0.9, y: 0 }, 2.2, 0.9),
    ).toBe(false);
  });

  it('stacks a short combo, resets after a lull, and allows a new hit after an actor leaves', () => {
    const tracker = new PedestrianScoreTracker();
    const first = tracker.update(player(0, 0, 12), [actor('first', 0, 0)], ORIGIN, 1)[0]!;
    tracker.update(player(0, 0, 12), [], ORIGIN, 2);
    const second = tracker.update(player(0, 0, 12), [actor('second', 0, 0)], ORIGIN, 3)[0]!;
    tracker.update(player(0, 0, 12), [], ORIGIN, 10);
    const third = tracker.update(player(0, 0, 12), [actor('first', 0, 0)], ORIGIN, 11)[0]!;

    expect(first.combo).toBe(1);
    expect(second.combo).toBe(2);
    expect(third.combo).toBe(1);
    expect(tracker.totalScore).toBe(first.points + second.points + third.points);
  });

  it('resets score, combo, and swept position between runs', () => {
    const tracker = new PedestrianScoreTracker();
    tracker.update(player(0, 0, 12), [actor('person', 0, 0)], ORIGIN, 1);
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
    expect(tracker.update(player(0, 0, 12), [actor('person', 0, 0)], ORIGIN, 1)).toHaveLength(1);
  });
});

describe('arcade drift scoring', () => {
  it('banks a satisfying reward for a sustained drift', () => {
    const tracker = new DriftScoreTracker();
    for (let frame = 0; frame <= 100; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.6 }, 20, frame / 60);
    }
    const reward = tracker.update(null, 20, 101 / 60);

    expect(tracker.totalScore).toBeGreaterThan(0);
    expect(reward?.combo).toBe(1);
    expect(reward?.points).toBe(tracker.totalScore);
  });

  it('builds a combo by chaining drifts', () => {
    const tracker = new DriftScoreTracker();
    for (let frame = 0; frame <= 70; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.55 }, 20, frame / 60);
    }
    const first = tracker.update(null, 20, 71 / 60);
    for (let frame = 100; frame <= 170; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.55 }, 20, frame / 60);
    }
    const second = tracker.update(null, 20, 171 / 60);

    expect(first?.combo).toBe(1);
    expect(second?.combo).toBe(2);
  });

  it('does not score slow driving and banks earned points when a drift ends', () => {
    const tracker = new DriftScoreTracker();
    for (let frame = 0; frame <= 30; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.8 }, 8, frame / 60);
    }
    expect(tracker.totalScore).toBe(0);

    for (let frame = 31; frame <= 106; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.55 }, 20, frame / 60);
    }
    const reward = tracker.update(null, 20, 107 / 60);
    expect(reward?.points).toBeGreaterThan(0);
    expect(tracker.totalScore).toBe(reward?.totalScore);
  });

  it('clears an unfinished drift when the run resets', () => {
    const tracker = new DriftScoreTracker();
    for (let frame = 0; frame <= 20; frame += 1) {
      tracker.update({ sliding: true, slipAmount: 0.8 }, 20, frame / 60);
    }
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
    expect(tracker.update(null, 20, 1)).toBeNull();
  });
});

describe('arcade near-miss scoring', () => {
  it('rewards a fast, clean close pass with a skill bonus', () => {
    const tracker = new NearMissScoreTracker();
    const pedestrian = actor('near-person', 1.75, 0);
    tracker.update(player(0, -10, 20), [pedestrian], ORIGIN, 0);
    const reward = tracker.update(player(0, 10, 20), [pedestrian], ORIGIN, 0.1);

    expect(reward).toMatchObject({ actorId: 'near-person', actorKind: 'pedestrian', combo: 1 });
    expect(reward?.clearanceMeters).toBeCloseTo(0.83, 1);
    expect(reward?.points).toBeGreaterThan(200);
    expect(tracker.totalScore).toBe(reward?.points);
  });

  it('does not reward slow passes, collisions, or distant traffic', () => {
    const slowTracker = new NearMissScoreTracker();
    const pedestrian = actor('slow-pass', 1.75, 0);
    slowTracker.update(player(0, -10, 8), [pedestrian], ORIGIN, 0);
    expect(slowTracker.update(player(0, 10, 8), [pedestrian], ORIGIN, 0.1)).toBeNull();

    const collisionTracker = new NearMissScoreTracker();
    const collision = actor('collision', 0.6, 0);
    collisionTracker.update(player(0, -10, 20), [collision], ORIGIN, 0);
    expect(collisionTracker.update(player(0, 10, 20), [collision], ORIGIN, 0.1)).toBeNull();

    const distantTracker = new NearMissScoreTracker();
    const distant = actor('distant', 5, 0, 'vehicle');
    distantTracker.update(player(0, -10, 20), [distant], ORIGIN, 0);
    expect(distantTracker.update(player(0, 10, 20), [distant], ORIGIN, 0.1)).toBeNull();
  });

  it('chains separate close passes, then clears the streak on a new run', () => {
    const tracker = new NearMissScoreTracker();
    const firstActor = actor('first-pass', 1.75, 0);
    const secondActor = actor('second-pass', 1.75, 20, 'vehicle');
    tracker.update(player(0, -10, 20), [firstActor, secondActor], ORIGIN, 0);
    const first = tracker.update(player(0, 10, 20), [firstActor, secondActor], ORIGIN, 0.1);
    tracker.update(player(0, 10, 20), [firstActor, secondActor], ORIGIN, 1);
    const second = tracker.update(player(0, 30, 20), [firstActor, secondActor], ORIGIN, 2);

    expect(first?.combo).toBe(1);
    expect(second?.combo).toBe(2);
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
  });

  it('measures clearance from the swept vehicle body, not its center', () => {
    const gap = sweptVehicleClearanceMeters(
      { x: 0, y: -10 },
      { x: 0, y: 10 },
      0,
      { x: 1.75, y: 0 },
      4.2,
      1.84,
    );
    expect(gap).toBeCloseTo(0.83, 1);
  });
});

describe('arcade smash scoring', () => {
  it('rewards ramming ambient vehicles at speed but ignores pedestrians', () => {
    const tracker = new SmashScoreTracker();
    const first = tracker.update(player(0, 0, 12), [actor('car-a', 0, 1.9, 'vehicle')], ORIGIN, 1);
    expect(first).not.toBeNull();
    expect(first?.points).toBeGreaterThan(0);
    expect(
      tracker.update(player(0, 1, 12), [actor('car-b', 0, 2, 'pedestrian')], ORIGIN, 2),
    ).toBeNull();
  });

  it('respects the per-actor cooldown and event cooldown', () => {
    const tracker = new SmashScoreTracker();
    const car = actor('car-a', 0, 1.9, 'vehicle');
    const first = tracker.update(player(0, 0, 12), [car], ORIGIN, 1);
    expect(first).not.toBeNull();
    expect(tracker.update(player(0, 0.1, 12), [car], ORIGIN, 1.1)).toBeNull();
    const later = tracker.update(player(0, 0.2, 12), [car], ORIGIN, 5);
    expect(later).not.toBeNull();
  });

  it('builds a combo across chained smashes and caps it', () => {
    const tracker = new SmashScoreTracker();
    let now = 0;
    const hits = [0, 1, 2, 3, 4, 5, 6].map((index) => {
      const car = actor(`car-${index}`, index * 3, index * 3 + 0.1, 'vehicle');
      const event = tracker.update(player(index * 3, index * 3, 12), [car], ORIGIN, (now += 0.6));
      return event?.combo ?? 0;
    });
    expect(hits).toEqual([1, 2, 3, 4, 5, 5, 5]);
  });
});

describe('arcade speed rush scoring', () => {
  it('awards a tick per sustained second above the rush threshold', () => {
    const tracker = new SpeedScoreTracker();
    expect(tracker.update(10, 0)).toBeNull();
    let last: SpeedScoreEvent | null = null;
    for (let frame = 1; frame <= 60; frame += 1) {
      last = tracker.update(34, frame / 30);
    }
    expect(last).not.toBeNull();
    expect(tracker.totalScore).toBeGreaterThan(0);
    expect(last?.combo).toBeGreaterThan(1);
  });

  it('resets the combo after slowing down for a while', () => {
    const tracker = new SpeedScoreTracker();
    for (let frame = 0; frame <= 30; frame += 1) tracker.update(34, frame / 30);
    expect(tracker.update(10, 0.6)).toBeNull();
    const again = tracker.update(34, 8);
    expect(again?.combo).toBe(1);
  });
});

describe('arcade reward streak multiplier', () => {
  it('escalates chained rewards of any kind and banks the bonus', () => {
    const streak = new RewardStreak();
    expect(streak.noteReward(0, 100)).toBe(1);
    expect(streak.noteReward(1, 100)).toBe(1.25);
    expect(streak.noteReward(2, 100)).toBe(1.5);
    expect(streak.bonusScore).toBe(75);
    let multiplier = 1;
    for (let index = 3; index <= 12; index += 1) {
      multiplier = streak.noteReward(index, 100);
    }
    expect(multiplier).toBe(3);
  });

  it('drops back to the base multiplier after a lull and resets with the run', () => {
    const streak = new RewardStreak();
    for (let index = 0; index < 5; index += 1) streak.noteReward(index, 100);
    expect(streak.bonusScore).toBe(250);
    expect(streak.noteReward(20, 100)).toBe(1);
    expect(streak.bonusScore).toBe(250);
    streak.reset();
    expect(streak.bonusScore).toBe(0);
    expect(streak.noteReward(21, 100)).toBe(1);
  });
});

describe('arcade escape scoring', () => {
  it('rewards escaping a wanted level held long enough', () => {
    const tracker = new EscapeScoreTracker();
    expect(tracker.update(2, 1)).toBeNull();
    expect(tracker.update(2, 7)).toBeNull();
    const escape = tracker.update(0, 8);
    expect(escape?.points).toBe(2 * ESCAPE_POINTS_PER_STAR);
    expect(tracker.update(0, 9)).toBeNull();
  });

  it('ignores short flare-ups that never stick', () => {
    const tracker = new EscapeScoreTracker();
    expect(tracker.update(1, 1)).toBeNull();
    expect(tracker.update(0, 2)).toBeNull();
    expect(tracker.totalScore).toBe(0);
  });
});
describe('arcade milestones', () => {
  it('reports each 10k band crossing exactly once', () => {
    expect(arcadeMilestone(0, 0)).toBeNull();
    expect(arcadeMilestone(9_999, 0)).toBeNull();
    expect(arcadeMilestone(10_000, 0)).toBe(10_000);
    expect(arcadeMilestone(10_000, 10_000)).toBeNull();
    expect(arcadeMilestone(24_500, 9_000)).toBe(20_000);
    expect(arcadeMilestone(31_200, 24_500)).toBe(30_000);
    expect(arcadeMilestone(500, 12_000)).toBeNull();
  });
});

it('crosses milestone boundaries exactly once per threshold', () => {
  expect(arcadeMilestone(10_000, 9_999)).toBe(10_000);
  expect(arcadeMilestone(10_001, 9_999)).toBe(10_000);
});

describe('arcade rampage scoring', () => {
  function chain(tracker: RampageTracker, at: number): RampageScoreEvent | null {
    return tracker.noteSmash(at);
  }

  it('activates after the required smash chain and pays an activation bonus', () => {
    const tracker = new RampageTracker();
    let activation: RampageScoreEvent | null = null;
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      activation = chain(tracker, index * 0.8);
    }
    expect(activation?.phase).toBe('activate');
    expect(activation?.points).toBe(RAMPAGE_ACTIVATION_BONUS);
    expect(tracker.active).toBe(true);
  });

  it('pays tick points once per second while active and expires to idle', () => {
    const tracker = new RampageTracker();
    const start = 10;
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      tracker.noteSmash(start - (RAMPAGE_SMASHES_REQUIRED - index) * 0.5);
    }
    const activation = tracker.update(start);
    expect(activation).toBeNull();
    const firstTick = tracker.update(start + 1.05);
    expect(firstTick?.phase).toBe('tick');
    expect(firstTick?.points).toBe(RAMPAGE_TICK_POINTS);
    expect(tracker.update(start + 1.2)).toBeNull();
    const secondTick = tracker.update(start + 2.1);
    expect(secondTick?.points).toBe(RAMPAGE_TICK_POINTS);
    expect(tracker.update(start + RAMPAGE_DURATION_SECONDS + 0.1)).toBeNull();
    expect(tracker.active).toBe(false);
  });

  it('ignores chained smashes while a rampage is already running', () => {
    const tracker = new RampageTracker();
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      tracker.noteSmash(index * 0.5);
    }
    expect(tracker.active).toBe(true);
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      expect(tracker.noteSmash(1 + index * 0.5)).toBeNull();
    }
    expect(tracker.remainingSeconds).toBeLessThanOrEqual(RAMPAGE_DURATION_SECONDS);
  });

  it('requires a fresh chain after a long lull between smashes', () => {
    const tracker = new RampageTracker();
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED - 1; index += 1) {
      tracker.noteSmash(index * 0.5);
    }
    tracker.noteSmash(30);
    expect(tracker.active).toBe(false);
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      tracker.noteSmash(30.5 + index * 0.5);
    }
    expect(tracker.active).toBe(true);
  });

  it('resets score and state', () => {
    const tracker = new RampageTracker();
    for (let index = 0; index < RAMPAGE_SMASHES_REQUIRED; index += 1) {
      tracker.noteSmash(index * 0.5);
    }
    tracker.reset();
    expect(tracker.totalScore).toBe(0);
    expect(tracker.active).toBe(false);
    expect(tracker.update(0.5)).toBeNull();
  });
});
