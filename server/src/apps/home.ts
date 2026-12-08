// An app's home page: the reports it shows, in order, under a version that every change of the list raises. The list
// is kept in core.app_home_reports; a report, a table or an app deleted takes its rows with it through the foreign keys,
// in the deleting transaction, so the list never names a report that is gone. A save takes the app's row, then the
// chosen reports' rows in id order, then the app's home rows (the design lock order). Database errors a person can
// meet are answered plainly (`busy`, `not_found`, or a field message) and logged as the home page's.
import type { AppHome, ReportBody } from '@shortline/shared';
import { HOME_MESSAGES, REPORT_LIMITS } from '@shortline/shared/reports';
import { authorize, type AccessContext } from '../access/authorize.js';
import { mayRun } from '../access/seen.js';
import type { Db, Pool } from '../db.js';
import { AppError } from '../errors.js';
import { plainly, type PlainWords } from '../forms/service.js';
import { isUuid, notFound } from '../lib/common.js';
import type { StoreLog } from '../records/store.js';
import { designTransaction, requireDesign } from '../schema/service.js';

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const NO_LOG: StoreLog = { warn: () => undefined };

/** The home page's words for `plainly`: the only values a save binds are its report ids. */
const HOME_WORDS: PlainWords = { source: 'home page', refused: () => invalid({ reportIds: HOME_MESSAGES.reports }) };

const plainlyHome = <T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>): Promise<T> => plainly(log, mode, run, HOME_WORDS);

const own = (o: unknown, key: string): unknown =>
  typeof o === 'object' && o !== null && !Array.isArray(o) && Object.hasOwn(o, key) ? (o as Record<string, unknown>)[key] : undefined;

/** The sent report ids in lower case, once the list, its length and every id are as they must be. */
function sentReportIds(raw: unknown): string[] {
  const ids = own(raw, 'reportIds');
  if (!Array.isArray(ids)) throw invalid({ reportIds: HOME_MESSAGES.reports });
  if (ids.length > REPORT_LIMITS.homeReports) throw invalid({ reportIds: HOME_MESSAGES.tooMany });
  if (!ids.every(isUuid)) throw invalid({ reportIds: HOME_MESSAGES.reports });
  const lower = ids.map((id) => id.toLowerCase());
  if (new Set(lower).size !== lower.length) throw invalid({ reportIds: HOME_MESSAGES.reports });
  return lower;
}

/** The version the list was chosen from: a whole number from 1. */
function sentVersion(raw: unknown): number {
  const version = own(raw, 'version');
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw invalid({ version: HOME_MESSAGES.changed });
  return version;
}

/**
 * The reports the app's home page shows that this person may run (`mayRun`), in order, and the list's version. The
 * version is the stored one whatever is left out, so a designer who chooses from the whole list saves over it.
 */
export async function readHome(pool: Pool, ctx: AccessContext, log: StoreLog = NO_LOG): Promise<AppHome> {
  return plainlyHome(log, 'read', async () => {
    const decision = await authorize(ctx, 'view', null);
    if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");
    const { rows } = await pool.query<{ home_version: number; reports: { id: string; tableId: string; definition: ReportBody }[] }>(
      `select a.home_version,
              coalesce((select json_agg(json_build_object('id', h.report_id::text, 'tableId', r.table_id::text, 'definition', r.definition)
                                        order by h.position, h.report_id)
                          from core.app_home_reports h join core.reports r on r.id = h.report_id
                         where h.app_id = a.id), '[]'::json) as reports
         from core.apps a where a.id = $1`,
      [ctx.appId],
    );
    const row = rows[0];
    if (!row) throw notFound();
    const reportIds: string[] = [];
    for (const report of row.reports) if (await mayRun(ctx, report.tableId, report.definition)) reportIds.push(report.id);
    return { reportIds, version: row.home_version };
  });
}

/**
 * Replaces the app's home list with `reportIds`, from the version it was chosen from. The body is checked before any
 * statement; then, under the app's row, a version other than the one sent is a conflict, and every report must be one
 * of this app's that still exists, held until the list is written so it cannot be deleted in between.
 */
export async function saveHome(pool: Db, ctx: AccessContext, raw: unknown, log: StoreLog = NO_LOG): Promise<AppHome> {
  return plainlyHome(log, 'write', async () => {
    await requireDesign(ctx, null);
    const reportIds = sentReportIds(raw);
    const version = sentVersion(raw);
    return designTransaction(pool, async (client) => {
      const app = await client.query<{ home_version: number }>(
        'select home_version from core.apps where id = $1 for no key update', [ctx.appId],
      );
      const now = app.rows[0];
      if (!now) throw notFound();
      if (now.home_version !== version) throw new AppError('conflict', HOME_MESSAGES.changed);
      const found = await client.query(
        `select r.id from core.reports r join core.tables t on t.id = r.table_id
          where r.id = any($1::uuid[]) and t.app_id = $2 order by r.id for key share of r`,
        [reportIds, ctx.appId],
      );
      if (found.rows.length !== reportIds.length) throw invalid({ reportIds: HOME_MESSAGES.reports });
      await client.query('delete from core.app_home_reports where app_id = $1', [ctx.appId]);
      await client.query(
        `insert into core.app_home_reports (app_id, report_id, position)
         select $1, u.id, u.n - 1 from unnest($2::uuid[]) with ordinality as u(id, n)`,
        [ctx.appId, reportIds],
      );
      await client.query('update core.apps set home_version = home_version + 1 where id = $1', [ctx.appId]);
      return { reportIds, version: version + 1 };
    });
  });
}
