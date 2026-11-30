import * as THREE from 'three';
import {
  MAX_WORLD_ACTORS,
  MAX_WORLD_CONTROLS,
  type AmbientActorState,
  type GameState,
  type LonLat,
  type PoliceUnitState,
  type TrafficControlSnapshot,
  type WorldSnapshot,
} from '@openstreet-racer/shared';
import type { ChunkGeometry, TileCell } from '@openstreet-racer/world';
import { lonLatToLocalMeters } from '@openstreet-racer/world';
import { getVehicleDefinition } from '@openstreet-racer/vehicle/catalog';
import type { TractionState } from '@openstreet-racer/vehicle/rapier';
import type { ChunkSink } from './chunk-streamer';
import {
  advanceChaseCameraFromCar,
  createChaseCameraState,
  type ChaseCameraState,
} from './chase-camera';
import type { RemotePlayerRenderState } from './remote-player-store';

interface RenderChunk {
  cell: TileCell;
  group: THREE.Group;
  roadLabels: THREE.Sprite[];
}

interface RemoteCarView {
  readonly group: THREE.Group;
  readonly label: HTMLDivElement;
  handle: string;
  vehicleId: string;
}

interface PedestrianRig {
  readonly leftArm: THREE.Group;
  readonly rightArm: THREE.Group;
  readonly leftLeg: THREE.Group;
  readonly rightLeg: THREE.Group;
}

interface PedestrianImpactPose {
  readonly startPosition: THREE.Vector3;
  readonly headingRadians: number;
  readonly speedMetersPerSecond: number;
  readonly side: number;
}

interface AmbientActorView {
  readonly group: THREE.Group;
  readonly kind: AmbientActorState['kind'];
  readonly pedestrianRig?: PedestrianRig;
  walkSpeed?: number;
  hitAtSeconds?: number;
  impactPose?: PedestrianImpactPose;
  fadeMaterials?: THREE.Material[];
}

interface TrafficControlView {
  readonly group: THREE.Group;
  readonly lamps: readonly THREE.Mesh[];
  readonly kind: TrafficControlSnapshot['kind'];
}

export interface StreamStats {
  active: number;
  loading: number;
  queued: number;
}

export interface MissionMarker {
  readonly location: Readonly<LonLat>;
  readonly kind: 'pickup' | 'checkpoint' | 'destination';
  readonly active: boolean;
}

interface PoliceCarView {
  readonly group: THREE.Group;
  readonly lightRed: THREE.MeshStandardMaterial;
  readonly lightBlue: THREE.MeshStandardMaterial;
  targetX: number;
  targetZ: number;
  heading: number;
}

interface Puff {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  ageSeconds: number;
  lifetimeSeconds: number;
  sizeMeters: number;
  color: THREE.Color;
}

interface MissionMarkerView {
  readonly group: THREE.Group;
  readonly location: Readonly<LonLat>;
}

interface PoliceCarView {
  readonly group: THREE.Group;
  readonly lightRed: THREE.MeshStandardMaterial;
  readonly lightBlue: THREE.MeshStandardMaterial;
  targetX: number;
  targetZ: number;
  heading: number;
}

const MAX_PIXEL_RATIO = 1.5;
const MAX_REMOTE_CARS = 48;

const REMOTE_CAR_DRAW_DISTANCE_METERS = 4_500;
const REMOTE_LABEL_DISTANCE_METERS = 1_800;
const AMBIENT_DRAW_DISTANCE_METERS = 2_200;
const TRAFFIC_CONTROL_DRAW_DISTANCE_METERS = 1_600;
const POLICE_LIGHT_FLASH_HZ = 2.4;
const MAX_SMOKE_PUFFS = 90;
const MAX_EXPLOSION_SPARKS = 60;
const SIREN_SIGHT_METERS = 1_000;

/**
 * Grayscale window-grid texture multiplied by per-vertex building colors:
 * walls render near-white (taking the vertex color), windows render darker
 * so every facade reads as a building instead of a plain box.
 */
function createBuildingWindowTexture(): THREE.Texture {
  const tile = 128;
  const canvas = document.createElement('canvas');
  canvas.width = tile * 4;
  canvas.height = tile;
  const context = canvas.getContext('2d');
  if (context) {
    const walls = ['#e7e1d5', '#d8dce0', '#d9d2c5', '#c8d4d8'];
    for (let variant = 0; variant < 4; variant += 1) {
      const left = variant * tile;
      context.fillStyle = walls[variant] ?? walls[0]!;
      context.fillRect(left, 0, tile, tile);
      context.fillStyle = 'rgba(80, 83, 81, 0.14)';
      context.fillRect(left, 0, tile, 4);
      for (const y of [14, 64]) {
        for (const x of [14, 66]) {
          context.fillStyle = '#8d8c83';
          context.fillRect(left + x, y, 44, 39);
          context.fillStyle = '#344c5a';
          context.fillRect(left + x + 4, y + 4, 36, 29);
          context.fillStyle = 'rgba(197, 224, 235, 0.42)';
          context.fillRect(left + x + 6, y + 6, 10, 25);
          context.fillStyle = '#a59e8e';
          context.fillRect(left + x - 2, y + 33, 48, 4);
          context.fillStyle = '#b9b6ad';
          context.fillRect(left + x + 20, y + 4, 2, 29);
        }
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const BUILDING_WINDOWS_TEXTURE = createBuildingWindowTexture();

function createBuildingLightsTexture(): THREE.Texture {
  const size = 512;
  const tile = size / 4;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    for (let variant = 0; variant < 4; variant += 1) {
      const left = variant * tile;
      context.fillStyle = '#000000';
      context.fillRect(left, 0, tile, 128);
      context.fillStyle = '#ffc56e';
      context.fillRect(left + 28, 31, 29, 28);
      context.fillRect(left + 68, 31, 29, 28);
      context.fillStyle = variant % 2 === 0 ? '#000000' : '#ffc56e';
      context.fillRect(left + 28, 70, 29, 27);
      context.fillStyle = variant === 2 ? '#000000' : '#ffd88d';
      context.fillRect(left + 68, 70, 29, 27);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createRoadTexture(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#e4e7e5';
    context.fillRect(0, 0, size, size);
    let seed = 0x6d2b79f5;
    const random = (): number => {
      seed = Math.imul(seed ^ (seed >>> 15), seed | 1);
      seed ^= seed + Math.imul(seed ^ (seed >>> 7), seed | 61);
      return ((seed ^ (seed >>> 14)) >>> 0) / 4_294_967_296;
    };
    for (let index = 0; index < 2_200; index += 1) {
      const shade = random() > 0.54 ? 255 : 0;
      context.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.025 + random() * 0.045})`;
      const grain = 0.7 + random() * 1.8;
      context.fillRect(random() * size, random() * size, grain, grain);
    }
    context.strokeStyle = 'rgba(255,255,255,0.018)';
    context.lineWidth = 1;
    for (let y = 24; y < size; y += 48) {
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(size, y);
      context.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createTerrainTexture(
  baseColor: string,
  tones: readonly string[],
  seed: number,
): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const random = seededRandom(seed);
    context.fillStyle = baseColor;
    context.fillRect(0, 0, size, size);
    for (let patch = 0; patch < 110; patch += 1) {
      context.globalAlpha = 0.08 + random() * 0.12;
      context.fillStyle = tones[Math.floor(random() * tones.length)] ?? baseColor;
      context.beginPath();
      context.ellipse(
        random() * size,
        random() * size,
        5 + random() * 24,
        4 + random() * 18,
        random() * Math.PI,
        0,
        Math.PI * 2,
      );
      context.fill();
    }
    context.globalAlpha = 1;
    for (let grain = 0; grain < 2_500; grain += 1) {
      const shade = random() > 0.5 ? 255 : 0;
      context.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.018 + random() * 0.035})`;
      context.fillRect(random() * size, random() * size, 1 + random() * 2, 1 + random() * 2);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createWaterTexture(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const random = seededRandom(0x4082a);
    context.fillStyle = '#628f98';
    context.fillRect(0, 0, size, size);
    for (let row = 8; row < size; row += 15) {
      context.strokeStyle = `rgba(215, 237, 232, ${0.08 + random() * 0.13})`;
      context.lineWidth = 1 + random() * 2;
      context.beginPath();
      context.moveTo(random() * 30, row);
      context.bezierCurveTo(size * 0.25, row - 4, size * 0.7, row + 5, size, row - 1);
      context.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const BUILDING_LIGHTS_TEXTURE = createBuildingLightsTexture();
const ROAD_TEXTURE = createRoadTexture();
const GROUND_TEXTURE = createTerrainTexture('#98a47c', ['#788a61', '#b1bd8a', '#86966a'], 0x719c2);
const GREEN_TEXTURE = createTerrainTexture('#819967', ['#66834e', '#9db576', '#6f8954'], 0x335a1);
const WATER_TEXTURE = createWaterTexture();

const COLORS = {
  skyDay: new THREE.Color('#94c9e3'),
  skyNight: new THREE.Color('#091322'),
  ground: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 1,
    map: GROUND_TEXTURE,
    side: THREE.DoubleSide,
  }),
  road: new THREE.MeshStandardMaterial({
    color: '#30363a',
    roughness: 0.95,
    map: ROAD_TEXTURE,
    side: THREE.DoubleSide,
  }),
  markings: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.7,
    vertexColors: true,
    side: THREE.DoubleSide,
  }),
  sidewalk: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.95,
    vertexColors: true,
    side: THREE.DoubleSide,
  }),
  building: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.85,
    vertexColors: true,
    map: BUILDING_WINDOWS_TEXTURE,
    emissive: '#ffffff',
    emissiveMap: BUILDING_LIGHTS_TEXTURE,
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
  }),
  green: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 1,
    map: GREEN_TEXTURE,
    side: THREE.DoubleSide,
  }),
  treeTrunk: new THREE.MeshStandardMaterial({ color: '#6b4e3b', roughness: 1 }),
  treeCanopy: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1 }),
  water: new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.48,
    metalness: 0.08,
    map: WATER_TEXTURE,
    side: THREE.DoubleSide,
  }),
};
export type ChunkSurfaceKey = 'ground' | 'greens' | 'waters' | 'roads' | 'markings' | 'buildings';

/**
 * One fresh material instance per surface key per call, so chunks and tests
 * never share mutable material state across surfaces.
 */
export const CHUNK_SURFACE_MATERIALS: readonly [
  ChunkSurfaceKey,
  () => THREE.MeshStandardMaterial,
][] = [
  ['ground', () => COLORS.ground.clone()],
  ['greens', () => COLORS.green.clone()],
  ['waters', () => COLORS.water.clone()],
  ['roads', () => COLORS.road.clone()],
  ['markings', () => COLORS.markings.clone()],
  ['buildings', () => COLORS.building.clone()],
];

export interface SmokeEmissionPlan {
  tires: { axle: 'front' | 'rear'; intensity: number }[];
  engineIntensity: number;
}

const BURNOUT_INTENSITY_THRESHOLD = 0.12;
const SLIDE_INTENSITY_THRESHOLD = 0.28;
const HARD_SLIP_THRESHOLD = 0.55;
const FRONT_SLIP_RATIO = 0.7;

export function engineSmokeIntensity(damage: number): number {
  return Math.max(0, Math.min(1, (damage - 65) / 35));
}

export function planSmokeEmission(
  traction: TractionState | null,
  damage: number,
): SmokeEmissionPlan {
  const plan: SmokeEmissionPlan = {
    tires: [],
    engineIntensity: engineSmokeIntensity(damage),
  };
  if (!traction) return plan;
  const rear =
    traction.sliding && traction.slipAmount >= SLIDE_INTENSITY_THRESHOLD
      ? Math.max(traction.burnout, traction.slipAmount)
      : traction.burnout;
  if (rear >= BURNOUT_INTENSITY_THRESHOLD) {
    plan.tires.push({ axle: 'rear', intensity: Math.min(1, rear) });
  }
  if (traction.sliding && traction.slipAmount >= HARD_SLIP_THRESHOLD) {
    plan.tires.push({
      axle: 'front',
      intensity: Math.min(1, traction.slipAmount * FRONT_SLIP_RATIO),
    });
  }
  return plan;
}

export class WorldRenderer implements ChunkSink {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(66, 1, 0.1, 3_000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new THREE.Group();
  private readonly car = new THREE.Group();
  private readonly carWheels: THREE.Group[] = [];
  private readonly dentMeshes: THREE.Mesh[] = [];
  private readonly headlightMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly headlights: THREE.SpotLight[] = [];
  private readonly brakeLightMaterials: THREE.MeshStandardMaterial[] = [];
  private brakeInput = 0;
  private carVehicleId = 'sedan';
  private currentDamage = -1;
  private readonly remoteCars = new Map<string, RemoteCarView>();
  private readonly remoteGroup = new THREE.Group();
  private readonly ambientGroup = new THREE.Group();
  private readonly routeGroup = new THREE.Group();
  private readonly missionMarkerGroup = new THREE.Group();
  private readonly missionMarkerViews = new Map<string, MissionMarkerView>();
  private readonly policeGroup = new THREE.Group();
  private readonly policeViews = new Map<string, PoliceCarView>();
  private wantedLevel = 0;
  private readonly policeBodyGeometry = new THREE.BoxGeometry(1.7, 0.62, 4.1);
  private readonly policeCabinGeometry = new THREE.BoxGeometry(1.45, 0.5, 1.9);
  private readonly policeBarGeometry = new THREE.BoxGeometry(1.1, 0.13, 0.3);
  private readonly policeBodyMaterial = new THREE.MeshStandardMaterial({
    color: '#f2f4f5',
    roughness: 0.55,
    metalness: 0.18,
  });
  private readonly policeAccentMaterial = new THREE.MeshStandardMaterial({
    color: '#14161a',
    roughness: 0.45,
    metalness: 0.2,
  });
  private readonly smokeParticles: THREE.Points;
  private readonly smokePuffs: Puff[] = [];
  private readonly sparkPuffs: Puff[] = [];
  private explosionActiveUntil = 0;
  private readonly ambientActors = new Map<string, AmbientActorView>();
  private readonly trafficControls = new Map<string, TrafficControlView>();
  private readonly chunks = new Map<string, RenderChunk>();
  private routePoints: readonly LonLat[] = [];
  private routeLine: THREE.Line | null = null;
  private routeNeedsUpdate = true;
  private readonly remoteBodyGeometry = new THREE.BoxGeometry(1.8, 0.52, 3.6);
  private readonly ambientWheelGeometry = new THREE.CylinderGeometry(0.34, 0.34, 0.18, 10);
  private readonly ambientHubGeometry = new THREE.CylinderGeometry(0.18, 0.18, 0.19, 10);
  private readonly remoteCabinGeometry = new THREE.BoxGeometry(1.35, 0.62, 1.7);
  private readonly remoteBodyMaterial = new THREE.MeshStandardMaterial({
    color: '#ef8354',
    roughness: 0.45,
  });
  private readonly remoteCabinMaterial = new THREE.MeshStandardMaterial({
    color: '#243d51',
    roughness: 0.25,
  });
  private readonly ambientLight = new THREE.HemisphereLight('#d7efff', '#333626', 1.1);
  private readonly sun = new THREE.DirectionalLight('#fff0c5', 2.2);
  private readonly currentSky = COLORS.skyNight.clone();
  private traction: TractionState | null = null;

  setTractionState(traction: TractionState | null): void {
    this.traction = traction;
  }

  setBrakeInput(brake: number): void {
    this.brakeInput = clamp(brake, 0, 1);
  }

  hitPedestrian(
    actorId: string,
    elapsedSeconds: number,
    headingRadians: number,
    speedMetersPerSecond: number,
  ): void {
    const view = this.ambientActors.get(actorId);
    if (!view || view.kind !== 'pedestrian' || view.hitAtSeconds !== undefined) return;
    const side = hashString(actorId) % 2 === 0 ? -1 : 1;
    view.hitAtSeconds = elapsedSeconds;
    view.impactPose = {
      startPosition: view.group.position.clone(),
      headingRadians,
      speedMetersPerSecond: Math.max(0, speedMetersPerSecond),
      side,
    };
    view.fadeMaterials = [];
    view.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        material.transparent = true;
        material.depthWrite = false;
        view.fadeMaterials?.push(material);
      }
    });
  }

  private readonly debugOverlay: HTMLElement;
  private origin: LonLat = { longitude: -104.9903, latitude: 39.7392 };
  private resizeObserver: ResizeObserver | null = null;
  private debugVisible = false;
  private lastDebugAt = 0;
  private framesSinceDebug = 0;
  private fps = 0;
  private streamStats: StreamStats = { active: 0, loading: 0, queued: 0 };
  private physicsChunkCount = 0;
  private lastCameraPosition = new THREE.Vector3();
  private cameraMode: 'map' | 'chase' | 'hood' = 'map';
  private chaseCameraState: ChaseCameraState = createChaseCameraState();

  constructor(
    private readonly container: HTMLElement,
    private readonly playerLabelLayer: HTMLElement,
    debugOverlay: HTMLElement,
  ) {
    this.debugOverlay = debugOverlay;
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1));
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setSize(container.clientWidth, container.clientHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.setAttribute(
      'aria-label',
      'Three-dimensional OpenStreetMap driving world',
    );
    this.renderer.domElement.setAttribute('role', 'img');
    container.replaceChildren(this.renderer.domElement);
    this.scene.add(
      this.world,
      this.remoteGroup,
      this.ambientGroup,
      this.routeGroup,
      this.missionMarkerGroup,
      this.policeGroup,
      this.ambientLight,
      this.sun,
      this.sun.target,
    );
    this.smokeParticles = new THREE.Points(
      WorldRenderer.createPuffGeometry(),
      WorldRenderer.createPuffMaterial(),
    );
    this.smokeParticles.frustumCulled = false;
    this.scene.add(this.smokeParticles);
    this.scene.fog = new THREE.Fog(COLORS.skyDay, 900, 2_650);
    this.sun.position.set(-250, 600, -350);
    this.createCar();
    this.scene.add(this.car);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  setOrigin(origin: LonLat): void {
    this.origin = { ...origin };
    for (const chunk of this.chunks.values()) this.positionChunk(chunk);
    this.routeNeedsUpdate = true;
    this.updateMissionMarkerPositions();
  }

  reset(origin: LonLat): void {
    this.setOrigin(origin);
    this.lastCameraPosition.set(0, 0, 0);
    this.camera.position.set(0, 0, 0);
  }

  shiftOrigin(shift: { x: number; y: number }, nextOrigin: LonLat): void {
    this.lastCameraPosition.x -= shift.x;
    this.lastCameraPosition.z += shift.y;
    this.camera.position.x -= shift.x;
    this.camera.position.z += shift.y;
    this.setOrigin(nextOrigin);
  }

  setRoute(points: readonly LonLat[] | null): void {
    this.routePoints = points?.map((point) => ({ ...point })) ?? [];
    this.routeNeedsUpdate = true;
    this.updateRouteGeometry();
  }

  setMissionMarkers(markers: readonly MissionMarker[]): void {
    this.clearMissionMarkers();
    markers.forEach((marker, index) => {
      const group = new THREE.Group();
      const color =
        marker.kind === 'pickup' ? '#ffe165' : marker.kind === 'checkpoint' ? '#55e6bb' : '#f28d57';
      const opacity = marker.active ? 0.96 : 0.42;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(marker.active ? 1.2 : 0.8, marker.active ? 1.65 : 1.1, 24),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          side: THREE.DoubleSide,
          depthTest: false,
        }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.08;
      ring.renderOrder = 12;
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(
          marker.active ? 0.2 : 0.11,
          marker.active ? 0.32 : 0.18,
          marker.active ? 3.8 : 2.5,
          8,
        ),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false }),
      );
      beacon.position.y = marker.active ? 1.95 : 1.3;
      beacon.renderOrder = 12;
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(marker.active ? 0.48 : 0.3, 10, 8),
        new THREE.MeshBasicMaterial({ color, depthTest: false }),
      );
      cap.position.y = marker.active ? 4 : 2.7;
      cap.renderOrder = 12;
      group.add(ring, beacon, cap);
      this.missionMarkerGroup.add(group);
      this.missionMarkerViews.set(`${marker.kind}-${index}`, {
        group,
        location: { ...marker.location },
      });
    });
    this.updateMissionMarkerPositions();
  }

  clearRoute(): void {
    this.setRoute(null);
  }

  addChunk(cell: TileCell, geometry: ChunkGeometry): void {
    this.removeChunk(cell.key);
    const group = new THREE.Group();
    this.addSurface(group, geometry.ground, COLORS.ground);
    this.addSurface(group, geometry.greens, COLORS.green);
    this.addParkTrees(group, geometry.greens, geometry.roads, cell.key);
    this.addSurface(group, geometry.waters, COLORS.water);
    this.addSurface(group, geometry.roads, COLORS.road);
    this.addSurface(group, geometry.markings, COLORS.markings);
    this.addSurface(group, geometry.sidewalks, COLORS.sidewalk);
    this.addSurface(group, geometry.buildings, COLORS.building);
    const roadLabels = geometry.roadLabels.map(({ text, x, z }) => createStreetLabel(text, x, z));
    for (const label of roadLabels) group.add(label);
    const chunk = { cell, group, roadLabels };
    this.positionChunk(chunk);
    this.world.add(group);
    this.chunks.set(cell.key, chunk);
  }

  removeChunk(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.world.remove(chunk.group);
    for (const label of chunk.roadLabels) {
      label.material.map?.dispose();
      label.material.dispose();
    }
    chunk.group.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
    });
    this.chunks.delete(key);
  }

  updateAmbientWorld(snapshot: WorldSnapshot | null, origin: LonLat): void {
    const actors = snapshot?.status === 'ready' ? snapshot.actors : [];
    const visibleActors = actors
      .map((actor) => {
        const position = lonLatToLocalMeters(actor.position, origin);
        return { actor, position, distance: Math.hypot(position.x, position.y) };
      })
      .filter(({ distance }) => distance <= AMBIENT_DRAW_DISTANCE_METERS)
      .sort((first, second) => first.distance - second.distance)
      .slice(0, MAX_WORLD_ACTORS);
    const actorIds = new Set(visibleActors.map(({ actor }) => actor.id));

    for (const { actor, position } of visibleActors) {
      let view = this.ambientActors.get(actor.id);
      if (view && view.kind !== actor.kind) {
        this.removeAmbientActor(actor.id);
        view = undefined;
      }
      if (!view) {
        view = this.createAmbientActor(actor);
        this.ambientActors.set(actor.id, view);
      }
      if (view.hitAtSeconds === undefined) {
        view.group.position.set(position.x, 0.02, -position.y);
        view.group.rotation.y = Math.PI - actor.headingRadians;
        view.walkSpeed = actor.speedMetersPerSecond;
      }
    }
    for (const id of this.ambientActors.keys()) {
      if (!actorIds.has(id)) this.removeAmbientActor(id);
    }

    const controls = snapshot?.status === 'ready' ? snapshot.controls : [];
    const visibleControls = controls
      .map((control) => {
        const position = lonLatToLocalMeters(control.position, origin);
        return { control, position, distance: Math.hypot(position.x, position.y) };
      })
      .filter(({ distance }) => distance <= TRAFFIC_CONTROL_DRAW_DISTANCE_METERS)
      .sort((first, second) => first.distance - second.distance)
      .slice(0, MAX_WORLD_CONTROLS);
    const controlIds = new Set(visibleControls.map(({ control }) => control.id));

    for (const { control, position } of visibleControls) {
      let view = this.trafficControls.get(control.id);
      if (view && view.kind !== control.kind) {
        this.removeTrafficControl(control.id);
        view = undefined;
      }
      if (!view) {
        view = this.createTrafficControl(control);
        this.trafficControls.set(control.id, view);
      }
      view.group.position.set(position.x + 3.2, 0, -position.y);
      this.updateTrafficControl(view, control.state);
    }
    for (const id of this.trafficControls.keys()) {
      if (!controlIds.has(id)) this.removeTrafficControl(id);
    }
  }

  render(
    state: Readonly<GameState>,
    elapsedSeconds: number,
    deltaSeconds: number,
    remotePlayers: readonly RemotePlayerRenderState[] = [],
  ): void {
    const player = state.cars[0];
    this.updateRouteGeometry();

    const target = new THREE.Vector3(player.position.x, player.altitudeMeters, -player.position.y);
    this.ensureCarAppearance(player.vehicleId ?? 'sedan', player.damage ?? 0);
    this.updateBrakeLights();
    this.car.position.copy(target);
    this.car.rotation.set(0, Math.PI - player.headingRadians, 0);
    this.updateWheels(player.wheels);
    const smokePlan = planSmokeEmission(this.traction, player.damage ?? 0);
    if (smokePlan.engineIntensity > 0) this.spawnEngineSmoke(target, player.damage ?? 0);
    for (const tire of smokePlan.tires) {
      this.spawnTireSmoke(target, tire.axle, tire.intensity);
    }
    const hoodView = this.cameraMode === 'hood';
    const mapView = this.cameraMode === 'map';
    const chase = this.updateChaseCameraState(player, deltaSeconds);
    const localCameraOffset = hoodView
      ? new THREE.Vector3(0, 1.22, 1.08)
      : mapView
        ? new THREE.Vector3(0, 11.5, -17)
        : new THREE.Vector3(0, 5.2, -chase.distanceMeters);
    const cameraTarget = target.clone().add(localCameraOffset.applyQuaternion(this.car.quaternion));
    const lookAtTarget = hoodView
      ? target.clone().add(new THREE.Vector3(0, 1.05, 18).applyQuaternion(this.car.quaternion))
      : target
          .clone()
          .add(
            new THREE.Vector3(0, 0.55, mapView ? 9 : chase.lookAheadMeters).applyQuaternion(
              this.car.quaternion,
            ),
          );
    const blend =
      1 -
      Math.exp(-Math.max(0, deltaSeconds) * (hoodView ? 5.5 : mapView ? 6.5 : chase.followRate));
    if (this.lastCameraPosition.lengthSq() === 0) this.lastCameraPosition.copy(cameraTarget);
    this.lastCameraPosition.lerp(cameraTarget, blend);
    this.camera.position.copy(this.lastCameraPosition);
    this.camera.lookAt(lookAtTarget);
    if (!hoodView) {
      this.camera.fov = mapView ? 54 : chase.fovDegrees;
      this.camera.updateProjectionMatrix();
    }
    this.updateRemotePlayers(remotePlayers, state);
    this.updatePedestrianAnimations(elapsedSeconds);
    this.updateRoadLabelVisibility(player);
    this.updateDayNight(elapsedSeconds, target);
    this.renderer.render(this.scene, this.camera);
    this.updateDebugOverlay();
  }

  /**
   * Advances the chase-camera feel state (speed FOV, look-ahead, lag) from
   * the player's plain-data car state. Pure math lives in chase-camera.ts.
   */
  private updateChaseCameraState(
    player: GameState['cars'][number],
    deltaSeconds: number,
  ): ChaseCameraState {
    this.chaseCameraState = advanceChaseCameraFromCar(player, this.chaseCameraState, deltaSeconds);
    return this.chaseCameraState;
  }

  setStreamStats(stats: StreamStats, physicsChunkCount: number): void {
    this.streamStats = stats;
    this.physicsChunkCount = physicsChunkCount;
  }

  setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugOverlay.hidden = !visible;
  }

  setGraphicsQuality(quality: 'low' | 'medium' | 'high'): void {
    const cap = quality === 'low' ? 0.75 : quality === 'high' ? MAX_PIXEL_RATIO : 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
    this.renderer.shadowMap.enabled = quality === 'high';
    this.sun.castShadow = quality === 'high';
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 140;
    this.sun.shadow.camera.left = -70;
    this.sun.shadow.camera.right = 70;
    this.sun.shadow.camera.top = 70;
    this.sun.shadow.camera.bottom = -70;
    this.sun.shadow.camera.updateProjectionMatrix();
    this.resize();
  }

  toggleCameraMode(): 'map' | 'chase' | 'hood' {
    this.cameraMode =
      this.cameraMode === 'map' ? 'chase' : this.cameraMode === 'chase' ? 'hood' : 'map';
    this.lastCameraPosition.set(0, 0, 0);
    return this.cameraMode;
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    for (const key of [...this.chunks.keys()]) this.removeChunk(key);
    for (const id of [...this.remoteCars.keys()]) this.removeRemoteCar(id);
    for (const id of [...this.ambientActors.keys()]) this.removeAmbientActor(id);
    for (const id of [...this.trafficControls.keys()]) this.removeTrafficControl(id);
    this.clearRoute();
    this.clearMissionMarkers();
    this.remoteBodyGeometry.dispose();
    this.remoteCabinGeometry.dispose();
    this.ambientWheelGeometry.dispose();
    this.ambientHubGeometry.dispose();
    this.remoteBodyMaterial.dispose();
    this.remoteCabinMaterial.dispose();
    this.car.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.car.clear();
    this.renderer.dispose();
    for (const material of [
      COLORS.ground,
      COLORS.road,
      COLORS.markings,
      COLORS.sidewalk,
      COLORS.building,
      COLORS.green,
      COLORS.water,
      COLORS.treeTrunk,
      COLORS.treeCanopy,
    ]) {
      material.dispose();
    }
    COLORS.building.map?.dispose();
    COLORS.building.emissiveMap?.dispose();
    ROAD_TEXTURE.dispose();
    GROUND_TEXTURE.dispose();
    GREEN_TEXTURE.dispose();
    WATER_TEXTURE.dispose();
  }

  private addSurface(
    group: THREE.Group,
    data: ChunkGeometry['ground'],
    material: THREE.Material,
  ): void {
    if (!data.indices.length || !data.positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    if (data.colors && data.colors.length === data.positions.length) {
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    }
    if (data.uvs && data.uvs.length === (data.positions.length / 3) * 2) {
      geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    }
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = material === COLORS.building;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }

  private addParkTrees(
    group: THREE.Group,
    data: ChunkGeometry['greens'],
    roads: ChunkGeometry['roads'],
    cellKey: string,
  ): void {
    if (data.indices.length < 3 || data.positions.length < 9) return;
    const positions: THREE.Vector3[] = [];
    const random = seededRandom(hashString(cellKey));
    for (let index = 0; index + 2 < data.indices.length && positions.length < 48; index += 3) {
      const first = vertexAt(data, data.indices[index]!);
      const second = vertexAt(data, data.indices[index + 1]!);
      const third = vertexAt(data, data.indices[index + 2]!);
      const area =
        Math.abs(
          (second.x - first.x) * (third.z - first.z) - (second.z - first.z) * (third.x - first.x),
        ) * 0.5;
      const count = Math.min(4, Math.floor(area / 120));
      for (let tree = 0; tree < count && positions.length < 48; tree += 1) {
        const root = Math.sqrt(random());
        const firstWeight = 1 - root;
        const secondWeight = root * (1 - random());
        const thirdWeight = root - secondWeight;
        const candidate = new THREE.Vector3(
          first.x * firstWeight + second.x * secondWeight + third.x * thirdWeight,
          0,
          first.z * firstWeight + second.z * secondWeight + third.z * thirdWeight,
        );
        if (!pointInsideMesh(candidate.x, candidate.z, roads)) positions.push(candidate);
      }
    }
    if (!positions.length) return;

    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.11, 0.17, 1.55, 6),
      COLORS.treeTrunk,
      positions.length,
    );
    const canopies = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1, 1, 7),
      COLORS.treeCanopy,
      positions.length,
    );
    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    positions.forEach((position, index) => {
      const height = 2.8 + random() * 1.8;
      const radius = 0.75 + random() * 0.45;
      scale.set(1, 1, 1);
      matrix.compose(new THREE.Vector3(position.x, 0.78, position.z), rotation, scale);
      trunks.setMatrixAt(index, matrix);
      scale.set(radius, height, radius);
      matrix.compose(
        new THREE.Vector3(position.x, 1.48 + height * 0.5, position.z),
        rotation,
        scale,
      );
      canopies.setMatrixAt(index, matrix);
      const shade = 0.82 + random() * 0.32;
      canopies.setColorAt(
        index,
        new THREE.Color().setRGB(0.36 * shade, 0.54 * shade, 0.38 * shade),
      );
    });
    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    trunks.castShadow = true;
    canopies.castShadow = true;
    group.add(trunks, canopies);
  }

  private updateRouteGeometry(): void {
    if (!this.routeNeedsUpdate) return;
    this.routeNeedsUpdate = false;
    if (this.routeLine) {
      this.routeGroup.remove(this.routeLine);
      this.routeLine.geometry.dispose();
      (this.routeLine.material as THREE.Material).dispose();
      this.routeLine = null;
    }
    if (this.routePoints.length < 2) return;

    const positions = new Float32Array(this.routePoints.length * 3);
    this.routePoints.forEach((point, index) => {
      const local = lonLatToLocalMeters(point, this.origin);
      positions[index * 3] = local.x;
      positions[index * 3 + 1] = 0.18;
      positions[index * 3 + 2] = -local.y;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: '#73f0bb',
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.routeLine = new THREE.Line(geometry, material);
    this.routeLine.renderOrder = 10;
    this.routeGroup.add(this.routeLine);
  }

  private updateMissionMarkerPositions(): void {
    for (const view of this.missionMarkerViews.values()) {
      const position = lonLatToLocalMeters(view.location, this.origin);
      view.group.position.set(position.x, 0, -position.y);
    }
  }

  private clearMissionMarkers(): void {
    for (const view of this.missionMarkerViews.values()) {
      this.missionMarkerGroup.remove(view.group);
      view.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) material.dispose();
      });
    }
    this.missionMarkerViews.clear();
  }

  private createAmbientActor(actor: AmbientActorState): AmbientActorView {
    const group = new THREE.Group();
    if (actor.kind === 'vehicle') {
      const palette = ['#e76f51', '#4e79a7', '#f2c14e', '#9b8ac4', '#65b891', '#d7dce2'];
      const color = palette[hashString(actor.id) % palette.length];
      const body = new THREE.MeshStandardMaterial({ color, roughness: 0.56 });
      const cabin = new THREE.MeshStandardMaterial({ color: '#283943', roughness: 0.34 });
      const bodyMesh = new THREE.Mesh(this.remoteBodyGeometry, body);
      bodyMesh.position.y = 0.42;
      const cabinMesh = new THREE.Mesh(this.remoteCabinGeometry, cabin);
      cabinMesh.position.set(0, 0.93, -0.12);
      group.add(bodyMesh, cabinMesh);

      const tireMaterial = new THREE.MeshStandardMaterial({ color: '#131719', roughness: 0.92 });
      const hubMaterial = new THREE.MeshStandardMaterial({
        color: '#a6b4b7',
        roughness: 0.34,
        metalness: 0.7,
      });
      for (const x of [-0.82, 0.82]) {
        for (const z of [-1.18, 1.18]) {
          const wheel = new THREE.Group();
          wheel.position.set(x, 0.29, z);
          const tire = new THREE.Mesh(this.ambientWheelGeometry, tireMaterial);
          tire.rotation.z = Math.PI / 2;
          const hub = new THREE.Mesh(this.ambientHubGeometry, hubMaterial);
          hub.rotation.z = Math.PI / 2;
          wheel.add(tire, hub);
          group.add(wheel);
        }
      }

      const trim = new THREE.MeshStandardMaterial({ color: '#20282b', roughness: 0.72 });
      const bumperGeometry = new THREE.BoxGeometry(1.62, 0.14, 0.16);
      const frontBumper = new THREE.Mesh(bumperGeometry, trim);
      const rearBumper = new THREE.Mesh(bumperGeometry, trim);
      frontBumper.position.set(0, 0.18, 1.78);
      rearBumper.position.set(0, 0.18, -1.78);
      const grille = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.17, 0.035), trim);
      grille.position.set(0, 0.4, 1.823);
      const headlightMaterial = new THREE.MeshStandardMaterial({
        color: '#fff1c7',
        emissive: '#ffe6a3',
        emissiveIntensity: 0.55,
        roughness: 0.28,
      });
      const tailLightMaterial = new THREE.MeshStandardMaterial({
        color: '#751a1a',
        emissive: '#f52c30',
        emissiveIntensity: 0.4,
        roughness: 0.38,
      });
      const lamps = [-1, 1].flatMap((side) => {
        const headlamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.045), headlightMaterial);
        headlamp.position.set(side * 0.61, 0.49, 1.82);
        const taillamp = new THREE.Mesh(
          new THREE.BoxGeometry(0.18, 0.11, 0.045),
          tailLightMaterial,
        );
        taillamp.position.set(side * 0.61, 0.48, -1.82);
        return [headlamp, taillamp];
      });
      const mirrorMaterial = new THREE.MeshStandardMaterial({ color: '#20282b', roughness: 0.42 });
      const mirrors = [-1, 1].map((side) => {
        const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.1, 0.18), mirrorMaterial);
        mirror.position.set(side * 0.91, 0.75, 0.42);
        return mirror;
      });
      group.add(frontBumper, rearBumper, grille, ...lamps, ...mirrors);
      if (actor.vehicleClass === 'van') group.scale.set(1.08, 1.08, 1.18);
      if (actor.vehicleClass === 'bus') group.scale.set(1.18, 1.12, 1.52);
    } else {
      const clothing = new THREE.MeshStandardMaterial({
        color: pedestrianColor(actor.id),
        roughness: 0.84,
      });
      const pants = new THREE.MeshStandardMaterial({
        color: pedestrianPantsColor(actor.id),
        roughness: 0.9,
      });
      const skin = new THREE.MeshStandardMaterial({
        color: pedestrianSkinColor(actor.id),
        roughness: 0.9,
      });
      const hair = new THREE.MeshStandardMaterial({
        color: pedestrianHairColor(actor.id),
        roughness: 0.95,
      });
      const sole = new THREE.MeshStandardMaterial({ color: '#23292e', roughness: 0.95 });
      const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.46, 4, 8), clothing);
      torso.position.y = 1.02;
      const belt = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.075, 0.25), sole);
      belt.position.y = 0.68;
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.15, 8), skin);
      neck.position.y = 1.49;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), skin);
      head.position.y = 1.64;
      const hairCap = new THREE.Mesh(
        new THREE.SphereGeometry(0.164, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.52),
        hair,
      );
      hairCap.position.y = 1.68;
      const face = new THREE.Mesh(
        new THREE.SphereGeometry(0.025, 6, 5),
        new THREE.MeshStandardMaterial({ color: '#20272c', roughness: 1 }),
      );
      face.position.set(0, 1.64, 0.155);
      const leftArm = new THREE.Group();
      const rightArm = new THREE.Group();
      leftArm.position.set(-0.25, 1.29, 0);
      rightArm.position.set(0.25, 1.29, 0);
      for (const arm of [leftArm, rightArm]) {
        const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.32, 3, 6), clothing);
        sleeve.position.y = -0.2;
        const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 7, 5), skin);
        hand.position.y = -0.4;
        arm.add(sleeve, hand);
      }
      const leftLeg = new THREE.Group();
      const rightLeg = new THREE.Group();
      leftLeg.position.set(-0.11, 0.64, 0);
      rightLeg.position.set(0.11, 0.64, 0);
      for (const leg of [leftLeg, rightLeg]) {
        const trouser = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.4, 3, 6), pants);
        trouser.position.y = -0.21;
        const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.09, 0.27), sole);
        shoe.position.set(0, -0.44, 0.075);
        leg.add(trouser, shoe);
      }
      group.add(torso, belt, neck, head, hairCap, face, leftArm, rightArm, leftLeg, rightLeg);
      this.ambientGroup.add(group);
      return {
        group,
        kind: actor.kind,
        pedestrianRig: { leftArm, rightArm, leftLeg, rightLeg },
        walkSpeed: actor.speedMetersPerSecond,
      };
    }
    this.ambientGroup.add(group);
    return { group, kind: actor.kind };
  }

  private removeAmbientActor(id: string): void {
    const view = this.ambientActors.get(id);
    if (!view) return;
    this.ambientGroup.remove(view.group);
    view.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (
        object.geometry !== this.remoteBodyGeometry &&
        object.geometry !== this.remoteCabinGeometry &&
        object.geometry !== this.ambientWheelGeometry &&
        object.geometry !== this.ambientHubGeometry
      ) {
        object.geometry.dispose();
      }
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.ambientActors.delete(id);
  }

  private createTrafficControl(control: TrafficControlSnapshot): TrafficControlView {
    const group = new THREE.Group();
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.07, 3.25, 6),
      new THREE.MeshStandardMaterial({ color: '#687b7c', roughness: 0.75 }),
    );
    pole.position.y = 1.62;
    group.add(pole);
    let lamps: THREE.Mesh[] = [];
    if (control.kind === 'traffic-signal') {
      const housing = new THREE.Mesh(
        new THREE.BoxGeometry(0.38, 1.08, 0.3),
        new THREE.MeshStandardMaterial({ color: '#171d21', roughness: 0.38 }),
      );
      housing.position.set(0, 3.14, 0);
      group.add(housing);
      lamps = ['#f04747', '#f7ca54', '#61d98f'].map((color, index) => {
        const material = new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: 0.05,
          roughness: 0.32,
        });
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), material);
        lamp.position.set(0, 3.48 - index * 0.34, 0.17);
        group.add(lamp);
        return lamp;
      });
    } else {
      const sign = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.48, 0),
        new THREE.MeshStandardMaterial({ color: '#d94d49', roughness: 0.68 }),
      );
      sign.position.set(0, 3.02, 0.12);
      group.add(sign);
    }
    this.ambientGroup.add(group);
    return { group, lamps, kind: control.kind };
  }

  private updateTrafficControl(
    view: TrafficControlView,
    state: TrafficControlSnapshot['state'],
  ): void {
    if (view.kind !== 'traffic-signal') return;
    const activeIndex = state === 'red' ? 0 : state === 'yellow' ? 1 : state === 'green' ? 2 : -1;
    view.lamps.forEach((lamp, index) => {
      const material = lamp.material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = index === activeIndex ? 1.8 : 0.035;
    });
  }

  private removeTrafficControl(id: string): void {
    const view = this.trafficControls.get(id);
    if (!view) return;
    this.ambientGroup.remove(view.group);
    view.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.trafficControls.delete(id);
  }

  private positionChunk(chunk: RenderChunk): void {
    const offset = lonLatToLocalMeters(chunk.cell.center, this.origin);
    chunk.group.position.set(offset.x, 0, -offset.y);
  }

  private createCar(vehicleId = 'sedan'): void {
    const definition = getVehicleDefinition(vehicleId);
    const { width, length, height, wheelbase, track, wheelRadius } = definition.dimensions;
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color:
        definition.visual === 'sports-car'
          ? '#e68a4f'
          : definition.visual === 'truck'
            ? '#4b89a4'
            : definition.visual === 'motorbike'
              ? '#e0bd58'
              : '#16bd87',
      roughness: 0.4,
      metalness: 0.14,
    });
    const glassMaterial = new THREE.MeshStandardMaterial({ color: '#183c46', roughness: 0.22 });
    const trimMaterial = new THREE.MeshStandardMaterial({ color: '#d9f6ed', roughness: 0.38 });
    const tireMaterial = new THREE.MeshStandardMaterial({ color: '#15191a', roughness: 0.92 });
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(width, Math.max(0.28, height * 0.34), length),
      bodyMaterial,
    );
    body.position.y = height * 0.2;
    this.car.add(body);
    if (definition.visual !== 'motorbike') {
      const bumperMaterial = new THREE.MeshStandardMaterial({
        color: '#30383b',
        roughness: 0.58,
        metalness: 0.25,
      });
      const grilleMaterial = new THREE.MeshStandardMaterial({ color: '#111719', roughness: 0.82 });
      const plateMaterial = new THREE.MeshStandardMaterial({ color: '#d8e1df', roughness: 0.65 });
      const frontBumper = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.9, 0.14, 0.18),
        bumperMaterial,
      );
      frontBumper.position.set(0, height * 0.12, length * 0.49);
      const rearBumper = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.9, 0.14, 0.18),
        bumperMaterial,
      );
      rearBumper.position.set(0, height * 0.12, -length * 0.49);
      const grille = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.34, 0.18, 0.035),
        grilleMaterial,
      );
      grille.position.set(0, height * 0.24, length * 0.501);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(width * 0.25, 0.12, 0.025), plateMaterial);
      plate.position.set(0, height * 0.2, -length * 0.505);
      const mirrorMaterial = new THREE.MeshStandardMaterial({
        color: '#171f22',
        roughness: 0.34,
        metalness: 0.28,
      });
      const mirrors = [-1, 1].map((side) => {
        const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.12, 0.2), mirrorMaterial);
        mirror.position.set(side * width * 0.52, height * 0.52, length * 0.16);
        return mirror;
      });
      const handleMaterial = new THREE.MeshStandardMaterial({
        color: '#c5d1d1',
        roughness: 0.32,
        metalness: 0.72,
      });
      const handles = [-1, 1].flatMap((side) =>
        [-1, 1].map((end) => {
          const handle = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.035, 0.045), handleMaterial);
          handle.position.set(side * width * 0.39, height * 0.35, end * length * 0.1);
          return handle;
        }),
      );
      this.car.add(frontBumper, rearBumper, grille, plate, ...mirrors, ...handles);
    }

    if (definition.visual === 'motorbike') {
      const tank = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.72, height * 0.22, length * 0.28),
        bodyMaterial,
      );
      tank.position.set(0, height * 0.53, length * 0.04);
      const seat = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.48, height * 0.08, length * 0.34),
        glassMaterial,
      );
      seat.position.set(0, height * 0.49, -length * 0.2);
      this.car.add(tank, seat);
      const engine = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.42, height * 0.28, length * 0.2),
        new THREE.MeshStandardMaterial({ color: '#737d80', roughness: 0.48, metalness: 0.72 }),
      );
      engine.position.set(0, height * 0.3, -length * 0.02);
      const handlebars = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.035, width * 0.72, 8),
        new THREE.MeshStandardMaterial({ color: '#242b2e', roughness: 0.45, metalness: 0.5 }),
      );
      handlebars.rotation.z = Math.PI / 2;
      handlebars.position.set(0, height * 0.77, length * 0.24);
      const riderMaterial = new THREE.MeshStandardMaterial({ color: '#263a4b', roughness: 0.8 });
      const helmetMaterial = new THREE.MeshStandardMaterial({
        color: '#f3d35c',
        roughness: 0.25,
        metalness: 0.12,
      });
      const rider = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.36, 4, 8), riderMaterial);
      rider.position.set(0, height * 0.82, -length * 0.02);
      rider.rotation.x = -0.22;
      const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), helmetMaterial);
      helmet.position.set(0, height * 1.12, length * 0.11);
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.23, 0.065, 0.06),
        new THREE.MeshStandardMaterial({ color: '#18252c', roughness: 0.22, metalness: 0.3 }),
      );
      visor.position.set(0, height * 1.12, length * 0.24);
      const forkMaterial = new THREE.MeshStandardMaterial({
        color: '#b9c2c3',
        roughness: 0.3,
        metalness: 0.7,
      });
      const forks = [-1, 1].map((side) => {
        const fork = new THREE.Mesh(
          new THREE.CylinderGeometry(0.035, 0.045, 0.58, 8),
          forkMaterial,
        );
        fork.position.set(side * width * 0.16, height * 0.34, length * 0.3);
        fork.rotation.x = Math.PI / 2;
        return fork;
      });
      this.car.add(engine, handlebars, rider, helmet, visor, ...forks);
      for (let index = 0; index < 2; index += 1) {
        const wheel = new THREE.Group();
        const tire = new THREE.Mesh(
          new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.16, 14),
          tireMaterial,
        );
        tire.rotation.z = Math.PI / 2;
        wheel.add(tire);
        this.carWheels.push(wheel);
        this.car.add(wheel);
      }
    } else {
      if (definition.visual === 'truck') {
        const cabin = new THREE.Mesh(
          new THREE.BoxGeometry(width * 0.8, height * 0.48, length * 0.34),
          glassMaterial,
        );
        cabin.position.set(0, height * 0.64, length * 0.26);
        const cargo = new THREE.Mesh(
          new THREE.BoxGeometry(width * 0.92, height * 0.38, length * 0.46),
          bodyMaterial,
        );
        cargo.position.set(0, height * 0.53, -length * 0.2);
        this.car.add(cabin, cargo);
      } else {
        const cabinScale = definition.visual === 'sports-car' ? 0.64 : 0.74;
        const cabinHeight = definition.visual === 'sports-car' ? 0.34 : 0.42;
        const cabin = new THREE.Mesh(
          new THREE.BoxGeometry(width * cabinScale, height * cabinHeight, length * 0.43),
          glassMaterial,
        );
        cabin.position.set(0, height * 0.56, -length * 0.035);
        const roof = new THREE.Mesh(
          new THREE.BoxGeometry(width * 0.56, height * 0.07, length * 0.23),
          bodyMaterial,
        );
        roof.position.set(
          0,
          height * (definition.visual === 'sports-car' ? 0.77 : 0.79),
          -length * 0.04,
        );
        this.car.add(cabin, roof);
      }
      for (let index = 0; index < 4; index += 1) {
        const wheel = new THREE.Group();
        const tire = new THREE.Mesh(
          new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.24, 12),
          tireMaterial,
        );
        tire.rotation.z = Math.PI / 2;
        const hub = new THREE.Mesh(
          new THREE.CylinderGeometry(wheelRadius * 0.46, wheelRadius * 0.46, 0.25, 10),
          trimMaterial,
        );
        hub.rotation.z = Math.PI / 2;
        wheel.add(tire, hub);
        this.carWheels.push(wheel);
        this.car.add(wheel);
      }
    }

    const dentMaterial = new THREE.MeshStandardMaterial({
      color: '#303536',
      roughness: 1,
      transparent: true,
      opacity: 0.76,
    });
    for (let index = 0; index < 4; index += 1) {
      const dent = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 5), dentMaterial);
      dent.scale.set(1.4, 0.2, 0.7);
      dent.position.set(
        index % 2 ? width * 0.36 : -width * 0.36,
        height * 0.25,
        index < 2 ? length * 0.34 : -length * 0.34,
      );
      this.dentMeshes.push(dent);
      this.car.add(dent);
    }
    const lightMaterial = new THREE.MeshStandardMaterial({
      color: '#fff1bc',
      emissive: '#d99a3f',
      emissiveIntensity: 0.55,
    });
    const headlight = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.16, 0.12, 0.06),
      lightMaterial,
    );
    const leftLight = headlight.clone();
    leftLight.position.set(-width * 0.32, height * 0.28, length * 0.49);
    const rightLight = headlight.clone();
    rightLight.position.set(width * 0.32, height * 0.28, length * 0.49);
    this.car.add(leftLight, rightLight);
    this.headlightMaterials.push(lightMaterial);
    const beams = [-1, 1].map((side) => {
      const beam = new THREE.SpotLight(0xffe8be, 0, 42, Math.PI / 7, 0.55, 1.8);
      beam.position.set(side * width * 0.3, height * 0.28, length * 0.47);
      beam.target.position.set(side * width * 0.38, 0.05, length * 0.47 + 22);
      this.car.add(beam, beam.target);
      return beam;
    });
    this.headlights.push(...beams);
    const brakeLightMaterial = new THREE.MeshStandardMaterial({
      color: '#5d1012',
      emissive: '#ff1e25',
      emissiveIntensity: 0.28,
      roughness: 0.38,
    });
    const tailLight = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.13, 0.12, 0.055),
      brakeLightMaterial,
    );
    const leftTailLight = tailLight.clone();
    leftTailLight.position.set(-width * 0.34, height * 0.27, -length * 0.49);
    const rightTailLight = tailLight.clone();
    rightTailLight.position.set(width * 0.34, height * 0.27, -length * 0.49);
    this.car.add(leftTailLight, rightTailLight);
    this.brakeLightMaterials.push(brakeLightMaterial);

    this.car.traverse((object) => {
      if (object instanceof THREE.Mesh) object.castShadow = true;
    });
    this.carVehicleId = definition.id;
    void wheelbase;
    void track;
  }

  private ensureCarAppearance(vehicleId: string, damage: number): void {
    if (vehicleId !== this.carVehicleId) {
      this.car.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) material.dispose();
      });
      this.car.clear();
      this.carWheels.length = 0;
      this.dentMeshes.length = 0;
      this.headlightMaterials.length = 0;
      this.headlights.length = 0;
      this.brakeLightMaterials.length = 0;
      this.createCar(vehicleId);
      this.currentDamage = -1;
    }
    const boundedDamage = clamp(damage, 0, 100);
    if (boundedDamage === this.currentDamage) return;
    this.dentMeshes.forEach((dent, index) => {
      dent.visible = boundedDamage >= (index + 1) * 16;
      dent.scale.set(1.4 + boundedDamage * 0.006, 0.2, 0.7 + boundedDamage * 0.003);
    });
    this.currentDamage = boundedDamage;
  }

  private updateRemotePlayers(
    players: readonly RemotePlayerRenderState[],
    state: Readonly<GameState>,
  ): void {
    const localPosition = state.cars[0].position;
    const candidates = players
      .map((player) => {
        const position = lonLatToLocalMeters(player.car.position, state.origin);
        const distance = Math.hypot(position.x - localPosition.x, position.y - localPosition.y);
        return { player, position, distance };
      })
      .filter((candidate) => candidate.distance <= REMOTE_CAR_DRAW_DISTANCE_METERS)
      .sort((left, right) => left.distance - right.distance)
      .slice(0, MAX_REMOTE_CARS);
    const visibleIds = new Set(candidates.map(({ player }) => player.id));

    for (const { player, position, distance } of candidates) {
      let view = this.remoteCars.get(player.id);
      const vehicleId = player.car.vehicleId ?? 'sedan';
      if (view && view.vehicleId !== vehicleId) {
        this.removeRemoteCar(player.id);
        view = undefined;
      }
      if (!view) {
        view = this.createRemoteCar(player.id, player.handle, vehicleId);
        this.remoteCars.set(player.id, view);
      }
      view.handle = player.handle;
      view.label.textContent = player.handle;
      view.label.setAttribute('aria-label', `Nearby driver ${player.handle}`);
      view.group.position.set(position.x, player.car.altitudeMeters, -position.y);
      view.group.rotation.y = Math.PI - player.car.headingRadians;
      view.group.visible = distance <= REMOTE_CAR_DRAW_DISTANCE_METERS;
      view.label.hidden = distance > REMOTE_LABEL_DISTANCE_METERS;
      if (view.label.hidden) continue;

      const labelPosition = new THREE.Vector3(
        position.x,
        player.car.altitudeMeters + 2.5,
        -position.y,
      ).project(this.camera);
      const onScreen =
        labelPosition.z >= -1 &&
        labelPosition.z <= 1 &&
        Math.abs(labelPosition.x) <= 1.05 &&
        Math.abs(labelPosition.y) <= 1.05;
      view.label.hidden = !onScreen;
      if (onScreen) {
        view.label.style.left = `${((labelPosition.x + 1) * 0.5 * this.container.clientWidth).toFixed(1)}px`;
        view.label.style.top = `${((1 - labelPosition.y) * 0.5 * this.container.clientHeight).toFixed(1)}px`;
      }
    }

    for (const id of this.remoteCars.keys()) {
      if (!visibleIds.has(id)) this.removeRemoteCar(id);
    }
  }

  private createRemoteCar(id: string, handle: string, vehicleId: string): RemoteCarView {
    const group = new THREE.Group();
    const visual = getVehicleDefinition(vehicleId).visual;
    const body = new THREE.Mesh(this.remoteBodyGeometry, this.remoteBodyMaterial);
    body.position.y = 0.02;
    const cabin = new THREE.Mesh(this.remoteCabinGeometry, this.remoteCabinMaterial);
    cabin.position.set(0, 0.5, -0.05);
    if (visual === 'truck') group.scale.set(1.12, 1.2, 1.42);
    if (visual === 'sports-car') group.scale.set(0.94, 0.82, 1.12);
    if (visual === 'motorbike') group.scale.set(0.48, 0.8, 0.68);
    group.add(body, cabin);
    this.remoteGroup.add(group);

    const label = document.createElement('div');
    label.className = 'player-label';
    label.dataset.playerId = id;
    label.textContent = handle;
    label.setAttribute('aria-label', `Nearby driver ${handle}`);
    this.playerLabelLayer.append(label);
    return { group, label, handle, vehicleId };
  }

  private removeRemoteCar(id: string): void {
    const view = this.remoteCars.get(id);
    if (!view) return;
    this.remoteGroup.remove(view.group);
    view.label.remove();
    this.remoteCars.delete(id);
  }

  updatePursuit(police: readonly PoliceUnitState[], origin: LonLat, wantedLevel: number): void {
    this.origin = { ...origin };
    const visibleIds = new Set<string>();
    for (const unit of police) {
      const position = lonLatToLocalMeters(unit.position, origin);
      const distance = Math.hypot(position.x, position.y);
      if (distance > SIREN_SIGHT_METERS) continue;
      visibleIds.add(unit.id);
      let view = this.policeViews.get(unit.id);
      if (!view) {
        view = this.createPoliceCar();
        this.policeViews.set(unit.id, view);
      }
      view.targetX = position.x;
      view.targetZ = -position.y;
      view.heading = unit.headingRadians;
      const disabled = unit.mode === 'disabled' || unit.damage >= 100;
      view.group.visible = !disabled || unit.damage < 100;
      view.lightRed.emissiveIntensity = disabled ? 0.05 : 1.6;
      view.lightBlue.emissiveIntensity = disabled ? 0.05 : 1.6;
    }
    for (const id of [...this.policeViews.keys()]) {
      if (!visibleIds.has(id)) {
        const view = this.policeViews.get(id);
        if (view) this.policeGroup.remove(view.group);
        view?.group.traverse((object) => {
          if (object instanceof THREE.Mesh) object.geometry.dispose();
        });
        this.policeViews.delete(id);
      }
    }
    this.wantedLevel = wantedLevel;
  }

  triggerExplosion(): void {
    this.explosionActiveUntil = performance.now() + 1_400;
    const center = this.car.position.clone();
    for (let index = 0; index < MAX_EXPLOSION_SPARKS; index += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 4 + Math.random() * 14;
      this.sparkPuffs.push({
        position: center.clone().add(new THREE.Vector3(0, 0.8, 0)),
        velocity: new THREE.Vector3(
          Math.cos(angle) * speed,
          4 + Math.random() * 9,
          Math.sin(angle) * speed,
        ),
        ageSeconds: 0,
        lifetimeSeconds: 0.7 + Math.random() * 0.7,
        sizeMeters: 0.5 + Math.random() * 0.9,
        color: new THREE.Color().setHSL(0.06 + Math.random() * 0.06, 0.95, 0.55),
      });
    }
  }

  private static createPuffGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array((MAX_SMOKE_PUFFS + MAX_EXPLOSION_SPARKS) * 3);
    const colors = new Float32Array((MAX_SMOKE_PUFFS + MAX_EXPLOSION_SPARKS) * 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geometry;
  }

  private static createPuffMaterial(): THREE.PointsMaterial {
    return new THREE.PointsMaterial({
      size: 1.6,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      vertexColors: true,
      sizeAttenuation: true,
    });
  }

  private createPoliceCar(): PoliceCarView {
    const group = new THREE.Group();
    const body = new THREE.Mesh(this.policeBodyGeometry, this.policeBodyMaterial);
    body.position.y = 0.32;
    const stripe = new THREE.Mesh(this.policeBarGeometry, this.policeAccentMaterial);
    stripe.scale.set(1.4, 1.1, 1.9);
    stripe.position.set(0, 0.33, 0.2);
    const cabin = new THREE.Mesh(this.policeCabinGeometry, this.policeAccentMaterial);
    cabin.position.set(0, 0.85, -0.1);
    const lightRed = new THREE.MeshStandardMaterial({
      color: '#2a0505',
      emissive: new THREE.Color('#ff2a2a'),
      emissiveIntensity: 1.6,
      roughness: 0.4,
    });
    const lightBlue = new THREE.MeshStandardMaterial({
      color: '#050a2a',
      emissive: new THREE.Color('#2a6aff'),
      emissiveIntensity: 1.6,
      roughness: 0.4,
    });
    const lampLeft = new THREE.Mesh(this.policeBarGeometry, lightRed);
    lampLeft.position.set(-0.32, 1.16, -0.1);
    lampLeft.scale.set(0.55, 1, 1);
    const lampRight = new THREE.Mesh(this.policeBarGeometry, lightBlue);
    lampRight.position.set(0.32, 1.16, -0.1);
    lampRight.scale.set(0.55, 1, 1);
    group.add(body, stripe, cabin, lampLeft, lampRight);
    this.policeGroup.add(group);
    return { group, lightRed, lightBlue, targetX: 0, targetZ: 0, heading: 0 };
  }

  private updatePoliceCars(deltaSeconds: number, elapsedSeconds: number): void {
    const blend = 1 - Math.exp(-Math.max(0, deltaSeconds) * 4.5);
    const flashPhase = Math.sin(elapsedSeconds * Math.PI * 2 * POLICE_LIGHT_FLASH_HZ) >= 0;
    for (const view of this.policeViews.values()) {
      const position = view.group.position;
      position.x += (view.targetX - position.x) * blend;
      position.z += (view.targetZ - position.z) * blend;
      view.group.rotation.y = Math.PI - view.heading;
      if (view.group.visible) {
        view.lightRed.emissiveIntensity = flashPhase ? 2.4 : 0.15;
        view.lightBlue.emissiveIntensity = flashPhase ? 0.15 : 2.4;
      }
    }
  }

  private updateParticles(deltaSeconds: number): void {
    const geometry = this.smokeParticles.geometry;
    const positionAttribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    const colorAttribute = geometry.getAttribute('color') as THREE.BufferAttribute;
    let index = 0;
    const writePuff = (puff: Puff, sink: number): void => {
      puff.ageSeconds += deltaSeconds;
      puff.position.addScaledVector(puff.velocity, deltaSeconds);
      puff.velocity.multiplyScalar(1 - Math.min(1, deltaSeconds * 1.6));
      puff.velocity.y += sink * deltaSeconds;
      if (puff.ageSeconds >= puff.lifetimeSeconds || index >= positionAttribute.count) return;
      const fade = 1 - puff.ageSeconds / puff.lifetimeSeconds;
      positionAttribute.setXYZ(index, puff.position.x, puff.position.y, puff.position.z);
      colorAttribute.setXYZ(index, puff.color.r * fade, puff.color.g * fade, puff.color.b * fade);
      index += 1;
    };
    this.smokePuffs.slice().forEach((puff, puffIndex) => {
      if (puff.ageSeconds >= puff.lifetimeSeconds) {
        this.smokePuffs.splice(puffIndex, 1);
        return;
      }
      writePuff(puff, 1.4);
    });
    this.sparkPuffs.slice().forEach((puff, puffIndex) => {
      if (puff.ageSeconds >= puff.lifetimeSeconds) {
        this.sparkPuffs.splice(puffIndex, 1);
        return;
      }
      writePuff(puff, -7.5);
    });
    for (let rest = index; rest < positionAttribute.count; rest += 1) {
      positionAttribute.setXYZ(rest, 0, -500, 0);
    }
    positionAttribute.needsUpdate = true;
    colorAttribute.needsUpdate = true;
    this.smokeParticles.visible = index > 0;
  }

  private spawnEngineSmoke(origin: THREE.Vector3, damage: number): void {
    const intensity = engineSmokeIntensity(damage);
    if (intensity <= 0) return;
    if (Math.random() > intensity * 0.55) return;
    if (this.smokePuffs.length >= MAX_SMOKE_PUFFS) return;
    this.smokePuffs.push({
      position: origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.95, 0.4)),
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 0.8,
        1.1 + Math.random(),
        (Math.random() - 0.5) * 0.8,
      ),
      ageSeconds: 0,
      lifetimeSeconds: 1.1 + Math.random() * 0.8,
      sizeMeters: 0.9 + intensity * 0.8,
      color: new THREE.Color(intensity > 0.75 ? 0x222222 : 0x8a8a8a),
    });
  }
  private spawnTireSmoke(origin: THREE.Vector3, axle: 'front' | 'rear', intensity: number): void {
    if (intensity <= 0) return;
    if (Math.random() > intensity * 0.8) return;
    if (this.smokePuffs.length >= MAX_SMOKE_PUFFS) return;
    const localZ = axle === 'rear' ? -1.35 : 1.35;
    for (const localX of [-0.78, 0.78]) {
      if (this.smokePuffs.length >= MAX_SMOKE_PUFFS) break;
      this.smokePuffs.push({
        position: origin
          .clone()
          .add(new THREE.Vector3(localX, 0.3, localZ).applyQuaternion(this.car.quaternion)),
        velocity: new THREE.Vector3(
          (Math.random() - 0.5) * 1.2,
          0.6 + Math.random() * 0.8,
          (Math.random() - 0.5) * 1.2,
        ),
        ageSeconds: 0,
        lifetimeSeconds: 0.7 + Math.random() * 0.6,
        sizeMeters: 0.7 + intensity * 0.9,
        color: new THREE.Color(0xb9bec4),
      });
    }
  }

  private updateWheels(wheels: GameState['cars'][number]['wheels']): void {
    for (let index = 0; index < this.carWheels.length; index += 1) {
      const state = wheels[index];
      if (!state) continue;
      const wheel = this.carWheels[index];
      wheel.position.set(state.position.x, state.position.y, state.position.z);
      wheel.rotation.set(state.rotationRadians, state.steeringRadians, 0);
    }
  }

  private updateBrakeLights(): void {
    const intensity = 0.28 + this.brakeInput * 2.4;
    for (const material of this.brakeLightMaterials) material.emissiveIntensity = intensity;
  }

  private updatePedestrianAnimations(elapsedSeconds: number): void {
    for (const [id, view] of this.ambientActors) {
      const rig = view.pedestrianRig;
      if (!rig) continue;
      if (view.impactPose && view.hitAtSeconds !== undefined) {
        const age = Math.max(0, elapsedSeconds - view.hitAtSeconds);
        const impact = view.impactPose;
        const fall = easeOutCubic(clamp(age / 0.32, 0, 1));
        const travel =
          Math.min(1.9, impact.speedMetersPerSecond * 0.045) * easeOutCubic(clamp(age / 0.2, 0, 1));
        const sidePush = impact.side * 0.22 * fall;
        view.group.position.set(
          impact.startPosition.x +
            Math.sin(impact.headingRadians) * travel +
            Math.cos(impact.headingRadians) * sidePush,
          0.02 + (age < 0.24 ? Math.sin((age / 0.24) * Math.PI) * 0.18 : 0),
          impact.startPosition.z -
            Math.cos(impact.headingRadians) * travel +
            Math.sin(impact.headingRadians) * sidePush,
        );
        view.group.rotation.z = impact.side * 1.35 * fall;
        const opacity = age < 0.42 ? 1 : 1 - clamp((age - 0.42) / 0.72, 0, 1);
        for (const material of view.fadeMaterials ?? []) material.opacity = opacity;
        if (age >= 1.14) view.group.visible = false;
        continue;
      }
      const phase =
        elapsedSeconds * clamp(view.walkSpeed ?? 1.2, 0.7, 2.2) * 3.1 +
        (hashString(id) % 100) * 0.03;
      rig.leftArm.rotation.x = Math.sin(phase + Math.PI) * 0.3;
      rig.rightArm.rotation.x = Math.sin(phase) * 0.3;
      rig.leftLeg.rotation.x = Math.sin(phase) * 0.42;
      rig.rightLeg.rotation.x = Math.sin(phase + Math.PI) * 0.42;
    }
  }

  private updateDayNight(elapsedSeconds: number, target: THREE.Vector3): void {
    const phase = ((elapsedSeconds % 600) / 600) * Math.PI * 2;
    const daylight = clamp((Math.sin(phase + Math.PI / 2) + 0.12) / 0.82, 0.08, 1);
    const dusk = clamp(1 - Math.abs(daylight - 0.38) / 0.34, 0, 1);
    const night = 1 - daylight;
    this.currentSky.copy(COLORS.skyNight).lerp(COLORS.skyDay, daylight);
    this.currentSky.lerp(new THREE.Color('#e18c72'), dusk * 0.28);
    this.scene.background = this.currentSky;
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.color.copy(this.currentSky);
    this.ambientLight.intensity = 0.32 + daylight * 0.9;
    this.sun.color.set('#fff0c5').lerp(new THREE.Color('#ff9a67'), dusk * 0.68);
    this.sun.intensity = 0.1 + daylight * 2.2;
    COLORS.building.emissiveIntensity = Math.pow(night, 1.7) * 1.25;
    for (const material of this.headlightMaterials) {
      material.emissiveIntensity = 0.04 + Math.pow(night, 1.3) * 3.2;
    }
    for (const headlight of this.headlights) headlight.intensity = Math.pow(night, 1.3) * 18;
    this.sun.target.position.copy(target);
    this.sun.position.set(
      target.x + Math.cos(phase) * 550,
      target.y + 70 + daylight * 620,
      target.z + Math.sin(phase) * 500,
    );
  }

  private updateRoadLabelVisibility(player: GameState['cars'][number]): void {
    const playerX = player.position.x;
    const playerZ = -player.position.y;
    const minimumDistanceSquared = 32 * 32;
    const maximumDistanceSquared = 260 * 260;
    for (const chunk of this.chunks.values()) {
      const offsetX = chunk.group.position.x;
      const offsetZ = chunk.group.position.z;
      for (const label of chunk.roadLabels) {
        const x = offsetX + label.position.x - playerX;
        const z = offsetZ + label.position.z - playerZ;
        const distanceSquared = x * x + z * z;
        label.visible =
          distanceSquared > minimumDistanceSquared && distanceSquared < maximumDistanceSquared;
      }
    }
  }

  private updateDebugOverlay(): void {
    if (!this.debugVisible) return;
    const now = performance.now();
    this.framesSinceDebug += 1;
    if (now - this.lastDebugAt < 250) return;
    const delta = now - this.lastDebugAt;
    this.fps = delta > 0 ? (this.framesSinceDebug * 1_000) / delta : 0;
    this.framesSinceDebug = 0;
    this.lastDebugAt = now;
    const info = this.renderer.info.render;
    this.debugOverlay.textContent = [
      `FPS ${this.fps.toFixed(0)}  ·  Draw calls ${info.calls}`,
      `Triangles ${info.triangles.toLocaleString()}  ·  Chunks ${this.streamStats.active} active / ${this.physicsChunkCount} colliders`,
      `Loading ${this.streamStats.loading}  ·  Queued ${this.streamStats.queued}  ·  z14`,
      `Camera ${this.cameraMode} · F3 hides this panel`,
    ].join('\n');
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }
}

function createStreetLabel(text: string, x: number, z: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  if (context) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'rgba(12, 28, 36, 0.9)';
    context.strokeStyle = 'rgba(202, 235, 223, 0.82)';
    context.lineWidth = 4;
    context.beginPath();
    context.roundRect(5, 5, canvas.width - 10, canvas.height - 10, 22);
    context.fill();
    context.stroke();
    context.font = '700 34px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = '#f4f7ef';
    context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 32);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.position.set(x, 3.2, z);
  sprite.scale.set(clamp(text.length * 0.72, 11, 25), 2.4, 1);
  sprite.renderOrder = 8;
  return sprite;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function vertexAt(data: ChunkGeometry['greens'], vertexIndex: number): THREE.Vector3 {
  const offset = vertexIndex * 3;
  return new THREE.Vector3(
    data.positions[offset] ?? 0,
    data.positions[offset + 1] ?? 0,
    data.positions[offset + 2] ?? 0,
  );
}

export function pointInsideMesh(x: number, z: number, data: ChunkGeometry['roads']): boolean {
  const { positions, indices } = data;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const first = indices[index]! * 3;
    const second = indices[index + 1]! * 3;
    const third = indices[index + 2]! * 3;
    const ax = positions[first] ?? 0;
    const az = positions[first + 2] ?? 0;
    const bx = positions[second] ?? 0;
    const bz = positions[second + 2] ?? 0;
    const cx = positions[third] ?? 0;
    const cz = positions[third + 2] ?? 0;
    const firstSide = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
    const secondSide = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
    const thirdSide = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    const hasNegative = firstSide < 0 || secondSide < 0 || thirdSide < 0;
    const hasPositive = firstSide > 0 || secondSide > 0 || thirdSide > 0;
    if (!(hasNegative && hasPositive)) return true;
  }
  return false;
}

function seededRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let mixed = value;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}
function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pedestrianColor(id: string): string {
  const palette = ['#ffd166', '#ef476f', '#06d6a0', '#a78bfa', '#f4a261', '#66c7f4'];
  return palette[hashString(id) % palette.length] ?? '#ffd166';
}

function pedestrianPantsColor(id: string): string {
  const palette = ['#33495d', '#4b4540', '#394d45', '#4a4256', '#5b4742', '#40556a'];
  return palette[(hashString(id) >>> 4) % palette.length] ?? '#33495d';
}

function pedestrianSkinColor(id: string): string {
  const palette = ['#f0c8a5', '#d7a783', '#bd8668', '#f4d3b0', '#a96f55', '#e3b28e'];
  return palette[(hashString(id) >>> 8) % palette.length] ?? '#d7a783';
}

function pedestrianHairColor(id: string): string {
  const palette = ['#31251f', '#47352b', '#17191c', '#775b3a', '#b4a17b', '#3d3f42'];
  return palette[(hashString(id) >>> 12) % palette.length] ?? '#31251f';
}

function easeOutCubic(value: number): number {
  const bounded = clamp(value, 0, 1);
  return 1 - Math.pow(1 - bounded, 3);
}
