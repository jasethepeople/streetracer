import type { CarState, PlayerInput } from '@openstreet-racer/shared';

const STORAGE_KEY = 'openstreet-racer-audio';
const DEFAULT_VOLUME = 0.3;

interface AudioPreferences {
  volume: number;
  muted: boolean;
}

export interface VehicleAudioLevels {
  readonly engineFrequencyHz: number;
  readonly engineGain: number;
  readonly engineSubGain: number;
  readonly tireGain: number;
  readonly tireFrequencyHz: number;
  readonly ambienceGain: number;
}

/**
 * Simulated gear ratios: speed breakpoints where the engine note drops as if
 * shifting up. Within each gear the rev fraction rises with speed so the
 * pitch climbs, falls back at the shift, and climbs again.
 */
const GEAR_TOP_SPEEDS_MPS = [11, 20, 31, 44, 60, 78];
const ENGINE_IDLE_HZ = 46;
const ENGINE_REV_RANGE_HZ = 128;

export function engineGear(speedMetersPerSecond: number): { gear: number; revFraction: number } {
  let gear = 0;
  let floor = 0;
  for (let index = 0; index < GEAR_TOP_SPEEDS_MPS.length; index += 1) {
    const top = GEAR_TOP_SPEEDS_MPS[index];
    if (speedMetersPerSecond < top || index === GEAR_TOP_SPEEDS_MPS.length - 1) {
      gear = index;
      break;
    }
    floor = top;
  }
  const span = Math.max(1, GEAR_TOP_SPEEDS_MPS[gear] - floor);
  const revFraction = clamp((speedMetersPerSecond - floor) / span, 0, 1);
  return { gear, revFraction };
}

export function vehicleAudioLevels(
  car: Pick<CarState, 'velocity' | 'headingRadians'>,
  input: PlayerInput,
): VehicleAudioLevels {
  const forwardSpeed = Math.max(
    0,
    car.velocity.x * Math.sin(car.headingRadians) + car.velocity.y * Math.cos(car.headingRadians),
  );
  const lateralSpeed =
    car.velocity.x * Math.cos(car.headingRadians) - car.velocity.y * Math.sin(car.headingRadians);
  const slip = Math.min(1, Math.abs(lateralSpeed) / Math.max(4, forwardSpeed * 0.3));
  const { revFraction } = engineGear(forwardSpeed);
  // Throttle blips the revs above what road speed alone implies.
  const revsWithThrottle = Math.min(1.15, revFraction + input.throttle * 0.18);
  const engineFrequencyHz =
    ENGINE_IDLE_HZ + revsWithThrottle * ENGINE_REV_RANGE_HZ + input.throttle * 8;
  const engineGain = Math.min(
    0.2,
    0.028 + revsWithThrottle * 0.055 + input.throttle * 0.05 + slip * 0.02,
  );
  const engineSubGain = engineGain * 0.55;
  // Screech: sharp slip threshold then a steep climb, so light cornering stays
  // quiet and committed slides howl.
  const screech = Math.max(0, slip - 0.28) / 0.72;
  const tireGain = Math.min(
    0.11,
    screech * screech * (0.05 + Math.min(forwardSpeed, 30) * 0.0022) + input.handbrake * 0.03,
  );
  const tireFrequencyHz = 900 + screech * 520 + Math.min(forwardSpeed, 30) * 6;
  const ambienceGain = Math.min(0.024, 0.0015 + (forwardSpeed / 45) ** 2 * 0.024);
  return { engineFrequencyHz, engineGain, engineSubGain, tireGain, tireFrequencyHz, ambienceGain };
}

export class VehicleAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private engine: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineSubGain: GainNode | null = null;
  private engineHarmonic: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private tireSource: AudioBufferSourceNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private ambienceFilter: BiquadFilterNode | null = null;
  private ambienceGain: GainNode | null = null;
  private sirenOscillator: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenLfo: OscillatorNode | null = null;
  private sirenLfoGain: GainNode | null = null;
  private sirenActive = false;
  private noiseBuffer: AudioBuffer | null = null;
  private preferences: AudioPreferences = readPreferences();

  get volume(): number {
    return this.preferences.volume;
  }

  get muted(): boolean {
    return this.preferences.muted;
  }

  activate(): void {
    if (this.context) {
      if (this.context.state === 'suspended') void this.context.resume();
      return;
    }
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const master = context.createGain();
    master.gain.value = this.preferences.muted ? 0 : this.preferences.volume;
    master.connect(context.destination);

    const engineFilter = context.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 340;
    const engineGain = context.createGain();
    engineGain.gain.value = 0.004;
    const engine = context.createOscillator();
    engine.type = 'sawtooth';
    engine.frequency.value = 58;
    engine.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);
    engine.start();

    const subGain = context.createGain();
    subGain.gain.value = 0.5;
    const engineSub = context.createOscillator();
    engineSub.type = 'square';
    engineSub.frequency.value = 29;
    engineSub.connect(subGain);
    subGain.connect(engineFilter);
    engineSub.start();

    const harmonicGain = context.createGain();
    harmonicGain.gain.value = 0.28;
    const engineHarmonic = context.createOscillator();
    engineHarmonic.type = 'triangle';
    engineHarmonic.frequency.value = 116;
    engineHarmonic.connect(harmonicGain);
    harmonicGain.connect(engineFilter);
    engineHarmonic.start();

    const noiseBuffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const noise = noiseBuffer.getChannelData(0);
    for (let index = 0; index < noise.length; index += 1) noise[index] = Math.random() * 2 - 1;

    const tireSource = context.createBufferSource();
    tireSource.buffer = noiseBuffer;
    tireSource.loop = true;
    const tireFilter = context.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1100;
    tireFilter.Q.value = 2.4;
    const tireGain = context.createGain();
    tireGain.gain.value = 0;
    tireSource.connect(tireFilter);
    tireFilter.connect(tireGain);
    tireGain.connect(master);
    tireSource.start();

    const ambienceFilter = context.createBiquadFilter();
    ambienceFilter.type = 'lowpass';
    ambienceFilter.frequency.value = 240;
    const ambienceGain = context.createGain();
    ambienceGain.gain.value = 0.002;
    const ambienceSource = context.createBufferSource();
    ambienceSource.buffer = noiseBuffer;
    ambienceSource.loop = true;
    ambienceSource.connect(ambienceFilter);
    ambienceFilter.connect(ambienceGain);
    ambienceGain.connect(master);
    ambienceSource.start();

    const sirenLfoGain = context.createGain();
    sirenLfoGain.gain.value = 140;
    const sirenLfo = context.createOscillator();
    sirenLfo.type = 'square';
    sirenLfo.frequency.value = 1.6;
    sirenLfo.connect(sirenLfoGain);
    sirenLfo.start();

    const sirenGain = context.createGain();
    sirenGain.gain.value = 0;
    const sirenOscillator = context.createOscillator();
    sirenOscillator.type = 'sawtooth';
    sirenOscillator.frequency.value = 620;
    sirenLfoGain.connect(sirenOscillator.frequency);
    sirenOscillator.connect(sirenGain);
    sirenGain.connect(master);
    sirenOscillator.start();

    this.context = context;
    this.master = master;
    this.engine = engine;
    this.engineSub = engineSub;
    this.engineSubGain = subGain;
    this.engineHarmonic = engineHarmonic;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;
    this.tireSource = tireSource;
    this.tireFilter = tireFilter;
    this.tireGain = tireGain;
    this.ambienceFilter = ambienceFilter;
    this.ambienceGain = ambienceGain;
    this.noiseBuffer = noiseBuffer;
    this.sirenOscillator = sirenOscillator;
    this.sirenGain = sirenGain;
    this.sirenLfo = sirenLfo;
    this.sirenLfoGain = sirenLfoGain;
  }

  /** Transient crash thump: low sine drop plus a filtered noise burst. */
  playImpact(strengthMetersPerSecond: number): void {
    const context = this.context;
    if (!context || !this.master) return;
    if (context.state === 'suspended') void context.resume();
    const now = context.currentTime;
    const strength = clamp(strengthMetersPerSecond / 8, 0.15, 1);

    const thump = context.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(120, now);
    thump.frequency.exponentialRampToValueAtTime(36, now + 0.22);
    const thumpGain = context.createGain();
    thumpGain.gain.setValueAtTime(0.3 * strength, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    thump.connect(thumpGain);
    thumpGain.connect(this.master);
    thump.start(now);
    thump.stop(now + 0.32);

    const burst = context.createBufferSource();
    burst.buffer = this.noiseBuffer;
    const burstFilter = context.createBiquadFilter();
    burstFilter.type = 'lowpass';
    burstFilter.frequency.setValueAtTime(1600 * strength + 300, now);
    burstFilter.frequency.exponentialRampToValueAtTime(120, now + 0.2);
    const burstGain = context.createGain();
    burstGain.gain.setValueAtTime(0.22 * strength, now);
    burstGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    burst.connect(burstFilter);
    burstFilter.connect(burstGain);
    burstGain.connect(this.master);
    burst.start(now);
    burst.stop(now + 0.26);
  }

  playArcadeReward(combo: number, streakMultiplier = 1): void {
    const context = this.context;
    if (!context || !this.master) return;
    if (context.state === 'suspended') void context.resume();
    const baseFrequency =
      (440 + (clamp(Math.floor(combo), 1, 5) - 1) * 48) * clamp(streakMultiplier, 1, 2.5);
    const now = context.currentTime;
    const intervals = [1, 1.25, 1.5];

    intervals.forEach((interval, index) => {
      const startsAt = now + index * 0.055;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(baseFrequency * interval, startsAt);
      gain.gain.setValueAtTime(0.0001, startsAt);
      gain.gain.exponentialRampToValueAtTime(0.085, startsAt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + 0.2);
      oscillator.connect(gain);
      gain.connect(this.master!);
      oscillator.start(startsAt);
      oscillator.stop(startsAt + 0.21);
    });
  }

  setSiren(active: boolean): void {
    this.sirenActive = active;
    const context = this.context;
    if (!context || !this.sirenGain) return;
    this.sirenGain.gain.setTargetAtTime(active ? 0.035 : 0, context.currentTime, 0.12);
  }

  update(car: CarState, input: PlayerInput): void {
    const context = this.context;
    if (!context || !this.engine || !this.engineHarmonic || !this.engineFilter) return;
    if (!this.engineSub || !this.engineSubGain || !this.tireFilter) return;
    if (context.state === 'suspended') void context.resume();
    const levels = vehicleAudioLevels(car, input);
    const now = context.currentTime;
    const forwardSpeed = Math.max(
      0,
      car.velocity.x * Math.sin(car.headingRadians) + car.velocity.y * Math.cos(car.headingRadians),
    );
    this.engine.frequency.setTargetAtTime(levels.engineFrequencyHz, now, 0.07);
    this.engineHarmonic.frequency.setTargetAtTime(levels.engineFrequencyHz * 2, now, 0.07);
    this.engineSub.frequency.setTargetAtTime(levels.engineFrequencyHz * 0.5, now, 0.07);
    this.engineSubGain.gain.setTargetAtTime(levels.engineSubGain, now, 0.1);
    this.engineFilter.frequency.setTargetAtTime(260 + forwardSpeed * 42, now, 0.12);
    this.engineGain?.gain.setTargetAtTime(levels.engineGain, now, 0.1);
    this.tireFilter.frequency.setTargetAtTime(levels.tireFrequencyHz, now, 0.1);
    this.tireGain?.gain.setTargetAtTime(levels.tireGain, now, 0.09);
    this.ambienceFilter?.frequency.setTargetAtTime(220 + forwardSpeed * 16, now, 0.2);
    this.ambienceGain?.gain.setTargetAtTime(levels.ambienceGain, now, 0.2);
  }

  setVolume(volume: number): void {
    this.preferences.volume = clamp(volume, 0, 1);
    this.persist();
    this.applyMasterVolume();
  }

  toggleMuted(): boolean {
    this.preferences.muted = !this.preferences.muted;
    this.persist();
    this.applyMasterVolume();
    return this.preferences.muted;
  }

  setMuted(muted: boolean): void {
    this.preferences.muted = muted;
    this.persist();
    this.applyMasterVolume();
  }

  destroy(): void {
    this.engine?.stop();
    this.engineSub?.stop();
    this.engineHarmonic?.stop();
    this.tireSource?.stop();
    this.sirenLfo?.stop();
    this.sirenOscillator?.stop();
    if (this.context) void this.context.close();
    this.context = null;
  }

  private applyMasterVolume(): void {
    if (!this.context || !this.master) return;
    const target = this.preferences.muted ? 0 : this.preferences.volume;
    this.master.gain.setTargetAtTime(target, this.context.currentTime, 0.035);
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.preferences));
    } catch {
      return;
    }
  }
}

function readPreferences(): AudioPreferences {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (parsed && typeof parsed === 'object') {
      const preferences = parsed as Partial<AudioPreferences>;
      return {
        volume:
          typeof preferences.volume === 'number' ? clamp(preferences.volume, 0, 1) : DEFAULT_VOLUME,
        muted: preferences.muted === true,
      };
    }
  } catch {
    return { volume: DEFAULT_VOLUME, muted: false };
  }
  return { volume: DEFAULT_VOLUME, muted: false };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : minimum;
}
