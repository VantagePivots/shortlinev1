// One run of an automation, from the run the worker took to the result it writes. A run reads and writes as its app
// (`automationContext`), through the record store, as any reader and writer does; what goes wrong is the run's result,
// in words a designer can read, and never stops the worker.
import type { FieldDef, FieldSetting, LinkRef, RunOutcome, TableDef } from '@shortline/shared';
import {
  AUTOMATION_LIMITS, AUTOMATION_MESSAGES, RUN_MESSAGES, automationPlace, checkAutomation, roundPlaces, runWords, type StoredAction,
} from '@shortline/shared/automations';
import { fieldValueKind } from '@shortline/shared/filter';
import { todayIn } from '@shortline/shared/forms';
import type { AccessContext } from '../access/authorize.js';
import { automationContext } from '../access/context.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import { AppError } from '../errors.js';
import { cellOf, type ExportValue } from '../export/rows.js';
import { isForeignKeyViolation } from '../lib/common.js';
import { storeError, type StoreLog } from '../records/store.js';
import type { WriteCause } from '../records/watch.js';
import { listTables } from '../schema/service.js';
import { RunTakenAgain, sendEmail } from './mail.js';
import type { ClaimedRun, WorkerDeps } from './worker.js';

/** How a run ended: its status and, for a run stopped or failed before any action, why. */
interface Ended { status: 'done' | 'failed' | 'stopped'; note: string | null }

/** What a run reads once and its actions share. */
interface Running {
  deps: WorkerDeps; run: ClaimedRun; auto: AccessContext; accountId: string;
  /** The names an email gives: the automation's, its app's and its account's. */
  names: { automation: string; app: string; account: string };
  table: TableDef; tables: ReadonlyMap<string, TableDef>;
  /** The record the run is for, as `readExact` read it; a formula that cannot be worked out is not among its values. */
  values: Record<string, ExportValue>;
  /** The account's day, read when an action first needs it. */
  today(): Promise<string>;
  /** The record's values as a person reads them, by field id; none for an empty one. Made when an email first needs them. */
  shown(): Readonly<Record<string, string>>;
}

/** An action's outcome before it is keyed by its action. */
interface Did { status: 'done' | 'failed'; text: string }

/** How far a run got: the action in hand, and the outcomes written once its actions are reached (until then, its stored ones stand). */
interface Progress { actionId: string | null; outcomes: RunOutcome[] | null }

const isLinkRef = (v: unknown): v is LinkRef => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as LinkRef).id === 'string';
const yesNo = (v: boolean): string => (v ? 'Yes' : 'No');
/** Decimal text with its sign turned: `-0` is never written. */
const negated = (text: string): string => (text.startsWith('-') ? text.slice(1) : /^0(?:\.0*)?$/.test(text) ? text : `-${text}`);
/** A sentence as it is, or with a full stop when it has none. */
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
/** An action's effect is noted on the run; a run deleted with its automation meanwhile fails that note's foreign key. */
const runWentWithItsAutomation = (err: unknown): boolean => isForeignKeyViolation(err)
  && String((err as { constraint?: unknown }).constraint ?? '').startsWith('automation_effects');

/**
 * What a run met answers when it is `busy`: a statement cut off by the time limit, or a clash with a design change, met
 * in the store (its `busy` answer) or in a statement of the run's own (turned into one as the store turns it). Null for
 * anything else.
 */
function busyWords(err: unknown, log: StoreLog): string | null {
  const answer = err instanceof AppError ? err : storeError(err, log, 'automation run');
  return answer instanceof AppError && answer.code === 'busy' ? answer.message : null;
}

/**
 * Runs one claimed run to its result, which it writes. It never throws: what goes wrong is the run's result. A run that
 * meets `busy` is not failed yet: it is put back to wait `busyWaitSeconds` a try, and fails in the store's words once it
 * has been tried `busyTries` times.
 */
export async function runClaimed(deps: WorkerDeps, run: ClaimedRun): Promise<void> {
  const progress: Progress = { actionId: null, outcomes: null };
  let ended: Ended | null;
  try {
    ended = await carryOut(deps, run, progress);
  } catch (err) {
    const busy = busyWords(err, deps.log);
    if (busy === null) {
      deps.log.error({ runId: run.id, err }, 'automation run failed unexpectedly');
      ended = { status: 'failed', note: RUN_MESSAGES.unexpected };
    } else if (run.tries < AUTOMATION_LIMITS.busyTries) {
      try {
        await putBack(deps, run, progress.outcomes ?? run.outcomes);
      } catch (putErr) {
        deps.log.error({ runId: run.id, err: putErr }, 'automation run could not be put back to wait');
      }
      return;
    } else if (progress.actionId !== null && progress.outcomes !== null) {
      progress.outcomes.push({ actionId: progress.actionId, status: 'failed', text: busy });
      ended = { status: 'failed', note: null };
    } else {
      ended = { status: 'failed', note: busy };
    }
  }
  // The automation is gone, and its runs with it: there is nothing to write to.
  if (ended === null) return;
  try {
    await writeResult(deps, run, ended, progress.outcomes ?? run.outcomes);
  } catch (err) {
    // Left running, the run is taken again once its claim is old, and what it did is not done twice.
    deps.log.error({ runId: run.id, err }, 'automation run result could not be written');
  }
}

/**
 * Steps 1 to 4: the run's actions, each outcome added to `progress.outcomes` as it is reached, and the action in hand
 * kept in `progress.actionId`. Null when the automation is gone.
 */
async function carryOut(deps: WorkerDeps, run: ClaimedRun, progress: Progress): Promise<Ended | null> {
  const { pool, store } = deps;
  const { rows: [auto] } = await pool.query<{
    app_id: string; table_id: string; name: string; enabled: boolean; definition: unknown; account_id: string; app_name: string; account_name: string;
  }>(
    `select a.app_id, a.table_id, a.name, a.enabled, a.definition, p.account_id, p.name as app_name, c.name as account_name
       from core.automations a join core.apps p on p.id = a.app_id join core.accounts c on c.id = p.account_id where a.id = $1`,
    [run.automationId],
  );
  if (!auto) return null;
  if (!auto.enabled) return { status: 'stopped', note: RUN_MESSAGES.off };

  const tables = new Map((await listTables(pool, auto.app_id)).map((t) => [t.id, t]));
  const table = tables.get(auto.table_id);
  if (!table) return { status: 'failed', note: AUTOMATION_MESSAGES.needsFixing };
  const checked = checkAutomation(auto.definition, table, tables, 'run');
  if (!checked.ok) {
    const problems = Object.entries(checked.problems).map(([key, message]) => ` ${automationPlace(key)}: ${sentence(message)}`);
    return { status: 'failed', note: `${AUTOMATION_MESSAGES.needsFixing}${problems.join('')}` };
  }
  // Its conditions were never judged for this record: whatever the automation is now, its actions are not run.
  if (!run.judged) return { status: 'stopped', note: RUN_MESSAGES.changedSince };
  // A run with no record is a schedule's or a date's own, which this worker does not run yet.
  if (run.recordId === null) throw new Error('A run with no record was taken, and no such run is run yet');

  const ctx = automationContext(auto.account_id, auto.app_id, run.automationId);
  let values: Record<string, ExportValue>;
  try {
    values = (await store.readExact(ctx, table, run.recordId)).values;
  } catch (err) {
    if (!(err instanceof AppError) || err.code === 'busy') throw err;
    if (err.code === 'not_found') return { status: 'stopped', note: RUN_MESSAGES.recordGone };
    return { status: 'failed', note: err.message };
  }
  let day: Promise<string> | undefined;
  let shown: Record<string, string> | undefined;
  const now = deps.now ?? (() => new Date());
  const running: Running = {
    deps, run, auto: ctx, accountId: auto.account_id, table, tables, values,
    names: { automation: auto.name, app: auto.app_name, account: auto.account_name },
    today: () => (day ??= accountTimeZone(pool, auto.account_id).then((zone) => todayIn(zone, now()))),
    shown: () => (shown ??= shownValues(table, tables, values)),
  };

  const outcomes: RunOutcome[] = [];
  progress.outcomes = outcomes;
  for (const [n, action] of checked.automation.actions.entries()) {
    const actionId = action.id === '' ? String(n) : action.id;
    const earlier = run.outcomes.find((o) => o.actionId === actionId && o.status === 'done');
    if (earlier) {
      outcomes.push(earlier);
      continue;
    }
    const cause: WriteCause = {
      runId: run.id, actionId, automationId: run.automationId, depth: run.depth, forRecord: { tableId: table.id, recordId: run.recordId },
    };
    let did: Did;
    progress.actionId = actionId;
    try {
      did = await act(running, action, cause);
    } catch (err) {
      // Gone with its automation, or taken again by another delivery: either way, nothing of this one's is written.
      if (runWentWithItsAutomation(err) || err instanceof RunTakenAgain) return null;
      throw err;
    }
    progress.actionId = null;
    outcomes.push({ actionId, ...did });
    if (did.status === 'failed') return { status: 'failed', note: null };
  }
  return { status: 'done', note: null };
}

/** One action: its write through the store, and its words. What the store refuses is the action's failure in its own words. */
async function act(r: Running, action: StoredAction, cause: WriteCause): Promise<Did> {
  const { store } = r.deps;
  if (action.kind === 'email') {
    const sent = await sendEmail(r.deps, {
      runId: r.run.id, action: { ...action, id: cause.actionId }, table: r.table, tries: r.run.tries,
      automationName: r.names.automation, appId: r.auto.appId, appName: r.names.app, accountId: r.accountId, accountName: r.names.account,
      shown: r.shown(), today: await r.today(), values: r.values,
    });
    return { status: sent.status, text: sent.text };
  }
  if (action.kind === 'add') {
    const target = r.tables.get(action.tableId);
    if (!target) throw new Error('The table an action adds to was not among the app\'s tables');
    const { set } = await settings(r, action.values, target);
    try {
      const made = await store.createFor(r.auto, target, set, cause);
      return { status: 'done', text: made.already ? RUN_MESSAGES.alreadyDone : runWords.added(target.name, made.label) };
    } catch (err) {
      return { status: 'failed', text: refused(err, target, 'add') };
    }
  }
  let target = r.table;
  let targetId = r.run.recordId!;
  if (action.linkFieldId !== null) {
    const link = r.table.fields.find((f) => f.id === action.linkFieldId);
    const linked = link?.config?.kind === 'link' ? r.tables.get(link.config.targetTableId) : undefined;
    if (!link || !linked) throw new Error('The link field an action changes through was not among its table\'s');
    const value = r.values[link.id];
    if (!isLinkRef(value)) return { status: 'failed', text: runWords.linkEmpty(link.name) };
    target = linked;
    targetId = value.id;
  }
  const { set, add, parts } = await settings(r, action.values, target);
  try {
    const changed = await store.changeFor(r.auto, target, targetId, { set, add }, cause);
    return { status: 'done', text: changed.already ? RUN_MESSAGES.alreadyDone : runWords.changed(target.name, changed.label, parts) };
  } catch (err) {
    return { status: 'failed', text: refused(err, target, 'update') };
  }
}

/**
 * The values an action gives the fields of `target`, and its words for each: a typed value as it is (a link as its id);
 * a field of the run's record by the target's type; today in the account's time zone; an increase or a decrease by the
 * source's value as rounded (its sign turned for a decrease), or no change when the source is empty.
 */
async function settings(r: Running, values: readonly FieldSetting[], target: TableDef):
  Promise<{ set: Record<string, unknown>; add: Record<string, string>; parts: string[] }> {
  const set: Record<string, unknown> = {};
  const add: Record<string, string> = {};
  const parts: string[] = [];
  const scope = { fields: r.table.fields, tables: r.tables };
  for (const { fieldId, source } of values) {
    const field = target.fields.find((f) => f.id === fieldId);
    const name = field?.name ?? fieldId;
    if (source.from === 'fixed') {
      const v = source.value;
      set[fieldId] = isLinkRef(v) ? v.id : v;
      parts.push(runWords.set(name, await fixedText(r, v, field)));
    } else if (source.from === 'today') {
      const day = await r.today();
      set[fieldId] = day;
      parts.push(runWords.set(name, day));
    } else {
      const from = r.table.fields.find((f) => f.id === source.fieldId);
      if (!from) throw new Error('The field a value comes from was not among its table\'s');
      // A formula that cannot be worked out has no value, as an empty field has none.
      const raw = r.values[from.id] ?? null;
      if (source.from === 'field') {
        const copied = copy(raw, fieldValueKind(from, scope), field);
        set[fieldId] = copied.value;
        parts.push(runWords.set(name, copied.text));
      } else if (typeof raw !== 'string' || raw === '') {
        parts.push(runWords.leftAsIs(name, from.name));
      } else {
        const amount = roundPlaces(raw);
        add[fieldId] = source.from === 'decrease' ? negated(amount) : amount;
        parts.push(runWords.stepped(name, source.from, amount));
      }
    }
  }
  return { set, add, parts };
}

/** A value of the run's record as `target` takes it, and as its words show it; null for none. */
function copy(raw: ExportValue, kind: ReturnType<typeof fieldValueKind>, target: FieldDef | undefined): { value: unknown; text: string | null } {
  if (raw === null) return { value: null, text: null };
  switch (target?.type) {
    case 'text': {
      const cell = cellOf(raw, kind ?? 'text');
      const text = cell.t === 'empty' ? null : cell.v;
      return { value: text, text };
    }
    case 'number':
      return typeof raw === 'string' ? { value: roundPlaces(raw), text: roundPlaces(raw) } : { value: raw, text: null };
    case 'checkbox':
      return { value: raw, text: typeof raw === 'boolean' ? yesNo(raw) : null };
    case 'link':
      return isLinkRef(raw) ? { value: raw.id, text: raw.label } : { value: raw, text: null };
    default:
      return { value: raw, text: typeof raw === 'string' && raw !== '' ? raw : null };
  }
}

/**
 * Each value of the record as a person reads it, by field id: a date as its day, a number without the zeros at the end of
 * its fraction, a choice as it is, yes or no, a link by its record's name, a person by their name, files by their names.
 * An empty value, and a formula that cannot be worked out, are left out, so they fill in as nothing.
 */
function shownValues(table: TableDef, tables: ReadonlyMap<string, TableDef>, values: Readonly<Record<string, ExportValue>>): Record<string, string> {
  const scope = { fields: table.fields, tables };
  const shown: Record<string, string> = {};
  for (const field of table.fields) {
    const cell = cellOf(values[field.id] ?? null, fieldValueKind(field, scope) ?? 'text');
    if (cell.t !== 'empty') shown[field.id] = cell.v;
  }
  return shown;
}

/** A typed value as its words show it: a link by its record's name, as the run's context reads it. */
async function fixedText(r: Running, v: string | boolean | LinkRef | null, field: FieldDef | undefined): Promise<string | null> {
  if (v === null || v === '') return null;
  if (typeof v === 'boolean') return yesNo(v);
  if (typeof v === 'string') return v;
  const linked = field?.config?.kind === 'link' ? r.tables.get(field.config.targetTableId) : undefined;
  const [record] = linked ? await r.deps.store.getMany(r.auto, linked, [v.id]) : [];
  return record?.label ?? v.id;
}

/** What the store refused, as the action's failure says it; anything that is not a refusal, and `busy`, is thrown on. */
function refused(err: unknown, target: TableDef, kind: 'add' | 'update'): string {
  if (!(err instanceof AppError) || err.code === 'busy') throw err;
  const fields = Object.entries(err.fields ?? {});
  if (err.code === 'invalid' && fields.length > 0) {
    const problems = fields.map(([id, message]) => [target.fields.find((f) => f.id === id)?.name ?? id, message] as const);
    return kind === 'add' ? runWords.notAdded(target.name, problems) : runWords.notChanged(target.name, problems);
  }
  if (err.code === 'not_found' && kind === 'update') return runWords.targetGone();
  return err.message;
}

/**
 * A run that met `busy`, back to wait: due again `busyWaitSeconds` times its tries from now, with what its actions did so
 * far. Like its result, it is written only while the run is still this delivery's (running, and taken no more times).
 */
async function putBack(deps: WorkerDeps, run: ClaimedRun, outcomes: readonly RunOutcome[]): Promise<void> {
  await deps.pool.query(
    `update core.automation_runs
        set status = 'queued', run_after = now() + make_interval(secs => $2::int * tries), outcomes = $3::jsonb, claimed_at = null
      where id = $1 and status = 'running' and tries = $4`,
    [run.id, AUTOMATION_LIMITS.busyWaitSeconds, JSON.stringify(outcomes), run.tries],
  );
}

/**
 * Step 5: the run's result, written only while it is still this delivery's: running, and not taken again since (a
 * delivery that was overtaken writes nothing). Then, as a statement of its own, a run done starts its automation's count
 * of failed runs again, and a run failed adds one to it, turning the automation off at `AUTOMATION_LIMITS.failuresToOff`.
 * A stopped run counts as neither.
 */
async function writeResult(deps: WorkerDeps, run: ClaimedRun, ended: Ended, outcomes: readonly RunOutcome[]): Promise<void> {
  const { pool } = deps;
  const written = await pool.query(
    `update core.automation_runs set status = $2, note = $3, outcomes = $4::jsonb, finished_at = now(), claimed_at = null
      where id = $1 and status = 'running' and tries = $5`,
    [run.id, ended.status, ended.note, JSON.stringify(outcomes), run.tries],
  );
  if (!written.rowCount) return;
  if (ended.status === 'done') {
    await pool.query('update core.automations set failed_in_a_row = 0 where id = $1 and failed_in_a_row <> 0', [run.automationId]);
  } else if (ended.status === 'failed') {
    await pool.query(
      `update core.automations set failed_in_a_row = failed_in_a_row + 1,
              off_reason = case when enabled and failed_in_a_row + 1 >= $2 then 'failures' else off_reason end,
              enabled = enabled and failed_in_a_row + 1 < $2
        where id = $1`,
      [run.automationId, AUTOMATION_LIMITS.failuresToOff],
    );
  }
}
