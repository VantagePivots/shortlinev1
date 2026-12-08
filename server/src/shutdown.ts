// How the server process ends on a stop signal: it stops taking requests and starting sweeps at once, lets the ones in
// progress finish, and only then closes the database pool. It never hangs: a second signal, or the hard stop, ends it.

/** How long a stop may wait for the work in progress before the process ends anyway. */
export const HARD_STOP_MS = 25_000;

export interface ShutdownParts {
  sweeper: { stop(): Promise<void> };
  server: { close(): Promise<unknown> };
  pool: { end(): Promise<void> };
  log: { info(message: string): void; error(message: string): void };
  exit(code: number): void;
  /** HARD_STOP_MS unless given. */
  hardStopMs?: number;
  /** Other work of the process, each stopped with the sweeper and the server and waited for before the pool is ended; `what` names it in the log. */
  others?: { what: string; stop(): Promise<void> }[];
}

/** `a`, `a and b`, `a, b and c`. */
const inWords = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/** Stops the process in order on SIGINT or SIGTERM from `signals` (the process, or a stand-in for one). */
export function stopOnSignals(signals: { on(signal: string, listener: (signal: string) => void): unknown }, parts: ShutdownParts): void {
  const { log, exit } = parts;
  const hardStopMs = parts.hardStopMs ?? HARD_STOP_MS;
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) {
      log.error(`${signal} received again, stopping at once`);
      exit(1);
      return;
    }
    stopping = true;
    log.info(`${signal} received, stopping`);
    const others = parts.others ?? [];
    const waitingFor = new Set(['the file sweep', 'open requests', ...others.map((o) => o.what)]);
    const hardStop = setTimeout(() => {
      log.error(`Stopped after ${hardStopMs / 1000} s still waiting for ${inWords([...waitingFor])}`);
      exit(1);
    }, hardStopMs);
    // The hard stop is never itself what keeps the process up.
    hardStop.unref();
    const failures: string[] = [];
    /** Waits for one part to stop; a failure is logged in one line and makes the exit code 1. */
    const settle = async (pending: string, part: string, stopPart: () => Promise<unknown>): Promise<void> => {
      try {
        await stopPart();
      } catch (err) {
        failures.push(part);
        log.error(`Stopping ${part} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        waitingFor.delete(pending);
      }
    };
    // Each is waited for whatever the others do, so a failed close never cuts a sweep's batch or a run short; the pool is
    // ended only once all are done, whether or not they stopped cleanly.
    await Promise.all([
      settle('the file sweep', 'the file sweep', () => parts.sweeper.stop()),
      settle('open requests', 'the server', () => parts.server.close()),
      ...others.map((o) => settle(o.what, o.what, () => o.stop())),
    ]);
    waitingFor.add('the database pool to close');
    await settle('the database pool to close', 'the database pool', () => parts.pool.end());
    clearTimeout(hardStop);
    exit(failures.length === 0 ? 0 : 1);
  };
  for (const signal of SIGNALS) signals.on(signal, (s) => void stop(s));
}
