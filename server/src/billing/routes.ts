import type { FastifyInstance } from 'fastify';
import type { PlainWords } from '../forms/service.js';
import { plainly } from '../forms/service.js';
import type { Pool } from '../db.js';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { isUuid, MSG_UNREADABLE, notFound } from '../lib/common.js';
import { isDay } from '@shortline/shared/dates';
import { standingOf } from './standing.js';

export interface BillingRouteDeps { pool: Pool; config: Config; mail: { nudge(): void } }

const BILLING_WORDS: PlainWords = { source: 'billing', refused: () => new AppError('invalid', 'Some fields need attention') };
const MAX_CAP = 10_000_000;
const unreadable = (): AppError => new AppError('invalid', MSG_UNREADABLE);

export function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): void {
  const { pool } = deps;

  app.get('/api/account/standing', { preHandler: app.requireUser }, async (req) =>
    plainly(app.log, 'read', () => standingOf(pool, req.me), BILLING_WORDS));

  // Only with SHORTLINE_DEV=1: gives an account a cap of its own and the last day of its trial, so a check need not add
  // thousands of records or wait for days to pass.
  if (deps.config.devMode) {
    app.put<{ Params: { accountId: string } }>('/api/dev/billing/:accountId', async (req, reply) => {
      const body = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw unreadable();
      const given = Object.keys(body);
      if (given.length === 0 || given.some((k) => k !== 'cap' && k !== 'trialEndsOn')) throw unreadable();
      const { cap, trialEndsOn } = body as { cap?: unknown; trialEndsOn?: unknown };
      if ('cap' in body && cap !== null && !(typeof cap === 'number' && Number.isInteger(cap) && cap >= 0 && cap <= MAX_CAP)) throw unreadable();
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
