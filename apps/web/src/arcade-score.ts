import type { AmbientActorState, CarState, LonLat } from '@openstreet-racer/shared';
import { lonLatToLocalMeters } from '@openstreet-racer/world';
import { getVehicleDefinition } from '@openstreet-racer/vehicle/catalog';
import type { TractionState } from '@openstreet-racer/vehicle/rapier';

export const MIN_PEDESTRIAN_IMPACT_SPEED_MPS = 4.5;
export const PEDESTRIAN_COMBO_WINDOW_SECONDS = 4.5;
export const MAX_PEDESTRIAN_COMBO = 5;

export interface PedestrianImpactScore {
  readonly actorId: string;
  readonly speedMetersPerSecond: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
  readonly position: Readonly<{ x: number; y: number }>;
}

type PlayerPose = Pick<
  CarState,
  'position' | 'headingRadians' | 'speedMetersPerSecond' | 'vehicleId'
>;

export class PedestrianScoreTracker {
  private previousPosition: Readonly<{ x: number; y: number }> | null = null;
  private readonly hitActors = new Set<string>();
  private lastImpactAtSeconds = Number.NEGATIVE_INFINITY;
  private combo = 0;
  private score = 0;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.previousPosition = null;
    this.hitActors.clear();
    this.lastImpactAtSeconds = Number.NEGATIVE_INFINITY;
    this.combo = 0;
    this.score = 0;
  }

  resetPosition(): void {
    this.previousPosition = null;
  }

  update(
    player: PlayerPose,
    actors: readonly AmbientActorState[],
    origin: Readonly<LonLat>,
    elapsedSeconds: number,
    clearMissingActors = true,
  ): PedestrianImpactScore[] {
    const currentPosition = { x: player.position.x, y: player.position.y };
    const previousPosition = this.previousPosition ?? currentPosition;
    const speed = Math.abs(player.speedMetersPerSecond);
    const definition = getVehicleDefinition(player.vehicleId);
    const activePedestrians = new Set(
      actors.filter((actor) => actor.kind === 'pedestrian').map((actor) => actor.id),
    );

    if (clearMissingActors) {
      for (const actorId of this.hitActors) {
        if (!activePedestrians.has(actorId)) this.hitActors.delete(actorId);
      }
    }

    const events: PedestrianImpactScore[] = [];
    if (speed >= MIN_PEDESTRIAN_IMPACT_SPEED_MPS) {
      for (const actor of actors) {
        if (actor.kind !== 'pedestrian' || this.hitActors.has(actor.id)) continue;
        const actorPosition = lonLatToLocalMeters(actor.position, origin);
        if (
          !sweptVehicleContainsPoint(
            previousPosition,
            currentPosition,
            player.headingRadians,
            actorPosition,
            definition.dimensions.length,
            definition.dimensions.width,
          )
        ) {
          continue;
        }

        const combo =
          elapsedSeconds - this.lastImpactAtSeconds <= PEDESTRIAN_COMBO_WINDOW_SECONDS
            ? Math.min(MAX_PEDESTRIAN_COMBO, this.combo + 1)
            : 1;
        const points = pedestrianImpactPoints(speed, combo);
        this.combo = combo;
        this.lastImpactAtSeconds = elapsedSeconds;
        this.score += points;
        this.hitActors.add(actor.id);
        events.push({
          actorId: actor.id,
          speedMetersPerSecond: speed,
          points,
          totalScore: this.score,
          combo,
          position: actorPosition,
        });
      }
    }

    this.previousPosition = currentPosition;
    return events;
  }
}

export function pedestrianImpactPoints(speedMetersPerSecond: number, combo: number): number {
  const speed = Number.isFinite(speedMetersPerSecond) ? Math.max(0, speedMetersPerSecond) : 0;
  const multiplier = Math.max(1, Math.min(MAX_PEDESTRIAN_COMBO, Math.floor(combo)));
  return Math.round((150 + speed * 25) * multiplier);
}

export const MIN_DRIFT_SPEED_MPS = 9;
export const MIN_DRIFT_SLIP_AMOUNT = 0.24;
export const DRIFT_COMBO_WINDOW_SECONDS = 4;
export const MAX_DRIFT_COMBO = 5;

export interface DriftScoreEvent {
  readonly durationSeconds: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

export class DriftScoreTracker {
  private score = 0;
  private active = false;
  private currentPoints = 0;
  private currentCombo = 0;
  private currentDurationSeconds = 0;
  private lastUpdateSeconds = Number.NEGATIVE_INFINITY;
  private lastCompletedAtSeconds = Number.NEGATIVE_INFINITY;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.resetStreak();
  }

  resetStreak(): void {
    this.active = false;
    this.currentPoints = 0;
    this.currentCombo = 0;
    this.currentDurationSeconds = 0;
    this.lastUpdateSeconds = Number.NEGATIVE_INFINITY;
    this.lastCompletedAtSeconds = Number.NEGATIVE_INFINITY;
  }

  update(
    traction: Pick<TractionState, 'sliding' | 'slipAmount'> | null,
    speedMetersPerSecond: number,
    elapsedSeconds: number,
  ): DriftScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const speed = Number.isFinite(speedMetersPerSecond) ? Math.abs(speedMetersPerSecond) : 0;
    const slip =
      traction && Number.isFinite(traction.slipAmount) ? clamp(traction.slipAmount, 0, 1) : 0;
    const isScoringDrift =
      traction?.sliding === true && speed >= MIN_DRIFT_SPEED_MPS && slip >= MIN_DRIFT_SLIP_AMOUNT;

    if (isScoringDrift) {
      if (!this.active) {
        this.active = true;
        this.currentPoints = 0;
        this.currentDurationSeconds = 0;
        this.currentCombo =
          now - this.lastCompletedAtSeconds <= DRIFT_COMBO_WINDOW_SECONDS
            ? Math.min(MAX_DRIFT_COMBO, this.currentCombo + 1)
            : 1;
        this.lastUpdateSeconds = now;
      }
      const deltaSeconds = Number.isFinite(this.lastUpdateSeconds)
        ? clamp(now - this.lastUpdateSeconds, 0, 0.1)
        : 0;
      this.currentPoints += (speed * 1.5 + slip * 35) * deltaSeconds;
      this.currentDurationSeconds += deltaSeconds;
      this.lastUpdateSeconds = now;
      return null;
    }

    if (!this.active) {
      this.lastUpdateSeconds = now;
      return null;
    }

    this.active = false;
    this.lastUpdateSeconds = now;
    this.lastCompletedAtSeconds = now;
    const points = Math.round(this.currentPoints * this.currentCombo);
    this.score += points;
    this.currentPoints = 0;
    const durationSeconds = this.currentDurationSeconds;
    this.currentDurationSeconds = 0;
    return points >= 50
      ? { points, totalScore: this.score, combo: this.currentCombo, durationSeconds }
      : null;
  }
}

export const MIN_NEAR_MISS_SPEED_MPS = 11;
export const MIN_NEAR_MISS_CLEARANCE_METERS = 0.18;
export const MAX_NEAR_MISS_CLEARANCE_METERS = 1.6;
export const NEAR_MISS_COMBO_WINDOW_SECONDS = 4;
export const NEAR_MISS_ACTOR_COOLDOWN_SECONDS = 2.5;
export const NEAR_MISS_EVENT_COOLDOWN_SECONDS = 0.7;
export const MAX_NEAR_MISS_COMBO = 5;

export interface NearMissScoreEvent {
  readonly actorId: string;
  readonly actorKind: AmbientActorState['kind'];
  readonly clearanceMeters: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

export class NearMissScoreTracker {
  private score = 0;
  private previousPosition: Readonly<{ x: number; y: number }> | null = null;
  private readonly previousClearances = new Map<string, number>();
  private readonly actorAwardTimes = new Map<string, number>();
  private lastAwardAtSeconds = Number.NEGATIVE_INFINITY;
  private combo = 0;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.resetPosition();
    this.actorAwardTimes.clear();
    this.lastAwardAtSeconds = Number.NEGATIVE_INFINITY;
    this.combo = 0;
  }

  resetPosition(): void {
    this.previousPosition = null;
    this.previousClearances.clear();
  }

  update(
    player: PlayerPose,
    actors: readonly AmbientActorState[],
    origin: Readonly<LonLat>,
    elapsedSeconds: number,
  ): NearMissScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const currentPosition = { x: player.position.x, y: player.position.y };
    const previousPosition = this.previousPosition ?? currentPosition;
    const speed = Math.abs(player.speedMetersPerSecond);
    const vehicle = getVehicleDefinition(player.vehicleId);
    const activeActors = new Set(actors.map((actor) => actor.id));

    for (const actorId of this.previousClearances.keys()) {
      if (!activeActors.has(actorId)) this.previousClearances.delete(actorId);
    }
    for (const actorId of this.actorAwardTimes.keys()) {
      if (!activeActors.has(actorId)) this.actorAwardTimes.delete(actorId);
    }

    let candidate: NearMissScoreEvent | null = null;
    for (const actor of actors) {
      const position = lonLatToLocalMeters(actor.position, origin);
      const previousClearance = this.previousClearances.get(actor.id);
      const currentClearance = sweptVehicleClearanceMeters(
        currentPosition,
        currentPosition,
        player.headingRadians,
        position,
        vehicle.dimensions.length,
        vehicle.dimensions.width,
      );
      const sweptClearance = sweptVehicleClearanceMeters(
        previousPosition,
        currentPosition,
        player.headingRadians,
        position,
        vehicle.dimensions.length,
        vehicle.dimensions.width,
      );
      this.previousClearances.set(actor.id, currentClearance);

      if (
        speed < MIN_NEAR_MISS_SPEED_MPS ||
        previousClearance === undefined ||
        previousClearance <= MAX_NEAR_MISS_CLEARANCE_METERS ||
        sweptClearance < MIN_NEAR_MISS_CLEARANCE_METERS ||
        sweptClearance > MAX_NEAR_MISS_CLEARANCE_METERS ||
        now - (this.actorAwardTimes.get(actor.id) ?? Number.NEGATIVE_INFINITY) <
          NEAR_MISS_ACTOR_COOLDOWN_SECONDS ||
        now - this.lastAwardAtSeconds < NEAR_MISS_EVENT_COOLDOWN_SECONDS
      ) {
        continue;
      }

      const points = Math.round(
        120 + speed * 5 + (MAX_NEAR_MISS_CLEARANCE_METERS - sweptClearance) * 45,
      );
      if (!candidate || sweptClearance < candidate.clearanceMeters) {
        candidate = {
          actorId: actor.id,
          actorKind: actor.kind,
          clearanceMeters: sweptClearance,
          points,
          totalScore: 0,
          combo: 0,
        };
      }
    }

    this.previousPosition = currentPosition;
    if (!candidate) return null;

    this.combo =
      now - this.lastAwardAtSeconds <= NEAR_MISS_COMBO_WINDOW_SECONDS
        ? Math.min(MAX_NEAR_MISS_COMBO, this.combo + 1)
        : 1;
    this.lastAwardAtSeconds = now;
    this.actorAwardTimes.set(candidate.actorId, now);
    const points = candidate.points * this.combo;
    this.score += points;
    return { ...candidate, points, totalScore: this.score, combo: this.combo };
  }
}

export const MIN_AIR_TIME_SECONDS = 0.45;
export const AIR_POINTS_PER_SECOND = 220;
export const MIN_AIR_LAUNCH_SPEED_MPS = 8;
export const AIR_COMBO_WINDOW_SECONDS = 6;
export const MAX_AIR_COMBO = 5;

export interface AirScoreEvent {
  readonly airTimeSeconds: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

/** Awards points for real air time off ramps and curbs, with landing combos. */
export class AirScoreTracker {
  private score = 0;
  private airborne = false;
  private airStartSeconds: number | null = null;
  private launchSpeed = 0;
  private lastLandingAtSeconds = Number.NEGATIVE_INFINITY;
  private combo = 0;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.airborne = false;
    this.airStartSeconds = null;
    this.launchSpeed = 0;
    this.lastLandingAtSeconds = Number.NEGATIVE_INFINITY;
    this.combo = 0;
  }

  update(
    player: Pick<CarState, 'speedMetersPerSecond'>,
    airborne: boolean,
    elapsedSeconds: number,
  ): AirScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const speed = Math.abs(player.speedMetersPerSecond);
    if (airborne) {
      if (!this.airborne) {
        this.airborne = true;
        this.launchSpeed = 0;
      }
      this.launchSpeed = Math.max(this.launchSpeed, speed);
      if (this.launchSpeed >= MIN_AIR_LAUNCH_SPEED_MPS && this.airStartSeconds === null) {
        this.airStartSeconds = now;
      }
      return null;
    }
    if (!this.airborne) return null;
    this.airborne = false;
    const airStartSeconds = this.airStartSeconds;
    this.airStartSeconds = null;
    if (airStartSeconds === null) return null;
    const airTimeSeconds = now - airStartSeconds;
    if (airTimeSeconds < MIN_AIR_TIME_SECONDS) return null;
    this.combo =
      now - this.lastLandingAtSeconds <= AIR_COMBO_WINDOW_SECONDS
        ? Math.min(MAX_AIR_COMBO, this.combo + 1)
        : 1;
    this.lastLandingAtSeconds = now;
    const points = Math.round(airTimeSeconds * AIR_POINTS_PER_SECOND * this.combo);
    this.score += points;
    return { airTimeSeconds, points, totalScore: this.score, combo: this.combo };
  }
}

export const MIN_SMASH_SPEED_MPS = 6;
export const SMASH_CONTACT_CLEARANCE_METERS = 0.14;
export const SMASH_COMBO_WINDOW_SECONDS = 4;
export const SMASH_ACTOR_COOLDOWN_SECONDS = 3;
export const SMASH_EVENT_COOLDOWN_SECONDS = 0.5;
export const MAX_SMASH_COMBO = 5;

export interface SmashScoreEvent {
  readonly actorId: string;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

/** Awards points for ramming ambient traffic vehicles at speed. */
export class SmashScoreTracker {
  private score = 0;
  private previousPosition: Readonly<{ x: number; y: number }> | null = null;
  private readonly actorAwardTimes = new Map<string, number>();
  private lastAwardAtSeconds = Number.NEGATIVE_INFINITY;
  private combo = 0;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.resetPosition();
    this.lastAwardAtSeconds = Number.NEGATIVE_INFINITY;
    this.combo = 0;
  }

  resetPosition(): void {
    this.previousPosition = null;
    this.actorAwardTimes.clear();
  }

  update(
    player: PlayerPose,
    actors: readonly AmbientActorState[],
    origin: Readonly<LonLat>,
    elapsedSeconds: number,
  ): SmashScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const currentPosition = { x: player.position.x, y: player.position.y };
    const previousPosition = this.previousPosition ?? currentPosition;
    const speed = Math.abs(player.speedMetersPerSecond);
    const vehicle = getVehicleDefinition(player.vehicleId);
    const activeActors = new Set(actors.map((actor) => actor.id));
    for (const actorId of this.actorAwardTimes.keys()) {
      if (!activeActors.has(actorId)) this.actorAwardTimes.delete(actorId);
    }

    let candidate: SmashScoreEvent | null = null;
    for (const actor of actors) {
      if (actor.kind !== 'vehicle') continue;
      const position = lonLatToLocalMeters(actor.position, origin);
      const sweptClearance = sweptVehicleClearanceMeters(
        previousPosition,
        currentPosition,
        player.headingRadians,
        position,
        vehicle.dimensions.length,
        vehicle.dimensions.width,
      );
      if (
        speed < MIN_SMASH_SPEED_MPS ||
        sweptClearance > SMASH_CONTACT_CLEARANCE_METERS ||
        now - (this.actorAwardTimes.get(actor.id) ?? Number.NEGATIVE_INFINITY) <
          SMASH_ACTOR_COOLDOWN_SECONDS ||
        now - this.lastAwardAtSeconds < SMASH_EVENT_COOLDOWN_SECONDS
      ) {
        continue;
      }
      const points = Math.round(90 + speed * 8);
      if (!candidate || points > candidate.points) {
        candidate = { actorId: actor.id, points, totalScore: 0, combo: 0 };
      }
    }

    this.previousPosition = currentPosition;
    if (!candidate) return null;

    this.combo =
      now - this.lastAwardAtSeconds <= SMASH_COMBO_WINDOW_SECONDS
        ? Math.min(MAX_SMASH_COMBO, this.combo + 1)
        : 1;
    this.lastAwardAtSeconds = now;
    this.actorAwardTimes.set(candidate.actorId, now);
    const points = candidate.points * this.combo;
    this.score += points;
    return { ...candidate, points, totalScore: this.score, combo: this.combo };
  }
}

export const MIN_RUSH_SPEED_MPS = 27.8;
export const RUSH_TICK_SECONDS = 1;
export const RUSH_BASE_POINTS = 40;
export const RUSH_COMBO_POINTS = 20;
export const RUSH_COMBO_WINDOW_SECONDS = 5;
export const MAX_RUSH_COMBO = 5;

export interface SpeedScoreEvent {
  readonly speedMetersPerSecond: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

/** Awards a tick of points for every second sustained above the rush threshold. */
export class SpeedScoreTracker {
  private score = 0;
  private combo = 0;
  private rushSeconds = 0;
  private lastUpdateAtSeconds: number | null = null;
  private lastAwardAtSeconds = Number.NEGATIVE_INFINITY;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.combo = 0;
    this.rushSeconds = 0;
    this.lastUpdateAtSeconds = null;
    this.lastAwardAtSeconds = Number.NEGATIVE_INFINITY;
  }

  update(speedMetersPerSecond: number, elapsedSeconds: number): SpeedScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const previous = this.lastUpdateAtSeconds;
    this.lastUpdateAtSeconds = now;
    const deltaSeconds =
      previous === null ? 0 : Math.max(0, Math.min(RUSH_TICK_SECONDS, now - previous));
    let event: SpeedScoreEvent | null = null;

    if (Math.abs(speedMetersPerSecond) >= MIN_RUSH_SPEED_MPS) {
      this.rushSeconds += deltaSeconds;
      while (this.rushSeconds >= RUSH_TICK_SECONDS) {
        this.rushSeconds -= RUSH_TICK_SECONDS;
        this.combo =
          now - this.lastAwardAtSeconds <= RUSH_COMBO_WINDOW_SECONDS
            ? Math.min(MAX_RUSH_COMBO, this.combo + 1)
            : 1;
        this.lastAwardAtSeconds = now;
        const points = RUSH_BASE_POINTS + (this.combo - 1) * RUSH_COMBO_POINTS;
        this.score += points;
        event = {
          speedMetersPerSecond,
          points,
          totalScore: this.score,
          combo: this.combo,
        };
      }
    } else if (now - this.lastAwardAtSeconds > RUSH_COMBO_WINDOW_SECONDS) {
      this.combo = 0;
    }
    return event;
  }
}

export const MIN_ESCAPE_HELD_SECONDS = 5;
export const ESCAPE_POINTS_PER_STAR = 300;

export interface EscapeScoreEvent {
  readonly wantedLevel: number;
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
  readonly streakMultiplier?: number;
}

/** Rewards shaking a sustained wanted level back down to zero. */
export class EscapeScoreTracker {
  private score = 0;
  private previousLevel = 0;
  private levelSeconds = 0;
  private lastUpdateAtSeconds: number | null = null;

  get totalScore(): number {
    return this.score;
  }

  reset(): void {
    this.score = 0;
    this.previousLevel = 0;
    this.levelSeconds = 0;
    this.lastUpdateAtSeconds = null;
  }

  update(wantedLevel: number, elapsedSeconds: number): EscapeScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    const previous = this.lastUpdateAtSeconds;
    this.lastUpdateAtSeconds = now;
    const deltaSeconds = previous === null ? 0 : Math.max(0, Math.min(5, now - previous));
    this.levelSeconds += deltaSeconds;

    const level = Math.max(0, Math.floor(wantedLevel));
    if (level === this.previousLevel) return null;
    const previousLevel = this.previousLevel;
    const heldSeconds = this.levelSeconds;
    this.previousLevel = level;
    this.levelSeconds = 0;

    if (level !== 0 || previousLevel < 1 || heldSeconds < MIN_ESCAPE_HELD_SECONDS) {
      return null;
    }
    const points = ESCAPE_POINTS_PER_STAR * previousLevel;
    this.score += points;
    return { wantedLevel: previousLevel, points, totalScore: this.score, combo: 1 };
  }
}

/** Timed double-point frenzy unlocked by chaining vehicle smashes. */
export const RAMPAGE_SMASHES_REQUIRED = 5;
export const RAMPAGE_DURATION_SECONDS = 15;
export const RAMPAGE_ACTIVATION_BONUS = 1_000;
export const RAMPAGE_TICK_SECONDS = 1;
export const RAMPAGE_TICK_POINTS = 50;

export interface RampageScoreEvent {
  readonly phase: 'activate' | 'tick';
  readonly points: number;
  readonly totalScore: number;
  readonly remainingSeconds: number;
}

export class RampageTracker {
  private score = 0;
  private chainedSmashes = 0;
  private lastSmashAtSeconds = Number.NEGATIVE_INFINITY;
  private endsAtSeconds = Number.NEGATIVE_INFINITY;
  private nextTickAtSeconds = Number.NEGATIVE_INFINITY;
  private remainingSecondsValue = 0;

  get totalScore(): number {
    return this.score;
  }

  get active(): boolean {
    return this.remainingSecondsValue > 0;
  }

  get remainingSeconds(): number {
    return Math.max(0, Math.round(this.remainingSecondsValue * 10) / 10);
  }

  reset(): void {
    this.score = 0;
    this.chainedSmashes = 0;
    this.lastSmashAtSeconds = Number.NEGATIVE_INFINITY;
    this.endsAtSeconds = Number.NEGATIVE_INFINITY;
    this.nextTickAtSeconds = Number.NEGATIVE_INFINITY;
    this.remainingSecondsValue = 0;
  }

  noteSmash(elapsedSeconds: number): RampageScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    this.chainedSmashes =
      now - this.lastSmashAtSeconds <= STREAK_WINDOW_SECONDS ? this.chainedSmashes + 1 : 1;
    this.lastSmashAtSeconds = now;
    if (this.active || this.chainedSmashes < RAMPAGE_SMASHES_REQUIRED) return null;
    this.chainedSmashes = 0;
    this.endsAtSeconds = now + RAMPAGE_DURATION_SECONDS;
    this.nextTickAtSeconds = now + RAMPAGE_TICK_SECONDS;
    this.remainingSecondsValue = RAMPAGE_DURATION_SECONDS;
    this.score += RAMPAGE_ACTIVATION_BONUS;
    return {
      phase: 'activate',
      points: RAMPAGE_ACTIVATION_BONUS,
      totalScore: this.score,
      remainingSeconds: this.remainingSeconds,
    };
  }

  update(elapsedSeconds: number): RampageScoreEvent | null {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    if (this.endsAtSeconds === Number.NEGATIVE_INFINITY) return null;
    const remaining = this.endsAtSeconds - now;
    if (remaining <= 0) {
      this.endsAtSeconds = Number.NEGATIVE_INFINITY;
      this.nextTickAtSeconds = Number.NEGATIVE_INFINITY;
      this.remainingSecondsValue = 0;
      return null;
    }
    this.remainingSecondsValue = remaining;
    if (now < this.nextTickAtSeconds) return null;
    this.nextTickAtSeconds = now + RAMPAGE_TICK_SECONDS;
    this.score += RAMPAGE_TICK_POINTS;
    return {
      phase: 'tick',
      points: RAMPAGE_TICK_POINTS,
      totalScore: this.score,
      remainingSeconds: this.remainingSeconds,
    };
  }
}

export const STREAK_WINDOW_SECONDS = 5;
export const MILESTONE_STEP_POINTS = 10_000;

/** Returns the highest 10k-point milestone crossed from previousScore up to totalScore, if any. */
export function arcadeMilestone(totalScore: number, previousScore: number): number | null {
  const step = Math.max(1, MILESTONE_STEP_POINTS);
  const previousBand = Math.floor(Math.max(0, previousScore) / step);
  const currentBand = Math.floor(Math.max(0, totalScore) / step);
  return currentBand > previousBand ? currentBand * step : null;
}
export const STREAK_STEP_BONUS = 0.25;
export const MAX_STREAK_MULTIPLIER = 3;

/** Escalating cross-arcade streak: chained rewards of any kind boost later payouts. */
export class RewardStreak {
  private bonusScoreValue = 0;
  private streakCount = 0;
  private lastRewardAtSeconds = Number.NEGATIVE_INFINITY;

  get bonusScore(): number {
    return this.bonusScoreValue;
  }

  reset(): void {
    this.bonusScoreValue = 0;
    this.streakCount = 0;
    this.lastRewardAtSeconds = Number.NEGATIVE_INFINITY;
  }

  noteReward(elapsedSeconds: number, points: number): number {
    const now = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
    this.streakCount =
      now - this.lastRewardAtSeconds <= STREAK_WINDOW_SECONDS ? this.streakCount + 1 : 1;
    this.lastRewardAtSeconds = now;
    const multiplier = Math.min(
      MAX_STREAK_MULTIPLIER,
      1 + STREAK_STEP_BONUS * Math.min(8, this.streakCount - 1),
    );
    if (multiplier > 1) this.bonusScoreValue += Math.round(points * (multiplier - 1));
    return multiplier;
  }
}

export function sweptVehicleClearanceMeters(
  start: Readonly<{ x: number; y: number }>,
  end: Readonly<{ x: number; y: number }>,
  headingRadians: number,
  point: Readonly<{ x: number; y: number }>,
  vehicleLengthMeters: number,
  vehicleWidthMeters: number,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const amount =
    lengthSquared > 1e-8
      ? clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1)
      : 1;
  const relativeX = point.x - (start.x + dx * amount);
  const relativeY = point.y - (start.y + dy * amount);
  const heading = Number.isFinite(headingRadians) ? headingRadians : 0;
  const lateral = relativeX * Math.cos(heading) - relativeY * Math.sin(heading);
  const forward = relativeX * Math.sin(heading) + relativeY * Math.cos(heading);
  const sideClearance = Math.max(0, Math.abs(lateral) - Math.max(0.35, vehicleWidthMeters * 0.5));
  const endClearance = Math.max(0, Math.abs(forward) - Math.max(0.5, vehicleLengthMeters * 0.5));
  return Math.hypot(sideClearance, endClearance);
}

export function sweptVehicleContainsPoint(
  start: Readonly<{ x: number; y: number }>,
  end: Readonly<{ x: number; y: number }>,
  headingRadians: number,
  point: Readonly<{ x: number; y: number }>,
  vehicleLengthMeters: number,
  vehicleWidthMeters: number,
): boolean {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const amount =
    lengthSquared > 1e-8
      ? clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1)
      : 1;
  const centerX = start.x + dx * amount;
  const centerY = start.y + dy * amount;
  const localX = point.x - centerX;
  const localY = point.y - centerY;
  const heading = Number.isFinite(headingRadians) ? headingRadians : 0;
  const forward = localX * Math.sin(heading) + localY * Math.cos(heading);
  const lateral = localX * Math.cos(heading) - localY * Math.sin(heading);
  return (
    Math.abs(forward) <= Math.max(0.5, vehicleLengthMeters * 0.5) + 0.32 &&
    Math.abs(lateral) <= Math.max(0.35, vehicleWidthMeters * 0.5) + 0.32
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
