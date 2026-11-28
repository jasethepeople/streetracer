import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { MissionOffer, ServerMessage } from '@openstreet-racer/shared';
import { localMetersToLonLat } from '@openstreet-racer/world';
import { createGameServer } from '../src/index';
import { PlayerStore } from '../src/player-store';
import { CommunityRaceStore } from '../src/community-race-store';
import { LedgerService } from '../src/ledger-service';
import { verifyLedgerFile, ZERO_HASH, type Camp1Event, type Json } from '@openstreet-racer/shared/ledger';

const ORIGIN = { longitude: -104.9903, latitude: 39.7392 };
const MISSION_OFFER: MissionOffer = {
  id: 'mission-checkpoint-test',
  kind: 'checkpoint-race',
  title: 'Checkpoint race · Market → Park',
  areaKey: '14/3413/6218',
  pickup: { id: 'node-1', name: 'Market', category: 'shop', location: ORIGIN },
  destination: { id: 'node-2', name: 'Park', category: 'park', location: ORIGIN },
  route: [ORIGIN, localMetersToLonLat({ x: 100, y: 0 }, ORIGIN)],
  checkpoints: [ORIGIN],
  distanceMeters: 1_000,
  minimumTimeSeconds: 2,
  timeLimitSeconds: 120,
  rewardCents: 8_000,
};

const dataDir = join(tmpdir(), `openstreet-racer-ledger-server-${randomUUID()}`);
const playerStore = new PlayerStore(dataDir);
const communityRaceStore = new CommunityRaceStore(dataDir);
const ledgerService = new LedgerService(dataDir, playerStore);
let serverTimeMs = 10_000;
const ambientWorld = {
  prepare: async () => undefined,
  getSnapshot: (_location: unknown, time = 10_000) => ({
    status: 'ready' as const,
    actors: [],
    controls: [],
    serverTimeMs: time,
  }),
  findRoute: async () => ({
    points: [ORIGIN, ORIGIN] as const,
    distanceMeters: 100,
    travelTimeSeconds: 10,
  }),
  getMissionOffers: async () => [MISSION_OFFER],
};
const server = createGameServer({
  host: '127.0.0.1',
  port: 0,
  now: () => serverTimeMs,
  ambientWorld,
  playerStore,
  communityRaceStore,
  ledgerService,
});
let serverUrl = '';
let httpUrl = '';
const clients: WebSocket[] = [];

beforeAll(async () => {
  const { host, port } = await server.listen();
  serverUrl = `ws://${host}:${port}/ws`;
  httpUrl = `http://${host}:${port}`;
});

afterAll(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await server.close();
  await playerStore.close();
  await communityRaceStore.close();
  await rm(dataDir, { recursive: true, force: true });
});

interface ConnectedClient {
  readonly socket: WebSocket;
  waitFor(predicate: (message: ServerMessage) => boolean): Promise<ServerMessage>;
}

function car() {
  return {
    position: ORIGIN,
    altitudeMeters: 0.6,
    velocity: { eastMetersPerSecond: 0, northMetersPerSecond: 0, upMetersPerSecond: 0 },
    headingRadians: 0,
    speedMetersPerSecond: 0,
  };
}

async function connect(handle: string, anonymousPlayerId: string): Promise<ConnectedClient> {
  const socket = new WebSocket(serverUrl);
  clients.push(socket);
  const messages: ServerMessage[] = [];
  const waiters = new Set<{
    predicate: (message: ServerMessage) => boolean;
    resolve: (message: ServerMessage) => void;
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
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.once('open', () => resolveOpen());
    socket.once('error', rejectOpen);
  });
  socket.send(JSON.stringify({ version: 1, type: 'hello', handle, anonymousPlayerId, car: car() }));
  return {
    socket,
    waitFor(predicate) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiters.add(waiter);
        setTimeout(() => {
          if (!waiters.delete(waiter)) return;
          reject(new Error(`Timed out waiting for message from ${handle}`));
        }, 2_000).unref();
      });
    },
  };
}

describe('server ledger hooks and verify endpoint', () => {
  it('records drive.session, garage.changed, mission.completed, and race.result from live play, and /ledger/verify passes', { timeout: 30_000 }, async () => {
    const client = await connect('LedgerDriver', 'e5f7a3c1-0000-49f4-8c35-8d5168f75e0a');
    const welcome = await client.waitFor((message) => message.type === 'welcome');
    expect(welcome.type).toBe('welcome');

    client.socket.send(JSON.stringify({ version: 1, type: 'missions-request' }));
    const missions = await client.waitFor((message) => message.type === 'missions');
    expect(missions).toMatchObject({ offers: [{ id: MISSION_OFFER.id }] });

    client.socket.send(
      JSON.stringify({ version: 1, type: 'mission-action', action: 'accept', missionId: MISSION_OFFER.id }),
    );
    await client.waitFor(
      (message) =>
        message.type === 'progress' && message.profile.activeMission?.startedAtMs === null,
    );
    client.socket.send(
      JSON.stringify({ version: 1, type: 'mission-action', action: 'start', missionId: MISSION_OFFER.id }),
    );
    await client.waitFor(
      (message) =>
        message.type === 'progress' && message.profile.activeMission?.startedAtMs !== null,
    );
    client.socket.send(
      JSON.stringify({
        version: 1,
        type: 'mission-action',
        action: 'checkpoint',
        missionId: MISSION_OFFER.id,
        checkpointIndex: 0,
      }),
    );
    await client.waitFor(
      (message) =>
        message.type === 'progress' && message.profile.activeMission?.nextCheckpointIndex === 1,
    );

    serverTimeMs = 25_000;
    client.socket.send(
      JSON.stringify({ version: 1, type: 'mission-action', action: 'complete', missionId: MISSION_OFFER.id }),
    );
    await client.waitFor(
      (message) => message.type === 'progress' && message.profile.balanceCents === 8_000,
    );

    client.socket.send(
      JSON.stringify({ version: 1, type: 'garage-action', action: 'select', vehicleId: 'sedan' }),
    );
    await client.waitFor((message) => message.type === 'progress');

    // The verification endpoint must accept the ledger recorded by live play.
    const response = await fetch(`${httpUrl}/ledger/verify`);
    expect(response.status).toBe(200);
    const verification = (await response.json()) as { valid: boolean; events: number };
    expect(verification.valid).toBe(true);

    // Ledger appends are fire-and-forget: poll until every play event has landed.
    let types: string[];
    const deadline = Date.now() + 5_000;
    for (;;) {
      const text = await readFile(ledgerService.filePath, 'utf8');
      types = text
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as Camp1Event).type);
      if (
        types.includes('drive.session') &&
        types.includes('garage.changed') &&
        types.includes('mission.completed') &&
        types.includes('race.result')
      ) break;
      if (Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // Startup mod loading writes mod.installed rows before any client connects.
    expect(types[0]).toBe('mod.installed');
    expect(types).toContain('mission.completed');
    expect(types).toContain('race.result');
    expect(types).toContain('garage.changed');
    for (const type of types) {
      expect([
        'drive.session',
        'race.result',
        'mod.installed',
        'garage.changed',
        'mission.completed',
      ]).toContain(type);
    }

    const fileVerification = await verifyLedgerFile(ledgerService.filePath);
    expect(fileVerification.valid).toBe(true);
    expect(fileVerification.events).toBe(types.length);
  });

  it('rejects a tampered ledger through /ledger/verify without breaking the server', { timeout: 15_000 }, async () => {
    const { writeFile } = await import('node:fs/promises');
    const text = await readFile(ledgerService.filePath, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    const event = JSON.parse(lines[lines.length - 1]) as Camp1Event;
    const tampered = { ...event, sig: event.sig.replace(/^./, event.sig.startsWith('0') ? '1' : '0') };
    lines[lines.length - 1] = JSON.stringify(tampered);
    await writeFile(ledgerService.filePath, lines.join('\n') + '\n');

    const response = await fetch(`${httpUrl}/ledger/verify`);
    expect(response.status).toBe(200);
    const verification = (await response.json()) as {
      valid: boolean;
      firstFailure: { seq: number; reason: string } | null;
    };
    expect(verification.valid).toBe(false);
    // Failures are reported at the event's one-based line position.
    expect(verification.firstFailure?.seq).toBe(lines.length);
    expect(verification.firstFailure?.reason).toBe(
      'Ed25519 signature over the 32 hash bytes is invalid',
    );

    // The game is unaffected: the server still answers /health and accepts play.
    const health = await fetch(`${httpUrl}/health`);
    expect(health.status).toBe(200);
    const again = await connect('StillPlaying', randomUUID());
    const stillWelcome = await again.waitFor((message) => message.type === 'welcome');
    expect(stillWelcome.type).toBe('welcome');
  });

  it('rejects through /ledger/verify an event signed with the wrong key for its actor', { timeout: 15_000 }, async () => {
    // Forge a well-formed event that chains correctly onto the real tail but is
    // signed by a foreign key while claiming a bound player actor. Every check
    // except the actor->key binding passes, so the endpoint must reject it on
    // the binding alone (CAMP1-REFERENCE.md verification check 6).
    const { generateKeyPairSync } = await import('node:crypto');
    const { canonicalJson, eventHash, signHash } = await import('@openstreet-racer/shared/ledger');
    const foreign = generateKeyPairSync('ed25519');
    const foreignPublicHex = (
      foreign.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    ).subarray(-32)
      .toString('hex');
    const foreignPrivatePem = foreign.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

    // Let any fire-and-forget appends from the previous test settle first.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const text = await readFile(ledgerService.filePath, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    const forgedPosition = lines.length + 1;
    const tail = JSON.parse(lines[lines.length - 1]) as Camp1Event;
    const forgedBody = {
      seq: tail.seq + 1,
      ts: Date.now(),
      type: 'garage.changed',
      payload: { forged: true },
      actor: LedgerService.playerActor('e5f7a3c1-0000-49f4-8c35-8d5168f75e0a'),
    } as const;
    const hash = eventHash(tail.hash, forgedBody);
    const forged = {
      ...forgedBody,
      prev_hash: tail.hash,
      pubkey: foreignPublicHex,
      sig: signHash(foreignPrivatePem, hash),
      hash,
    };
    const forgedLine = canonicalJson(forged as unknown as Json);
    const { appendFile } = await import('node:fs/promises');
    await appendFile(ledgerService.filePath, `${forgedLine}\n`, 'utf8');

    const response = await fetch(`${httpUrl}/ledger/verify`);
    expect(response.status).toBe(200);
    const verification = (await response.json()) as {
      valid: boolean;
      failures: { seq: number; reason: string }[];
    };
    expect(verification.valid).toBe(false);
    const bindingFailure = verification.failures.find((failure) =>
      failure.reason.startsWith(`pubkey is not the bound key for actor player:e5f7a3c1`),
    );
    expect(bindingFailure).toBeDefined();
    expect(bindingFailure?.seq).toBe(forgedPosition);
  });

  it('survives a restart: a fresh LedgerService continues the same chain without forking', async () => {
    const { mkdir } = await import('node:fs/promises');
    const restartDir = join(dataDir, 'restart-check');
    await mkdir(restartDir, { recursive: true });
    const beforeRestart = new LedgerService(restartDir);
    const first = await beforeRestart.append(
      'drive.session',
      { handle: 'RestartDriver' },
      LedgerService.playerActor('aaaa1111-0000-49f4-8c35-000000000001'),
    );
    expect(first?.seq).toBe(1);

    // Simulated restart: a brand-new service instance over the same directory.
    const afterRestart = new LedgerService(restartDir);
    const second = await afterRestart.append('garage.changed', { action: 'select' }, 'server');
    expect(second?.seq).toBe(2);

    const verification = await verifyLedgerFile(afterRestart.filePath);
    expect(verification.valid).toBe(true);
    expect(verification.events).toBe(2);
    expect(verification.headHash).toBe(second?.hash ?? null);
    const lines = (await readFile(afterRestart.filePath, 'utf8'))
      .split('\n')
      .filter(Boolean);
    const [firstEvent, secondEvent] = lines.map((line) => JSON.parse(line) as Camp1Event);
    expect(firstEvent.seq).toBe(1);
    expect(firstEvent.prev_hash).toBe(ZERO_HASH);
    expect(secondEvent.seq).toBe(2);
    expect(secondEvent.prev_hash).toBe(firstEvent.hash);
    // One keypair per data directory is reused across the restart.
    expect(secondEvent.pubkey).toBe(firstEvent.pubkey);
  });

  it('keeps gameplay working when the ledger cannot write', { timeout: 15_000 }, async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const brokenDir = join(dataDir, 'broken-ledger');
    await mkdir(brokenDir, { recursive: true });
    // The ledger 'directory' is a regular file, so every append fails with
    // ENOTDIR and the service must degrade to a no-op without throwing.
    const blockedFile = join(brokenDir, 'blocked');
    await writeFile(blockedFile, 'not a directory');
    const brokenLedger = new LedgerService(blockedFile);
    const brokenPlayerStore = new PlayerStore(brokenDir);
    const brokenRaces = new CommunityRaceStore(brokenDir);
    const brokenServer = createGameServer({
      host: '127.0.0.1',
      port: 0,
      now: () => serverTimeMs,
      ambientWorld,
      playerStore: brokenPlayerStore,
      communityRaceStore: brokenRaces,
      ledgerService: brokenLedger,
    });
    const { host, port } = await brokenServer.listen();
    try {
      const socket = new WebSocket(`ws://${host}:${port}/ws`);
      clients.push(socket);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        socket.once('open', () => resolveOpen());
        socket.once('error', rejectOpen);
      });
      socket.send(JSON.stringify({ version: 1, type: 'hello', handle: 'Unblocked', anonymousPlayerId: randomUUID(), car: car() }));
      const welcome = await new Promise<string>((resolve, reject) => {
        socket.once('message', (data) => {
          const message = JSON.parse(data.toString()) as ServerMessage;
          if (message.type === 'welcome') resolve(message.type);
        });
        setTimeout(() => reject(new Error('Timed out waiting for welcome')), 2_000).unref();
      });
      expect(welcome).toBe('welcome');
      // The failing ledger must not have corrupted the appended event stream:
      // every append returns null and play continues.
      expect(await brokenLedger.append('drive.session', {}, 'server')).toBeNull();
      const brokenVerify = await fetch(`http://${host}:${port}/ledger/verify`);
      expect(brokenVerify.status).toBe(200);
    } finally {
      await brokenServer.close();
      await brokenPlayerStore.close();
      await brokenRaces.close();
    }
  });

  it('serves an observatory page with a verify badge and recent events', { timeout: 15_000 }, async () => {
    const response = await fetch(`${httpUrl}/ledger`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('Ledger Observatory');
    expect(html).toMatch(/VERIFY: (PASS|FAIL)/);
    expect(html).toContain('drive.session');
    expect(html).toContain('mod.installed');
    expect(html).toContain('/ledger/verify');
  });
});
