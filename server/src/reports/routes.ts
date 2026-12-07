import type { FastifyInstance } from 'fastify';
import type { Me, ReportView } from '@shortline/shared';
import { REPORT_LIMITS, REPORT_MESSAGES } from '@shortline/shared/reports';
import { accountTimeZone } from '../accounts/timeZone.js';
import { authorize } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext } from '../access/context.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { RecordStore } from '../records/store.js';
import {
  createReport, deleteReport, listAppReports, listReports, previewReport, readReport, reorderReports, runReport,
  tableIdOfReport, updateReport,
} from './service.js';

// A body that is not an object is treated as an empty one; the service answers what is missing.
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

/** `?page=`: 1 when absent, otherwise 1 to 9 digits with a value of 1 or more. Checked before any query runs. */
function pageOf(query: unknown): number {
  const raw = bodyOf(query)['page'];
  if (raw === undefined) return 1;
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw) || Number(raw) < 1) throw new AppError('invalid', REPORT_MESSAGES.page);
  return Number(raw);
}

/** `?size=`: the full page when absent, otherwise 1 to 3 digits with a value from 1 to 100. Checked before any query runs. */
function sizeOf(query: unknown): number | undefined {
  const raw = bodyOf(query)['size'];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > REPORT_LIMITS.pageSize) {
    throw new AppError('invalid', REPORT_MESSAGES.size);
  }
  return Number(raw);
}

export function registerReportRoutes(app: FastifyInstance, deps: { pool: Pool }): void {
  const { pool } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log });
  const guard = { preHandler: app.requireUser };

  /** The caller's context for the table a report belongs to; not_found for any id that names no report. */
  async function reportContext(me: Me, reportId: string) {
    const tableId = await tableIdOfReport(pool, reportId, app.log);
    if (!tableId) throw notFound();
    return (await resolveTableContext(pool, me, tableId)).ctx;
  }

  app.get<{ Params: { tableId: string } }>('/api/tables/:tableId/reports', guard, async (req) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    return listReports(pool, ctx, req.params.tableId, app.log);
  });

  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/reports', guard, async (req, reply) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    const report = await createReport(pool, store, ctx, req.params.tableId, bodyOf(req.body));
    return reply.status(201).send(report);
  });

  // Runs a body that is not saved; needs the rights a save needs and stores nothing.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/reports/preview', guard, async (req) => {
    const page = pageOf(req.query);
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    return previewReport(pool, store, ctx, req.params.tableId, bodyOf(req.body), page);
  });

  app.put<{ Params: { tableId: string } }>('/api/tables/:tableId/reports/order', guard, async (req) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    return reorderReports(pool, ctx, req.params.tableId, bodyOf(req.body), app.log);
  });

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/reports', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return listAppReports(pool, ctx, app.log);
  });

  app.get<{ Params: { reportId: string } }>('/api/reports/:reportId', guard, async (req): Promise<ReportView> => {
    const ctx = await reportContext(req.me, req.params.reportId);
    const { report, table } = await readReport(pool, store, ctx, req.params.reportId);
    return { report, table, timeZone: await accountTimeZone(pool, ctx.accountId) };
  });

  app.get<{ Params: { reportId: string } }>('/api/reports/:reportId/run', guard, async (req) => {
    const page = pageOf(req.query);
    const size = sizeOf(req.query);
    const ctx = await reportContext(req.me, req.params.reportId);
    return runReport(pool, store, ctx, req.params.reportId, page, size);
  });

  app.patch<{ Params: { reportId: string } }>('/api/reports/:reportId', guard, async (req) => {
    const ctx = await reportContext(req.me, req.params.reportId);
    return updateReport(pool, store, ctx, req.params.reportId, bodyOf(req.body));
  });

  app.delete<{ Params: { reportId: string } }>('/api/reports/:reportId', guard, async (req, reply) => {
    const ctx = await reportContext(req.me, req.params.reportId);
    await deleteReport(pool, ctx, req.params.reportId, app.log);
    return reply.status(204).send();
  });
}
