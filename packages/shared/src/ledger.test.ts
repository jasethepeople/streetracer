// Camp 1 ledger unit tests. CAMP1-REFERENCE.md is the authority for the
// format: five-field body {seq, ts, type, payload, actor} (one-based seq,
// Unix ms ts), nine-field envelope {..., prev_hash, hash, sig, pubkey},
// SHA-256(prev_hash_hex_text || canonical body), Ed25519 over the 32 raw
// hash bytes, RFC 8785 canonical JSONL.
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ENVELOPE_FIELDS,
  Ledger,
  ZERO_HASH,
  canonicalJson,
  generateKeypair,
  recomputeHash,
  sealEvent,
  verifyLedgerFile,
  verifyLedgerLines,
  verifySignature,
  type Camp1Event,
  type Json,
  type LedgerKeypair,
} from '@openstreet-racer/shared';

const GAME_EVENT_TYPES = [
  'drive.session',
  'garage.changed',
  'mission.completed',
  'race.result',
  'mod.installed',
] as const;

const baseDir = join(tmpdir(), `osr-ledger-test-${randomUUID()}`);

function ledgerDir(name: string): string {
  return join(baseDir, name);
}

const keypair: LedgerKeypair = generateKeypair();

interface SampleEvent {
  readonly type: string;
  readonly payload: unknown;
  readonly actor: string;
}

function sealSample(keypairOverride: LedgerKeypair, samples: readonly SampleEvent[]): Camp1Event[] {
  let prev = ZERO_HASH;
  return samples.map((sample, index) => {
    const event = sealEvent(keypairOverride, index + 1, prev, {
      type: sample.type,
      actor: sample.actor,
      payload: sample.payload,
      ts: 1_700_000_000_000 + index,
    });
    prev = event.hash;
    return event;
  });
}

function linesOf(events: readonly Camp1Event[]): string[] {
  return events.map((event) => canonicalJson(event as unknown as Json));
}

function rewriteLine(line: string, mutate: (event: Camp1Event) => void): string {
  const event = JSON.parse(line) as Camp1Event;
  mutate(event);
  return canonicalJson(event as unknown as Json);
}

function flipHexChar(hex: string): string {
  return hex.slice(0, 10) + (hex[10] === '0' ? '1' : '2') + hex.slice(11);
}

const SAMPLES: readonly SampleEvent[] = GAME_EVENT_TYPES.map((type, index) => ({
  type,
  actor: index === 4 ? 'server' : 'player:11111111-2222-4333-8444-555555555555',
  payload: { demo: true, index },
}));

afterAll(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

describe('Camp 1 ledger', () => {
  it('appends the five game event types as sealed events with one-based seq, millisecond ts, and canonical JSONL lines', async () => {
    const ledger = new Ledger(ledgerDir('append'));
    const before = Date.now();
    const appended: (Camp1Event | null)[] = [];
    for (const [index, type] of GAME_EVENT_TYPES.entries()) {
      appended.push(
        await ledger.appendEvent(
          type,
          { demo: true, index },
          index === 4 ? 'server' : 'player:11111111-2222-4333-8444-555555555555',
        ),
      );
    }
    const after = Date.now();
    expect(appended.every((event) => event !== null)).toBe(true);
    const events = appended as Camp1Event[];
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(events[0].prev_hash).toBe(ZERO_HASH);
    for (const [index, event] of events.entries()) {
      expect(Object.keys(event).sort()).toEqual([...ENVELOPE_FIELDS].sort());
      if (index > 0) expect(event.prev_hash).toBe(events[index - 1].hash);
      expect(event.ts).toBeGreaterThanOrEqual(before);
      expect(event.ts).toBeLessThanOrEqual(after);
      expect(Number.isSafeInteger(event.ts)).toBe(true);
      expect(recomputeHash(event)).toBe(event.hash);
      expect(verifySignature(event.pubkey, event.hash, event.sig)).toBe(true);
    }
    const text = await import('node:fs/promises').then((fs) => fs.readFile(ledger.filePath, 'utf8'));
    const lines = text.split('\n').filter((line) => line.length > 0);
    for (const line of lines) {
      expect(canonicalJson(JSON.parse(line) as Json)).toBe(line);
    }
  });

  it('verifies a well-formed ledger file end to end and reports the head hash', async () => {
    const ledger = new Ledger(ledgerDir('verify'));
    for (const [index, type] of GAME_EVENT_TYPES.entries()) {
      await ledger.appendEvent(type, { demo: true, index }, 'server');
    }
    const result = await verifyLedgerFile(ledger.filePath);
    expect(result.valid).toBe(true);
    expect(result.events).toBe(5);
    expect(result.firstFailure).toBeNull();
    expect(result.failures).toEqual([]);
    const { events } = await ledger.readEvents();
    expect(result.headHash).toBe(events.at(-1)?.hash ?? null);
  });

  it('keeps appends non-fatal when the ledger directory cannot be written', async () => {
    const blockedPath = join(baseDir, 'blocked-file');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(blockedPath, 'not a directory', 'utf8');
    const ledger = new Ledger(blockedPath);
    const event = await ledger.appendEvent('drive.session', { ok: true }, 'server');
    expect(event).toBeNull();
  });

  it('rejects an altered payload and reports the first failing event', () => {
    const lines = linesOf(sealSample(keypair, SAMPLES));
    lines[0] = rewriteLine(lines[0], (event) => {
      (event.payload as { demo: boolean }).demo = false;
    });
    const result = verifyLedgerLines(lines);
    expect(result.valid).toBe(false);
    expect(result.firstFailure?.seq).toBe(1);
    expect(result.firstFailure?.reason).toContain('stored hash does not match');
    // The tampered payload recomputes to a different hash, so the signature
    // over the original hash bytes also fails at seq 1, and event 2 - which
    // was chained to the ORIGINAL event 1 hash - legitimately fails linkage.
    expect(result.failures.map((failure) => failure.seq)).toEqual([1, 1, 2]);
  });

  it('carries the recomputed hash forward after a hash mismatch so only the tampered event fails', () => {
    const lines = linesOf(sealSample(keypair, SAMPLES));
    lines[2] = rewriteLine(lines[2], (event) => {
      event.hash = flipHexChar(event.hash);
    });
    const result = verifyLedgerLines(lines);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.seq)).toEqual([3]);
    expect(result.firstFailure?.reason).toContain('stored hash does not match');
    // Events 4 and 5 stay valid: the verifier carried event 3's RECOMPUTED
    // hash forward (which equals its original hash, since only the stored
    // hash field was altered) instead of the tampered claimed hash. The head
    // is therefore event 5, the last event that verified in full.
    expect(result.headHash).toBe((JSON.parse(lines.at(-1)!) as Camp1Event).hash);
  });

  it('rejects an invalid Ed25519 signature without flagging later events', () => {
    const lines = linesOf(sealSample(keypair, SAMPLES));
    lines[1] = rewriteLine(lines[1], (event) => {
      event.sig = flipHexChar(event.sig);
    });
    const result = verifyLedgerLines(lines);
    expect(result.failures.map((failure) => failure.seq)).toEqual([2]);
    expect(result.firstFailure?.reason).toContain('Ed25519 signature');
    expect(result.headHash).toBe((JSON.parse(lines.at(-1)!) as Camp1Event).hash);
  });

  it('rejects JSONL lines that are not canonical RFC 8785 JSON byte-for-byte', () => {
    const lines = linesOf(sealSample(keypair, SAMPLES));
    // Reordered keys: same content, different byte order.
    const parsed = JSON.parse(lines[1]!) as Record<string, unknown>;
    const reordered = {
      hash: parsed.hash,
      sig: parsed.sig,
      pubkey: parsed.pubkey,
      prev_hash: parsed.prev_hash,
      payload: parsed.payload,
      actor: parsed.actor,
      type: parsed.type,
      ts: parsed.ts,
      seq: parsed.seq,
    };
    const reorderedLine = JSON.stringify(reordered);
    expect(reorderedLine).not.toBe(lines[1]);
    lines[1] = reorderedLine;
    // Extra whitespace after the first colon.
    lines[2] = lines[2]!.replace(':', ': ');
    expect(lines[2]).not.toBe(canonicalJson(JSON.parse(lines[2]!) as Json));
    const result = verifyLedgerLines(lines);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.seq)).toEqual([2, 3]);
    expect(result.firstFailure?.reason).toContain('not canonical');
  });

  it('rejects a broken seq chain and a broken prev_hash link', () => {
    const events = sealSample(keypair, SAMPLES);
    const resealed = sealEvent(keypair, 7, events[1]!.hash, {
      type: events[2]!.type,
      actor: events[2]!.actor,
      payload: events[2]!.payload,
      ts: events[2]!.ts,
    });
    const lines = linesOf(events);
    lines[2] = canonicalJson(resealed as unknown as Json);
    const seqResult = verifyLedgerLines(lines);
    expect(seqResult.valid).toBe(false);
    expect(seqResult.firstFailure?.seq).toBe(3);
    expect(seqResult.firstFailure?.reason).toContain('does not continue the ledger at seq 3');
    expect(seqResult.failures.map((failure) => failure.seq)).toEqual([3, 4]);

    const linkLines = linesOf(sealSample(keypair, SAMPLES));
    linkLines[3] = rewriteLine(linkLines[3]!, (event) => {
      event.prev_hash = 'a'.repeat(64);
    });
    const linkResult = verifyLedgerLines(linkLines);
    expect(linkResult.valid).toBe(false);
    expect(linkResult.firstFailure?.seq).toBe(4);
    expect(linkResult.firstFailure?.reason).toContain('prev_hash does not equal');
  });

  it('enforces actor-to-pubkey bindings when an actor key map is provided', () => {
    const lines = linesOf(sealSample(keypair, SAMPLES));
    const actor = SAMPLES[0]!.actor;
    const bound = verifyLedgerLines(lines, { actorKeys: { [actor]: keypair.publicHex } });
    expect(bound.valid).toBe(true);
    const wrongKey = verifyLedgerLines(lines, {
      actorKeys: { [actor]: 'f'.repeat(64) },
    });
    expect(wrongKey.valid).toBe(false);
    expect(wrongKey.firstFailure?.seq).toBe(1);
    expect(wrongKey.firstFailure?.reason).toContain('pubkey is not the bound key for actor');
  });

  it('reports every failure with collectAll and only the first otherwise', () => {
    const all = verifyLedgerLines(['not json', 'also not json', '{"seq":1}'], { collectAll: true });
    expect(all.failures).toHaveLength(3);
    expect(all.firstFailure?.seq).toBe(1);
    const firstOnly = verifyLedgerLines(['not json', 'also not json'], { collectAll: false });
    expect(firstOnly.failures).toHaveLength(1);
    const events = sealSample(keypair, SAMPLES);
    const truncated = linesOf(events);
    truncated[4] = truncated[4]!.slice(0, 40);
    const result = verifyLedgerLines(truncated);
    expect(result.failures.map((failure) => failure.seq)).toEqual([5]);
    expect(result.firstFailure?.reason).toBe('invalid JSON line');
  });

  it('survives a restart: a fresh Ledger continues the same chain without forking', async () => {
    const directory = ledgerDir('restart');
    const first = new Ledger(directory);
    for (const [index, type] of GAME_EVENT_TYPES.slice(0, 3).entries()) {
      await first.appendEvent(type, { phase: 'before-restart', index }, 'server');
    }
    const second = new Ledger(directory);
    for (const [index, type] of GAME_EVENT_TYPES.slice(3).entries()) {
      await second.appendEvent(type, { phase: 'after-restart', index }, 'server');
    }
    const result = await verifyLedgerFile(first.filePath);
    expect(result.valid).toBe(true);
    expect(result.events).toBe(5);
    expect(result.firstFailure).toBeNull();
    const { events } = await second.readEvents();
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
    const pubkeys = new Set(events.map((event) => event.pubkey));
    expect(pubkeys.size).toBe(1);
    expect(second.tailSeq).toBe(5);
  });

  it('serializes canonical JSON per RFC 8785 (JCS)', () => {
    expect(canonicalJson({ a: 0, b: 1, c: [1, 2, { z: 'x', y: true }] })).toBe(
      '{"a":0,"b":1,"c":[1,2,{"y":true,"z":"x"}]}',
    );
    expect(canonicalJson({ v: 1.0 })).toBe('{"v":1}');
    expect(canonicalJson({ v: 1e30 })).toBe('{"v":1e+30}');
    expect(canonicalJson({ quote: '"\\\n\t' })).toBe('{"quote":"\\"\\\\\\n\\t"}');
  });
});
