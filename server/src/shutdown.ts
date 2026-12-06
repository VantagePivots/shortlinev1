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
}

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
    const waitingFor = new Set(['the file sweep', 'open requests']);
    const hardStop = setTimeout(() => {
      log.error(`Stopped after ${hardStopMs / 1000} s still waiting for ${[...waitingFor].join(' and ')}`);
      exit(1);
    }, hardStopMs);
    // The hard stop is never itself what keeps the process up.
    hardStop.unref();
    const finished = (what: string) => () => { waitingFor.delete(what); };
    try {
      await Promise.all([
        parts.sweeper.stop().then(finished('the file sweep')),
        parts.server.close().then(finished('open requests')),
      ]);
      waitingFor.add('the database pool to close');
      await parts.pool.end();
    } catch (err) {
      clearTimeout(hardStop);
      log.error(`Stopping failed: ${err instanceof Error ? err.message : String(err)}`);
      exit(1);
      return;
    }
    clearTimeout(hardStop);
    exit(0);
  };
  for (const signal of SIGNALS) signals.on(signal, (s) => void stop(s));
}
