import {
  Map as MapLibreMap,
  setWorkerUrl,
  type MapGeoJSONFeature,
  type MapOptions,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { lonLatToLocalMeters, nearestPointOnRoad } from '@openstreet-racer/world';
import type { LonLat, Point2 } from '@openstreet-racer/shared';
import { OPENFREEMAP_STYLE_URL } from '@openstreet-racer/shared';
import 'maplibre-gl/dist/maplibre-gl.css';

setWorkerUrl(workerUrl);

const ROAD_LAYER_ID = 'osr-road-query';
const STREET_LABEL_LAYERS = ['highway-name-major', 'highway-name-minor', 'highway-name-path'];
const DRIVABLE_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'minor',
  'service',
  'residential',
  'living_street',
  'unclassified',
  'road',
];

export class GameMap {
  private readonly map: MapLibreMap;
  private readonly minimap: MapLibreMap;
  private loaded = false;
  private lastMinimapCamera: { longitude: number; latitude: number; bearing: number } | null = null;
  private lastMinimapUpdateAt = 0;

  constructor(
    mainContainer: HTMLElement,
    miniContainer: HTMLElement,
    onLoad: () => void,
    onError: (message: string) => void,
  ) {
    const options: MapOptions = {
      container: mainContainer,
      style: OPENFREEMAP_STYLE_URL,
      center: [-104.9903, 39.7392],
      zoom: 16,
      pitch: 0,
      attributionControl: false,
      interactive: false,
      maxZoom: 19,
    };
    this.map = new MapLibreMap(options);
    this.minimap = new MapLibreMap({
      ...options,
      container: miniContainer,
      zoom: 15.1,
      attributionControl: false,
    });
    this.map.once('load', () => {
      this.map.resize();
      this.addRoadQueryLayer();
      this.loaded = true;
      onLoad();
    });
    this.minimap.once('load', () => this.minimap.resize());
    window.addEventListener('resize', () => {
      this.map.resize();
      this.minimap.resize();
    });
    this.map.on('error', () => onError('Map tiles are having trouble loading.'));
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  follow(location: LonLat, headingDegrees: number): void {
    if (!this.loaded) return;
    const center: [number, number] = [location.longitude, location.latitude];
    this.map.jumpTo({ center, bearing: headingDegrees });
    const now = performance.now();
    const last = this.lastMinimapCamera;
    const moved =
      !last ||
      Math.abs(location.longitude - last.longitude) > 0.000015 ||
      Math.abs(location.latitude - last.latitude) > 0.000015;
    const turned = !last || Math.abs(headingDegrees - last.bearing) > 1.5;
    if (this.minimap.loaded() && now - this.lastMinimapUpdateAt >= 120 && (moved || turned)) {
      this.minimap.jumpTo({ center, bearing: headingDegrees });
      this.lastMinimapCamera = {
        longitude: location.longitude,
        latitude: location.latitude,
        bearing: headingDegrees,
      };
      this.lastMinimapUpdateAt = now;
    }
  }

  roadLinesNear(location: LonLat, origin: LonLat): Point2[][] {
    if (!this.loaded) return [];
    const center = this.map.project([location.longitude, location.latitude]);
    const radius = 92;
    const features = this.map.queryRenderedFeatures(
      [
        [center.x - radius, center.y - radius],
        [center.x + radius, center.y + radius],
      ],
      { layers: [ROAD_LAYER_ID] },
    );
    const lines: Point2[][] = [];

    for (const feature of features) {
      const coordinates = lineCoordinates(feature);
      for (const line of coordinates) {
        const local = line
          .filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]))
          .map(([longitude, latitude]) => lonLatToLocalMeters({ longitude, latitude }, origin));
        if (local.length > 1) lines.push(local);
      }
    }

    return lines;
  }

  streetNameNear(location: LonLat): string | null {
    if (!this.loaded) return null;
    const center = this.map.project([location.longitude, location.latitude]);
    const radius = 92;
    const roadFeatures = this.map.queryRenderedFeatures(
      [
        [center.x - radius, center.y - radius],
        [center.x + radius, center.y + radius],
      ],
      { layers: [ROAD_LAYER_ID] },
    );
    const namedRoads = roadFeatures
      .map((feature) => {
        const name = streetName(feature);
        if (!name) return null;
        const localLines = lineCoordinates(feature).map((line) =>
          line
            .filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]))
            .map(([longitude, latitude]) => lonLatToLocalMeters({ longitude, latitude }, location)),
        );
        const nearest = nearestPointOnRoad({ x: 0, y: 0 }, localLines);
        return nearest ? { name, distanceMeters: nearest.distanceMeters } : null;
      })
      .filter(
        (candidate): candidate is { name: string; distanceMeters: number } => candidate !== null,
      )
      .sort((left, right) => left.distanceMeters - right.distanceMeters);
    if (namedRoads[0]) return namedRoads[0].name;

    const availableLayers = STREET_LABEL_LAYERS.filter((layer) =>
      Boolean(this.map.getLayer(layer)),
    );
    if (!availableLayers.length) return null;
    const labelRadius = 110;
    const labelFeatures = this.map.queryRenderedFeatures(
      [
        [center.x - labelRadius, center.y - labelRadius],
        [center.x + labelRadius, center.y + labelRadius],
      ],
      { layers: availableLayers },
    );

    for (const feature of labelFeatures) {
      const name = streetName(feature);
      if (name) return name;
    }
    return null;
  }

  private addRoadQueryLayer(): void {
    const labelLayer = STREET_LABEL_LAYERS.find((layer) => Boolean(this.map.getLayer(layer)));
    this.map.addLayer(
      {
        id: ROAD_LAYER_ID,
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['match', ['get', 'class'], DRIVABLE_CLASSES, true, false],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#10b981',
          'line-width': 12,
          'line-opacity': 0.015,
        },
      },
      labelLayer,
    );
  }
}

function lineCoordinates(feature: MapGeoJSONFeature): number[][][] {
  if (feature.geometry.type === 'LineString') return [feature.geometry.coordinates];
  if (feature.geometry.type === 'MultiLineString') return feature.geometry.coordinates;
  return [];
}

function streetName(feature: MapGeoJSONFeature): string | null {
  const properties = feature.properties;
  const value = properties?.name_en ?? properties?.['name:latin'] ?? properties?.name;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
