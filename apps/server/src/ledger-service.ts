// Server-side ledger service: one Ledger per process, keyed to the game data
// dir convention (.data/openstreet-racer, overridable with PLAYER_DATA_DIR).
// The verify path wires the server's actor->public-key bindings through to the
// verifier (CAMP1-REFERENCE.md check 6), so GET /ledger/verify checks each
// event's pubkey against the key its actor is bound to - not merely against
// whatever key the event itself claims.
import { Ledger, verifyLedgerFile, type Camp1Event, type LedgerVerification } from '@openstreet-racer/shared/ledger';

export type { LedgerVerification };

/** Minimal shape the service needs from PlayerStore (kept decoupled for tests). */
export interface LedgerPlayerDirectory {
  listPlayerIds(): Promise<string[]>;
}

export class LedgerService {
  private readonly ledger: Ledger;
  private readonly playerDirectory: LedgerPlayerDirectory | null;

  constructor(directory?: string, playerDirectory: LedgerPlayerDirectory | null = null) {
    this.ledger = new Ledger(directory ?? undefined);
    this.playerDirectory = playerDirectory;
  }

  /** Human players use a player: actor id; infrastructure events use server. */
  static playerActor(anonymousPlayerId: string): string {
    return `player:${anonymousPlayerId}`;
  }

  /** The single Ed25519 key this data directory signs with. */
  async serverPublicKeyHex(): Promise<string | null> {
    return this.ledger.getPublicKeyHex();
  }

  /**
   * Actor->public-key bindings known to this server. Every game event is
   * signed by the server's ledger key: infrastructure events directly, and
   * player events on the player's behalf. Binding every known actor to that
   * key means an event claiming any actor with a foreign key fails
   * verification.
   */
  async actorBindings(): Promise<Record<string, string>> {
    const bindings: Record<string, string> = {};
    let publicKey: string | null;
    try {
      publicKey = await this.serverPublicKeyHex();
    } catch {
      // A broken ledger data dir must never break verification or play.
      return bindings;
    }
    if (publicKey === null) return bindings;
    bindings.server = publicKey;
    if (this.playerDirectory !== null) {
      try {
        for (const playerId of await this.playerDirectory.listPlayerIds()) {
          bindings[LedgerService.playerActor(playerId)] = publicKey;
        }
      } catch {
        // Binding enumeration is best effort; core verification still runs.
      }
    }
    return bindings;
  }

  async append(
    type: string,
    payload: unknown,
    actor: string,
    options: { readonly ts?: number } = {},
  ): Promise<Camp1Event | null> {
    return this.ledger.appendEvent(type, payload, actor, options);
  }

  /**
   * Verify the real ledger file with this server's actor->key bindings.
   * Never throws: a broken ledger degrades to an invalid, empty result.
   */
  async verify(): Promise<LedgerVerification> {
    try {
      return await verifyLedgerFile(this.ledger.filePath, {
        actorKeys: await this.actorBindings(),
      });
    } catch (error) {
      const reason = `ledger verification failed: ${(error as Error).message}`;
      return {
        valid: false,
        events: 0,
        firstFailure: { seq: 0, reason },
        failures: [{ seq: 0, reason }],
        headHash: null,
      };
    }
  }

  /** Most recent events, oldest first, for the observatory view. */
  async recentEvents(limit = 25): Promise<Camp1Event[]> {
    const { events } = await this.ledger.readEvents();
    return events.slice(-limit);
  }

  get filePath(): string {
    return this.ledger.filePath;
  }
}
