import {
  CLIENT_STATE_INTERVAL_MS,
  MAX_CHAT_CHARACTERS,
  PROTOCOL_VERSION,
  type LonLat,
  type NetworkCarState,
  type PublicPlayerState,
  type RouteFailure,
  type RouteResult,
  type ServerMessage,
  type WorldSnapshot,
} from '@openstreet-racer/shared';

export interface MultiplayerClientCallbacks {
  readonly getCar: () => NetworkCarState;
  readonly onRoster: (players: readonly PublicPlayerState[], receivedAt: number) => void;
  readonly onPlayerState: (player: PublicPlayerState, receivedAt: number) => void;
  readonly onPlayerLeft: (playerId: string) => void;
  readonly onChat: (message: Extract<ServerMessage, { type: 'chat' }>) => void;
  readonly onWorld: (snapshot: WorldSnapshot, receivedAt: number) => void;
  readonly onRoute: (result: RouteResult | RouteFailure) => void;
  readonly onStatus: (message: string) => void;
}

const PING_INTERVAL_MS = 10_000;
const MAX_BUFFERED_BYTES = 64 * 1024;

export class MultiplayerClient {
  private socket: WebSocket | null = null;
  private readonly stateTimer: number;
  private readonly pingTimer: number;
  private reconnectTimer = 0;
  private reconnectAttempt = 0;
  private sequence = 0;
  private routeSequence = 1;
  private handle = '';
  private joined = false;
  private disposed = false;

  constructor(
    private readonly url: string,
    private readonly requestedHandle: string,
    private readonly callbacks: MultiplayerClientCallbacks,
  ) {
    this.stateTimer = window.setInterval(() => this.sendState(), CLIENT_STATE_INTERVAL_MS);
    this.pingTimer = window.setInterval(() => this.sendPing(), PING_INTERVAL_MS);
    this.connect();
  }

  sendChat(text: string): boolean {
    const message = text.normalize('NFKC').trim();
    if (!message || Array.from(message).length > MAX_CHAT_CHARACTERS || !this.joined) return false;
    return this.send({ version: PROTOCOL_VERSION, type: 'chat', text: message });
  }

  requestRoute(destination: LonLat): number | null {
    if (!this.joined) return null;
    const requestId = this.routeSequence++;
    const sent = this.send({ version: PROTOCOL_VERSION, type: 'route', requestId, destination });
    return sent ? requestId : null;
  }

  relocate(): void {
    if (!this.joined) return;
    this.send({
      version: PROTOCOL_VERSION,
      type: 'relocate',
      seq: this.sequence++,
      car: this.callbacks.getCar(),
    });
  }

  dispose(): void {
    this.disposed = true;
    window.clearInterval(this.stateTimer);
    window.clearInterval(this.pingTimer);
    window.clearTimeout(this.reconnectTimer);
    this.socket?.close(1000, 'Leaving the game');
    this.socket = null;
  }

  private connect(): void {
    if (this.disposed) return;
    this.callbacks.onStatus('Connecting to nearby drivers…');
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.addEventListener('open', () => {
      if (this.socket !== socket || this.disposed) return;
      this.reconnectAttempt = 0;
      this.joined = false;
      this.handle = this.requestedHandle || createGuestHandle();
      this.callbacks.onStatus('Connected · joining nearby drivers');
      this.send({
        version: PROTOCOL_VERSION,
        type: 'hello',
        handle: this.handle,
        car: this.callbacks.getCar(),
      });
    });
    socket.addEventListener('message', (event: MessageEvent<string>) => {
      if (this.socket !== socket || typeof event.data !== 'string') return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      this.receive(message);
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.joined = false;
      this.callbacks.onRoster([], performance.now());
      if (!this.disposed) {
        this.callbacks.onStatus('Multiplayer offline · reconnecting');
        this.scheduleReconnect();
      }
    });
    socket.addEventListener('error', () => {
      if (this.socket === socket)
        this.callbacks.onStatus('Multiplayer connection failed · retrying');
    });
  }

  private receive(message: ServerMessage): void {
    const receivedAt = performance.now();
    switch (message.type) {
      case 'welcome':
        this.joined = true;
        this.handle = message.handle;
        this.callbacks.onStatus(`Online as ${message.handle}`);
        break;
      case 'roster':
        this.callbacks.onRoster(message.players, receivedAt);
        break;
      case 'states':
        for (const player of message.players) this.callbacks.onPlayerState(player, receivedAt);
        break;
      case 'player-left':
        this.callbacks.onPlayerLeft(message.playerId);
        break;
      case 'chat':
        this.callbacks.onChat(message);
        break;
      case 'world':
        this.callbacks.onWorld(message.snapshot, receivedAt);
        break;
      case 'route-result':
        this.callbacks.onRoute(message.result);
        break;
      case 'pong':
        break;
      case 'error':
        this.callbacks.onStatus(message.message);
        break;
    }
  }

  private sendState(): void {
    if (!this.joined) return;
    this.send({
      version: PROTOCOL_VERSION,
      type: 'state',
      seq: this.sequence++,
      car: this.callbacks.getCar(),
    });
  }

  private sendPing(): void {
    if (!this.joined) return;
    this.send({ version: PROTOCOL_VERSION, type: 'ping', clientTimeMs: performance.now() });
  }

  private send(message: object): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delay = Math.min(5_000, 500 * 2 ** Math.min(this.reconnectAttempt, 4));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(
      () => {
        this.reconnectTimer = 0;
        this.connect();
      },
      delay + Math.random() * 250,
    );
  }
}

export function defaultMultiplayerUrl(): string {
  const configured = import.meta.env.VITE_MULTIPLAYER_URL?.trim();
  const url = new URL(configured || '/ws', window.location.href);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  return url.toString();
}

export function getOrCreateHandle(): string {
  try {
    const key = 'openstreet-racer-handle';
    const saved = window.localStorage.getItem(key);
    if (saved) return saved;
    const handle = createGuestHandle();
    window.localStorage.setItem(key, handle);
    return handle;
  } catch {
    return createGuestHandle();
  }
}

function createGuestHandle(): string {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return `Driver-${(value[0] % 10_000).toString().padStart(4, '0')}`;
}
