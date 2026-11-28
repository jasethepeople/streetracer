// Camp 1 ledger: exact five-field bodies, nine-field envelopes,
// SHA-256(prev_hash_hex_text || canonical_body), Ed25519 over the 32 raw
// hash bytes, RFC 8785 canonical JSON. See molt-core-spec.md sections 4-6.
import { createHash, createPrivateKey, sign, verify, generateKeyPairSync, createPublicKey, type KeyObject } from 'node:crypto';
import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ZERO_HASH = '0'.repeat(64);
const HASH_HEX = /^[0-9a-f]{64}$/;
const SIGNATURE_HEX = /^[0-9a-f]{128}$/;
export const ENVELOPE_FIELDS = ['seq', 'ts', 'type', 'actor', 'payload', 'prev_hash', 'pubkey', 'sig', 'hash'] as const;
const MAX_EVENT_BYTES = 256 * 1024;

export type EnvelopeField = (typeof ENVELOPE_FIELDS)[number];

export interface Camp1Event {
  readonly seq: number;
  readonly ts: number;
  readonly type: string;
  readonly actor: string;
  readonly payload: unknown;
  readonly prev_hash: string;
  readonly pubkey: string;
  readonly sig: string;
  readonly hash: string;
}

export interface LedgerKeypair {
  readonly privatePem: string;
  readonly publicPem: string;
  readonly publicHex: string;
}

export interface VerifyOptions {
  /** Expected actor -> raw public key hex binding. Missing actor = unbound key. */
  readonly actorKeys?: Readonly<Record<string, string>>;
  /** Continue past the first failure and report every bad event. Default true. */
  readonly collectAll?: boolean;
}

export interface LedgerVerification {
  readonly valid: boolean;
  readonly events: number;
  readonly firstFailure: { readonly seq: number; readonly reason: string } | null;
  readonly failures: readonly { readonly seq: number; readonly reason: string }[];
  readonly headHash: string | null;
}

// --- RFC 8785 / JCS canonicalization ---------------------------------------
// Restricted subset: we intentionally support what signed event content can
// contain. The game restricts event content to ASCII strings and ASCII object
// keys (see REPORT.md), so this subset is exact for that content. Number
// serialization follows ECMAScript JSON.stringify, which agrees with RFC 8785
// (JSON.stringify is itself fully JCS-conformant). Arrays keep order; object
// keys sort by UTF-16 code units, matching RFC 8785.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function canonicalString(value: string): string {
  return JSON.stringify(value);
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers are not canonicalizable.');
  if (value === 0) return '0'; // -0 -> 0 per RFC 8785
  return JSON.stringify(value); // ECMAScript number serialization == RFC 8785
}

function canonicalValue(value: Json): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return canonicalNumber(value);
  if (typeof value === 'string') return canonicalString(value);
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((key) => `${canonicalString(key)}:${canonicalValue(value[key])}`).join(',')}}`;
}

/** Canonical JSON text (RFC 8785 / JCS) of an ASCII-restricted JSON value. */
export function canonicalJson(value: Json): string {
  return canonicalValue(value);
}

function canonicalBodyBytes(body: Json): Uint8Array {
  return Buffer.from(canonicalJson(body), 'utf8');
}

// --- Hash + signature (Camp 1 sections 6-7) ---------------------------------

export function eventHash(prevHashHexText: string, body: Json): string {
  if (!HASH_HEX.test(prevHashHexText)) throw new TypeError('prev_hash must be 64 lowercase hex chars.');
  const hash = createHash('sha256');
  hash.update(prevHashHexText, 'ascii');
  hash.update(canonicalBodyBytes(body));
  return hash.digest('hex');
}

function bodyOf(event: Camp1Event): Json {
  return {
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    payload: event.payload as Json,
    actor: event.actor,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function envelopeShapeError(event: unknown): string | null {
  if (!isPlainObject(event)) return 'not an object';
  const keys = Object.keys(event).sort();
  const expected = [...ENVELOPE_FIELDS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    return 'envelope must have exactly the 9 Camp 1 fields';
  }
  const e = event as unknown as Record<EnvelopeField, unknown>;
  const seq = e.seq as unknown;
  const ts = e.ts as unknown;
  if (!Number.isSafeInteger(seq) || (seq as number) < 1) return 'seq must be a positive integer (one-based)';
  if (!Number.isSafeInteger(ts) || (ts as number) < 0) return 'ts must be a non-negative integer';
  if (typeof e.type !== 'string') return 'type must be a string';
  if (typeof e.actor !== 'string') return 'actor must be a string';
  if (typeof e.prev_hash !== 'string' || !HASH_HEX.test(e.prev_hash)) return 'prev_hash must be 64 lowercase hex chars';
  if (typeof e.pubkey !== 'string' || !HASH_HEX.test(e.pubkey)) return 'pubkey must be 64 lowercase hex chars';
  if (typeof e.sig !== 'string' || !SIGNATURE_HEX.test(e.sig)) return 'sig must be 128 lowercase hex chars';
  if (typeof e.hash !== 'string' || !HASH_HEX.test(e.hash)) return 'hash must be 64 lowercase hex chars';
  return null;
}

/** Recompute the hash of one event exactly as Camp 1 section 6 defines it. */
export function recomputeHash(event: Camp1Event): string {
  return eventHash(event.prev_hash, bodyOf(event));
}

// --- Keypair management ------------------------------------------------------

export function generateKeypair(): LedgerKeypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return toKeypair(privateKey, publicKey);
}

function toKeypair(privateKey: KeyObject, publicKey: KeyObject): LedgerKeypair {
  const rawPublic = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const publicHex = rawPublic.subarray(-32).toString('hex');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const publicPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  return { privatePem, publicPem, publicHex };
}

export function keypairFromPems(privatePem: string, publicPem: string): LedgerKeypair {
  return toKeypair(createPrivateKey(privatePem), createPublicKey(publicPem));
}

export function signHash(privatePem: string, hashHex: string): string {
  const signature = sign(null, Buffer.from(hashHex, 'hex'), createPrivateKey(privatePem));
  return signature.toString('hex');
}

export function verifySignature(publicHex: string, hashHex: string, signatureHex: string): boolean {
  try {
    const raw = Buffer.from(publicHex, 'hex');
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
    const publicKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return verify(null, Buffer.from(hashHex, 'hex'), publicKey, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

// --- Sealing -----------------------------------------------------------------

/** Seal a body into a full Camp 1 envelope signed by the given keypair. */
export function sealEvent(
  keypair: LedgerKeypair,
  seq: number,
  prevHash: string,
  event: { readonly type: string; readonly ts: number; readonly actor: string; readonly payload: unknown },
): Camp1Event {
  const body: Json = {
    seq,
    ts: event.ts,
    type: event.type,
    payload: event.payload as Json,
    actor: event.actor,
  };
  const hash = eventHash(prevHash, body);
  const sig = signHash(keypair.privatePem, hash);
  return { ...body, seq, prev_hash: prevHash, pubkey: keypair.publicHex, sig, hash } as Camp1Event;
}

// --- Ledger storage ----------------------------------------------------------

export const DEFAULT_LEDGER_DIRECTORY = fileURLToPath(
  new URL('../../../../.data/openstreet-racer', import.meta.url),
);

export class Ledger {
  readonly filePath: string;
  private keypair: LedgerKeypair | null = null;
  private nextSeq = 1;
  private lastHash: string = ZERO_HASH;
  private appended = 0;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(directory = process.env.PLAYER_DATA_DIR ?? DEFAULT_LEDGER_DIRECTORY, fileName = 'ledger.jsonl') {
    this.filePath = resolve(directory, fileName);
  }

  /** Idempotent: loads the existing ledger tail (if any), then the local key. */
  async ensureReady(): Promise<void> {
    if (this.keypair) return;
    await this.loadTail();
    this.keypair = await loadOrCreateKeypair(resolve(this.filePath, '..'));
  }

  async loadTail(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch {
      return;
    }
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    for (const line of lines) {
      let event: Camp1Event;
      try {
        event = JSON.parse(line) as Camp1Event;
      } catch {
        continue; // the verifier reports corrupted lines; the tail load stays defensive
      }
      if (envelopeShapeError(event) === null) {
        this.nextSeq = event.seq + 1;
        this.lastHash = event.hash;
        this.appended += 1;
      }
    }
  }

  get tailSeq(): number {
    return this.nextSeq - 1;
  }
  /** Ed25519 public key (hex) for this data directory's ledger, once ready. */
  async getPublicKeyHex(): Promise<string | null> {
    await this.ensureReady();
    return this.keypair?.publicHex ?? null;
  }

  /**
   * Append one signed Camp 1 event. Never throws: a failing ledger write is
   * logged and reported as null so game play continues (the ledger is additive).
   */
  async appendEvent(
    type: string,
    payload: unknown,
    actor: string,
    options: { readonly ts?: number } = {},
  ): Promise<Camp1Event | null> {
    // Serialize appends: seq assignment and the hash chain read
    // this.nextSeq/this.lastHash, so concurrent callers must not interleave.
    const attempt = async (): Promise<Camp1Event | null> => {
      try {
        await this.ensureReady();
        const event = sealEvent(this.keypair!, this.nextSeq, this.lastHash, {
          type,
          actor,
          payload,
          ts: options.ts ?? Date.now(),
        });
        const line = canonicalJson(event as unknown as Json);
        if (Buffer.byteLength(line, 'utf8') > MAX_EVENT_BYTES) throw new Error('event exceeds the 256 KiB line limit');
        await mkdir(resolve(this.filePath, '..'), { recursive: true });
        await appendFile(this.filePath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
        this.nextSeq += 1;
        this.lastHash = event.hash;
        this.appended += 1;
        return event;
      } catch (error) {
        console.warn('[ledger] append failed; game play continues.', error);
        return null;
      }
    };
    const run = this.writeQueue.catch(() => undefined).then(attempt);
    this.writeQueue = run.then(() => undefined);
    return run;
  }

  /** Read the raw ledger file as event objects (corrupt lines flagged). */
  async readEvents(): Promise<{ events: Camp1Event[]; corruptLines: number[] }> {
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch {
      return { events: [], corruptLines: [] };
    }
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const events: Camp1Event[] = [];
    const corruptLines: number[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        events.push(JSON.parse(line) as Camp1Event);
      } catch {
        corruptLines.push(index);
      }
    }
    return { events, corruptLines };
  }
}

// --- Verification -------------------------------------------------------------

/**
 * Verify a whole ledger per Camp 1 sections 7 and 9 (V-09 semantics):
 * exact 9-field envelopes, sequential seq, genesis prev_hash = 64 zeroes,
 * prev_hash == previous RECOMPUTED hash, recomputed hash equality, Ed25519
 * signature over the 32 raw hash bytes, actor->pub binding. Continues past
 * failures (collectAll) so every bad event is reported.
 */
export async function verifyLedgerFile(filePath: string, options: VerifyOptions = {}): Promise<LedgerVerification> {
  const { readFile: readFileAt } = await import('node:fs/promises');
  let text: string;
  try {
    text = await readFileAt(filePath, 'utf8');
  } catch {
    return { valid: false, events: 0, firstFailure: { seq: 0, reason: 'ledger file is missing or unreadable' }, failures: [{ seq: 0, reason: 'ledger file is missing or unreadable' }], headHash: null };
  }
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return verifyLedgerLines(lines, options);
}

function recordFailure(
  failures: { seq: number; reason: string }[],
  collectAll: boolean,
  failure: { seq: number; reason: string },
): void {
  if (failures.length === 0) failures.push(failure);
  else if (collectAll) failures.push(failure);
}

/**
 * Verify a ledger's lines per Camp 1 sections 7 and 9 (V-09 semantics):
 * exact 9-field envelopes, byte-for-byte canonical JSONL lines, one-based
 * sequential seq, genesis prev_hash = 64 zeroes, prev_hash == previous
 * RECOMPUTED hash, recomputed hash equality, Ed25519 signature over the 32
 * raw hash bytes, and actor->pubkey binding. Continues past failures
 * (collectAll) so every bad event is reported. After an event whose hash was
 * recomputed, the RECOMPUTED hash is carried forward as the expected prev_hash
 * of the next event — even when the event failed a later check — so one bad
 * event never spuriously breaks the rest of the chain.
 */
export function verifyLedgerLines(lines: readonly string[], options: VerifyOptions = {}): LedgerVerification {
  const failures: { seq: number; reason: string }[] = [];
  const collectAll = options.collectAll ?? true;
  const actorKeys = options.actorKeys ?? {};
  // previousRecomputed: the recomputed hash of the last event whose hash could
  // be recomputed. Camp 1 section 6 check 5: this - never the event's claimed
  // hash - is the prev_hash the next event must link to, so one tampered event
  // does not spuriously break every later event.
  let previousRecomputed: string | null = null;
  let expectedSeq = 1; // Camp 1 seq numbering is one-based: the first event is seq 1.
  let count = 0;
  let headHash: string | null = null;

  for (const line of lines) {
    let eventFailed = false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      recordFailure(failures, collectAll, { seq: expectedSeq, reason: 'invalid JSON line' });
      expectedSeq += 1;
      continue;
    }
    count += 1;
    // Failures are reported at the event's one-based line position.
    const fail = (reason: string): void => {
      recordFailure(failures, collectAll, { seq: expectedSeq, reason });
      eventFailed = true;
    };
    const shapeError = envelopeShapeError(parsed);
    if (shapeError !== null) {
      fail(shapeError);
      expectedSeq += 1;
      continue;
    }
    const event = parsed as Camp1Event;
    // Recompute the hash from prev_hash + the canonical body of the parsed
    // content. This is well defined even for a non-canonical line, and it is
    // the hash carried forward to the next event's linkage check.
    let recomputed: string;
    try {
      recomputed = recomputeHash(event);
    } catch (error) {
      fail(`hash recompute failed: ${(error as Error).message}`);
      expectedSeq += 1;
      continue;
    }
    // Canonical check (Camp 1 section 6 check 2): the stored line must be
    // byte-for-byte identical to the RFC 8785 canonical serialization of its
    // parsed content. Reordered keys, extra whitespace, or any other
    // non-canonical encoding is rejected.
    let isCanonical: boolean;
    try {
      isCanonical = canonicalJson(parsed as Json) === line;
    } catch {
      isCanonical = false;
    }
    if (!isCanonical) {
      fail('line is not canonical RFC 8785 JSON (byte-for-byte)');
    }
    if (event.seq !== expectedSeq) {
      fail(`seq ${event.seq} does not continue the ledger at seq ${expectedSeq}`);
    }
    if (expectedSeq === 1 ? event.prev_hash !== ZERO_HASH : previousRecomputed === null || event.prev_hash !== previousRecomputed) {
      fail(
        expectedSeq === 1
          ? 'genesis prev_hash must be 64 zeroes'
          : 'prev_hash does not equal the previous recomputed hash',
      );
    }
    // Carry the RECOMPUTED hash of this event forward: it is the prev_hash the
    // next event must link to, even when this event failed a later check, so
    // one tampered event never spuriously breaks the rest of the chain
    // (Camp 1 section 6, check 5).
    previousRecomputed = recomputed;
    if (event.hash !== recomputed) {
      fail('stored hash does not match the recomputed hash');
    }
    if (!verifySignature(event.pubkey, recomputed, event.sig)) {
      fail('Ed25519 signature over the 32 hash bytes is invalid');
    }
    const boundKey = actorKeys[event.actor];
    if (boundKey !== undefined && boundKey !== event.pubkey) {
      fail(`pubkey is not the bound key for actor ${event.actor}`);
    }
    if (!eventFailed) headHash = recomputed;
    expectedSeq += 1;
  }

  return {
    valid: failures.length === 0,
    events: count,
    firstFailure: failures[0] ?? null,
    failures,
    headHash,
  };
}

export function verifyLedgerObject(events: readonly unknown[], options: VerifyOptions = {}): LedgerVerification {
  return verifyLedgerLines(events.map((event) => canonicalJson(event as Json)), options);
}

// --- Key persistence (data dir, never the repo) --------------------------------

const KEY_FILE = 'ledger-key.json';

export async function loadOrCreateKeypair(directory: string): Promise<LedgerKeypair> {
  const { readFile: readFileAt, writeFile: writeFileAt } = await import('node:fs/promises');
  const keyPath = resolve(directory, KEY_FILE);
  try {
    const stored = JSON.parse(await readFileAt(keyPath, 'utf8')) as { privatePem: string; publicPem: string };
    return keypairFromPems(stored.privatePem, stored.publicPem);
  } catch {
    const keypair = generateKeypair();
    await mkdir(directory, { recursive: true });
    await writeFileAt(keyPath, JSON.stringify({ privatePem: keypair.privatePem, publicPem: keypair.publicPem }, null, 2), { encoding: 'utf8', mode: 0o600 });
    return keypair;
  }
}
