// The email action: who it goes to, what it says with the record's values put in, each address sent once for a run, and
// the account's count of the day's emails. A mail is noted as sent only once the provider has taken it, so a server that
// stops between the two sends that one mail again when the run is taken again: once more, never lost unseen.
import type { RunOutcome, TableDef } from '@shortline/shared';
import {
  AUTOMATION_LIMITS, RUN_MESSAGES, fillTemplate, isEmailAddress, mailFooter, runWords, subjectLine, type StoredAction,
} from '@shortline/shared/automations';
import { FIELD_GONE_NAME } from '@shortline/shared/filter';
import { echoText } from '@shortline/shared/formula';
import { peopleOfApp } from '../accounts/people.js';
import type { ExportValue } from '../export/rows.js';
import type { MailMessage } from '../mail/mailer.js';
import type { WorkerDeps } from './worker.js';

/** What an email action needs of its run: who sends, the record's values as text by field id (none for a run with no record), and today's date in the account's zone. */
export interface MailJob {
  runId: string; action: Extract<StoredAction, { kind: 'email' }>; table: TableDef;
  automationName: string; appId: string; appName: string; accountId: string; accountName: string;
  shown: Readonly<Record<string, string>>; today: string;
  /** The record's values as read, for the person a `person` recipient names. */
  values: Readonly<Record<string, ExportValue>>;
  /** How often the worker has taken the run, this time included: a delivery overtaken by a later one sends nothing more. */
  tries: number;
}

/** The run was taken again by another delivery while this one was sending: what is left is that delivery's to send. */
export class RunTakenAgain extends Error {
  constructor() {
    super('The run was taken again while its email was being sent');
  }
}

/** The most characters of a message sent, the line saying what sent it aside. */
const MAX_TEXT = 100_000;

type Sending = 'sent' | 'refused' | 'timeout';

/** The provider's answer to one mail, or `timeout` once `ms` have passed without one. A send that throws is refused. */
function sendWithin(deps: WorkerDeps, msg: MailMessage, ms: number): Promise<Sending> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = new Promise<void>((resolve, reject) => { deps.mailer.send(msg).then(resolve, reject); })
    .then((): Sending => 'sent', (): Sending => 'refused');
  const late = new Promise<Sending>((resolve) => { timer = setTimeout(() => resolve('timeout'), ms); });
  return Promise.race([answered, late]).finally(() => clearTimeout(timer));
}

/** Text cut to `max` characters, a character outside the basic plane counting once and never cut in half. */
function cut(text: string, max: number): string {
  return text.length <= max ? text : Array.from(text).slice(0, max).join('');
}

/** The email of a person of the app (the owner, an App admin or a holder of a role), or null for anyone else. */
async function emailInApp(pool: WorkerDeps['pool'], accountId: string, appId: string, userId: string): Promise<string | null> {
  if (!(await peopleOfApp(pool, accountId, appId, [userId])).has(userId.toLowerCase())) return null;
  const { rows } = await pool.query<{ email: string }>('select email::text as email from core.users where id = $1 and account_id = $2', [userId, accountId]);
  return rows[0]?.email ?? null;
}

/**
 * Sends the action's email to each address not yet sent to for this run. Answers the outcome; it throws only what the
 * worker tries again (`busy`), and `RunTakenAgain` when another delivery has the run, whose result is then not this one's.
 */
export async function sendEmail(deps: WorkerDeps, job: MailJob): Promise<RunOutcome> {
  const { pool, log } = deps;
  const { action, runId } = job;
  const outcome = (status: 'done' | 'failed', text: string): RunOutcome => ({ actionId: action.id, status, text });

  // 1. Who: every address is read before anything is sent; the same address twice, ignoring case, is one recipient.
  const recipients: string[] = [];
  const seen = new Set<string>();
  for (const to of action.to) {
    let address: string;
    if (to.kind === 'address') address = to.address;
    else if (to.kind === 'field') {
      const name = job.table.fields.find((f) => f.id === to.fieldId)?.name ?? FIELD_GONE_NAME;
      const text = (job.shown[to.fieldId] ?? '').trim();
      if (text === '') return outcome('failed', runWords.noAddress(name));
      if (!isEmailAddress(text)) return outcome('failed', runWords.badAddress(name, echoText(text)));
      address = text;
    } else {
      // The person the field holds, while they are one of the app's people: their email, as the account has it.
      const name = job.table.fields.find((f) => f.id === to.fieldId)?.name ?? FIELD_GONE_NAME;
      const held = job.values[to.fieldId];
      if (held === null || held === undefined || typeof held !== 'object' || Array.isArray(held)) return outcome('failed', runWords.noPerson(name));
      const email = await emailInApp(pool, job.accountId, job.appId, held.id);
      if (email === null) return outcome('failed', runWords.personGone(name));
      address = email;
    }
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push(address);
  }

  // 2. What: plain text from the account, the subject one line (the automation's name when nothing of it is left).
  const subject = subjectLine(fillTemplate(action.subject, job.shown)) || subjectLine(job.automationName);
  const text = `${cut(fillTemplate(action.body, job.shown), MAX_TEXT)}\n\n${mailFooter(job.appName, job.automationName)}`;

  // 3. Already sent: a recipient's part is its place among them, from 1.
  const { rows: noted } = await pool.query<{ part: number }>(
    'select part from core.automation_effects where run_id = $1 and action_id = $2', [runId, action.id]);
  const done = new Set(noted.map((r) => Number(r.part)));
  const left = recipients.flatMap((address, i) => (done.has(i + 1) ? [] : [{ address, part: i + 1 }]));

  if (left.length > 0) {
    // 4. The day's count, taken for every mail left before any is sent.
    const { rows: counted } = await pool.query(
      `insert into core.automation_mail (account_id, day, sent) values ($1, $2::date, $3)
         on conflict (account_id, day) do update set sent = core.automation_mail.sent + excluded.sent
          where core.automation_mail.sent + excluded.sent <= $4
       returning sent`,
      [job.accountId, job.today, left.length, AUTOMATION_LIMITS.mailsPerDay],
    );
    if (counted.length === 0) return outcome('failed', RUN_MESSAGES.mailLimit);

    // 5. Sending, one recipient after another; the count of those not sent is given back however the sending ends.
    const timeoutMs = deps.mailTimeoutMs ?? AUTOMATION_LIMITS.mailTimeoutSeconds * 1000;
    let sent = 0;
    const giveBack = async (): Promise<void> => {
      try {
        await pool.query('update core.automation_mail set sent = sent - $3 where account_id = $1 and day = $2',
          [job.accountId, job.today, left.length - sent]);
      } catch (err) {
        log.error({ runId, err }, 'automation email count could not be given back');
      }
    };
    try {
      for (const { address, part } of left) {
        const { rowCount } = await pool.query(
          `select 1 from core.automation_runs where id = $1 and status = 'running' and tries = $2`, [runId, job.tries]);
        if (!rowCount) throw new RunTakenAgain();
        const answer = await sendWithin(deps, { to: address, subject, text, fromName: job.accountName }, timeoutMs);
        if (answer !== 'sent') {
          await giveBack();
          // The server's log has the run, never the address nor anything of the mail.
          log.warn({ runId, actionId: action.id, reason: answer }, 'automation email was not sent');
          return outcome('failed', runWords.mailRefused(address));
        }
        sent += 1;
        await pool.query(
          'insert into core.automation_effects (run_id, action_id, part) values ($1, $2, $3) on conflict do nothing',
          [runId, action.id, part]);
      }
    } catch (err) {
      await giveBack();
      throw err;
    }
  }

  // 6. Done.
  return outcome('done', runWords.sent(recipients));
}
