import { AppError } from '../errors.js';

export const READS_AT_ONCE = 4;          // record reads one account runs at once, of the pool's ten connections
export const READS_WAITING = 20;         // reads of one account that may wait their turn
export const READ_WAIT_MS = 5_000;       // how long one waits before it is refused
export const READS_BUSY = 'Too many reads are running for this account right now. Try again in a moment.';

/** A read waiting its turn: `start` gives it a place, `timer` refuses it when its wait is over. */
interface Waiter { start: () => void; timer: NodeJS.Timeout }
/** One account's reads: how many hold a place, and those waiting for one, first asked first. */
interface Line { running: number; waiting: Waiter[] }

/**
 * How many record reads each account runs at once. The pool has ten connections for every account; without this one
 * account's slow reports could take them all and hold up everyone else's requests. Counted in this process's memory.
 *
 * A place is handed straight from a read that ends to the first one waiting, so the order asked is the order run and a
 * read that arrives later cannot slip in ahead. A running read keeps its place until it ends; what ends a read that
 * would never end is the pool's statement time limit, not the gate. An account with nothing running or waiting has no
 * entry, so what the gate keeps is bounded by the reads in progress.
 */
export class ReadGate {
  private readonly atOnce: number;
  private readonly maxWaiting: number;
  private readonly waitMs: number;
  private readonly accounts = new Map<string, Line>();

  constructor(opts: { atOnce?: number; waiting?: number; waitMs?: number } = {}) {
    this.atOnce = opts.atOnce ?? READS_AT_ONCE;
    this.maxWaiting = opts.waiting ?? READS_WAITING;
    this.waitMs = opts.waitMs ?? READ_WAIT_MS;
    if (!Number.isInteger(this.atOnce) || this.atOnce < 1) throw new Error('atOnce must be a positive whole number');
    if (!Number.isInteger(this.maxWaiting) || this.maxWaiting < 0) throw new Error('waiting must be a whole number, 0 or more');
    if (!Number.isInteger(this.waitMs) || this.waitMs < 1) throw new Error('waitMs must be a positive whole number');
  }

  /** Runs `read` when the account has a place free, in the order asked; refuses (`busy`, `READS_BUSY`) one that waited `waitMs` or found `waiting` already in line. The place is given back however `read` ends. */
  async run<T>(accountId: string, read: () => Promise<T>): Promise<T> {
    await this.take(accountId);
    try {
      return await read();
    } finally {
      this.giveBack(accountId);
    }
  }

  /** How many reads the account has running and waiting. */
  load(accountId: string): { running: number; waiting: number } {
    const line = this.accounts.get(accountId);
    return { running: line?.running ?? 0, waiting: line?.waiting.length ?? 0 };
  }

  /** Resolves once the account has a place for this read, counted as running; rejects with `busy` when it gets none. */
  private take(accountId: string): Promise<void> {
    let line = this.accounts.get(accountId);
    if (!line) {
      line = { running: 0, waiting: [] };
      this.accounts.set(accountId, line);
    }
    if (line.running < this.atOnce && line.waiting.length === 0) {
      line.running++;
      return Promise.resolve();
    }
    if (line.waiting.length >= this.maxWaiting) return Promise.reject(new AppError('busy', READS_BUSY));
    const own = line;
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        start: resolve,
        timer: setTimeout(() => {
          const at = own.waiting.indexOf(waiter);
          if (at >= 0) own.waiting.splice(at, 1);
          this.forgetIfIdle(accountId, own);
          reject(new AppError('busy', READS_BUSY));
        }, this.waitMs),
      };
      own.waiting.push(waiter);
    });
  }

  /** Hands the place to the first read waiting, or counts it free. */
  private giveBack(accountId: string): void {
    const line = this.accounts.get(accountId);
    if (!line) return;
    const next = line.waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.start();
      return;
    }
    line.running--;
    this.forgetIfIdle(accountId, line);
  }

  private forgetIfIdle(accountId: string, line: Line): void {
    if (line.running === 0 && line.waiting.length === 0 && this.accounts.get(accountId) === line) this.accounts.delete(accountId);
  }
}
