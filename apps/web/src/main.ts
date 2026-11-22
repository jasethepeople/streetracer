import { FALLBACK_LOCATION, FALLBACK_LOCATION_LABEL } from '@openstreet-racer/shared';
import { localMetersToLonLat, constrainToRoad } from '@openstreet-racer/world';
import { createVehicleState, stepVehicle } from '@openstreet-racer/vehicle';
import { InputController, renderHud } from '@openstreet-racer/ui';
import { searchCity } from './location';
import { GameMap } from './road-map';
import './styles.css';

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

let origin = FALLBACK_LOCATION;
let locationLabel = FALLBACK_LOCATION_LABEL;
let statusMessage = 'Finding your location…';
let vehicle = createVehicleState();
let streetName: string | null = null;
let roadSpeedFactor = 1;
let missingRoadSamples = 0;
let lastFrameAt = performance.now();
let nextRoadQueryAt = 0;
let nextStreetQueryAt = 0;
let searchTimer = 0;
let locationRequestInFlight = false;

const gameMap = new GameMap(
  element('map'),
  element('minimap'),
  () => {
    if (statusMessage === 'Finding your location…') statusMessage = 'WASD / arrows to drive';
    gameMap.follow(origin, 0);
  },
  (message) => {
    mapError.textContent = message;
    mapError.hidden = false;
  },
);
const controls = new InputController(element('joystick'), element('joystick-knob'));

function startAt(
  location: { longitude: number; latitude: number },
  label: string,
  status: string,
): void {
  origin = {
    longitude: clamp(location.longitude, -180, 180),
    latitude: clamp(location.latitude, -85, 85),
  };
  locationLabel = label;
  statusMessage = status;
  streetName = null;
  roadSpeedFactor = 1;
  missingRoadSamples = 0;
  vehicle = createVehicleState();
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
  const deltaSeconds = Math.min(Math.max((now - lastFrameAt) / 1_000, 0), 0.05);
  lastFrameAt = now;
  vehicle = stepVehicle(vehicle, controls.read(), deltaSeconds);
  const currentLocation = localMetersToLonLat(vehicle.position, origin);

  if (gameMap.isLoaded()) {
    if (now >= nextRoadQueryAt) {
      const roads = gameMap.roadLinesNear(currentLocation, origin);
      if (roads.length) {
        missingRoadSamples = 0;
        const constraint = constrainToRoad(vehicle.position, roads);
        vehicle.position = constraint.position;
        roadSpeedFactor = constraint.speedFactor;
      } else {
        missingRoadSamples += 1;
        roadSpeedFactor = missingRoadSamples >= 3 ? 0.18 : 1;
      }
      nextRoadQueryAt = now + 140;
    }
    if (roadSpeedFactor < 1) {
      vehicle.speedMetersPerSecond *= Math.pow(roadSpeedFactor, deltaSeconds * 1.2);
    }
    if (now >= nextStreetQueryAt) {
      streetName = gameMap.streetNameNear(currentLocation);
      nextStreetQueryAt = now + 450;
    }
    gameMap.follow(currentLocation, (vehicle.headingRadians * 180) / Math.PI);
  }

  renderHud(hudElements, {
    speedMetersPerSecond: vehicle.speedMetersPerSecond,
    streetName,
    locationLabel,
    statusMessage,
  });
  requestAnimationFrame(frame);
}

requestLocation();
requestAnimationFrame(frame);

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
