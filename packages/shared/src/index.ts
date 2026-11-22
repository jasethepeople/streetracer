export interface LonLat {
  longitude: number;
  latitude: number;
}

export interface Point2 {
  x: number;
  y: number;
}

export const FALLBACK_LOCATION: LonLat = { longitude: -104.9903, latitude: 39.7392 };
export const FALLBACK_LOCATION_LABEL = 'Denver, Colorado';
export const OPENFREEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
