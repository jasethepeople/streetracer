export interface HudElements {
  speed: HTMLElement;
  street: HTMLElement;
  location: HTMLElement;
  status: HTMLElement;
  wanted?: HTMLElement;
}

export type WantedChaseState = 'chase' | 'evading' | 'clear';

export interface WantedHudState {
  level: number;
  chaseState: WantedChaseState;
  flash?: boolean;
  siren?: boolean;
}

export interface HudState {
  speedMetersPerSecond: number;
  streetName: string | null;
  locationLabel: string;
  statusMessage: string;
  wanted?: WantedHudState | null;
}

export function wantedStarString(level: number, max = 5): string {
  const clamped = Math.max(0, Math.min(max, Math.floor(level)));
  let stars = '';
  for (let i = 0; i < max; i += 1) stars += i < clamped ? '★' : '☆';
  return stars;
}

export function wantedChaseLabel(chaseState: WantedChaseState): string {
  if (chaseState === 'chase') return 'In pursuit';
  if (chaseState === 'evading') return 'Evading';
  return '';
}

export function renderWantedElement(
  element: HTMLElement,
  state: WantedHudState | null | undefined,
): void {
  if (!state || state.chaseState === 'clear') {
    element.hidden = true;
    element.dataset.chase = 'clear';    element.dataset.chaseLabel = '';
    element.dataset.flash = 'false';
    element.dataset.siren = 'false';
    return;
    return;
  }
  element.textContent = wantedStarString(state.level);
  element.dataset.chase = state.chaseState;
  element.dataset.chaseLabel = wantedChaseLabel(state.chaseState);
  element.dataset.flash = String(state.flash ?? false);
  element.dataset.siren = String(state.siren ?? false);
}

export function renderHud(elements: HudElements, state: HudState): void {
  const speed = Math.round(Math.abs(state.speedMetersPerSecond) * 3.6);
  elements.speed.textContent = `${speed} km/h`;
  elements.street.textContent = state.streetName ?? 'Finding a street…';
  elements.location.textContent = state.locationLabel;
  elements.status.textContent = state.statusMessage;
  if (elements.wanted) renderWantedElement(elements.wanted, state.wanted ?? null);
}
