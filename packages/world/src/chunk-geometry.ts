import earcut from 'earcut';
import type { LonLat } from '@openstreet-racer/shared';
import { lonLatToLocalMeters } from './geo';
import type { TileCell } from './tiles';

export const MAX_CHUNK_TRIANGLES = 15_000;

export type WorldPosition = readonly [longitude: number, latitude: number];
export type WorldGeometry =
  | { readonly type: 'LineString'; readonly coordinates: readonly WorldPosition[] }
  | {
      readonly type: 'MultiLineString';
      readonly coordinates: readonly (readonly WorldPosition[])[];
    }
  | { readonly type: 'Polygon'; readonly coordinates: readonly (readonly WorldPosition[])[] }
  | {
      readonly type: 'MultiPolygon';
      readonly coordinates: readonly (readonly (readonly WorldPosition[])[])[];
    }
  | {
      readonly type: 'Point' | 'MultiPoint' | 'GeometryCollection';
      readonly coordinates?: unknown;
    };

export interface WorldFeature {
  readonly id: string;
  readonly layer: string;
  readonly properties: Readonly<Record<string, string | number | boolean | null>>;
  readonly geometry: WorldGeometry;
}

export interface ChunkMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  /** Per-vertex RGB (0-1), present when the mesh carries vertex colors. */
  readonly colors?: Float32Array;
  /** Per-vertex UV pairs, present when the mesh is texture-mapped. */
  readonly uvs?: Float32Array;
}

export interface RoadLabel {
  readonly text: string;
  readonly x: number;
  readonly z: number;
}

export interface ChunkGeometry {
  readonly ground: ChunkMeshData;
  readonly roads: ChunkMeshData;
  readonly markings: ChunkMeshData;
  readonly sidewalks: ChunkMeshData;
  readonly buildings: ChunkMeshData;
  readonly greens: ChunkMeshData;
  readonly waters: ChunkMeshData;
  readonly roadLabels: readonly RoadLabel[];
  readonly triangles: number;
}

type RGB = readonly [number, number, number];

interface MeshBuilder {
  positions: number[];
  indices: number[];
  colors: number[];
  uvs: number[];
}

export function createChunkGeometry(
  cell: Pick<TileCell, 'center' | 'halfSizeMeters'>,
  features: readonly WorldFeature[],
  triangleLimit = MAX_CHUNK_TRIANGLES,
): ChunkGeometry {
  const limit = Math.max(2, Math.min(MAX_CHUNK_TRIANGLES, Math.trunc(triangleLimit)));
  const meshes = {
    ground: builder(),
    roads: builder(),
    markings: builder(),
    sidewalks: builder(),
    buildings: builder(),
    greens: builder(),
    waters: builder(),
  };
  const roadBudget = Math.floor((limit - 2) * 0.42);
  const buildingBudget = Math.floor((limit - 2) * 0.3);
  const markingBudget = Math.floor((limit - 2) * 0.12);
  const sidewalkBudget = Math.floor((limit - 2) * 0.1);
  let roadTriangles = 0;
  let markingTriangles = 0;
  let buildingTriangles = 0;
  let sidewalkTriangles = 0;
  const half = cell.halfSizeMeters;
  const groundTextureSpan = Math.max(1, Math.round((half * 2) / 48));
  const groundBase = addQuad(
    meshes.ground,
    [-half, -half],
    [-half, half],
    [half, half],
    [half, -half],
    -0.12,
    undefined,
    [
      [0, 0],
      [0, groundTextureSpan],
      [groundTextureSpan, groundTextureSpan],
      [groundTextureSpan, 0],
    ],
  );
  const polygonFeatures = features.filter((feature) => isPolygonGeometry(feature.geometry));
  const roadFeatures = features.filter((feature) => feature.layer === 'transportation');
  const roadLabels: RoadLabel[] = [];
  const seenRoadLabels = new Set<string>();

  for (const feature of roadFeatures) {
    if (roadLabels.length < 3) {
      const label = roadLabelFor(feature, cell.center, half);
      const key = label?.text.toLocaleLowerCase('en-US');
      if (label && key && !seenRoadLabels.has(key)) {
        roadLabels.push(label);
        seenRoadLabels.add(key);
      }
    }
    if (roadTriangles >= roadBudget) break;
    const width = roadWidthMeters(feature.properties);
    const roadClass = stringValue(feature.properties.class ?? feature.properties.subclass);
    const markRoad = shouldMarkRoad(roadClass, feature.properties);
    for (const line of lineParts(feature.geometry)) {
      const points = localPoints(line, cell.center, half);
      let lineDistance = 0;
      for (
        let index = 0;
        index + 1 < points.length && roadTriangles + 2 <= roadBudget;
        index += 1
      ) {
        const first = points[index];
        const second = points[index + 1];
        const dx = second[0] - first[0];
        const dz = second[1] - first[1];
        const length = Math.hypot(dx, dz);
        if (length < 0.15) continue;
        const offsetX = (-dz / length) * width * 0.5;
        const offsetZ = (dx / length) * width * 0.5;
        const u0 = lineDistance / 4;
        const u1 = (lineDistance + length) / 4;
        const v = width / 4;
        roadTriangles += addQuad(
          meshes.roads,
          [first[0] + offsetX, first[1] + offsetZ],
          [first[0] - offsetX, first[1] - offsetZ],
          [second[0] - offsetX, second[1] - offsetZ],
          [second[0] + offsetX, second[1] + offsetZ],
          -0.025,
          undefined,
          [
            [u0, 0],
            [u0, v],
            [u1, v],
            [u1, 0],
          ],
        );
        lineDistance += length;
      }
      if (!markRoad) continue;
      if (markingTriangles + 2 <= markingBudget) {
        markingTriangles += addDashedCenterLine(
          meshes.markings,
          points,
          markingBudget - markingTriangles,
        );
      }
      const edgeSpend = Math.min(markingBudget - markingTriangles, 4096);
      if (edgeSpend >= 8 && width >= 5.5) {
        const spent = addEdgeLines(meshes.markings, points, width, edgeSpend);
        markingTriangles += spent;
      }
      const lanes = finiteNumber(feature.properties.lanes) ?? 0;
      const laneSpend = Math.min(markingBudget - markingTriangles, 4096);
      if (laneSpend >= 8 && lanes >= 3 && width >= 8) {
        const spent = addLaneDashes(meshes.markings, points, width, lanes, laneSpend);
        markingTriangles += spent;
      }
      if (shouldHaveSidewalk(roadClass) && sidewalkTriangles + 4 <= sidewalkBudget) {
        const spent = addSidewalks(
          meshes.sidewalks,
          points,
          width,
          sidewalkBudget - sidewalkTriangles,
        );
        sidewalkTriangles += spent;
      }
    }
  }

  let triangles = groundBase + roadTriangles + markingTriangles + sidewalkTriangles;
  const prioritizedPolygons = [
    ...polygonFeatures.filter((feature) => feature.layer === 'building'),
    ...polygonFeatures.filter((feature) => feature.layer !== 'building'),
  ];

  for (const feature of prioritizedPolygons) {
    if (triangles >= limit) break;
    const polygons = polygonParts(feature.geometry);
    if (feature.layer === 'building') {
      const height = buildingHeight(feature.properties, feature.id);
      const minHeight = buildingMinHeight(feature.properties, height);
      const wall = buildingColor(feature.id, height);
      const roof = scaleColor(wall, 0.52);
      const windowUOffset = buildingWindowOffset(feature.id);
      for (const polygon of polygons) {
        if (buildingTriangles >= buildingBudget) break;
        const positionsBefore = meshes.buildings.positions.length;
        const indicesBefore = meshes.buildings.indices.length;
        const colorsBefore = meshes.buildings.colors.length;
        const uvsBefore = meshes.buildings.uvs.length;
        const count = addExtrudedPolygon(
          meshes.buildings,
          polygon,
          cell.center,
          half,
          minHeight,
          height,
          wall,
          roof,
          windowUOffset,
        );
        if (buildingTriangles + count > buildingBudget || triangles + count > limit) {
          meshes.buildings.positions.length = positionsBefore;
          meshes.buildings.indices.length = indicesBefore;
          meshes.buildings.colors.length = colorsBefore;
          meshes.buildings.uvs.length = uvsBefore;
          continue;
        }
        triangles += count;
        buildingTriangles += count;
      }
      continue;
    }

    const target = feature.layer === 'water' ? meshes.waters : meshes.greens;
    const height = feature.layer === 'water' ? -0.055 : -0.085;
    for (const polygon of polygons) {
      const positionsBefore = target.positions.length;
      const indicesBefore = target.indices.length;
      const uvsBefore = target.uvs.length;
      const count = addPolygonSurface(target, polygon, cell.center, half, height, true);
      if (triangles + count > limit) {
        target.positions.length = positionsBefore;
        target.indices.length = indicesBefore;
        target.uvs.length = uvsBefore;
        continue;
      }
      triangles += count;
    }
  }

  for (const feature of features) {
    if (triangles >= limit) break;
    if (feature.layer !== 'waterway') continue;
    for (const line of lineParts(feature.geometry)) {
      const points = localPoints(line, cell.center, half);
      for (let index = 0; index + 1 < points.length && triangles + 2 <= limit; index += 1) {
        const first = points[index];
        const second = points[index + 1];
        const dx = second[0] - first[0];
        const dz = second[1] - first[1];
        const length = Math.hypot(dx, dz);
        if (length < 0.15) continue;
        const offsetX = (-dz / length) * 1.8;
        const offsetZ = (dx / length) * 1.8;
        triangles += addQuad(
          meshes.waters,
          [first[0] + offsetX, first[1] + offsetZ],
          [first[0] - offsetX, first[1] - offsetZ],
          [second[0] - offsetX, second[1] - offsetZ],
          [second[0] + offsetX, second[1] + offsetZ],
          -0.05,
        );
      }
    }
  }

  return {
    ground: finalize(meshes.ground, false, true),
    roads: finalize(meshes.roads, false, true),
    markings: finalize(meshes.markings, true),
    sidewalks: finalize(meshes.sidewalks, true),
    buildings: finalize(meshes.buildings, true, true),
    greens: finalize(meshes.greens, false, true),
    waters: finalize(meshes.waters, false, true),
    roadLabels,
    triangles,
  };
}

export function roadWidthMeters(properties: WorldFeature['properties']): number {
  const roadClass = stringValue(properties.class ?? properties.subclass).toLowerCase();
  const base =
    roadClass === 'motorway' || roadClass === 'trunk'
      ? 13
      : roadClass === 'primary'
        ? 10
        : roadClass === 'secondary'
          ? 8.5
          : roadClass === 'tertiary'
            ? 7
            : roadClass === 'residential' || roadClass === 'living_street'
              ? 6
              : roadClass === 'service' || roadClass === 'track'
                ? 4
                : 5.5;
  const lanes = finiteNumber(properties.lanes);
  return Math.min(22, Math.max(3.2, lanes ? lanes * 3.2 : base));
}

function shouldMarkRoad(roadClass: string, properties: WorldFeature['properties']): boolean {
  const laneCount = finiteNumber(properties.lanes);
  return (
    (laneCount !== null && laneCount >= 2) ||
    [
      'motorway',
      'trunk',
      'primary',
      'secondary',
      'tertiary',
      'residential',
      'living_street',
      'unclassified',
    ].includes(roadClass)
  );
}

function shouldHaveSidewalk(roadClass: string): boolean {
  return [
    'primary',
    'secondary',
    'tertiary',
    'residential',
    'living_street',
    'unclassified',
  ].includes(roadClass);
}

const MARKING_WHITE: RGB = [0.88, 0.88, 0.84];
const MARKING_YELLOW: RGB = [0.91, 0.82, 0.48];
const SIDEWALK_COLOR: RGB = [0.59, 0.59, 0.56];

function addDashedCenterLine(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  triangleLimit: number,
): number {
  return addDashedStrip(mesh, points, {
    halfWidth: 0.07,
    dashLength: 3.2,
    period: 7.5,
    color: MARKING_YELLOW,
    lateralOffset: 0,
    height: -0.012,
    triangleLimit,
  });
}

function addLaneDashes(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  width: number,
  lanes: number,
  triangleLimit: number,
): number {
  const laneWidth = width / lanes;
  let triangles = 0;
  for (let lane = 1; lane < lanes && triangles + 2 <= triangleLimit; lane += 1) {
    const offset = (lanes / 2 - lane) * laneWidth;
    if (Math.abs(offset) > width / 2 - 0.7) continue;
    triangles += addDashedStrip(mesh, points, {
      halfWidth: 0.06,
      dashLength: 3,
      period: 9,
      color: MARKING_WHITE,
      lateralOffset: offset,
      height: -0.012,
      triangleLimit: triangleLimit - triangles,
    });
  }
  return triangles;
}

function addEdgeLines(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  width: number,
  triangleLimit: number,
): number {
  let triangles = 0;
  for (const side of [-1, 1]) {
    if (triangles + 2 > triangleLimit) break;
    triangles += addSolidStrip(mesh, points, {
      halfWidth: 0.06,
      lateralOffset: side * (width / 2 - 0.32),
      color: MARKING_WHITE,
      height: -0.012,
      triangleLimit: triangleLimit - triangles,
    });
  }
  return triangles;
}

function addSidewalks(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  width: number,
  triangleLimit: number,
): number {
  const inner = width / 2 + 0.05;
  const outer = inner + 2.1;
  let triangles = 0;
  for (let index = 0; index + 1 < points.length && triangles + 4 <= triangleLimit; index += 1) {
    const first = points[index];
    const second = points[index + 1];
    const dx = second[0] - first[0];
    const dz = second[1] - first[1];
    const length = Math.hypot(dx, dz);
    if (length < 0.15) continue;
    const nx = -dz / length;
    const nz = dx / length;
    for (const side of [-1, 1]) {
      triangles += addQuad(
        mesh,
        [first[0] + nx * inner * side, first[1] + nz * inner * side],
        [first[0] + nx * outer * side, first[1] + nz * outer * side],
        [second[0] + nx * outer * side, second[1] + nz * outer * side],
        [second[0] + nx * inner * side, second[1] + nz * inner * side],
        -0.016,
        SIDEWALK_COLOR,
      );
    }
  }
  return triangles;
}

interface StripOptions {
  halfWidth: number;
  dashLength: number;
  period: number;
  color: RGB;
  lateralOffset: number;
  height: number;
  triangleLimit: number;
}

function addDashedStrip(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  options: StripOptions,
): number {
  const { halfWidth, dashLength, period, color, lateralOffset, height, triangleLimit } = options;
  let distance = 0;
  let triangles = 0;

  for (let index = 0; index + 1 < points.length; index += 1) {
    if (triangles + 2 > triangleLimit) break;
    const first = points[index];
    const second = points[index + 1];
    if (!first || !second) continue;
    const dx = second[0] - first[0];
    const dz = second[1] - first[1];
    const length = Math.hypot(dx, dz);
    if (length < 0.15) continue;

    let offset = 0;
    while (offset < length && triangles + 2 <= triangleLimit) {
      const phase = (distance + offset) % period;
      const visible = phase < dashLength;
      const interval = Math.min(length - offset, visible ? dashLength - phase : period - phase);
      if (visible && interval > 0.15) {
        const startRatio = offset / length;
        const endRatio = (offset + interval) / length;
        const start: [number, number] = [first[0] + dx * startRatio, first[1] + dz * startRatio];
        const end: [number, number] = [first[0] + dx * endRatio, first[1] + dz * endRatio];
        triangles += addStripQuad(
          mesh,
          start,
          end,
          dx / length,
          dz / length,
          lateralOffset,
          halfWidth,
          height,
          color,
        );
      }
      offset += Math.max(interval, 0.1);
    }
    distance += length;
  }

  return triangles;
}

function addSolidStrip(
  mesh: MeshBuilder,
  points: readonly (readonly [number, number])[],
  options: Omit<StripOptions, 'dashLength' | 'period'>,
): number {
  const { halfWidth, color, lateralOffset, height, triangleLimit } = options;
  let triangles = 0;
  for (let index = 0; index + 1 < points.length; index += 1) {
    if (triangles + 2 > triangleLimit) break;
    const first = points[index];
    const second = points[index + 1];
    if (!first || !second) continue;
    const dx = second[0] - first[0];
    const dz = second[1] - first[1];
    const length = Math.hypot(dx, dz);
    if (length < 0.15) continue;
    triangles += addStripQuad(
      mesh,
      first,
      second,
      dx / length,
      dz / length,
      lateralOffset,
      halfWidth,
      height,
      color,
    );
  }
  return triangles;
}

function addStripQuad(
  mesh: MeshBuilder,
  start: readonly [number, number],
  end: readonly [number, number],
  dirX: number,
  dirZ: number,
  lateralOffset: number,
  halfWidth: number,
  height: number,
  color: RGB,
): number {
  const nx = -dirZ;
  const nz = dirX;
  const offsetX = nx * lateralOffset;
  const offsetZ = nz * lateralOffset;
  const innerX = nx * halfWidth;
  const innerZ = nz * halfWidth;
  return addQuad(
    mesh,
    [start[0] + offsetX + innerX, start[1] + offsetZ + innerZ],
    [start[0] + offsetX - innerX, start[1] + offsetZ - innerZ],
    [end[0] + offsetX - innerX, end[1] + offsetZ - innerZ],
    [end[0] + offsetX + innerX, end[1] + offsetZ + innerZ],
    height,
    color,
  );
}

/** One window per 3 m horizontally and per 3.2 m vertically; roofs sample a blank margin. */
const WINDOW_TILE_METERS = 3;
const FLOOR_HEIGHT_METERS = 3.2;
const BLANK_UV = [0.02, 0.02] as const;
const BUILDING_PALETTE: readonly RGB[] = [
  [0.66, 0.46, 0.42],
  [0.7, 0.65, 0.55],
  [0.56, 0.56, 0.53],
  [0.45, 0.48, 0.51],
  [0.77, 0.73, 0.64],
  [0.54, 0.45, 0.38],
  [0.6, 0.63, 0.65],
];

function buildingWindowOffset(id: string): number {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 4) / 4;
}

function buildingColor(id: string, height: number): RGB {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  const base = BUILDING_PALETTE[(hash >>> 0) % BUILDING_PALETTE.length]!;
  const jitter = 0.92 + ((hash >>> 8) % 17) / 100;
  let color = scaleColor(base, jitter);
  // Tall buildings trend toward glass-and-steel blues.
  if (height >= 24) color = mixColor(color, [0.55, 0.63, 0.72], Math.min(0.55, (height - 24) / 40));
  return color;
}

function scaleColor(color: RGB, factor: number): RGB {
  return [clamp01(color[0] * factor), clamp01(color[1] * factor), clamp01(color[2] * factor)];
}

function mixColor(color: RGB, toward: RGB, amount: number): RGB {
  return [
    clamp01(color[0] + (toward[0] - color[0]) * amount),
    clamp01(color[1] + (toward[1] - color[1]) * amount),
    clamp01(color[2] + (toward[2] - color[2]) * amount),
  ];
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function buildingHeight(properties: WorldFeature['properties'], id: string): number {
  const tagged = metersValue(properties.height);
  if (tagged) return Math.min(80, tagged);
  const levels = positiveNumber(properties['building:levels'] ?? properties.levels);
  if (levels) return Math.min(80, levels * 3.1);
  const rendered = metersValue(properties.render_height);
  if (rendered && rendered >= 5) return Math.min(80, rendered);
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return 5 + ((hash >>> 0) % 21);
}

function buildingMinHeight(properties: WorldFeature['properties'], height: number): number {
  const tagged = metersValue(properties.render_min_height ?? properties.min_height);
  return Math.min(height - 0.5, tagged ?? 0);
}

function metersValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(m|meter|meters|ft|feet|')?$/i);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number <= 0) return null;
  return match[2]?.toLowerCase().startsWith('f') || match[2] === "'" ? number * 0.3048 : number;
}

function positiveNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finiteNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function lineParts(geometry: WorldGeometry): readonly (readonly WorldPosition[])[] {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  if (geometry.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

function polygonParts(geometry: WorldGeometry): readonly (readonly (readonly WorldPosition[])[])[] {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function isPolygonGeometry(geometry: WorldGeometry): boolean {
  return geometry.type === 'Polygon' || geometry.type === 'MultiPolygon';
}

function localPoints(
  positions: readonly WorldPosition[],
  origin: LonLat,
  half: number,
): [number, number][] {
  const points: [number, number][] = [];
  for (const [longitude, latitude] of positions) {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    const local = lonLatToLocalMeters({ longitude, latitude }, origin);
    points.push([clamp(local.x, -half, half), clamp(-local.y, -half, half)]);
  }
  return points;
}

function roadLabelFor(feature: WorldFeature, origin: LonLat, half: number): RoadLabel | null {
  const value = feature.properties.name ?? feature.properties.ref;
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text || text.length > 48) return null;
  const roadClass = stringValue(feature.properties.class ?? feature.properties.subclass);
  if (
    !['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential'].includes(roadClass)
  ) {
    return null;
  }

  for (const line of lineParts(feature.geometry)) {
    const points = localPoints(line, origin, half);
    let totalLength = 0;
    for (let index = 0; index + 1 < points.length; index += 1) {
      const first = points[index];
      const second = points[index + 1];
      if (first && second) totalLength += Math.hypot(second[0] - first[0], second[1] - first[1]);
    }
    if (totalLength < 20) continue;

    let remaining = totalLength / 2;
    for (let index = 0; index + 1 < points.length; index += 1) {
      const first = points[index];
      const second = points[index + 1];
      if (!first || !second) continue;
      const dx = second[0] - first[0];
      const dz = second[1] - first[1];
      const segmentLength = Math.hypot(dx, dz);
      if (segmentLength < 0.15) continue;
      if (remaining <= segmentLength) {
        const amount = remaining / segmentLength;
        return { text, x: first[0] + dx * amount, z: first[1] + dz * amount };
      }
      remaining -= segmentLength;
    }
  }
  return null;
}

function addPolygonSurface(
  mesh: MeshBuilder,
  rings: readonly (readonly WorldPosition[])[],
  origin: LonLat,
  half: number,
  height: number,
  withUvs = false,
): number {
  if (!rings.length) return 0;
  const localRings = rings.map((ring) => localPoints(ring, origin, half));
  const flat = localRings.flatMap((ring) => ring.flatMap(([x, z]) => [x, -z]));
  const holes: number[] = [];
  let pointCount = localRings[0].length;
  for (let index = 1; index < localRings.length; index += 1) {
    holes.push(pointCount);
    pointCount += localRings[index].length;
  }
  const triangles = earcut(flat, holes, 2);
  if (triangles.length < 3) return 0;
  const vertexStart = mesh.positions.length / 3;
  for (const ring of localRings) {
    for (const [x, z] of ring) {
      mesh.positions.push(x, height, z);
      if (withUvs) pushUv(mesh, x / 24, z / 24);
    }
  }
  for (const triangle of triangles) mesh.indices.push(vertexStart + triangle);
  return triangles.length / 3;
}

function addExtrudedPolygon(
  mesh: MeshBuilder,
  rings: readonly (readonly WorldPosition[])[],
  origin: LonLat,
  half: number,
  minHeight: number,
  height: number,
  wallColor: RGB,
  roofColor: RGB,
  windowUOffset: number,
): number {
  const startPositions = mesh.positions.length;
  const startIndices = mesh.indices.length;
  const roofVertexStart = mesh.positions.length / 3;
  let triangles = addPolygonSurface(mesh, rings, origin, half, height);
  if (triangles === 0) return 0;
  const roofVertexCount = mesh.positions.length / 3 - roofVertexStart;
  for (let vertex = 0; vertex < roofVertexCount; vertex += 1) {
    pushColor(mesh, roofColor);
    pushUv(mesh, BLANK_UV[0], BLANK_UV[1]);
  }
  for (const ring of rings) {
    const points = localPoints(ring, origin, half);
    const segmentCount = points.length > 2 ? points.length - 1 : 0;
    let runLength = 0;
    for (let index = 0; index < segmentCount; index += 1) {
      const first = points[index];
      const second = points[index + 1];
      const segmentLength = Math.hypot(second[0] - first[0], second[1] - first[1]);
      const base = mesh.positions.length / 3;
      mesh.positions.push(
        first[0],
        minHeight,
        first[1],
        second[0],
        minHeight,
        second[1],
        second[0],
        height,
        second[1],
        first[0],
        height,
        first[1],
      );
      mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      triangles += 2;
      const u0 = runLength / WINDOW_TILE_METERS + windowUOffset;
      const u1 = (runLength + segmentLength) / WINDOW_TILE_METERS + windowUOffset;
      const vBottom = minHeight / FLOOR_HEIGHT_METERS;
      const vTop = height / FLOOR_HEIGHT_METERS;
      pushColor(mesh, wallColor);
      pushColor(mesh, wallColor);
      pushColor(mesh, wallColor);
      pushColor(mesh, wallColor);
      pushUv(mesh, u0, vBottom);
      pushUv(mesh, u1, vBottom);
      pushUv(mesh, u1, vTop);
      pushUv(mesh, u0, vTop);
      runLength += segmentLength;
    }
  }
  const addedTriangles = triangles;
  if (mesh.positions.length === startPositions) mesh.positions.length = startPositions;
  if (mesh.indices.length === startIndices) mesh.indices.length = startIndices;
  return addedTriangles;
}

function pushColor(mesh: MeshBuilder, color: RGB): void {
  mesh.colors.push(color[0], color[1], color[2]);
}

function pushUv(mesh: MeshBuilder, u: number, v: number): void {
  mesh.uvs.push(u, v);
}

function addQuad(
  mesh: MeshBuilder,
  first: readonly [number, number],
  second: readonly [number, number],
  third: readonly [number, number],
  fourth: readonly [number, number],
  height: number,
  color?: RGB,
  uvs?: readonly (readonly [number, number])[],
): number {
  const base = mesh.positions.length / 3;
  mesh.positions.push(
    first[0],
    height,
    first[1],
    second[0],
    height,
    second[1],
    third[0],
    height,
    third[1],
    fourth[0],
    height,
    fourth[1],
  );
  mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  if (color) {
    for (let vertex = 0; vertex < 4; vertex += 1) pushColor(mesh, color);
  }
  if (uvs) {
    for (const [u, v] of uvs) pushUv(mesh, u, v);
  }
  return 2;
}

function builder(): MeshBuilder {
  return { positions: [], indices: [], colors: [], uvs: [] };
}

function finalize(mesh: MeshBuilder, withColors: boolean, withUvs = false): ChunkMeshData {
  const positions = new Float32Array(mesh.positions);
  const indices = new Uint32Array(mesh.indices);
  const vertexCount = positions.length / 3;
  const colors =
    withColors && mesh.colors.length === vertexCount * 3
      ? new Float32Array(mesh.colors)
      : undefined;
  const uvs =
    withUvs && mesh.uvs.length === vertexCount * 2 ? new Float32Array(mesh.uvs) : undefined;
  const normals = new Float32Array(positions.length);
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const first = indices[index] * 3;
    const second = indices[index + 1] * 3;
    const third = indices[index + 2] * 3;
    const abx = positions[second] - positions[first];
    const aby = positions[second + 1] - positions[first + 1];
    const abz = positions[second + 2] - positions[first + 2];
    const acx = positions[third] - positions[first];
    const acy = positions[third + 1] - positions[first + 1];
    const acz = positions[third + 2] - positions[first + 2];
    const normalX = aby * acz - abz * acy;
    const normalY = abz * acx - abx * acz;
    const normalZ = abx * acy - aby * acx;
    for (const vertex of [first, second, third]) {
      normals[vertex] += normalX;
      normals[vertex + 1] += normalY;
      normals[vertex + 2] += normalZ;
    }
  }
  for (let index = 0; index + 2 < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length;
    normals[index + 1] /= length;
    normals[index + 2] /= length;
  }
  return { positions, normals, indices, ...(colors ? { colors } : {}), ...(uvs ? { uvs } : {}) };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
