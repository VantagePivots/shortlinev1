import type { FastifyInstance } from 'fastify';
import type { PlainWords } from '../forms/service.js';
import { plainly } from '../forms/service.js';
import type { Pool } from '../db.js';
import type { Config } from '../config.js';
import { AppError, BadRequestError } from '../errors.js';
import { isUuid, MSG_UNREADABLE, notFound } from '../lib/common.js';
import { BILLING_MESSAGES } from '@shortline/shared/billing';
import { isDay } from '@shortline/shared/dates';
import { billingTick } from './clock.js';
import { MAX_RECORD_CAP } from './counts.js';
import { BadDelivery, ProviderDown } from './provider.js';
import { confirmCheckout, leaveCheckout, LEFT_PATH, logDown, openPortal, receiveEvent, requireOwner, startCheckout } from './service.js';
import { StandinProvider } from './standin.js';
import type { Billing } from './start.js';
import { billingOf, standingOf } from './standing.js';

export interface BillingRouteDeps { pool: Pool; config: Config; mail: { nudge(): void }; billing: Billing }

const BILLING_WORDS: PlainWords = { source: 'billing', refused: () => new AppError('invalid', 'Some fields need attention') };
const unreadable = (): AppError => new AppError('invalid', MSG_UNREADABLE);
/** The most bytes of a delivery the provider may send. */
const DELIVERY_LIMIT_BYTES = 1_048_576;
const GONE_PAGE = 'This page is no longer here.';

export function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): void {
  const { pool, billing } = deps;
  const read = <T>(run: () => Promise<T>) => plainly(app.log, 'read', run, BILLING_WORDS);
  const write = <T>(run: () => Promise<T>) => plainly(app.log, 'write', run, BILLING_WORDS);

  app.get('/api/account/standing', { preHandler: app.requireUser }, async (req) =>
    plainly(app.log, 'read', () => standingOf(pool, req.me), BILLING_WORDS));

  // What the account page is told: the owner's only.
  app.get('/api/account/billing', { preHandler: app.requireUser }, async (req) => read(async () => {
    await requireOwner(pool, req.me);
    return billingOf(pool, req.me.accountId, billing.deps.now);
  }));
  app.post('/api/account/billing/checkout', { preHandler: app.requireUser }, async (req) => write(() => startCheckout(billing.deps, req.me, req.body)));
  app.post('/api/account/billing/portal', { preHandler: app.requireUser }, async (req) => write(() => openPortal(billing.deps, req.me)));
  app.post('/api/account/billing/confirm', { preHandler: app.requireUser }, async (req) => write(() => confirmCheckout(billing.deps, req.me, req.body)));

  // Where the provider sends a person who leaves its page without paying. The browser arrives here itself, so whatever
  // happens it is sent on to the account page, which says that nothing was added: for the owner, signed in, the checkout
  // left behind is ended first; for anyone else, and when the provider cannot be asked, nothing is changed.
  app.get(LEFT_PATH, async (req, reply) => {
    try {
      await app.requireUser(req, reply);
      const { mark } = req.query as { mark?: unknown };
      await leaveCheckout(billing.deps, req.me, typeof mark === 'string' ? mark : undefined);
    } catch (err) {
      if (err instanceof ProviderDown) logDown(billing.deps, err);
      else if (!(err instanceof AppError && err.code === 'unauthenticated')) {
        app.log.error({ message: err instanceof Error ? err.message : String(err) }, 'a checkout that was left could not be ended');
      }
    }
    reply.header('Cache-Control', 'no-store');
    return reply.redirect(`${billing.deps.publicUrl}/account?left=1`, 303);
  });

  // The provider's deliveries, in a plugin of their own whose JSON arrives as the bytes that were sent: the signature is
  // over those bytes. The answer is given once the delivery is stored; applying it is nobody's wait.
  app.register(async (events) => {
    events.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: DELIVERY_LIMIT_BYTES }, (_req, body, done) => done(null, body));
    events.post('/api/billing/events', async (req) => {
      const signature = req.headers['stripe-signature'];
      try {
        await receiveEvent(billing.deps, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), typeof signature === 'string' ? signature : undefined);
      } catch (err) {
        if (err instanceof BadDelivery) throw new BadRequestError(BILLING_MESSAGES.delivery);
        throw err;
      }
      void billing.drainEvents().catch((err: unknown) => app.log.error({ message: err instanceof Error ? err.message : String(err) }, 'applying the payment provider\'s deliveries failed'));
      return { received: true };
    });
  });

  // Only with the stand-in as the provider: the two pages it serves and the buttons on them.
  const standin = billing.provider;
  if (standin instanceof StandinProvider) {
    app.register(async (pages) => {
      pages.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
      const html = (reply: { type(t: string): unknown; header(k: string, v: string): unknown }) => {
        reply.type('text/html; charset=utf-8');
        reply.header('Cache-Control', 'no-store');
      };
      for (const kind of ['checkout', 'portal'] as const) {
        pages.get<{ Params: { id: string } }>(`/api/standin/${kind}/:id`, async (req, reply) => {
          const page = await standin.page(kind, req.params.id);
          html(reply);
          return reply.status(page === null ? 404 : 200).send(page ?? GONE_PAGE);
        });
        pages.post<{ Params: { id: string } }>(`/api/standin/${kind}/:id`, async (req, reply) => {
          const body = req.body as Record<string, unknown> | null | undefined;
          const action = body?.do;
          if (typeof action !== 'string') throw unreadable();
          const pressed = await standin.press(kind, req.params.id, action);
          if (pressed === 'gone') {
            html(reply);
            return reply.status(404).send(GONE_PAGE);
          }
          if (pressed === 'invalid') throw unreadable();
          return reply.redirect(pressed.to, 303);
        });
      }
    });
  }

  // Only with SHORTLINE_DEV=1: gives an account a cap of its own and the last day of its trial, so a check need not add
  // thousands of records or wait for days to pass.
  if (deps.config.devMode) {
    // Runs the billing clock for one account as if it were `now`, so a check need not wait for days to pass.
    app.post('/api/dev/billing/tick', async (req) => {
      const body = req.body as { accountId?: unknown; now?: unknown } | null | undefined;
      const { accountId, now } = body ?? {};
      if (!isUuid(accountId) || typeof now !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(now) || Number.isNaN(Date.parse(now))) throw unreadable();
      const done = await billingTick({ ...billing.deps, now: () => new Date(now) }, { accountId });
      return { changed: done ? done.reminded + done.paused + done.reread : 0 };
    });
    app.put<{ Params: { accountId: string } }>('/api/dev/billing/:accountId', async (req, reply) => {
      const body = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw unreadable();
      const given = Object.keys(body);
      if (given.length === 0 || given.some((k) => k !== 'cap' && k !== 'trialEndsOn')) throw unreadable();
      const { cap, trialEndsOn } = body as { cap?: unknown; trialEndsOn?: unknown };
      if ('cap' in body && cap !== null && !(typeof cap === 'number' && Number.isInteger(cap) && cap >= 0 && cap <= MAX_RECORD_CAP)) throw unreadable();
      if ('trialEndsOn' in body && !isDay(trialEndsOn)) throw unreadable();
      if (!isUuid(req.params.accountId)) throw notFound();
      const sets: string[] = [];
      const values: unknown[] = [req.params.accountId];
      if ('cap' in body) { values.push(cap); sets.push(`record_cap = $${values.length}`); }
      if ('trialEndsOn' in body) { values.push(trialEndsOn); sets.push(`trial_ends_on = $${values.length}`); }
      const done = await plainly(app.log, 'write',
        () => pool.query(`update core.billing set ${sets.join(', ')}, updated_at = now() where account_id = $1`, values), BILLING_WORDS);
      if (done.rowCount === 0) throw notFound();
      return reply.status(204).send();
    });
  }
}
