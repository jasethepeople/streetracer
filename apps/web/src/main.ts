import { FALLBACK_LOCATION, FALLBACK_LOCATION_LABEL, type LonLat } from '@openstreet-racer/shared';
import {
  FIXED_TIME_STEP_SECONDS,
  readGameState,
  resetGameState,
  simulateGameStep,
  updateRoadLines,
} from '@openstreet-racer/game';
import { localMetersToLonLat } from '@openstreet-racer/world';
import { InputController, renderHud } from '@openstreet-racer/ui';
import { searchCity } from './location';
import { GameMap } from './road-map';
import './styles.css';

const MAX_FRAME_DELTA_SECONDS = 0.25;
const ROAD_QUERY_INTERVAL_MS = 140;
const STREET_QUERY_INTERVAL_MS = 450;

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing page element #${id}`);
  return found as T;
};

const mapError = element<HTMLDivElement>('map-error');
const searchMessage = element<HTMLParagraphElement>('search-message');
const cityForm = element<HTMLFormElement>('city-search');
const cityQuery = element<HTMLInputElement>('city-query');
const locationButton = element<HTMLButtonElement>('use-location');
const hudElements = {
  speed: element<HTMLElement>('speed'),
  street: element<HTMLElement>('street'),
  location: element<HTMLElement>('location-label'),
  status: element<HTMLElement>('status'),
};

let locationLabel = FALLBACK_LOCATION_LABEL;
let statusMessage = 'Finding your location…';
let streetName: string | null = null;
let lastFrameAt = performance.now();
let accumulator = 0;
let nextRoadQueryAt = 0;
let nextStreetQueryAt = 0;
let searchTimer = 0;
let locationRequestInFlight = false;

const gameMap = new GameMap(
  element('map'),
  element('minimap'),
  () => {
    if (statusMessage === 'Finding your location…')
      statusMessage = 'WASD / arrows drive · Space handbrake';
    const state = readGameState();
    gameMap.follow(state.origin, degreesFromRadians(state.cars[0].headingRadians));
  },
  (message) => {
    mapError.textContent = message;
    mapError.hidden = false;
  },
);
const controls = new InputController(element('joystick'), element('joystick-knob'));

function startAt(location: LonLat, label: string, status: string): void {
  resetGameState({
    longitude: clamp(
      Number.isFinite(location.longitude) ? location.longitude : FALLBACK_LOCATION.longitude,
      -180,
      180,
    ),
    latitude: clamp(
      Number.isFinite(location.latitude) ? location.latitude : FALLBACK_LOCATION.latitude,
      -85,
      85,
    ),
  });
  locationLabel = label;
  statusMessage = status;
  streetName = null;
  nextRoadQueryAt = 0;
  nextStreetQueryAt = 0;
  accumulator = 0;
  const state = readGameState();
  gameMap.follow(state.origin, degreesFromRadians(state.cars[0].headingRadians));
}

function requestLocation(): void {
  if (!('geolocation' in navigator) || locationRequestInFlight) {
    if (!('geolocation' in navigator)) statusMessage = 'Location unavailable — search for a city';
    return;
  }
  locationRequestInFlight = true;
  statusMessage = 'Waiting for location permission…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      locationRequestInFlight = false;
      startAt(
        { longitude: coords.longitude, latitude: coords.latitude },
        'Your location',
        'Location found — ready to drive',
      );
    },
    (error) => {
      locationRequestInFlight = false;
      statusMessage =
        error.code === error.PERMISSION_DENIED
          ? 'Location permission denied — search for a city'
          : 'Location unavailable — search for a city';
    },
    { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
  );
}

cityForm.addEventListener('submit', (event) => {
  event.preventDefault();
  window.clearTimeout(searchTimer);
  const query = cityQuery.value.trim();
  if (query.length < 3) {
    searchMessage.textContent = 'Enter at least 3 characters.';
    return;
  }
  searchMessage.textContent = 'Searching…';
  searchTimer = window.setTimeout(() => {
    void searchCity(query)
      .then((place) => {
        if (!place) {
          searchMessage.textContent = 'No matching place found.';
          return;
        }
        startAt(
          place.location,
          place.label.split(',').slice(0, 2).join(', '),
          'City loaded — ready to drive',
        );
        searchMessage.textContent = '';
      })
      .catch(() => {
        searchMessage.textContent =
          'Place search is unavailable. The current map location is unchanged.';
      });
  }, 550);
});

locationButton.addEventListener('click', requestLocation);

function frame(now: number): void {
  const frameDelta = clamp((now - lastFrameAt) / 1_000, 0, MAX_FRAME_DELTA_SECONDS);
  lastFrameAt = now;
  accumulator = Math.min(accumulator + frameDelta, MAX_FRAME_DELTA_SECONDS);

  while (accumulator >= FIXED_TIME_STEP_SECONDS) {
    const state = readGameState();
    if (gameMap.isLoaded() && now >= nextRoadQueryAt) {
      const player = state.cars[0];
      const location = localMetersToLonLat(player.position, state.origin);
      updateRoadLines(gameMap.roadLinesNear(location, state.origin));
      nextRoadQueryAt = now + ROAD_QUERY_INTERVAL_MS;
    }
    simulateGameStep(controls.read());
    accumulator -= FIXED_TIME_STEP_SECONDS;
  }

  const state = readGameState();
  const player = state.cars[0];
  const currentLocation = localMetersToLonLat(player.position, state.origin);
  if (gameMap.isLoaded()) {
    if (now >= nextStreetQueryAt) {
      streetName = gameMap.streetNameNear(currentLocation);
      nextStreetQueryAt = now + STREET_QUERY_INTERVAL_MS;
    }
    gameMap.follow(currentLocation, degreesFromRadians(player.headingRadians));
  }

  renderHud(hudElements, {
    speedMetersPerSecond: player.speedMetersPerSecond,
    streetName,
    locationLabel,
    statusMessage,
  });
  requestAnimationFrame(frame);
}

requestLocation();
requestAnimationFrame(frame);

function degreesFromRadians(radians: number): number {
  return (radians * 180) / Math.PI;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
