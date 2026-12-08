// The automations' parts of one server process: main.ts makes them, and the tests of the process's own timers. A test
// harness builds its own worker, which runs only when a test calls `drain()`, and calls the tick itself.
import { authorize } from '../access/authorize.js';
import type { Pool } from '../db.js';
import { reasonOf } from '../files/meta.js';
import { startSweeper } from '../files/sweeper.js';
import { pgCode } from '../lib/common.js';
import type { Mailer } from '../mail/mailer.js';
import { RecordStore } from '../records/store.js';
import { Outbox } from './outbox.js';
import { sweepRuns, tick } from './tick.js';
import { Worker, type RunLog } from './worker.js';

export interface Automations { outbox: Outbox; worker: Worker; start(): void; stop(): Promise<void> }

/** The log's sweep as the process runs it: a failure is logged, then thrown on, and the next sweep starts on time. */
export function sweepLogged(pool: Pool, log: RunLog, now: () => Date): Promise<number> {
  return sweepRuns(pool, now()).catch((err: unknown) => {
    log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'automation sweep failed');
    throw err;
  });
}

const TICK_EVERY_MS = 60_000;
const SWEEP_EVERY_MS = 3_600_000;

/**
 * The automations' parts of one server process: the outbox the routes' stores are given, the worker, the minute tick and
 * the log's hourly sweep, tied together, so a run queued by this process's own save or tick is taken at once. `start`
 * starts the worker's passes, then ticks at once (catching up on what fell due while no server ran) and every minute,
 * and sweeps at once and every hour; once, however often it is called. `stop` stops the tick and the sweep and waits for
 * the one in progress (a tick that queued something may still nudge the worker), then stops the worker and waits for
 * the run in progress.
 */
export function makeAutomations(deps: { pool: Pool; mailer: Mailer; log: RunLog; now?: () => Date }): Automations {
  const { pool, mailer, log } = deps;
  const now = deps.now ?? (() => new Date());
  const outbox = new Outbox(pool);
  // The worker's own writes queue the runs they set off on the same outbox, so a chain is run without waiting for a poll.
  const store = new RecordStore(pool, authorize, { watch: outbox, now, log });
  const worker = new Worker({ pool, store, mailer, log, now });
  outbox.onQueued = () => worker.nudge();
  // A tick logs its own failure, and the sweep's is logged by `sweepLogged`. Either way the next one starts on time.
  const sweep = () => sweepLogged(pool, log, now);
  let timers: Array<{ stop(): Promise<void> }> | null = null;
  return {
    outbox,
    worker,
    start: () => {
      worker.start();
      if (timers) return;
      timers = [
        startSweeper(() => tick({ pool, log, now }).then((t) => { if (t && t.queued > 0) worker.nudge(); }), TICK_EVERY_MS),
        startSweeper(sweep, SWEEP_EVERY_MS),
      ];
    },
    stop: async () => {
      const stopping = timers;
      timers = null;
      if (stopping) await Promise.all(stopping.map((t) => t.stop()));
      await worker.stop();
    },
  };
}
