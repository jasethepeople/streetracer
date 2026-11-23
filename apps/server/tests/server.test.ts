import { afterAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { NetworkCarState, ServerMessage } from '@openstreet-racer/shared';
import { localMetersToLonLat } from '@openstreet-racer/world';
import { createGameServer } from '../src/index';
import type { AmbientWorldService } from '../src/ambient-world';

const ORIGIN = { longitude: -104.9903, latitude: 39.7392 };
const ambientWorld: AmbientWorldService = {
  prepare: async () => undefined,
  getSnapshot: (_location, serverTimeMs = 10_000) => ({
    status: 'ready',
    actors: [
      {
        id: 'traffic-test',
        kind: 'vehicle',
        vehicleClass: 'car',
        position: ORIGIN,
        headingRadians: Math.PI / 2,
        speedMetersPerSecond: 5,
      },
    ],
    controls: [],
    serverTimeMs,
  }),
  findRoute: async (origin, destination) => ({
    points: [origin, destination],
    distanceMeters: 100,
    travelTimeSeconds: 10,
  }),
};
const server = createGameServer({
  host: '127.0.0.1',
  port: 0,
  now: () => 10_000,
  ambientWorld,
});
let serverUrl = '';
const clients: WebSocket[] = [];

const started = server.listen().then(({ host, port }) => {
  serverUrl = `ws://${host}:${port}/ws`;
});

afterAll(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await server.close();
});

describe('WebSocket game server', () => {
  it('joins nearby drivers, relays bounded state and chat, and reports health', async () => {
    await started;
    const first = await connect('Alpha');
    const firstWelcome = await first.waitFor((message) => message.type === 'welcome');
    expect(firstWelcome.type).toBe('welcome');
    if (firstWelcome.type !== 'welcome') return;

    const firstRoster = await first.waitFor((message) => message.type === 'roster');
    expect(firstRoster.type).toBe('roster');
    if (firstRoster.type !== 'roster') return;
    expect(firstRoster.players).toHaveLength(0);

    const firstWorld = await first.waitFor((message) => message.type === 'world');
    expect(firstWorld.type).toBe('world');
    if (firstWorld.type !== 'world') return;
    expect(firstWorld.snapshot.status).toBe('ready');
    expect(firstWorld.snapshot.actors.map((actor) => actor.id)).toEqual(['traffic-test']);

    const second = await connect('Bravo');
    const secondWelcome = await second.waitFor((message) => message.type === 'welcome');
    expect(secondWelcome.type).toBe('welcome');
    const secondRoster = await second.waitFor((message) => message.type === 'roster');
    expect(secondRoster.type).toBe('roster');
    if (secondRoster.type !== 'roster' || secondWelcome.type !== 'welcome') return;
    expect(secondRoster.players.map((player) => player.id)).toContain(firstWelcome.playerId);

    const secondWorld = await second.waitFor((message) => message.type === 'world');
    expect(secondWorld.type).toBe('world');
    if (secondWorld.type !== 'world') return;
    expect(secondWorld.snapshot.actors).toEqual(firstWorld.snapshot.actors);

    first.socket.send(
      JSON.stringify({
        version: 1,
        type: 'route',
        requestId: 1,
        destination: localMetersToLonLat({ x: 100, y: 0 }, ORIGIN),
      }),
    );
    const route = await first.waitFor((message) => message.type === 'route-result');
    expect(route.type).toBe('route-result');
    if (route.type !== 'route-result') return;
    expect(route.result).toMatchObject({ requestId: 1, ok: true, distanceMeters: 100 });

    const firstUpdatedRoster = await first.waitFor(
      (message) =>
        message.type === 'roster' &&
        message.players.some((player) => player.id === secondWelcome.playerId),
    );
    expect(firstUpdatedRoster.type).toBe('roster');

    const movedCar = {
      ...carAt(0, 0),
      position: localMetersToLonLat({ x: 1_000, y: 0 }, ORIGIN),
      speedMetersPerSecond: 200,
      velocity: { eastMetersPerSecond: 100, northMetersPerSecond: 100, upMetersPerSecond: 0 },
    };
    first.socket.send(JSON.stringify({ version: 1, type: 'state', seq: 1, car: movedCar }));
    const relayedState = await second.waitFor(
      (message) =>
        message.type === 'states' &&
        message.players.some((player) => player.id === firstWelcome.playerId),
    );
    expect(relayedState.type).toBe('states');
    if (relayedState.type === 'states') {
      const player = relayedState.players.find((entry) => entry.id === firstWelcome.playerId)!;
      expect(player.car.speedMetersPerSecond).toBe(36);
      expect(player.car.velocity.eastMetersPerSecond).toBeCloseTo(25.455, 2);
      expect(player.car.position.longitude).toBeLessThan(movedCar.position.longitude);
    }

    const firstChat = first.waitFor((message) => message.type === 'chat');
    const secondChat = second.waitFor((message) => message.type === 'chat');
    first.socket.send(JSON.stringify({ version: 1, type: 'chat', text: 'Hello, nearby drivers!' }));
    await expect(firstChat).resolves.toMatchObject({
      type: 'chat',
      handle: 'Alpha',
      text: 'Hello, nearby drivers!',
    });
    await expect(secondChat).resolves.toMatchObject({
      type: 'chat',
      handle: 'Alpha',
      text: 'Hello, nearby drivers!',
    });

    const response = await fetch(serverUrl.replace(/^ws/, 'http').replace('/ws', '/health'));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok', players: 2 });
  });
});

interface ConnectedClient {
  readonly socket: WebSocket;
  waitFor(predicate: (message: ServerMessage) => boolean): Promise<ServerMessage>;
}

async function connect(handle: string): Promise<ConnectedClient> {
  const socket = new WebSocket(serverUrl);
  clients.push(socket);
  const messages: ServerMessage[] = [];
  const waiters = new Set<{
    predicate: (message: ServerMessage) => boolean;
    resolve: (message: ServerMessage) => void;
    reject: (error: Error) => void;
  }>();
  socket.on('message', (data) => {
    let message: ServerMessage;
    try {
      message = JSON.parse(data.toString()) as ServerMessage;
    } catch {
      return;
    }
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (!waiter.predicate(message)) continue;
      waiters.delete(waiter);
      waiter.resolve(message);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify({ version: 1, type: 'hello', handle, car: carAt(0, 0) }));
  return {
    socket,
    waitFor(predicate) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject };
        waiters.add(waiter);
        setTimeout(() => {
          if (!waiters.delete(waiter)) return;
          reject(new Error(`Timed out waiting for message from ${handle}`));
        }, 2_000).unref();
      });
    },
  };
}

function carAt(eastMeters: number, northMeters: number): NetworkCarState {
  return {
    position: localMetersToLonLat({ x: eastMeters, y: northMeters }, ORIGIN),
    altitudeMeters: 0.6,
    velocity: { eastMetersPerSecond: 0, northMetersPerSecond: 0, upMetersPerSecond: 0 },
    headingRadians: 0,
    speedMetersPerSecond: 0,
  };
}
