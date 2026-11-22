import type { DriveInput } from '@openstreet-racer/vehicle';

const FORWARD_KEYS = new Set(['w', 'arrowup']);
const REVERSE_KEYS = new Set(['s', 'arrowdown']);
const LEFT_KEYS = new Set(['a', 'arrowleft']);
const RIGHT_KEYS = new Set(['d', 'arrowright']);

export class InputController {
  private readonly pressed = new Set<string>();
  private touchThrottle = 0;
  private touchSteering = 0;
  private readonly joystick: HTMLElement;
  private readonly knob: HTMLElement;
  private pointerId: number | null = null;
  private readonly keyDownHandler: (event: KeyboardEvent) => void;
  private readonly keyUpHandler: (event: KeyboardEvent) => void;
  private readonly blurHandler: () => void;
  private readonly pointerDownHandler: (event: PointerEvent) => void;
  private readonly pointerMoveHandler: (event: PointerEvent) => void;
  private readonly pointerUpHandler: (event: PointerEvent) => void;

  constructor(joystick: HTMLElement, knob: HTMLElement) {
    this.joystick = joystick;
    this.knob = knob;
    this.keyDownHandler = (event) => this.onKeyDown(event);
    this.keyUpHandler = (event) => this.onKeyUp(event);
    this.blurHandler = () => this.pressed.clear();
    this.pointerDownHandler = (event) => this.onPointerDown(event);
    this.pointerMoveHandler = (event) => this.onPointerMove(event);
    this.pointerUpHandler = (event) => this.onPointerUp(event);
    window.addEventListener('keydown', this.keyDownHandler);
    window.addEventListener('keyup', this.keyUpHandler);
    window.addEventListener('blur', this.blurHandler);
    this.joystick.addEventListener('pointerdown', this.pointerDownHandler);
    this.joystick.addEventListener('pointermove', this.pointerMoveHandler);
    this.joystick.addEventListener('pointerup', this.pointerUpHandler);
    this.joystick.addEventListener('pointercancel', this.pointerUpHandler);
  }

  read(): DriveInput {
    const keyboardThrottle = Number(this.hasAny(FORWARD_KEYS)) - Number(this.hasAny(REVERSE_KEYS));
    const keyboardSteering = Number(this.hasAny(RIGHT_KEYS)) - Number(this.hasAny(LEFT_KEYS));
    return {
      throttle:
        Math.abs(this.touchThrottle) > Math.abs(keyboardThrottle)
          ? this.touchThrottle
          : keyboardThrottle,
      steering:
        Math.abs(this.touchSteering) > Math.abs(keyboardSteering)
          ? this.touchSteering
          : keyboardSteering,
    };
  }

  destroy(): void {
    window.removeEventListener('keydown', this.keyDownHandler);
    window.removeEventListener('keyup', this.keyUpHandler);
    window.removeEventListener('blur', this.blurHandler);
    this.joystick.removeEventListener('pointerdown', this.pointerDownHandler);
    this.joystick.removeEventListener('pointermove', this.pointerMoveHandler);
    this.joystick.removeEventListener('pointerup', this.pointerUpHandler);
    this.joystick.removeEventListener('pointercancel', this.pointerUpHandler);
  }

  private hasAny(keys: Set<string>): boolean {
    return [...keys].some((key) => this.pressed.has(key));
  }

  private onKeyDown(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    if (![...FORWARD_KEYS, ...REVERSE_KEYS, ...LEFT_KEYS, ...RIGHT_KEYS].includes(key)) return;
    if (document.activeElement instanceof HTMLInputElement) return;
    event.preventDefault();
    this.pressed.add(key);
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.pressed.delete(event.key.toLowerCase());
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
    this.touchThrottle = clamp(-y / radius, -1, 1);
    this.knob.style.transform = `translate(${x}px, ${y}px)`;
  }

  private onPointerUp(event: PointerEvent): void {
    if (this.pointerId !== event.pointerId) return;
    this.pointerId = null;
    this.touchThrottle = 0;
    this.touchSteering = 0;
    this.knob.style.transform = 'translate(0, 0)';
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
