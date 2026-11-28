import type { PlayerInput } from '@openstreet-racer/shared';

const FORWARD_KEYS = new Set(['w', 'arrowup']);
const BRAKE_KEYS = new Set(['s', 'arrowdown']);
const LEFT_KEYS = new Set(['a', 'arrowleft']);
const RIGHT_KEYS = new Set(['d', 'arrowright']);
const HANDBRAKE_KEYS = new Set(['space']);
const CONTROL_KEYS = new Set([
  ...FORWARD_KEYS,
  ...BRAKE_KEYS,
  ...LEFT_KEYS,
  ...RIGHT_KEYS,
  ...HANDBRAKE_KEYS,
]);

const GAMEPAD_DEADZONE = 0.15;
const GAMEPAD_TRIGGER_THRESHOLD = 0.12;

/** Minimal structural type so the mapping logic is testable without a DOM. */
export interface GamepadLike {
  readonly axes: readonly number[];
  readonly buttons: readonly { pressed: boolean; value: number }[];
}

/**
 * Standard-mapping gamepad -> PlayerInput. Matches the NVIDIA Shield
 * controller and most Xbox/PlayStation pads in "standard" mode:
 * left stick = steer, RT/A = throttle, LT/B = brake, X/RB = handbrake.
 * D-pad also steers and drives for controllers without analog sticks.
 */
export function gamepadInputFromPad(pad: GamepadLike): PlayerInput {
  const axisSteer = Math.abs(pad.axes[0] ?? 0) > GAMEPAD_DEADZONE ? pad.axes[0] : 0;
  const dpadSteer = (button(pad, 15) ? 1 : 0) - (button(pad, 14) ? 1 : 0);
  const steer = clamp(Math.abs(dpadSteer) > 0 ? dpadSteer : axisSteer, -1, 1);
  const dpadUp = button(pad, 12) ? 1 : 0;
  const dpadDown = button(pad, 13) ? 1 : 0;
  return {
    steer,
    throttle: Math.min(1, Math.max(trigger(pad, 7) ? pad.buttons[7].value : 0, button(pad, 0) ? 1 : 0, dpadUp)),
    brake: Math.min(1, Math.max(trigger(pad, 6) ? pad.buttons[6].value : 0, button(pad, 1) ? 1 : 0, dpadDown)),
    handbrake: button(pad, 2) || button(pad, 5) ? 1 : 0,
  };
}

export class InputController {
  private readonly pressed = new Set<string>();
  private touchVertical = 0;
  private touchSteering = 0;
  private readonly joystick: HTMLElement;
  private readonly knob: HTMLElement;
  private pointerId: number | null = null;
  private mode: 'keyboard' | 'touch' | 'both' = 'both';
  private onGamepadChange: ((connected: boolean) => void) | null = null;
  private gamepadConnected = false;
  private readonly keyDownHandler: (event: KeyboardEvent) => void;
  private readonly keyUpHandler: (event: KeyboardEvent) => void;
  private readonly blurHandler: () => void;
  private readonly pointerDownHandler: (event: PointerEvent) => void;
  private readonly pointerMoveHandler: (event: PointerEvent) => void;
  private readonly pointerUpHandler: (event: PointerEvent) => void;
  private readonly gamepadConnectedHandler: () => void;
  private readonly gamepadDisconnectedHandler: () => void;

  constructor(joystick: HTMLElement, knob: HTMLElement) {
    this.joystick = joystick;
    this.knob = knob;
    this.keyDownHandler = (event) => this.onKeyDown(event);
    this.keyUpHandler = (event) => this.onKeyUp(event);
    this.blurHandler = () => this.clearInput();
    this.pointerDownHandler = (event) => this.onPointerDown(event);
    this.pointerMoveHandler = (event) => this.onPointerMove(event);
    this.pointerUpHandler = (event) => this.onPointerUp(event);
    this.gamepadConnectedHandler = () => this.setGamepadConnected(true);
    this.gamepadDisconnectedHandler = () => this.setGamepadConnected(false);
    window.addEventListener('keydown', this.keyDownHandler);
    window.addEventListener('keyup', this.keyUpHandler);
    window.addEventListener('blur', this.blurHandler);
    this.joystick.addEventListener('pointerdown', this.pointerDownHandler);
    this.joystick.addEventListener('pointermove', this.pointerMoveHandler);
    this.joystick.addEventListener('pointerup', this.pointerUpHandler);
    this.joystick.addEventListener('pointercancel', this.pointerUpHandler);
    window.addEventListener('gamepadconnected', this.gamepadConnectedHandler);
    window.addEventListener('gamepaddisconnected', this.gamepadDisconnectedHandler);
    // A pad may already be paired before we attach the listener.
    this.setGamepadConnected(connectedGamepad() !== null);
  }

  read(): PlayerInput {
    const keyboardEnabled = this.mode !== 'touch';
    const touchEnabled = this.mode !== 'keyboard';
    const keyboardSteering = keyboardEnabled
      ? Number(this.hasAny(RIGHT_KEYS)) - Number(this.hasAny(LEFT_KEYS))
      : 0;
    const touchThrottle = touchEnabled ? Math.max(this.touchVertical, 0) : 0;
    const touchBrake = touchEnabled ? Math.max(-this.touchVertical, 0) : 0;
    const keyboardThrottle = keyboardEnabled ? Number(this.hasAny(FORWARD_KEYS)) : 0;
    const keyboardBrake = keyboardEnabled ? Number(this.hasAny(BRAKE_KEYS)) : 0;
    const pad = connectedGamepad();
    const gamepad = pad ? gamepadInputFromPad(pad) : null;
    return {
      steer: strongest3(
        touchEnabled ? this.touchSteering : 0,
        keyboardSteering,
        gamepad?.steer ?? 0,
      ),
      throttle: Math.max(keyboardThrottle, touchThrottle, gamepad?.throttle ?? 0),
      brake: Math.max(keyboardBrake, touchBrake, gamepad?.brake ?? 0),
      handbrake: Math.max(
        keyboardEnabled ? Number(this.hasAny(HANDBRAKE_KEYS)) : 0,
        gamepad?.handbrake ?? 0,
      ),
    };
  }

  get gamepadActive(): boolean {
    return this.gamepadConnected;
  }

  setOnGamepadChange(listener: (connected: boolean) => void): void {
    this.onGamepadChange = listener;
    listener(this.gamepadConnected);
  }

  setMode(mode: 'keyboard' | 'touch' | 'both'): void {
    this.mode = mode;
    this.clearInput();
    document.body.dataset.controlMode = mode;
  }

  destroy(): void {
    window.removeEventListener('keydown', this.keyDownHandler);
    window.removeEventListener('keyup', this.keyUpHandler);
    window.removeEventListener('blur', this.blurHandler);
    this.joystick.removeEventListener('pointerdown', this.pointerDownHandler);
    this.joystick.removeEventListener('pointermove', this.pointerMoveHandler);
    this.joystick.removeEventListener('pointerup', this.pointerUpHandler);
    this.joystick.removeEventListener('pointercancel', this.pointerUpHandler);
    window.removeEventListener('gamepadconnected', this.gamepadConnectedHandler);
    window.removeEventListener('gamepaddisconnected', this.gamepadDisconnectedHandler);
    this.clearInput();
  }

  private setGamepadConnected(connected: boolean): void {
    if (this.gamepadConnected === connected) return;
    this.gamepadConnected = connected;
    this.onGamepadChange?.(connected);
  }

  private hasAny(keys: Set<string>): boolean {
    return [...keys].some((key) => this.pressed.has(key));
  }

  private onKeyDown(event: KeyboardEvent): void {
    const key = keyName(event);
    if (!CONTROL_KEYS.has(key) || isInteractiveTarget(event.target)) return;
    event.preventDefault();
    this.pressed.add(key);
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.pressed.delete(keyName(event));
  }

  private onPointerDown(event: PointerEvent): void {
    this.pointerId = event.pointerId;
    this.joystick.setPointerCapture(event.pointerId);
    this.onPointerMove(event);
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.pointerId !== event.pointerId) return;
    const bounds = this.joystick.getBoundingClientRect();
    const radius = bounds.width * 0.36;
    const deltaX = event.clientX - (bounds.left + bounds.width / 2);
    const deltaY = event.clientY - (bounds.top + bounds.height / 2);
    const magnitude = Math.max(Math.hypot(deltaX, deltaY), 1);
    const scale = Math.min(1, radius / magnitude);
    const x = deltaX * scale;
    const y = deltaY * scale;
    this.touchSteering = clamp(x / radius, -1, 1);
    this.touchVertical = clamp(-y / radius, -1, 1);
    this.knob.style.transform = `translate(${x}px, ${y}px)`;
  }

  private onPointerUp(event: PointerEvent): void {
    if (this.pointerId !== event.pointerId) return;
    this.pointerId = null;
    this.touchVertical = 0;
    this.touchSteering = 0;
    this.knob.style.transform = 'translate(0, 0)';
  }

  private clearInput(): void {
    this.pressed.clear();
    this.pointerId = null;
    this.touchVertical = 0;
    this.touchSteering = 0;
    this.knob.style.transform = 'translate(0, 0)';
  }
}

function connectedGamepad(): GamepadLike | null {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
  for (const pad of navigator.getGamepads()) {
    if (pad && pad.connected) return pad;
  }
  return null;
}

function button(pad: GamepadLike, index: number): boolean {
  return pad.buttons[index]?.pressed === true;
}

function trigger(pad: GamepadLike, index: number): boolean {
  return (pad.buttons[index]?.value ?? 0) > GAMEPAD_TRIGGER_THRESHOLD;
}

function strongest3(touch: number, keyboard: number, gamepad: number): number {
  const candidates = [
    [touch, Math.abs(touch)],
    [keyboard, Math.abs(keyboard)],
    [gamepad, Math.abs(gamepad)],
  ] as const;
  let best = 0;
  let bestMagnitude = 0;
  for (const [value, magnitude] of candidates) {
    if (magnitude > bestMagnitude) {
      best = value;
      bestMagnitude = magnitude;
    }
  }
  return best;
}

function keyName(event: KeyboardEvent): string {
  return event.code === 'Space' ? 'space' : event.key.toLowerCase();
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('input, textarea, select, [contenteditable="true"]') !== null
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
