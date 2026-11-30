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
  readonly points: number;
  readonly totalScore: number;
  readonly combo: number;
}

export class DriftScoreTracker {
  private score = 0;
  private active = false;
  private currentPoints = 0;
  private currentCombo = 0;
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
    return points >= 50 ? { points, totalScore: this.score, combo: this.currentCombo } : null;
  }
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
