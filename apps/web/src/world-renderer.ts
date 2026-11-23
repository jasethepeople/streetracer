import * as THREE from 'three';
import type { GameState, LonLat } from '@openstreet-racer/shared';
import type { ChunkGeometry, TileCell } from '@openstreet-racer/world';
import { lonLatToLocalMeters } from '@openstreet-racer/world';
import type { ChunkSink } from './chunk-streamer';
import type { RemotePlayerRenderState } from './remote-player-store';

interface RenderChunk {
  cell: TileCell;
  group: THREE.Group;
}

interface RemoteCarView {
  readonly group: THREE.Group;
  readonly label: HTMLDivElement;
  handle: string;
}

export interface StreamStats {
  active: number;
  loading: number;
  queued: number;
}

const MAX_PIXEL_RATIO = 1.25;
const MAX_REMOTE_CARS = 48;
const REMOTE_CAR_DRAW_DISTANCE_METERS = 4_500;
const REMOTE_LABEL_DISTANCE_METERS = 1_800;
const COLORS = {
  skyDay: new THREE.Color('#94c9e3'),
  skyNight: new THREE.Color('#091322'),
  ground: new THREE.MeshStandardMaterial({
    color: '#747b62',
    roughness: 1,
    side: THREE.DoubleSide,
  }),
  road: new THREE.MeshStandardMaterial({
    color: '#30363a',
    roughness: 0.92,
    side: THREE.DoubleSide,
  }),
  markings: new THREE.MeshStandardMaterial({
    color: '#e7d27b',
    roughness: 0.8,
    side: THREE.DoubleSide,
  }),
  building: new THREE.MeshStandardMaterial({
    color: '#b6b1a8',
    roughness: 0.9,
    side: THREE.DoubleSide,
  }),
  green: new THREE.MeshStandardMaterial({ color: '#53704a', roughness: 1, side: THREE.DoubleSide }),
  water: new THREE.MeshStandardMaterial({
    color: '#287fa0',
    roughness: 0.65,
    side: THREE.DoubleSide,
  }),
};

export class WorldRenderer implements ChunkSink {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(66, 1, 0.1, 3_000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new THREE.Group();
  private readonly car = new THREE.Group();
  private readonly carWheels: THREE.Group[] = [];
  private readonly remoteCars = new Map<string, RemoteCarView>();
  private readonly remoteGroup = new THREE.Group();
  private readonly remoteBodyGeometry = new THREE.BoxGeometry(1.8, 0.52, 3.6);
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
  private readonly chunks = new Map<string, RenderChunk>();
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
  private cameraMode: 'chase' | 'hood' = 'chase';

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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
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
    this.scene.add(this.world, this.remoteGroup, this.ambientLight, this.sun, this.sun.target);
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

  addChunk(cell: TileCell, geometry: ChunkGeometry): void {
    this.removeChunk(cell.key);
    const group = new THREE.Group();
    this.addSurface(group, geometry.ground, COLORS.ground);
    this.addSurface(group, geometry.greens, COLORS.green);
    this.addSurface(group, geometry.waters, COLORS.water);
    this.addSurface(group, geometry.roads, COLORS.road);
    this.addSurface(group, geometry.markings, COLORS.markings);
    this.addSurface(group, geometry.buildings, COLORS.building);
    const chunk = { cell, group };
    this.positionChunk(chunk);
    this.world.add(group);
    this.chunks.set(cell.key, chunk);
  }

  removeChunk(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.world.remove(chunk.group);
    chunk.group.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
    });
    this.chunks.delete(key);
  }

  render(
    state: Readonly<GameState>,
    elapsedSeconds: number,
    deltaSeconds: number,
    remotePlayers: readonly RemotePlayerRenderState[] = [],
  ): void {
    const player = state.cars[0];
    const target = new THREE.Vector3(player.position.x, player.altitudeMeters, -player.position.y);
    this.car.position.copy(target);
    this.car.rotation.set(0, Math.PI - player.headingRadians, 0);
    this.updateWheels(player.wheels);
    const hoodView = this.cameraMode === 'hood';
    const localCameraOffset = hoodView
      ? new THREE.Vector3(0, 1.22, 1.08)
      : new THREE.Vector3(0, 5.2, -11.5);
    const cameraTarget = target.clone().add(localCameraOffset.applyQuaternion(this.car.quaternion));
    const lookAtTarget = hoodView
      ? target.clone().add(new THREE.Vector3(0, 1.05, 18).applyQuaternion(this.car.quaternion))
      : target.clone().add(new THREE.Vector3(0, 0.55, 0));
    const blend = 1 - Math.exp(-Math.max(0, deltaSeconds) * 5.5);
    if (this.lastCameraPosition.lengthSq() === 0) this.lastCameraPosition.copy(cameraTarget);
    this.lastCameraPosition.lerp(cameraTarget, blend);
    this.camera.position.copy(this.lastCameraPosition);
    this.camera.lookAt(lookAtTarget);
    this.updateRemotePlayers(remotePlayers, state);
    this.updateDayNight(elapsedSeconds, target);
    this.renderer.render(this.scene, this.camera);
    this.updateDebugOverlay();
  }

  setStreamStats(stats: StreamStats, physicsChunkCount: number): void {
    this.streamStats = stats;
    this.physicsChunkCount = physicsChunkCount;
  }

  setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugOverlay.hidden = !visible;
  }

  toggleCameraMode(): 'chase' | 'hood' {
    this.cameraMode = this.cameraMode === 'chase' ? 'hood' : 'chase';
    this.lastCameraPosition.set(0, 0, 0);
    return this.cameraMode;
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    for (const key of [...this.chunks.keys()]) this.removeChunk(key);
    for (const id of [...this.remoteCars.keys()]) this.removeRemoteCar(id);
    this.remoteBodyGeometry.dispose();
    this.remoteCabinGeometry.dispose();
    this.remoteBodyMaterial.dispose();
    this.remoteCabinMaterial.dispose();
    this.renderer.dispose();
    for (const material of [
      COLORS.ground,
      COLORS.road,
      COLORS.markings,
      COLORS.building,
      COLORS.green,
      COLORS.water,
    ]) {
      material.dispose();
    }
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
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }

  private positionChunk(chunk: RenderChunk): void {
    const offset = lonLatToLocalMeters(chunk.cell.center, this.origin);
    chunk.group.position.set(offset.x, 0, -offset.y);
  }

  private createCar(): void {
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: '#16bd87',
      roughness: 0.38,
      metalness: 0.16,
    });
    const glassMaterial = new THREE.MeshStandardMaterial({
      color: '#183c46',
      roughness: 0.2,
      metalness: 0.05,
    });
    const trimMaterial = new THREE.MeshStandardMaterial({
      color: '#d9f6ed',
      roughness: 0.34,
      metalness: 0.1,
    });
    const tireMaterial = new THREE.MeshStandardMaterial({ color: '#15191a', roughness: 0.92 });
    const lightMaterial = new THREE.MeshStandardMaterial({
      color: '#fff1bc',
      emissive: '#d99a3f',
      emissiveIntensity: 0.55,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.52, 3.85), bodyMaterial);
    body.position.y = 0.02;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.62, 1.78), glassMaterial);
    cabin.position.set(0, 0.51, -0.05);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.1, 1.06), bodyMaterial);
    roof.position.set(0, 0.86, -0.08);
    const frontTrim = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.12, 0.08), trimMaterial);
    frontTrim.position.set(0, 0.13, 1.94);
    const rearTrim = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.1, 0.08), trimMaterial);
    rearTrim.position.set(0, 0.16, -1.94);
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.06), lightMaterial);
    const leftLight = headlight.clone();
    leftLight.position.set(-0.62, 0.2, 1.96);
    const rightLight = headlight.clone();
    rightLight.position.set(0.62, 0.2, 1.96);
    this.car.add(body, cabin, roof, frontTrim, rearTrim, leftLight, rightLight);

    for (let index = 0; index < 4; index += 1) {
      const wheel = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.24, 12), tireMaterial);
      tire.rotation.z = Math.PI / 2;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.25, 10), trimMaterial);
      hub.rotation.z = Math.PI / 2;
      wheel.add(tire, hub);
      this.carWheels.push(wheel);
      this.car.add(wheel);
    }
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
      if (!view) {
        view = this.createRemoteCar(player.id, player.handle);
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

  private createRemoteCar(id: string, handle: string): RemoteCarView {
    const group = new THREE.Group();
    const body = new THREE.Mesh(this.remoteBodyGeometry, this.remoteBodyMaterial);
    body.position.y = 0.02;
    const cabin = new THREE.Mesh(this.remoteCabinGeometry, this.remoteCabinMaterial);
    cabin.position.set(0, 0.5, -0.05);
    group.add(body, cabin);
    this.remoteGroup.add(group);

    const label = document.createElement('div');
    label.className = 'player-label';
    label.dataset.playerId = id;
    label.textContent = handle;
    label.setAttribute('aria-label', `Nearby driver ${handle}`);
    this.playerLabelLayer.append(label);
    return { group, label, handle };
  }

  private removeRemoteCar(id: string): void {
    const view = this.remoteCars.get(id);
    if (!view) return;
    this.remoteGroup.remove(view.group);
    view.label.remove();
    this.remoteCars.delete(id);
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

  private updateDayNight(elapsedSeconds: number, target: THREE.Vector3): void {
    const phase = ((elapsedSeconds % 600) / 600) * Math.PI * 2;
    const daylight = clamp((Math.sin(phase + Math.PI / 2) + 0.12) / 0.82, 0.08, 1);
    this.currentSky.copy(COLORS.skyNight).lerp(COLORS.skyDay, daylight);
    this.scene.background = this.currentSky;
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.color.copy(this.currentSky);
    this.ambientLight.intensity = 0.34 + daylight * 0.84;
    this.sun.intensity = 0.12 + daylight * 2.15;
    this.sun.target.position.copy(target);
    this.sun.position.set(
      target.x + Math.cos(phase) * 550,
      target.y + 70 + daylight * 620,
      target.z + Math.sin(phase) * 500,
    );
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

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
