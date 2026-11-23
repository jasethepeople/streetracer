import type { LonLat } from './index';

export const PROTOCOL_VERSION = 1 as const;
export const ROOM_TILE_ZOOM = 14;
export const INTEREST_RADIUS_CELLS = 1;
export const MAX_PLAYERS_PER_CELL = 64;
export const MAX_RELAYED_PLAYERS = 96;
export const CHAT_WINDOW_MS = 10_000;
export const CHAT_MESSAGES_PER_WINDOW = 3;
export const MAX_STATE_MESSAGES_PER_SECOND = 20;
export const MAX_CONNECTIONS = 2_000;
export const MAX_MESSAGE_BYTES = 4_096;
export const MAX_CHAT_CHARACTERS = 160;
export const MAX_HANDLE_CHARACTERS = 20;
export const CLIENT_STATE_INTERVAL_MS = 100;
export const SERVER_BROADCAST_INTERVAL_MS = 100;
export const INTERPOLATION_DELAY_MS = 100;
export const MAX_EXTRAPOLATION_MS = 150;
export const MAX_FORWARD_SPEED_MPS = 36;
export const MAX_REVERSE_SPEED_MPS = 12;
export const MAX_HORIZONTAL_VELOCITY_MPS = 36;
export const MAX_VERTICAL_VELOCITY_MPS = 12;
export const MAX_TELEPORT_DISTANCE_METERS = 60;
export const RELOCATION_WINDOW_MS = 60_000;
export const RELOCATIONS_PER_WINDOW = 6;

export interface NetworkCarState {
  readonly position: Readonly<LonLat>;
  readonly altitudeMeters: number;
  readonly velocity: Readonly<{
    eastMetersPerSecond: number;
    northMetersPerSecond: number;
    upMetersPerSecond: number;
  }>;
  readonly headingRadians: number;
  readonly speedMetersPerSecond: number;
}

export interface PublicPlayerState {
  readonly id: string;
  readonly handle: string;
  readonly car: NetworkCarState;
  readonly serverTimeMs: number;
}

export type ClientMessage =
  | {
      readonly version: 1;
      readonly type: 'hello';
      readonly handle: string;
      readonly car: NetworkCarState;
    }
  | {
      readonly version: 1;
      readonly type: 'state';
      readonly seq: number;
      readonly car: NetworkCarState;
    }
  | {
      readonly version: 1;
      readonly type: 'relocate';
      readonly seq: number;
      readonly car: NetworkCarState;
    }
  | { readonly version: 1; readonly type: 'chat'; readonly text: string }
  | { readonly version: 1; readonly type: 'ping'; readonly clientTimeMs: number };

export type ServerMessage =
  | {
      readonly version: 1;
      readonly type: 'welcome';
      readonly playerId: string;
      readonly handle: string;
      readonly serverTimeMs: number;
    }
  | {
      readonly version: 1;
      readonly type: 'roster';
      readonly players: readonly PublicPlayerState[];
      readonly serverTimeMs: number;
    }
  | {
      readonly version: 1;
      readonly type: 'states';
      readonly players: readonly PublicPlayerState[];
      readonly serverTimeMs: number;
    }
  | { readonly version: 1; readonly type: 'player-left'; readonly playerId: string }
  | {
      readonly version: 1;
      readonly type: 'chat';
      readonly playerId: string;
      readonly handle: string;
      readonly text: string;
      readonly serverTimeMs: number;
    }
  | {
      readonly version: 1;
      readonly type: 'pong';
      readonly clientTimeMs: number;
      readonly serverTimeMs: number;
    }
  | {
      readonly version: 1;
      readonly type: 'error';
      readonly code: string;
      readonly message: string;
    };
