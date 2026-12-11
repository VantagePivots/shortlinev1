import { promises as fs } from 'node:fs';
import type { ReadGate } from '../records/readGate.js';
import { tmpdir } from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ExportFormat, ReportView } from '@tabulary/shared';
import { readReportFiltersFrom } from '@tabulary/shared/report-filters';
import { REPORT_LIMITS, REPORT_MESSAGES } from '@tabulary/shared/reports';
import { accountTimeZone } from '../accounts/timeZone.js';
import { authorize } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext, type Caller } from '../access/context.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { contentDisposition } from '../files/routes.js';
import { notFound } from '../lib/common.js';
import { chosenIds } from '../records/bulkIds.js';
import { RecordStore } from '../records/store.js';
import { EXPORT_FORMATS, exportRecords, exportReport, exportUnmade, exportable, type ExportFile } from './export.js';
import {
  chosenRecords, createReport, deleteReport, listAppReports, listReports, plainlyReports, previewReport, readReport, reorderReports, runReport,
  storedReport, tableIdOfReport, updateReport,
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

/** `?format=`: one text that is `csv` or `xlsx`. Checked before any query runs. */
function formatOf(query: unknown): ExportFormat {
  const raw = bodyOf(query)['format'];
  const format = EXPORT_FORMATS.find((f) => f === raw);
  if (!format) throw new AppError('invalid', REPORT_MESSAGES.exportFormat);
  return format;
}

/** The header that carries an exported file's size, which a browser can read where it may not read `content-length`. */
export const FILE_SIZE_HEADER = 'x-file-size';

export function registerReportRoutes(app: FastifyInstance, deps: { pool: Pool; exportDir?: string; reads: ReadGate }): void {
  const { pool } = deps;
  const exportDir = deps.exportDir ?? tmpdir();
  const store = new RecordStore(pool, authorize, { log: app.log, reads: deps.reads });
  const guard = { preHandler: app.requireUser };
  // Files being made by this server, at most `REPORT_LIMITS.exportsAtOnce`. A file being sent holds no place.
  let exporting = 0;

  /** The caller's context for the table a report belongs to; not_found for any id that names no report. */
  async function reportContext(me: Caller, reportId: string) {
    const tableId = await tableIdOfReport(pool, reportId, app.log);
    if (!tableId) throw notFound();
    return (await resolveTableContext(pool, me, tableId)).ctx;
  }

  /**
   * As `reportContext`, for a report the caller is to change: for a role holder, one they may not run answers not
   * found, exactly as one that does not exist, before the design's own refusal could tell them it is there. Those who
   * design the app may run every report, so nothing more is read for them.
   */
  async function changeContext(me: Caller, reportId: string) {
    const ctx = await reportContext(me, reportId);
    if (ctx.member) await plainlyReports(app.log, 'read', () => storedReport(pool, ctx, reportId));
    return ctx;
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
    const filters = readReportFiltersFrom(req.query);
    const ctx = await reportContext(req.me, req.params.reportId);
    return runReport(pool, store, ctx, req.params.reportId, page, size, filters);
  });

  // The whole file is made, and opened, before any header of it is set, so every failure is the usual JSON answer with
  // no file headers. Once the file is sent, or its answer abandoned, its stream closes the file and the file is removed.
  // A file takes one of the server's places for files from once its report is found until it is made and opened for
  // sending, or until its making fails or is abandoned; its place is given back before the first byte of the answer, so
  // a slow or stalled download holds none. When every place is taken the request is answered busy at once. A request
  // abandoned while its file is made (its connection closed before the answer was sent) stops the making: nothing is
  // left, and it is no failure.
  async function sendFile(req: FastifyRequest, reply: FastifyReply, make: (signal: AbortSignal) => Promise<ExportFile>) {
    if (exporting >= REPORT_LIMITS.exportsAtOnce) throw new AppError('busy', REPORT_MESSAGES.exportBusy);
    exporting += 1;
    let placeHeld = true;
    const givePlaceBack = () => {
      if (placeHeld) exporting -= 1;
      placeHeld = false;
    };
    // The answer's 'close' comes once it is sent, or when its connection closes first: only the second is abandoning it.
    const abandon = new AbortController();
    const closed = () => {
      if (!reply.raw.writableFinished) abandon.abort();
    };
    reply.raw.once('close', closed);
    // Gone already, while the report was found.
    if (req.raw.socket.destroyed) abandon.abort();
    let file: ExportFile;
    try {
      file = await make(abandon.signal);
    } catch (err) {
      givePlaceBack();
      if (!abandon.signal.aborted) throw err;
      app.log.info('reports export abandoned');
      // Nobody is waiting for an answer.
      return reply.hijack();
    } finally {
      reply.raw.off('close', closed);
    }
    const removeFile = (): Promise<void> => file.remove().catch((err: unknown) => {
      app.log.warn({ code: (err as { code?: unknown }).code }, 'reports export file not removed');
    });
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(file.path, 'r');
    } catch (err) {
      givePlaceBack();
      await removeFile();
      throw exportUnmade(err, store.log);
    }
    let body: ReturnType<fs.FileHandle['createReadStream']>;
    try {
      body = handle.createReadStream();
    } catch (err) {
      givePlaceBack();
      await handle.close().catch(() => undefined);
      await removeFile();
      throw err;
    }
    // Made and opened: sending it holds no place.
    givePlaceBack();
    // The stream closes the file when it ends or is destroyed, the answer abandoned included.
    body.once('close', () => {
      void removeFile();
    });
    const size = String(file.size);
    return reply.headers({
      'content-type': file.contentType,
      'content-length': size,
      [FILE_SIZE_HEADER]: size,
      'content-disposition': contentDisposition(null, file.name),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }).send(body);
  }

  app.get<{ Params: { reportId: string } }>('/api/reports/:reportId/export', guard, async (req, reply) => {
    const format = formatOf(req.query);
    const filters = readReportFiltersFrom(req.query);
    const ctx = await reportContext(req.me, req.params.reportId);
    // A report the caller may not run, or not export, is answered so before any place is asked for, so a busy server
    // never tells them it is there.
    const found = await plainlyReports(store.log, 'read', () => exportable(pool, store, ctx, req.params.reportId));
    return sendFile(req, reply, (signal) => exportReport(pool, store, ctx, req.params.reportId, format, { dir: exportDir, signal, found, filters }));
  });

  // The same file of only the records ticked on the report's page (`ids` in the body: too many for an address).
  app.post<{ Params: { reportId: string } }>('/api/reports/:reportId/export', guard, async (req, reply) => {
    const format = formatOf(req.query);
    const filters = readReportFiltersFrom(req.query);
    const ctx = await reportContext(req.me, req.params.reportId);
    const found = await plainlyReports(store.log, 'read', () => exportable(pool, store, ctx, req.params.reportId));
    const chosen = chosenIds(bodyOf(req.body)['ids']);
    return sendFile(req, reply, (signal) => exportReport(pool, store, ctx, req.params.reportId, format, { dir: exportDir, signal, found, filters, chosen }));
  });

  // A page of a list of only the records with these ids, as a report's page is read: what a report's print reads when it was opened with rows ticked.
  app.post<{ Params: { reportId: string } }>('/api/reports/:reportId/run', guard, async (req) => {
    const page = pageOf(req.query);
    const size = sizeOf(req.query);
    const filters = readReportFiltersFrom(req.query);
    const ctx = await reportContext(req.me, req.params.reportId);
    return runReport(pool, store, ctx, req.params.reportId, page, size, filters, chosenIds(bodyOf(req.body)['ids']));
  });

  // A table's own records, ticked on its page, as a file: the fields in `columns` (all of them, in the table's order, when not given) in the order of `ids`.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/records/export', guard, async (req, reply) => {
    const format = formatOf(req.query);
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    const body = bodyOf(req.body);
    const ids = chosenIds(body['ids']);
    await store.decide(ctx, table, 'export');
    return sendFile(req, reply, (signal) => exportRecords(pool, store, ctx, table, format, ids, body['columns'], { dir: exportDir, signal }));
  });

  // A page of a table's own ticked records, read as a list is, for the print view; `timeZone` is the account's, for its stamp.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/records/chosen', guard, async (req) => {
    const page = pageOf(req.query);
    const size = sizeOf(req.query);
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    const body = bodyOf(req.body);
    const result = await chosenRecords(store, ctx, table, chosenIds(body['ids']), body['columns'], page, size);
    return { ...result, timeZone: await accountTimeZone(pool, ctx.accountId) };
  });

  app.patch<{ Params: { reportId: string } }>('/api/reports/:reportId', guard, async (req) => {
    const ctx = await changeContext(req.me, req.params.reportId);
    return updateReport(pool, store, ctx, req.params.reportId, bodyOf(req.body));
  });

  app.delete<{ Params: { reportId: string } }>('/api/reports/:reportId', guard, async (req, reply) => {
    const ctx = await changeContext(req.me, req.params.reportId);
    await deleteReport(pool, ctx, req.params.reportId, app.log);
    return reply.status(204).send();
  });
}
