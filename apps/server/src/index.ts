import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import {
  CHAT_MESSAGES_PER_WINDOW,
  CHAT_WINDOW_MS,
  FALLBACK_LOCATION,
  INTEREST_RADIUS_CELLS,
  MAX_CONNECTIONS,
  MAX_MESSAGE_BYTES,
  MAX_PLAYERS_PER_CELL,
  MAX_RELAYED_PLAYERS,
  MAX_STATE_MESSAGES_PER_SECOND,
  MAX_WORLD_ACTORS,
  MAX_WORLD_CONTROLS,
  MAX_WORLD_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  RELOCATIONS_PER_WINDOW,
  RELOCATION_WINDOW_MS,
  ROUTE_WINDOW_MS,
  ROUTES_PER_WINDOW,
  SERVER_BROADCAST_INTERVAL_MS,
  type ClientMessage,
  type NetworkCarState,
  type PublicPlayerState,
  type ServerMessage,
  type WorldSnapshot,
} from '@openstreet-racer/shared';
import { AmbientWorld, type AmbientWorldService } from './ambient-world';
import { InterestManager } from './interest';
import { OsmDataSource } from './osm-data';
import { limitTeleportDistance, parseClientMessage, publicPlayer } from './validation';

const MAX_INVALID_MESSAGES = 3;
const MAX_SERVER_BUFFERED_BYTES = 256 * 1024;
const MAX_GENERAL_MESSAGES_PER_SECOND = 60;
const IDLE_TIMEOUT_MS = 45_000;
const KEEPALIVE_INTERVAL_MS = 15_000;
const DEFAULT_PORT = 3001;
const AMBIENT_UPDATE_INTERVAL_MS = 500;
const SERVER_DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const DEFAULT_WEB_ROOT = resolve(SERVER_DIRECTORY, '../../web/dist');
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
};

export interface GameServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly webRoot?: string;
  readonly allowedOrigins?: readonly string[];
  readonly now?: () => number;
  readonly ambientWorld?: AmbientWorldService | null;
}

interface Session {
  readonly id: string;
  readonly socket: WebSocket;
  handle: string;
  car: NetworkCarState;
  lastSeenAt: number;
  lastStateAt: number;
  lastSequence: number;
  invalidMessages: number;
  stateTimes: number[];
  chatTimes: number[];
  relocationTimes: number[];
  routeTimes: number[];
  messageTimes: number[];
  lastWorldAt: number;
}

export function createGameServer(options: GameServerOptions = {}) {
  const now = options.now ?? Date.now;
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const port = options.port ?? readPort(process.env.PORT, DEFAULT_PORT);
  const webRoot = resolve(options.webRoot ?? process.env.WEB_ROOT ?? DEFAULT_WEB_ROOT);
  const allowedOrigins = options.allowedOrigins ?? readAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const ambientWorld =
    options.ambientWorld === undefined
      ? new AmbientWorld(new OsmDataSource())
      : options.ambientWorld;
  const interest = new InterestManager(INTEREST_RADIUS_CELLS, MAX_PLAYERS_PER_CELL);
  const sessions = new Map<string, Session>();
  const socketSessions = new Map<WebSocket, Session>();
  const dirtyStates = new Set<string>();
  const httpServer = createServer((request, response) => {
    void handleHttp(request, response, webRoot, sessions.size, interest.getCellCount());
  });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    const origin = request.headers.origin;
    if (allowedOrigins.length > 0 && (!origin || !allowedOrigins.includes(origin))) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (socketSessions.size >= MAX_CONNECTIONS) {
      rejectUpgrade(socket, 503, 'Server Full');
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (client) => {
      webSocketServer.emit('connection', client, request);
    });
  });

  webSocketServer.on('connection', (socket) => {
    const timestamp = now();
    const session: Session = {
      id: randomUUID(),
      socket,
      handle: '',
      car: fallbackCar(),
      lastSeenAt: timestamp,
      lastStateAt: timestamp,
      lastSequence: -1,
      invalidMessages: 0,
      stateTimes: [],
      chatTimes: [],
      relocationTimes: [],
      routeTimes: [],
      messageTimes: [],
      lastWorldAt: 0,
    };
    socketSessions.set(socket, session);
    socket.on('message', (data, isBinary) => handleMessage(session, data, isBinary));
    socket.on('pong', () => {
      session.lastSeenAt = now();
    });
    socket.on('close', () => removeSession(session));
    socket.on('error', () => removeSession(session));
  });

  const broadcastTimer = setInterval(flushStates, SERVER_BROADCAST_INTERVAL_MS);
  const heartbeatTimer = setInterval(heartbeat, KEEPALIVE_INTERVAL_MS);
  const ambientTimer = ambientWorld ? setInterval(flushWorld, AMBIENT_UPDATE_INTERVAL_MS) : null;
  broadcastTimer.unref();
  heartbeatTimer.unref();
  ambientTimer?.unref();

  function handleMessage(session: Session, rawData: RawData, isBinary: boolean): void {
    const timestamp = now();
    session.lastSeenAt = timestamp;
    if (isBinary) {
      invalid(session, 'BINARY_NOT_SUPPORTED', 'Messages must use UTF-8 JSON.');
      return;
    }
    const parsed = parseClientMessage(rawData.toString());
    if (!parsed.ok) {
      invalid(session, parsed.code, parsed.message);
      return;
    }
    if (!takeWindow(session.messageTimes, timestamp, 1_000, MAX_GENERAL_MESSAGES_PER_SECOND)) {
      invalid(session, 'MESSAGE_RATE_LIMIT', 'Too many messages.');
      return;
    }
    const message = parsed.message;
    if (!sessions.has(session.id)) {
      if (message.type !== 'hello') {
        invalid(session, 'HELLO_REQUIRED', 'Send a hello message before joining.');
        return;
      }
      join(session, message, timestamp);
      return;
    }
    if (message.type === 'hello') {
      invalid(session, 'ALREADY_JOINED', 'This connection has already joined.');
      return;
    }
    session.invalidMessages = 0;
    switch (message.type) {
      case 'state':
        updateState(session, message, timestamp);
        break;
      case 'relocate':
        relocate(session, message, timestamp);
        break;
      case 'chat':
        relayChat(session, message, timestamp);
        break;
      case 'ping':
        send(session.socket, {
          version: PROTOCOL_VERSION,
          type: 'pong',
          clientTimeMs: message.clientTimeMs,
          serverTimeMs: timestamp,
        });
        break;
      case 'route':
        requestRoute(session, message, timestamp);
        break;
    }
  }

  function join(
    session: Session,
    message: Extract<ClientMessage, { type: 'hello' }>,
    timestamp: number,
  ): void {
    session.handle = message.handle || `Driver-${session.id.slice(0, 5)}`;
    session.car = message.car;
    session.lastStateAt = timestamp;
    sessions.set(session.id, session);
    const delta = interest.update(session.id, session.car.position);
    if (delta.fullCells.some((cell) => cell.key === delta.centerCell.key)) {
      sessions.delete(session.id);
      interest.remove(session.id);
      send(
        session.socket,
        errorMessage('CELL_FULL', 'This nearby area is full. Try another location.'),
      );
      session.socket.close(1013, 'Area full');
      return;
    }
    send(session.socket, {
      version: PROTOCOL_VERSION,
      type: 'welcome',
      playerId: session.id,
      handle: session.handle,
      serverTimeMs: timestamp,
    });
    sendRoster(session);
    for (const peerId of limitedPeers(session.id)) {
      const peer = sessions.get(peerId);
      if (peer) sendRoster(peer);
    }
    void ambientWorld?.prepare(session.car.position).catch(() => undefined);
  }

  function updateState(
    session: Session,
    message: Extract<ClientMessage, { type: 'state' }>,
    timestamp: number,
  ): void {
    if (message.seq <= session.lastSequence) return;
    if (!takeWindow(session.stateTimes, timestamp, 1_000, MAX_STATE_MESSAGES_PER_SECOND)) {
      invalid(session, 'STATE_RATE_LIMIT', 'Player state updates are arriving too quickly.');
      return;
    }
    const elapsedSeconds = Math.max(0.05, (timestamp - session.lastStateAt) / 1_000);
    const previousCar = session.car;
    session.car = limitTeleportDistance(message.car, previousCar, elapsedSeconds);
    if (!refreshInterest(session, previousCar)) return;
    session.lastSequence = message.seq;
    session.lastStateAt = timestamp;
    dirtyStates.add(session.id);
  }

  function relocate(
    session: Session,
    message: Extract<ClientMessage, { type: 'relocate' }>,
    timestamp: number,
  ): void {
    if (message.seq <= session.lastSequence) return;
    if (
      !takeWindow(session.relocationTimes, timestamp, RELOCATION_WINDOW_MS, RELOCATIONS_PER_WINDOW)
    ) {
      invalid(session, 'RELOCATION_RATE_LIMIT', 'Too many location changes.');
      return;
    }
    const previousCar = session.car;
    session.car = message.car;
    if (!refreshInterest(session, previousCar)) return;
    session.lastSequence = message.seq;
    session.lastStateAt = timestamp;
    dirtyStates.add(session.id);
  }

  function refreshInterest(session: Session, previousCar: NetworkCarState): boolean {
    const previousPeers = interest.getPeers(session.id);
    const delta = interest.update(session.id, session.car.position);
    if (delta.fullCells.some((cell) => cell.key === delta.centerCell.key)) {
      session.car = previousCar;
      interest.update(session.id, previousCar.position);
      send(
        session.socket,
        errorMessage('CELL_FULL', 'This nearby area is full; your previous position was kept.'),
      );
      return false;
    }
    const currentPeers = interest.getPeers(session.id);
    for (const peerId of previousPeers) {
      if (currentPeers.has(peerId)) continue;
      const peer = sessions.get(peerId);
      if (peer)
        send(peer.socket, { version: PROTOCOL_VERSION, type: 'player-left', playerId: session.id });
    }
    for (const peerId of currentPeers) {
      if (previousPeers.has(peerId)) continue;
      const peer = sessions.get(peerId);
      if (peer) sendRoster(peer);
      sendRoster(session);
    }
    return true;
  }

  function relayChat(
    session: Session,
    message: Extract<ClientMessage, { type: 'chat' }>,
    timestamp: number,
  ): void {
    if (!takeWindow(session.chatTimes, timestamp, CHAT_WINDOW_MS, CHAT_MESSAGES_PER_WINDOW)) {
      send(
        session.socket,
        errorMessage('CHAT_RATE_LIMIT', 'Please wait before sending another chat message.'),
      );
      return;
    }
    const outgoing: ServerMessage = {
      version: PROTOCOL_VERSION,
      type: 'chat',
      playerId: session.id,
      handle: session.handle,
      text: message.text,
      serverTimeMs: timestamp,
    };
    send(session.socket, outgoing);
    for (const peerId of limitedPeers(session.id)) {
      const peer = sessions.get(peerId);
      if (peer) send(peer.socket, outgoing);
    }
  }

  function sendRoster(session: Session): void {
    const timestamp = now();
    const players = limitedPeers(session.id)
      .map((id) => sessions.get(id))
      .filter((peer): peer is Session => Boolean(peer))
      .map((peer) => publicState(peer, timestamp));
    send(session.socket, {
      version: PROTOCOL_VERSION,
      type: 'roster',
      players,
      serverTimeMs: timestamp,
    });
  }

  function limitedPeers(clientId: string): string[] {
    return [...interest.getPeers(clientId)].slice(0, MAX_RELAYED_PLAYERS);
  }

  function publicState(session: Session, timestamp: number): PublicPlayerState {
    return publicPlayer(session.id, session.handle, session.car, timestamp);
  }

  function flushStates(): void {
    if (!dirtyStates.size) return;
    const timestamp = now();
    const changed = [...dirtyStates]
      .map((id) => sessions.get(id))
      .filter((session): session is Session => Boolean(session));
    dirtyStates.clear();
    const byRecipient = new Map<string, PublicPlayerState[]>();
    for (const changedSession of changed) {
      const player = publicState(changedSession, timestamp);
      for (const recipientId of limitedPeers(changedSession.id)) {
        const players = byRecipient.get(recipientId) ?? [];
        players.push(player);
        byRecipient.set(recipientId, players);
      }
    }
    for (const [recipientId, players] of byRecipient) {
      const recipient = sessions.get(recipientId);
      if (recipient && players.length) {
        send(recipient.socket, {
          version: PROTOCOL_VERSION,
          type: 'states',
          players,
          serverTimeMs: timestamp,
        });
      }
    }
  }

  function flushWorld(): void {
    if (!ambientWorld) return;
    const timestamp = now();
    for (const session of sessions.values()) {
      if (timestamp - session.lastWorldAt < AMBIENT_UPDATE_INTERVAL_MS) continue;
      session.lastWorldAt = timestamp;
      const snapshot = ambientWorld.getSnapshot(session.car.position, timestamp);
      sendWorld(session.socket, snapshot);
    }
  }

  function requestRoute(
    session: Session,
    message: Extract<ClientMessage, { type: 'route' }>,
    timestamp: number,
  ): void {
    if (!takeWindow(session.routeTimes, timestamp, ROUTE_WINDOW_MS, ROUTES_PER_WINDOW)) {
      sendRouteFailure(session, message.requestId, 'Please wait before requesting another route.');
      return;
    }
    if (!ambientWorld) {
      sendRouteFailure(session, message.requestId, 'Road data is unavailable right now.');
      return;
    }
    void ambientWorld
      .findRoute(session.car.position, message.destination)
      .then((route) => {
        if (!sessions.has(session.id)) return;
        send(session.socket, {
          version: PROTOCOL_VERSION,
          type: 'route-result',
          result: { requestId: message.requestId, ok: true, ...route },
        });
      })
      .catch(() => {
        if (sessions.has(session.id)) {
          sendRouteFailure(session, message.requestId, 'No drivable route was found in this area.');
        }
      });
  }

  function sendRouteFailure(session: Session, requestId: number, message: string): void {
    send(session.socket, {
      version: PROTOCOL_VERSION,
      type: 'route-result',
      result: { requestId, ok: false, message },
    });
  }

  function heartbeat(): void {
    const timestamp = now();
    for (const [socket, session] of socketSessions) {
      if (timestamp - session.lastSeenAt > IDLE_TIMEOUT_MS) {
        socket.terminate();
        continue;
      }
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }

  function removeSession(session: Session): void {
    socketSessions.delete(session.socket);
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    dirtyStates.delete(session.id);
    const peers = interest.remove(session.id);
    for (const peerId of peers) {
      const peer = sessions.get(peerId);
      if (peer)
        send(peer.socket, { version: PROTOCOL_VERSION, type: 'player-left', playerId: session.id });
    }
  }

  function invalid(session: Session, code: string, message: string): void {
    session.invalidMessages += 1;
    send(session.socket, errorMessage(code, message));
    if (session.invalidMessages >= MAX_INVALID_MESSAGES || !sessions.has(session.id)) {
      session.socket.close(1008, code.slice(0, 100));
    }
  }

  async function handleHttp(
    request: IncomingMessage,
    response: ServerResponse,
    root: string,
    playerCount: number,
    cellCount: number,
  ): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/health' || url.pathname === '/ready') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify({ status: 'ok', players: playerCount, cells: cellCount }));
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' });
      response.end();
      return;
    }
    const pathname = decodePath(url.pathname);
    if (pathname === null) {
      response.writeHead(400);
      response.end();
      return;
    }
    const requestedFile = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
    const candidate = resolve(root, `.${requestedFile}`);
    if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
      response.writeHead(403);
      response.end();
      return;
    }
    try {
      const body = await readFile(candidate);
      const contentType =
        CONTENT_TYPES[extname(candidate).toLowerCase()] ?? 'application/octet-stream';
      const immutable = /\.[a-f0-9_-]{8,}\./i.test(candidate);
      response.writeHead(200, {
        'content-type': contentType,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'content-length': body.byteLength,
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch {
      if (extname(requestedFile)) {
        response.writeHead(404);
        response.end();
        return;
      }
      try {
        const index = await readFile(resolve(root, 'index.html'));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
        });
        response.end(index);
      } catch {
        response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Web app is not built. Run pnpm build first.');
      }
    }
  }

  async function listen(): Promise<{ host: string; port: number }> {
    await new Promise<void>((resolveListen, rejectListen) => {
      httpServer.once('error', rejectListen);
      httpServer.listen(port, host, () => {
        httpServer.off('error', rejectListen);
        resolveListen();
      });
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string')
      throw new Error('Game server did not bind a TCP port.');
    return { host: address.address, port: address.port };
  }

  async function close(): Promise<void> {
    clearInterval(broadcastTimer);
    clearInterval(heartbeatTimer);
    if (ambientTimer) clearInterval(ambientTimer);
    for (const client of webSocketServer.clients) client.terminate();
    await new Promise<void>((resolveClose) => {
      webSocketServer.close(() => {
        if (!httpServer.listening) {
          resolveClose();
          return;
        }
        httpServer.close(() => resolveClose());
      });
    });
  }

  return {
    httpServer,
    webSocketServer,
    listen,
    close,
    getMetrics: () => ({
      players: sessions.size,
      cells: interest.getCellCount(),
      pending: socketSessions.size,
    }),
  };
}

function takeWindow(
  entries: number[],
  timestamp: number,
  windowMs: number,
  maximum: number,
): boolean {
  let expired = 0;
  while (expired < entries.length && timestamp - entries[expired] >= windowMs) expired += 1;
  if (expired) entries.splice(0, expired);
  if (entries.length >= maximum) return false;
  entries.push(timestamp);
  return true;
}

function sendWorld(socket: WebSocket, snapshot: WorldSnapshot): void {
  let actors = snapshot.actors.slice(0, MAX_WORLD_ACTORS);
  let controls = snapshot.controls.slice(0, MAX_WORLD_CONTROLS);
  let message: ServerMessage = {
    version: PROTOCOL_VERSION,
    type: 'world',
    snapshot: { ...snapshot, actors, controls },
  };
  let payload = JSON.stringify(message);
  while (Buffer.byteLength(payload) > MAX_WORLD_MESSAGE_BYTES && actors.length > 0) {
    actors = actors.slice(0, -1);
    message = { ...message, snapshot: { ...snapshot, actors, controls } };
    payload = JSON.stringify(message);
  }
  while (Buffer.byteLength(payload) > MAX_WORLD_MESSAGE_BYTES && controls.length > 0) {
    controls = controls.slice(0, -1);
    message = { ...message, snapshot: { ...snapshot, actors, controls } };
    payload = JSON.stringify(message);
  }
  if (Buffer.byteLength(payload) > MAX_WORLD_MESSAGE_BYTES) {
    payload = JSON.stringify({
      version: PROTOCOL_VERSION,
      type: 'world',
      snapshot: { ...snapshot, actors: [], controls: [] },
    } satisfies ServerMessage);
  }
  sendSerialized(socket, payload);
}

function send(socket: WebSocket, message: ServerMessage): void {
  sendSerialized(socket, JSON.stringify(message));
}

function sendSerialized(socket: WebSocket, payload: string): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > MAX_SERVER_BUFFERED_BYTES) {
    socket.terminate();
    return;
  }
  socket.send(payload, (error) => {
    if (error) socket.terminate();
  });
}

function errorMessage(code: string, message: string): ServerMessage {
  return { version: PROTOCOL_VERSION, type: 'error', code, message };
}

function fallbackCar(): NetworkCarState {
  return {
    position: { ...FALLBACK_LOCATION },
    altitudeMeters: 0.6,
    velocity: { eastMetersPerSecond: 0, northMetersPerSecond: 0, upMetersPerSecond: 0 },
    headingRadians: 0,
    speedMetersPerSecond: 0,
  };
}

function readPort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65_535 ? parsed : fallback;
}

function readAllowedOrigins(value: string | undefined): readonly string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function startFromEnvironment(): void {
  const server = createGameServer();
  void server.listen().then(({ host, port }) => {
    console.log(`OpenStreetRacer server listening on ${host}:${port} (WS /ws)`);
  });
  const stop = (): void => {
    void server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startFromEnvironment();
}
