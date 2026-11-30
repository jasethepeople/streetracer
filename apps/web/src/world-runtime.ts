import type {
  CarState,
  GameState,
  LonLat,
  PlayerInput,
  Point2,
  PoliceUnitState,
  WorldSnapshot,
} from '@openstreet-racer/shared';
import { lonLatToLocalMeters, tileCellAt, WORLD_TILE_ZOOM } from '@openstreet-racer/world';
import type { WorldFeature } from '@openstreet-racer/world';
import type { RapierVehicle, TractionState } from '@openstreet-racer/vehicle/rapier';
import { ChunkStreamer } from './chunk-streamer';
import type { MissionMarker, WorldRenderer } from './world-renderer';
import type { RemotePlayerRenderState } from './remote-player-store';
import {
  AirScoreTracker,
  DriftScoreTracker,
  EscapeScoreTracker,
  RewardStreak,
  NearMissScoreTracker,
  PedestrianScoreTracker,
  SmashScoreTracker,
  SpeedScoreTracker,
  RampageTracker,
  type AirScoreEvent,
  type DriftScoreEvent,
  type EscapeScoreEvent,
  type NearMissScoreEvent,
  type RampageScoreEvent,
  type PedestrianImpactScore,
  type SmashScoreEvent,
  type SpeedScoreEvent,
} from './arcade-score';

export class WorldRuntime {
  private readonly chunks: ChunkStreamer;
  private origin: LonLat;
  private playerMoved = false;
  private spawnAligned = false;
  private worldSnapshot: WorldSnapshot | null = null;
  private readonly pedestrianScore = new PedestrianScoreTracker();
  private pedestrianImpactHandler: ((event: PedestrianImpactScore) => void) | null = null;
  private readonly driftScore = new DriftScoreTracker();
  private driftScoreHandler: ((event: DriftScoreEvent) => void) | null = null;
  private readonly nearMissScore = new NearMissScoreTracker();
  private nearMissScoreHandler: ((event: NearMissScoreEvent) => void) | null = null;
  private readonly airScore = new AirScoreTracker();
  private airScoreHandler: ((event: AirScoreEvent) => void) | null = null;
  private readonly smashScore = new SmashScoreTracker();
  private smashScoreHandler: ((event: SmashScoreEvent) => void) | null = null;
  private readonly rampage = new RampageTracker();
  private rampageScoreHandler: ((event: RampageScoreEvent) => void) | null = null;
  private readonly speedScore = new SpeedScoreTracker();
  private speedScoreHandler: ((event: SpeedScoreEvent) => void) | null = null;
  private readonly escapeScore = new EscapeScoreTracker();
  private escapeScoreHandler: ((event: EscapeScoreEvent) => void) | null = null;
  private readonly rewardStreak = new RewardStreak();

  private constructor(
    private readonly renderer: WorldRenderer,
    private readonly vehicle: RapierVehicle,
    origin: LonLat,
    onStatus: (message: string) => void,
  ) {
    this.origin = { ...origin };
    this.chunks = new ChunkStreamer(renderer, vehicle, onStatus, (cell, features) => {
      this.alignSpawnToCenterRoad(cell.key, features, onStatus);
    });
  }

  static async create(
    worldElement: HTMLElement,
    playerLabelLayer: HTMLElement,
    debugOverlay: HTMLElement,
    origin: LonLat,
    onStatus: (message: string) => void,
  ): Promise<WorldRuntime> {
    let renderer: WorldRenderer | undefined;
    let vehicle: RapierVehicle | undefined;
    try {
      const [{ RapierVehicle }, { WorldRenderer }] = await Promise.all([
        import('@openstreet-racer/vehicle/rapier'),
        import('./world-renderer'),
      ]);
      renderer = new WorldRenderer(worldElement, playerLabelLayer, debugOverlay);
      vehicle = await RapierVehicle.create(origin);
      const runtime = new WorldRuntime(renderer, vehicle, origin, onStatus);
      return runtime;
    } catch (error) {
      vehicle?.dispose();
      renderer?.dispose();
      throw error;
    }
  }

  step(input: PlayerInput, deltaSeconds: number): CarState {
    if (Math.abs(input.steer) > 0.05 || input.throttle > 0.05 || input.brake > 0.05) {
      this.playerMoved = true;
    }
    return this.vehicle.step(input, deltaSeconds);
  }

  snapshot(): CarState {
    return this.vehicle.snapshot();
  }
  selectVehicle(vehicleId: string): CarState {
    return this.vehicle.switchVehicle(vehicleId);
  }

  setDamage(damage: number): CarState {
    this.vehicle.setDamage(damage);
    return this.vehicle.snapshot();
  }

  repair(): CarState {
    return this.vehicle.repair();
  }

  setImpactHandler(handler: ((impactMetersPerSecond: number) => void) | null): void {
    this.vehicle.onImpact = handler;
  }

  setPedestrianImpactHandler(handler: ((event: PedestrianImpactScore) => void) | null): void {
    this.pedestrianImpactHandler = handler;
  }

  setDriftScoreHandler(handler: ((event: DriftScoreEvent) => void) | null): void {
    this.driftScoreHandler = handler;
  }

  setNearMissScoreHandler(handler: ((event: NearMissScoreEvent) => void) | null): void {
    this.nearMissScoreHandler = handler;
  }

  setAirScoreHandler(handler: ((event: AirScoreEvent) => void) | null): void {
    this.airScoreHandler = handler;
  }

  setSmashScoreHandler(handler: ((event: SmashScoreEvent) => void) | null): void {
    this.smashScoreHandler = handler;
  }

  setRampageScoreHandler(handler: ((event: RampageScoreEvent) => void) | null): void {
    this.rampageScoreHandler = handler;
  }

  setSpeedScoreHandler(handler: ((event: SpeedScoreEvent) => void) | null): void {
    this.speedScoreHandler = handler;
  }

  setEscapeScoreHandler(handler: ((event: EscapeScoreEvent) => void) | null): void {
    this.escapeScoreHandler = handler;
  }

  setBrakeInput(brake: number): void {
    this.renderer.setBrakeInput(brake);
  }

  updatePursuit(police: readonly PoliceUnitState[], origin: LonLat, wantedLevel: number): void {
    this.renderer.updatePursuit(police, origin, wantedLevel);
  }

  triggerExplosion(): void {
    this.renderer.triggerExplosion();
  }

  setGraphicsQuality(quality: 'low' | 'medium' | 'high'): void {
    this.renderer.setGraphicsQuality(quality);
  }

  setWorldSnapshot(snapshot: WorldSnapshot): void {
    this.worldSnapshot = snapshot;
  }

  setRoute(points: readonly LonLat[] | null): void {
    this.renderer.setRoute(points);
  }

  setMissionMarkers(markers: readonly MissionMarker[]): void {
    this.renderer.setMissionMarkers(markers);
  }

  updateChunks(location: LonLat): void {
    this.chunks.update(location);
  }

  reset(origin: LonLat): CarState {
    this.origin = { ...origin };
    this.playerMoved = false;
    this.spawnAligned = false;
    this.chunks.reset();
    this.vehicle.reset(origin);
    this.renderer.reset(origin);
    this.worldSnapshot = null;
    this.pedestrianScore.reset();
    this.driftScore.reset();
    this.nearMissScore.reset();
    this.airScore.reset();
    this.smashScore.reset();
    this.speedScore.reset();
    this.escapeScore.reset();
    this.escapeScore.reset();
    this.rampage.reset();
    this.rewardStreak.reset();
    this.renderer.setRoute(null);
    this.renderer.setMissionMarkers([]);
    this.updateChunks(origin);
    return this.vehicle.snapshot();
  }

  shiftOrigin(shift: Point2, nextOrigin: LonLat): void {
    this.origin = { ...nextOrigin };
    this.vehicle.shiftOrigin(shift, nextOrigin);
    this.renderer.shiftOrigin(shift, nextOrigin);
    this.pedestrianScore.resetPosition();
    this.driftScore.resetStreak();
    this.nearMissScore.resetPosition();
    this.smashScore.resetPosition();
  }

  /** Feed the client wanted-star mirror into escape scoring; runs on the render clock. */
  noteWantedLevel(wantedLevel: number, elapsedSeconds: number): void {
    const escapeEvent = this.escapeScore.update(wantedLevel, elapsedSeconds);
    if (escapeEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, escapeEvent.points);
      this.escapeScoreHandler?.({
        ...escapeEvent,
        streakMultiplier: multiplier,
        points: Math.round(escapeEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
  }

  private combinedArcadeScore(): number {
    return (
      this.pedestrianScore.totalScore +
      this.driftScore.totalScore +
      this.nearMissScore.totalScore +
      this.airScore.totalScore +
      this.smashScore.totalScore +
      this.speedScore.totalScore +
      this.escapeScore.totalScore +
      this.escapeScore.totalScore +
      this.rampage.totalScore +
      this.rewardStreak.bonusScore
    );
  }

  render(
    state: Readonly<GameState>,
    elapsedSeconds: number,
    deltaSeconds: number,
    remotePlayers: readonly RemotePlayerRenderState[] = [],
  ): void {
    const stats = this.chunks.getStats();
    this.renderer.setStreamStats(stats, this.vehicle.chunkCount);
    const traction: TractionState | null = this.vehicle.getTractionState();
    this.renderer.setTractionState(traction);
    this.renderer.updateAmbientWorld(this.worldSnapshot, state.origin);
    const player = state.cars[0];
    const actors = this.worldSnapshot?.status === 'ready' ? this.worldSnapshot.actors : [];
    for (const event of this.pedestrianScore.update(player, actors, state.origin, elapsedSeconds)) {
      this.renderer.hitPedestrian(
        event.actorId,
        elapsedSeconds,
        player.headingRadians,
        event.speedMetersPerSecond,
      );
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, event.points);
      this.pedestrianImpactHandler?.({
        ...event,
        streakMultiplier: multiplier,
        points: Math.round(event.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const driftEvent = this.driftScore.update(
      traction,
      player.speedMetersPerSecond,
      elapsedSeconds,
    );
    if (driftEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, driftEvent.points);
      this.driftScoreHandler?.({
        ...driftEvent,
        streakMultiplier: multiplier,
        points: Math.round(driftEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const nearMissEvent = this.nearMissScore.update(player, actors, state.origin, elapsedSeconds);
    if (nearMissEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, nearMissEvent.points);
      this.nearMissScoreHandler?.({
        ...nearMissEvent,
        streakMultiplier: multiplier,
        points: Math.round(nearMissEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const airEvent = this.airScore.update(player, this.vehicle.isAirborne(), elapsedSeconds);
    if (airEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, airEvent.points);
      this.airScoreHandler?.({
        ...airEvent,
        streakMultiplier: multiplier,
        points: Math.round(airEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const smashEvent = this.smashScore.update(player, actors, state.origin, elapsedSeconds);
    if (smashEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, smashEvent.points);
      this.smashScoreHandler?.({
        ...smashEvent,
        streakMultiplier: multiplier,
        points: Math.round(smashEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const speedEvent = this.speedScore.update(player.speedMetersPerSecond, elapsedSeconds);
    if (speedEvent) {
      const multiplier = this.rewardStreak.noteReward(elapsedSeconds, speedEvent.points);
      this.speedScoreHandler?.({
        ...speedEvent,
        streakMultiplier: multiplier,
        points: Math.round(speedEvent.points * multiplier),
        totalScore: this.combinedArcadeScore(),
      });
    }
    const rampageEvent = smashEvent ? this.rampage.noteSmash(elapsedSeconds) : null;
    const rampageTick = this.rampage.update(elapsedSeconds);
    const rampageReward = rampageEvent ?? rampageTick;
    if (rampageReward) {
      this.rampageScoreHandler?.({
        ...rampageReward,
        totalScore: this.combinedArcadeScore(),
      });
    }
    this.renderer.render(state, elapsedSeconds, deltaSeconds, remotePlayers);
  }

  private alignSpawnToCenterRoad(
    cellKey: string,
    features: readonly WorldFeature[],
    onStatus: (message: string) => void,
  ): void {
    if (this.spawnAligned || cellKey !== tileCellAt(this.origin, WORLD_TILE_ZOOM).key) {
      return;
    }
    const pose = this.vehicle.snapshot();
    const spawn = planSpawnAlignment({
      centerFeatures: features,
      origin: this.origin,
      pose: {
        position: { x: pose.position.x, y: pose.position.y },
        speedMetersPerSecond: Math.hypot(pose.velocity.x, pose.velocity.y),
      },
      playerMoved: this.playerMoved,
    });
    if (!spawn) return;
    this.vehicle.placeAt(spawn.point, spawn.headingRadians, true);
    this.spawnAligned = true;
    onStatus('Started on a nearby street · real roads loaded');
  }

  toggleDebug(): void {
    this.rendererDebugVisible = !this.rendererDebugVisible;
    this.renderer.setDebugVisible(this.rendererDebugVisible);
  }

  toggleCameraMode(): 'map' | 'chase' | 'hood' {
    return this.renderer.toggleCameraMode();
  }

  dispose(): void {
    this.chunks.dispose();
    this.vehicle.dispose();
    this.renderer.dispose();
  }

  private rendererDebugVisible = false;
}

export function worldRoadLines(features: readonly WorldFeature[], origin: LonLat): Point2[][] {
  const lines: Point2[][] = [];
  for (const feature of features) {
    if (feature.layer !== 'transportation') continue;
    const geometry = feature.geometry;
    const paths =
      geometry.type === 'LineString'
        ? [geometry.coordinates]
        : geometry.type === 'MultiLineString'
          ? geometry.coordinates
          : [];
    for (const path of paths) {
      const points = path.map(([longitude, latitude]) =>
        lonLatToLocalMeters({ longitude, latitude }, origin),
      );
      if (points.length > 1) lines.push(points);
    }
  }
  return lines;
}

export function worldBuildingRings(features: readonly WorldFeature[], origin: LonLat): Point2[][] {
  const rings: Point2[][] = [];
  for (const feature of features) {
    if (feature.layer !== 'building') continue;
    const geometry = feature.geometry;
    const polygons =
      geometry.type === 'Polygon'
        ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon'
          ? geometry.coordinates
          : [];
    for (const polygon of polygons) {
      const outer = polygon[0];
      if (!outer || outer.length < 3) continue;
      rings.push(
        outer.map(([longitude, latitude]) => lonLatToLocalMeters({ longitude, latitude }, origin)),
      );
    }
  }
  return rings;
}

export function pointInRing(point: Point2, ring: readonly Point2[]): boolean {
  let inside = false;
  for (let index = 0, j = ring.length - 1; index < ring.length; j = index, index += 1) {
    const a = ring[index];
    const b = ring[j];
    if (!a || !b) continue;
    const intersects =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Minimum clearance (meters) a spawn point must keep from building footprints. */
export const SPAWN_BUILDING_CLEARANCE_METERS = 4;

export function buildingClearanceMeters(
  point: Point2,
  rings: readonly (readonly Point2[])[],
): number {
  let clearance = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    if (pointInRing(point, ring)) return 0;
    for (let index = 0, j = ring.length - 1; index < ring.length; j = index, index += 1) {
      const start = ring[j];
      const end = ring[index];
      if (!start || !end) continue;
      const segmentX = end.x - start.x;
      const segmentY = end.y - start.y;
      const lengthSquared = segmentX * segmentX + segmentY * segmentY;
      const fraction =
        lengthSquared === 0
          ? 0
          : Math.max(
              0,
              Math.min(
                1,
                ((point.x - start.x) * segmentX + (point.y - start.y) * segmentY) / lengthSquared,
              ),
            );
      const nearest = { x: start.x + fraction * segmentX, y: start.y + fraction * segmentY };
      clearance = Math.min(clearance, Math.hypot(point.x - nearest.x, point.y - nearest.y));
    }
  }
  return clearance;
}

const SPAWN_SAMPLE_STEP_METERS = 4;

export interface ClearRoadSpawnPoint {
  point: Point2;
  headingRadians: number;
  distanceMeters: number;
}

export function nearestClearRoadSpawn(
  center: Point2,
  lines: readonly (readonly Point2[])[],
  buildings: readonly (readonly Point2[])[],
  preferredHeading = 0,
  maximumDistanceMeters = 150,
): ClearRoadSpawnPoint | null {
  let nearest: ClearRoadSpawnPoint | null = null;
  for (const line of lines) {
    for (let index = 1; index < line.length; index += 1) {
      const start = line[index - 1];
      const end = line[index];
      if (!start || !end) continue;
      const segmentX = end.x - start.x;
      const segmentY = end.y - start.y;
      const segmentLength = Math.hypot(segmentX, segmentY);
      if (segmentLength === 0) continue;
      const forward = Math.atan2(segmentX, segmentY);
      const reverse = forward + Math.PI;
      const headingRadians =
        Math.abs(angleDelta(forward, preferredHeading)) <=
        Math.abs(angleDelta(reverse, preferredHeading))
          ? forward
          : reverse;
      const steps = Math.ceil(segmentLength / SPAWN_SAMPLE_STEP_METERS);
      for (let step = 0; step <= steps; step += 1) {
        const fraction = Math.min(1, step / steps);
        const point = { x: start.x + fraction * segmentX, y: start.y + fraction * segmentY };
        const distanceMeters = Math.hypot(point.x - center.x, point.y - center.y);
        if (distanceMeters > maximumDistanceMeters) continue;
        if (nearest && distanceMeters >= nearest.distanceMeters) continue;
        if (buildingClearanceMeters(point, buildings) < SPAWN_BUILDING_CLEARANCE_METERS) continue;
        nearest = { point, headingRadians, distanceMeters };
      }
    }
  }
  return nearest;
}

function angleDelta(from: number, to: number): number {
  let delta = (from - to) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

const SPAWN_DRIVEN_AWAY_METERS = 15;
const SPAWN_DRIVEN_AWAY_SPEED = 2;

export interface SpawnAlignmentInput {
  centerFeatures: readonly WorldFeature[] | null;
  origin: LonLat;
  pose: { position: Point2; speedMetersPerSecond: number };
  playerMoved: boolean;
}

export function planSpawnAlignment(input: SpawnAlignmentInput): ClearRoadSpawnPoint | null {
  if (!input.centerFeatures) return null;
  const drivenAway =
    Math.hypot(input.pose.position.x, input.pose.position.y) > SPAWN_DRIVEN_AWAY_METERS ||
    input.pose.speedMetersPerSecond > SPAWN_DRIVEN_AWAY_SPEED;
  if (input.playerMoved && drivenAway) return null;
  const lines = worldRoadLines(input.centerFeatures, input.origin);
  const rings = worldBuildingRings(input.centerFeatures, input.origin);
  return nearestClearRoadSpawn({ x: 0, y: 0 }, lines, rings);
}
