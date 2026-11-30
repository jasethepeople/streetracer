import vehicleData from '../data/vehicles.json';

export type VehicleVisual = 'sedan' | 'truck' | 'sports-car' | 'motorbike';

export interface VehicleDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly costCents: number;
  readonly visual: VehicleVisual;
  readonly dimensions: Readonly<{
    width: number;
    length: number;
    height: number;
    wheelbase: number;
    track: number;
    wheelRadius: number;
  }>;
  readonly handling: Readonly<
    {
      massKg: number;
      engineForce: number;
      brakeForce: number;
      maxSpeedMps: number;
      maxReverseMps: number;
      steeringRadians: number;
      grip: number;
      suspensionStiffness: number;
    } & Required<VehicleHandlingExtras>
  >;
}

/**
 * Extended driving-feel fields. Optional in mod manifests for backwards
 * compatibility; every field gets a default applied at parse time.
 */
export interface VehicleHandlingExtras {
  /** Speed below which full steering lock is always available. */
  steerFullLockSpeedMps: number;
  /** Speed at which available steering lock has fallen to about half. */
  steerFalloffSpeedMps: number;
  /** Shape of the steering falloff curve (higher = holds lock longer). */
  steerFalloffPower: number;
  /** Steering ramp-in rate toward full lock, in radians per second. */
  steerRateRadiansPerSecond: number;
  /** Steering rate back to center, in radians per second (faster than turn-in). */
  steerReturnRateRadiansPerSecond: number;
  /** Shape of the engine-force taper toward top speed. */
  engineTaperExponent: number;
  /** Quadratic aerodynamic drag coefficient (N per (m/s)^2). */
  dragCoefficient: number;
  /** Linear rolling-resistance coefficient (N per m/s). */
  rollingResistance: number;
  /** Multiplier on rear lateral grip while the handbrake is held (drift). */
  handbrakeGripFactor: number;
  /** Fraction of engine force on the front axle (0 = rear-wheel drive). */
  driveSplitFront: number;
  /** Front share of service-brake force (higher keeps rear wheels stable). */
  brakeBiasFront: number;
  /** Suspension rest length in meters. */
  suspensionRestLengthMeters: number;
  /** Maximum suspension travel before and after rest, in meters. */
  suspensionTravelMeters: number;
  /** Suspension damping while compressing. */
  suspensionCompressionDamping: number;
  /** Suspension damping while relaxing. */
  suspensionRelaxationDamping: number;
  /** Angular damping of the chassis (body-roll and pitch settling). */
  angularDamping: number;
  /** Center of mass offset below the chassis collider center, in meters. */
  centerOfMassDropMeters: number;
  /** Downforce, in newtons per (m/s)^2 of forward speed (0 disables). */
  downforcePerSpeedSquared: number;
  /** Multiplier on the launch boost (0 disables; bikes wheelie with boost). */
  launchBoostScale: number;
}

export interface VehicleModManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly vehicles: readonly VehicleDefinition[];
}

/** Defaults for the extended handling fields used when a mod omits them. */
export const DEFAULT_HANDLING_EXTRAS: Required<VehicleHandlingExtras> = {
  steerFullLockSpeedMps: 8,
  steerFalloffSpeedMps: 22,
  steerFalloffPower: 1.1,
  steerRateRadiansPerSecond: 4.2,
  steerReturnRateRadiansPerSecond: 6.5,
  engineTaperExponent: 2,
  dragCoefficient: 0.42,
  rollingResistance: 9,
  handbrakeGripFactor: 0.5,
  driveSplitFront: 0.3,
  brakeBiasFront: 0.62,
  suspensionRestLengthMeters: 0.32,
  suspensionTravelMeters: 0.24,
  suspensionCompressionDamping: 3.5,
  suspensionRelaxationDamping: 5.2,
  angularDamping: 1.1,
  centerOfMassDropMeters: 0.16,
  downforcePerSpeedSquared: 3,
  launchBoostScale: 1,
};

export const STARTING_VEHICLE_ID = 'sedan';
export const VEHICLE_CATALOG: readonly VehicleDefinition[] = validateCatalog(vehicleData);

const communityVehicles = new Map<string, VehicleDefinition>();
const registeredMods = new Map<string, VehicleModManifest>();

export function getVehicleCatalog(): readonly VehicleDefinition[] {
  return [...VEHICLE_CATALOG, ...communityVehicles.values()];
}

export function getVehicleDefinition(id: string | undefined): VehicleDefinition {
  return getVehicleCatalog().find((vehicle) => vehicle.id === id) ?? VEHICLE_CATALOG[0]!;
}

export function isVehicleId(id: string): boolean {
  return getVehicleCatalog().some((vehicle) => vehicle.id === id);
}

export function registerVehicleMod(value: unknown): VehicleModManifest {
  if (!isRecord(value) || value.schemaVersion !== 1) {
    throw new Error('Vehicle mod manifest version is unsupported.');
  }
  const id = stringField(value.id);
  const name = stringField(value.name);
  const version = stringField(value.version);
  const description = stringField(value.description);
  if (
    !/^[a-z0-9-]{1,32}$/.test(id) ||
    !name ||
    name.length > 48 ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    description.length > 160
  ) {
    throw new Error('Vehicle mod identity is invalid.');
  }
  const vehicles = parseVehicleDefinitions(value.vehicles);
  if (vehicles.length > 8 || vehicles.some((vehicle) => !vehicle.id.startsWith(`mod-${id}-`))) {
    throw new Error('Vehicle mod IDs must use their mod prefix and stay within the limit.');
  }
  const mod: VehicleModManifest = { schemaVersion: 1, id, name, version, description, vehicles };
  const previousMod = registeredMods.get(id);
  if (previousMod && JSON.stringify(previousMod) !== JSON.stringify(mod)) {
    throw new Error('A different vehicle mod with this ID is already loaded.');
  }
  for (const vehicle of vehicles) {
    if (
      VEHICLE_CATALOG.some((base) => base.id === vehicle.id) ||
      (communityVehicles.has(vehicle.id) &&
        JSON.stringify(communityVehicles.get(vehicle.id)) !== JSON.stringify(vehicle))
    ) {
      throw new Error(`Vehicle ID ${vehicle.id} is already registered.`);
    }
  }
  for (const vehicle of vehicles) communityVehicles.set(vehicle.id, vehicle);
  registeredMods.set(id, mod);
  return mod;
}

export function getRegisteredVehicleMods(): readonly VehicleModManifest[] {
  return [...registeredMods.values()];
}

function validateCatalog(value: unknown): readonly VehicleDefinition[] {
  if (!Array.isArray(value) || value.length < 4) {
    throw new Error('Vehicle catalog needs at least four vehicles.');
  }
  const definitions = parseVehicleDefinitions(value);
  if (!definitions.some(({ id }) => id === STARTING_VEHICLE_ID)) {
    throw new Error('Vehicle catalog must include the starting sedan.');
  }
  return definitions;
}

function parseVehicleDefinitions(value: unknown): readonly VehicleDefinition[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    throw new Error('Vehicle definition list is invalid.');
  }
  const definitions = value.map(parseVehicleDefinition);
  if (new Set(definitions.map(({ id }) => id)).size !== definitions.length) {
    throw new Error('Vehicle catalog IDs must be unique.');
  }
  return definitions;
}

function parseVehicleDefinition(entry: unknown): VehicleDefinition {
  if (!isRecord(entry) || !isRecord(entry.dimensions) || !isRecord(entry.handling)) {
    throw new Error('Vehicle catalog entry is malformed.');
  }
  const visual = entry.visual;
  if (
    visual !== 'sedan' &&
    visual !== 'truck' &&
    visual !== 'sports-car' &&
    visual !== 'motorbike'
  ) {
    throw new Error('Vehicle catalog visual is not supported.');
  }
  const definition: VehicleDefinition = {
    id: stringField(entry.id),
    name: stringField(entry.name),
    category: stringField(entry.category),
    costCents: numberField(entry.costCents, 0, 100_000_000),
    visual,
    dimensions: {
      width: numberField(entry.dimensions.width, 0.5, 5),
      length: numberField(entry.dimensions.length, 1, 12),
      height: numberField(entry.dimensions.height, 0.5, 4),
      wheelbase: numberField(entry.dimensions.wheelbase, 0.5, 8),
      track: numberField(entry.dimensions.track, 0.3, 4),
      wheelRadius: numberField(entry.dimensions.wheelRadius, 0.2, 1),
    },
    handling: {
      massKg: numberField(entry.handling.massKg, 100, 20_000),
      engineForce: numberField(entry.handling.engineForce, 100, 30_000),
      brakeForce: numberField(entry.handling.brakeForce, 100, 25_000),
      maxSpeedMps: numberField(entry.handling.maxSpeedMps, 1, 80),
      maxReverseMps: numberField(entry.handling.maxReverseMps, 1, 20),
      steeringRadians: numberField(entry.handling.steeringRadians, 0.1, 1.2),
      grip: numberField(entry.handling.grip, 1, 16),
      suspensionStiffness: numberField(entry.handling.suspensionStiffness, 5, 150),
      steerFullLockSpeedMps: optionalNumberField(
        entry.handling.steerFullLockSpeedMps,
        0,
        40,
        DEFAULT_HANDLING_EXTRAS.steerFullLockSpeedMps,
      ),
      steerFalloffSpeedMps: optionalNumberField(
        entry.handling.steerFalloffSpeedMps,
        2,
        60,
        DEFAULT_HANDLING_EXTRAS.steerFalloffSpeedMps,
      ),
      steerFalloffPower: optionalNumberField(
        entry.handling.steerFalloffPower,
        0.2,
        3,
        DEFAULT_HANDLING_EXTRAS.steerFalloffPower,
      ),
      steerRateRadiansPerSecond: optionalNumberField(
        entry.handling.steerRateRadiansPerSecond,
        0.5,
        30,
        DEFAULT_HANDLING_EXTRAS.steerRateRadiansPerSecond,
      ),
      steerReturnRateRadiansPerSecond: optionalNumberField(
        entry.handling.steerReturnRateRadiansPerSecond,
        0.5,
        30,
        DEFAULT_HANDLING_EXTRAS.steerReturnRateRadiansPerSecond,
      ),
      engineTaperExponent: optionalNumberField(
        entry.handling.engineTaperExponent,
        0.5,
        6,
        DEFAULT_HANDLING_EXTRAS.engineTaperExponent,
      ),
      dragCoefficient: optionalNumberField(
        entry.handling.dragCoefficient,
        0,
        5,
        DEFAULT_HANDLING_EXTRAS.dragCoefficient,
      ),
      rollingResistance: optionalNumberField(
        entry.handling.rollingResistance,
        0,
        100,
        DEFAULT_HANDLING_EXTRAS.rollingResistance,
      ),
      handbrakeGripFactor: optionalNumberField(
        entry.handling.handbrakeGripFactor,
        0.05,
        1,
        DEFAULT_HANDLING_EXTRAS.handbrakeGripFactor,
      ),
      driveSplitFront: optionalNumberField(
        entry.handling.driveSplitFront,
        0,
        1,
        DEFAULT_HANDLING_EXTRAS.driveSplitFront,
      ),
      brakeBiasFront: optionalNumberField(
        entry.handling.brakeBiasFront,
        0.5,
        0.85,
        DEFAULT_HANDLING_EXTRAS.brakeBiasFront,
      ),
      suspensionRestLengthMeters: optionalNumberField(
        entry.handling.suspensionRestLengthMeters,
        0.1,
        1.5,
        DEFAULT_HANDLING_EXTRAS.suspensionRestLengthMeters,
      ),
      suspensionTravelMeters: optionalNumberField(
        entry.handling.suspensionTravelMeters,
        0.05,
        1,
        DEFAULT_HANDLING_EXTRAS.suspensionTravelMeters,
      ),
      launchBoostScale: optionalNumberField(
        entry.handling.launchBoostScale,
        0,
        3,
        DEFAULT_HANDLING_EXTRAS.launchBoostScale,
      ),
      suspensionCompressionDamping: optionalNumberField(
        entry.handling.suspensionCompressionDamping,
        0.1,
        30,
        DEFAULT_HANDLING_EXTRAS.suspensionCompressionDamping,
      ),
      suspensionRelaxationDamping: optionalNumberField(
        entry.handling.suspensionRelaxationDamping,
        0.1,
        30,
        DEFAULT_HANDLING_EXTRAS.suspensionRelaxationDamping,
      ),
      angularDamping: optionalNumberField(
        entry.handling.angularDamping,
        0,
        10,
        DEFAULT_HANDLING_EXTRAS.angularDamping,
      ),
      centerOfMassDropMeters: optionalNumberField(
        entry.handling.centerOfMassDropMeters,
        0,
        1,
        DEFAULT_HANDLING_EXTRAS.centerOfMassDropMeters,
      ),
      downforcePerSpeedSquared: optionalNumberField(
        entry.handling.downforcePerSpeedSquared,
        0,
        20,
        DEFAULT_HANDLING_EXTRAS.downforcePerSpeedSquared,
      ),
    },
  };
  if (
    !/^[a-z0-9-]{1,32}$/.test(definition.id) ||
    !definition.name ||
    definition.name.length > 48 ||
    !definition.category ||
    definition.category.length > 32
  ) {
    throw new Error('Vehicle catalog identity is invalid.');
  }
  return definition;
}

function stringField(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Vehicle catalog text field is invalid.');
  return value;
}

function numberField(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error('Vehicle catalog number is invalid.');
  }
  return value;
}

function optionalNumberField(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  return numberField(value, minimum, maximum);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
