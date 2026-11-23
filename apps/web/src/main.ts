import { FALLBACK_LOCATION, FALLBACK_LOCATION_LABEL, type LonLat } from '@openstreet-racer/shared';
import {
  FIXED_TIME_STEP_SECONDS,
  FLOATING_ORIGIN_REBASE_METERS,
  publishPlayerCar,
  rebaseGameState,
  readGameState,
  resetGameState,
} from '@openstreet-racer/game';
import { localMetersToLonLat } from '@openstreet-racer/world';
import { InputController, renderHud } from '@openstreet-racer/ui';
import { searchCity } from './location';
import { GameMap } from './road-map';
import type { WorldRuntime } from './world-runtime';
import './styles.css';

const MAX_FRAME_DELTA_SECONDS = 0.25;
const CHUNK_UPDATE_INTERVAL_MS = 450;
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
const debugOverlay = element<HTMLDivElement>('debug-overlay');
const cameraButton = element<HTMLButtonElement>('camera-toggle');
const hudElements = {
  speed: element<HTMLElement>('speed'),
  street: element<HTMLElement>('street'),
  location: element<HTMLElement>('location-label'),
  status: element<HTMLElement>('status'),
};

let locationLabel = FALLBACK_LOCATION_LABEL;
let statusMessage = 'Starting 3D driving world…';
let streetName: string | null = null;
let lastFrameAt = performance.now();
let accumulator = 0;
let nextChunkUpdateAt = 0;
let nextStreetQueryAt = 0;
let searchTimer = 0;
let locationRequestInFlight = false;
let elapsedSeconds = 0;
let runtime: WorldRuntime | null = null;
let frameRequestId = 0;
const gameMap = new GameMap(
  element('minimap'),
  () => {
    if (statusMessage === 'Starting 3D driving world…') {
      statusMessage = 'WASD / arrows drive · Space handbrake · C camera · F3 debug';
    }
    const current = readGameState();
    const player = current.cars[0];
    gameMap.follow(
      localMetersToLonLat(player.position, current.origin),
      degreesFromRadians(player.headingRadians),
    );
  },
  (message) => {
    mapError.textContent = message;
    mapError.hidden = false;
  },
);
const controls = new InputController(element('joystick'), element('joystick-knob'));

function startAt(location: LonLat, label: string, status: string): void {
  const origin = {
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
  };
  resetGameState(origin);
  if (runtime) publishPlayerCar(runtime.reset(origin));
  locationLabel = label;
  statusMessage = status;
  streetName = null;
  nextChunkUpdateAt = 0;
  nextStreetQueryAt = 0;
  accumulator = 0;
  gameMap.follow(origin, 0);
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
        'Location found — loading nearby streets',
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
          'City loaded — streaming the 3D world',
        );
        searchMessage.textContent = '';
      })
      .catch(() => {
        searchMessage.textContent =
          'Place search is unavailable. The current location is unchanged.';
      });
  }, 550);
});

locationButton.addEventListener('click', requestLocation);
cameraButton.addEventListener('click', toggleCameraMode);
window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.code === 'F3') {
    event.preventDefault();
    runtime?.toggleDebug();
    return;
  }
  if (event.code !== 'KeyC') return;
  if (
    event.target instanceof HTMLElement &&
    event.target.closest('input, textarea, select, [contenteditable="true"]')
  ) {
    return;
  }
  event.preventDefault();
  toggleCameraMode();
});

function toggleCameraMode(): void {
  const mode = runtime?.toggleCameraMode();
  if (!mode) return;
  const hood = mode === 'hood';
  cameraButton.textContent = hood ? 'Chase view' : 'Hood view';
  cameraButton.setAttribute('aria-pressed', String(hood));
  cameraButton.setAttribute('aria-label', `Switch to ${hood ? 'chase' : 'hood'} camera`);
}

async function initializeWorld(): Promise<void> {
  try {
    const { WorldRuntime } = await import('./world-runtime');
    runtime = await WorldRuntime.create(
      element('world'),
      debugOverlay,
      readGameState().origin,
      (message) => {
        statusMessage = message;
      },
    );
    publishPlayerCar(runtime.reset(readGameState().origin));
    statusMessage = 'Physics ready — streaming nearby streets';
  } catch (error) {
    statusMessage = '3D world could not start in this browser';
    mapError.textContent =
      error instanceof Error ? error.message : 'WebAssembly or WebGL is unavailable.';
    mapError.hidden = false;
  }
}

function frame(now: number): void {
  const delta = clamp((now - lastFrameAt) / 1_000, 0, MAX_FRAME_DELTA_SECONDS);
  lastFrameAt = now;
  elapsedSeconds += delta;
  if (runtime) {
    accumulator = Math.min(accumulator + delta, MAX_FRAME_DELTA_SECONDS);
    while (accumulator >= FIXED_TIME_STEP_SECONDS) {
      const car = runtime.step(controls.read(), FIXED_TIME_STEP_SECONDS);
      publishPlayerCar(car);
      const current = readGameState();
      if (Math.hypot(car.position.x, car.position.y) >= FLOATING_ORIGIN_REBASE_METERS) {
        const nextOrigin = localMetersToLonLat(car.position, current.origin);
        const shift = rebaseGameState(nextOrigin);
        runtime.shiftOrigin(shift, nextOrigin);
      }
      accumulator -= FIXED_TIME_STEP_SECONDS;
    }
  } else {
    accumulator = 0;
  }

  const current = readGameState();
  const player = current.cars[0];
  const location = localMetersToLonLat(player.position, current.origin);
  if (gameMap.isLoaded()) {
    if (now >= nextStreetQueryAt) {
      streetName = gameMap.streetNameNear(location);
      nextStreetQueryAt = now + STREET_QUERY_INTERVAL_MS;
    }
    gameMap.follow(location, degreesFromRadians(player.headingRadians));
  }
  if (runtime && now >= nextChunkUpdateAt) {
    runtime.updateChunks(location);
    nextChunkUpdateAt = now + CHUNK_UPDATE_INTERVAL_MS;
  }

  runtime?.render(current, elapsedSeconds, delta);
  renderHud(hudElements, {
    speedMetersPerSecond: player.speedMetersPerSecond,
    streetName,
    locationLabel,
    statusMessage,
  });
  frameRequestId = requestAnimationFrame(frame);
}

void initializeWorld();
requestLocation();
frameRequestId = requestAnimationFrame(frame);
window.addEventListener('beforeunload', () => {
  cancelAnimationFrame(frameRequestId);
  controls.destroy();
  runtime?.dispose();
});

function degreesFromRadians(radians: number): number {
  return (radians * 180) / Math.PI;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : 0;
}
