import pg from 'pg';
// node-postgres's own connection-string reader, installed with pg.
import { parse } from 'pg-connection-string';

/** How the health check's connection names itself to the database, so an operator can tell it apart. */
const APPLICATION_NAME = 'shortline health check';

/**
 * Asks the database `select 1` on a connection kept for nothing else; false when it does not answer in `timeoutMs`
 * (2,000 unless given).
 *
 * The connection is not one of the pool's, so a pool whose every connection is busy does not delay the answer. It is
 * made at the first ask and kept. One that died (the database restarted, or ended it) or did not answer in time is
 * dropped; the next ask makes a new one. When a kept connection fails, the same ask tries once more on a new one
 * within what is left of its time, so a connection the database ended a moment ago does not read as the database being
 * down. Asks made while one is out share its answer.
 */
export class HealthCheck {
  private readonly settings: pg.ClientConfig;
  private readonly timeoutMs: number;
  private client: pg.Client | null = null;
  private asking: Promise<boolean> | null = null;
  private closed = false;

  constructor(databaseUrl: string, timeoutMs = 2_000) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeoutMs must be a positive whole number');
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(databaseUrl);
    } catch {
      throw new Error('DATABASE_URL could not be read');
    }
    this.timeoutMs = timeoutMs;
    const own = typeof parsed.options === 'string' && parsed.options !== '' ? `${parsed.options} ` : '';
    this.settings = {
      ...(parsed as pg.ClientConfig),
      // The select is cancelled by the database too, so a check that gave up leaves nothing running there.
      options: `${own}-c statement_timeout=${timeoutMs}`,
      application_name: APPLICATION_NAME,
      connectionTimeoutMillis: timeoutMs,
    };
  }

  ok(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    this.asking ??= this.ask().finally(() => { this.asking = null; });
    return this.asking;
  }

  async close(): Promise<void> {
    this.closed = true;
    const client = this.client;
    this.client = null;
    if (client) await this.end(client);
  }

  /** True when the database answers before the time is up. Never rejects. */
  private async ask(): Promise<boolean> {
    const turn = { over: false };
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), this.timeoutMs); });
    const answered = this.select(turn).catch(() => false);
    try {
      const ok = await Promise.race([answered, timedOut]);
      // Whatever connection is out when the time is up is in an unknown state: drop it.
      if (!ok) this.drop();
      return ok;
    } finally {
      turn.over = true;
      clearTimeout(timer);
    }
  }

  /** `select 1` on the kept connection, else on a new one; no new one is made once the ask's time is over. */
  private async select(turn: { over: boolean }): Promise<boolean> {
    const kept = this.client;
    if (kept) {
      try {
        await kept.query('select 1');
        return true;
      } catch {
        this.drop(kept);
      }
    }
    if (this.closed || turn.over) return false;
    const fresh = this.connect();
    try {
      await fresh.connect();
      await fresh.query('select 1');
      return true;
    } catch (err) {
      this.drop(fresh);
      throw err;
    }
  }

  /** A new connection, kept as the check's own; it drops itself when it fails or ends. */
  private connect(): pg.Client {
    const client = new pg.Client(this.settings);
    // A connection's failure outside a query (the database ending it) is reported here; unheard, it would end the process.
    client.on('error', () => this.drop(client));
    client.on('end', () => { if (this.client === client) this.client = null; });
    this.client = client;
    return client;
  }

  /** Lets go of `client` (the kept one when not given) and ends it, without waiting for the end. */
  private drop(client: pg.Client | null = this.client): void {
    if (!client) return;
    if (this.client === client) this.client = null;
    void this.end(client);
  }

  /**
   * Ends `client` politely if the database answers within the check's time limit, and otherwise lets go of its socket:
   * on a network that has stopped answering, a polite end waits for a goodbye that never comes. Never rejects.
   */
  private async end(client: pg.Client): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const ended = client.end().then(() => true, () => true);
    const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), this.timeoutMs); timer.unref(); });
    try {
      if (!(await Promise.race([ended, late]))) {
        // node-postgres keeps the socket as `connection.stream`; its own end() destroys it the same way when a query hangs.
        (client as unknown as { connection?: { stream?: { destroy(): void } } }).connection?.stream?.destroy();
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
