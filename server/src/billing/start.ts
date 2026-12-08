// The billing parts of one server process, tied together: the payment provider the configuration names, the mail worker,
// and the pass that applies what the provider has told. Nothing starts until `start()` is called, by `main.ts` only.
import type { Config } from '../config.js';
import type { Pool } from '../db.js';
import type { Mailer } from '../mail/mailer.js';
import { MailWorker, type MailLog } from '../mail/queue.js';
import { billingTick, TICK_EVERY_MS, type TickResult } from './clock.js';
import { startSweeper } from '../files/sweeper.js';
import type { PaymentProvider } from './provider.js';
import { applyEvents, receiveEvent, type BillingDeps, type BillingLog } from './service.js';
import { StandinProvider } from './standin.js';
import { StripeProvider } from './stripe.js';

export interface Billing {
  deps: BillingDeps;
  provider: PaymentProvider;
  mail: MailWorker;
  /** Applies every event stored and not yet applied; one pass at a time, and a call while one is going joins it and sees it through again. Answers how many it applied. */
  drainEvents(): Promise<number>;
  /** One tick of the billing clock, for every account or for the one named; null when another process holds the lock. */
  tick(accountId?: string): Promise<TickResult | null>;
  /** Starts the mail worker, every minute a pass of events, and every ten minutes the billing clock. */
  start(): void;
  /** Stops both and waits for the work in hand. */
  stop(): Promise<void>;
}

const EVENTS_EVERY_MS = 60_000;

export function makeBilling(d: { pool: Pool; config: Config; mailer: Mailer; log: BillingLog & MailLog; now?: () => Date }): Billing {
  const { pool, config, log } = d;
  // The mail worker runs on the database's clock, whatever `now` is, as the clock `queueMail` writes a mail's time by.
  const mail = new MailWorker({ pool, mailer: d.mailer, log });
  const provider: PaymentProvider = config.payments === 'stripe'
    ? new StripeProvider({ config: config.stripe!, log })
    : new StandinProvider({ pool, publicUrl: config.publicUrl, ...(d.now ? { now: d.now } : {}) });
  const deps: BillingDeps = { pool, provider, publicUrl: config.publicUrl, log, mail, ...(d.now ? { now: d.now } : {}) };

  let going: Promise<number> | null = null;
  let again = false;
  const pass = async (): Promise<number> => {
    let applied = 0;
    try {
      do {
        again = false;
        applied += await applyEvents(deps);
      } while (again);
    } finally {
      // Cleared as the pass ends, with no gap in which a call would join a pass that has already looked.
      going = null;
    }
    return applied;
  };
  const drainEvents = (): Promise<number> => {
    if (going) {
      // What was stored after the pass in hand read its events is looked at once more when it ends.
      again = true;
      return going;
    }
    going = pass();
    return going;
  };
  /** An event pass nobody waits for: what stops it is logged, never thrown. */
  const inBackground = (): Promise<unknown> => drainEvents().catch((err: unknown) =>
    log.error({ message: err instanceof Error ? err.message : String(err) }, 'applying the payment provider\'s deliveries failed'));

  if (provider instanceof StandinProvider) {
    // The stand-in tells a thing after it has changed it, so a failure to store the telling is logged and goes no further.
    provider.deliver = async (raw, signature) => {
      try {
        await receiveEvent(deps, raw, signature);
      } catch (err) {
        log.error({ message: err instanceof Error ? err.message : String(err) }, 'a delivery from the stand-in could not be stored');
        return;
      }
      void inBackground();
    };
  }

  const tick = (accountId?: string): Promise<TickResult | null> => billingTick(deps, accountId === undefined ? {} : { accountId });
  /** A tick nobody waits for: what stops it is logged, never thrown. */
  const tickInBackground = (): Promise<unknown> => tick().catch((err: unknown) =>
    log.error({ message: err instanceof Error ? err.message : String(err) }, 'the billing clock failed'));

  let sweeper: { stop(): Promise<void> } | null = null;
  let clock: { stop(): Promise<void> } | null = null;
  return {
    deps, provider, mail, drainEvents, tick,
    start() {
      mail.start();
      sweeper ??= startSweeper(() => inBackground(), EVENTS_EVERY_MS);
      clock ??= startSweeper(() => tickInBackground(), TICK_EVERY_MS);
    },
    async stop() {
      const stopping = [sweeper, clock];
      sweeper = null;
      clock = null;
      await Promise.all([mail.stop(), ...stopping.map((s) => s?.stop()), going?.catch(() => undefined)]);
    },
  };
}
