// The automations' parts of one server process. Only main.ts makes them: a test harness builds its own worker, which runs
// only when a test calls `drain()`.
import { authorize } from '../access/authorize.js';
import type { Pool } from '../db.js';
import type { Mailer } from '../mail/mailer.js';
import { RecordStore } from '../records/store.js';
import { Outbox } from './outbox.js';
import { Worker, type RunLog } from './worker.js';

export interface Automations { outbox: Outbox; worker: Worker; start(): void; stop(): Promise<void> }

/**
 * The automations' parts of one server process: the outbox the routes' stores are given and the worker, tied together,
 * so a run queued by this process's own save is taken at once. `start` starts the worker's passes (once, however often it
 * is called); `stop` ends them, clears the worker's timer and waits for the run in progress.
 */
export function makeAutomations(deps: { pool: Pool; mailer: Mailer; log: RunLog; now?: () => Date }): Automations {
  const { pool, mailer, log } = deps;
  const now = deps.now ?? (() => new Date());
  const outbox = new Outbox(pool);
  // The worker's own writes queue the runs they set off on the same outbox, so a chain is run without waiting for a poll.
  const store = new RecordStore(pool, authorize, { watch: outbox, now, log });
  const worker = new Worker({ pool, store, mailer, log, now });
  outbox.onQueued = () => worker.nudge();
  return {
    outbox,
    worker,
    start: () => worker.start(),
    stop: () => worker.stop(),
  };
}
