// The mail queue. Every email Shortline sends of its own is written by `queueMail` in the transaction of what caused it,
// so it exists exactly when its cause does, and is sent by the mail worker, never inside a person's request. A mail is
// taken in one statement of its own and noted only once it is sent: a server that stops between the two sends that mail
// once more, ten minutes after it was taken. So a mail may arrive twice, and is never lost unseen. Any number of
// processes may each run a worker; no mail is taken by two of them at once.
import type { Pool } from '../db.js';
import { reasonOf } from '../files/meta.js';
import { pgCode } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';
import { SmtpRefused, type Mailer } from './mailer.js';

export type MailKind = 'verify' | 'invite' | 'cap' | 'trial' | 'payment' | 'paused' | 'reset' | 'notice' | 'test';
export interface QueuedMail { kind: MailKind; accountId: string | null; to: string; subject: string; text: string; fromName?: string }

/** Seconds a mail waits after its first, second … fifth failed try; the sixth failure gives it up. */
export const MAIL_WAITS: readonly number[] = [60, 300, 1_800, 7_200, 21_600];
/** How long a mail may be in a worker's hands before another worker takes it again. */
export const MAIL_CLAIM_MINUTES = 10;

/** What the worker logs: never an address, a subject or a body. */
export interface MailLog { warn(details: object, message: string): void; error(details: object, message: string): void }
/**
 * `now` is the worker's clock: the database's own unless given, the clock `queueMail` writes a mail's time by, so a mail
 * queued a moment ago is due at once. `sendTimeoutMs` is how long a mailer is given to answer (`SEND_TIMEOUT_MS` unless
 * given).
 */
export interface MailWorkerDeps { pool: Pool; mailer: Mailer; log: MailLog; now?: () => Date; sendTimeoutMs?: number }

const SEND_TIMEOUT_MS = 30_000;
const POLL_MS = 15_000;
const MAX_SUBJECT = 200;
const MAX_ERROR = 300;
const BREAKS = /[\r\n\0]/;
const NOT_IN_TIME = 'The mailer did not answer in time';

/** At most `n` characters, a character being what the database counts as one. */
const cut = (text: string, n: number): string => [...text].slice(0, n).join('');

/**
 * Writes a mail to be sent. Given a transaction's client, the mail exists exactly when that transaction commits. `at` is
 * when it may be sent first (the database's now unless given).
 */
export async function queueMail(q: Queryable, mail: QueuedMail, at?: Date): Promise<void> {
  const to = mail.to.trim();
  // Nothing a person typed may add a header.
  if (BREAKS.test(to) || (mail.fromName !== undefined && BREAKS.test(mail.fromName))) {
    throw new Error('a mail address or name with a line break');
  }
  const subject = cut(mail.subject.replace(/\s+/g, ' ').trim(), MAX_SUBJECT);
  await q.query(
    `insert into core.mail (account_id, kind, to_address, subject, body, from_name, send_after)
     values ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()))`,
    [mail.accountId, mail.kind, to, subject, mail.text, mail.fromName ?? null, at ?? null],
  );
}

interface ClaimedMail { id: string; kind: MailKind; to_address: string; subject: string; body: string; from_name: string | null; attempts: number }

/**
 * Sends what is waiting and due, one mail after another. Every pass, however it was started (the poll, `nudge`, `drain`),
 * is the one promise the worker holds, so a process sends one mail at a time, and `stop()` waits for it. A pass never
 * rejects: a failure to take or note a mail (the database is not there) ends the pass and is logged, and the next poll
 * tries again.
 */
export class MailWorker {
  private pass: Promise<number> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Set while `stop` waits: the pass ends once the mail in hand is noted. */
  private halting = false;
  /** A nudge came while a pass was going: the pass looks once more before it ends. */
  private nudged = false;

  constructor(private readonly deps: MailWorkerDeps) {}

  /** Sends what is waiting and due, one mail after another, until none is left; answers how many it sent. A call while a pass is going joins that pass. */
  drain(): Promise<number> {
    if (this.pass) return this.pass;
    const pass = this.loop().finally(() => {
      this.pass = null;
      // A nudge between the pass's last look and its end starts the next pass.
      if (this.nudged) {
        this.nudged = false;
        this.nudge();
      }
    });
    this.pass = pass;
    return pass;
  }

  /** Mail was queued in this process: a pass starts now, unless one is going or the worker is not started. */
  nudge(): void {
    if (this.timer === null) return;
    if (this.pass) this.nudged = true;
    else void this.drain();
  }

  /** A pass every `pollMs` (15,000 unless given), and one at once. The timer never keeps the process up. */
  start(pollMs = POLL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.nudge(), pollMs);
    this.timer.unref();
    this.nudge();
  }

  /** No pass starts by itself any more; resolves once the mail being sent, if any, is noted. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const pass = this.pass;
    if (!pass) return;
    this.halting = true;
    try {
      await pass;
    } finally {
      this.halting = false;
    }
  }

  /** The worker's clock for a statement: null for the database's own (`coalesce($n::timestamptz, now())`). */
  private now(): Date | null {
    return this.deps.now ? this.deps.now() : null;
  }

  private async loop(): Promise<number> {
    let sent = 0;
    while (!this.halting) {
      // A nudge from here on may be for a mail this look does not see.
      this.nudged = false;
      let result: 'sent' | 'not sent' | 'none';
      try {
        result = await this.sendNext();
      } catch (err) {
        this.deps.log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'mail worker could not take or note a mail');
        break;
      }
      if (result === 'sent') sent += 1;
      else if (result === 'none' && !this.nudged) break;
    }
    return sent;
  }

  /** Takes one mail that is due and tries it once; `none` when there was none to take. */
  private async sendNext(): Promise<'sent' | 'not sent' | 'none'> {
    const { pool, log } = this.deps;
    const { rows } = await pool.query<ClaimedMail>(
      `update core.mail set status = 'sending', claimed_at = coalesce($1::timestamptz, now()), attempts = attempts + 1
        where id = (select id from core.mail
                     where (status = 'queued' and send_after <= coalesce($1::timestamptz, now()))
                        or (status = 'sending' and claimed_at < coalesce($1::timestamptz, now()) - make_interval(mins => $2))
                     order by id limit 1 for update skip locked)
       returning id::text as id, kind, to_address, subject, body, from_name, attempts`,
      [this.now(), MAIL_CLAIM_MINUTES],
    );
    const mail = rows[0];
    if (!mail) return 'none';
    const details = { mailId: mail.id, kind: mail.kind, attempts: mail.attempts };
    let failure: unknown;
    try {
      await this.sendWithin({ to: mail.to_address, subject: mail.subject, text: mail.body, ...(mail.from_name === null ? {} : { fromName: mail.from_name }) });
    } catch (err) {
      failure = err;
    }
    if (failure === undefined) {
      await pool.query(`update core.mail set status = 'sent', sent_at = coalesce($2::timestamptz, now()), body = '', last_error = null where id = $1`, [mail.id, this.now()]);
      return 'sent';
    }
    const lastError = cut(failure instanceof Error ? failure.message : String(failure), MAX_ERROR);
    const permanent = failure instanceof SmtpRefused && failure.permanent;
    if (!permanent && mail.attempts <= MAIL_WAITS.length) {
      await pool.query(
        `update core.mail set status = 'queued', send_after = coalesce($2::timestamptz, now()) + make_interval(secs => $3), last_error = $4
          where id = $1`,
        [mail.id, this.now(), MAIL_WAITS[mail.attempts - 1], lastError],
      );
      log.warn(details, 'mail not sent, will try again');
    } else {
      await pool.query(`update core.mail set status = 'failed', body = '', last_error = $2 where id = $1`, [mail.id, lastError]);
      log.error(details, 'mail given up');
    }
    return 'not sent';
  }

  /** The mailer's answer, or a rejection once `sendTimeoutMs` have passed without one. */
  private sendWithin(msg: Parameters<Mailer['send']>[0]): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(NOT_IN_TIME)), this.deps.sendTimeoutMs ?? SEND_TIMEOUT_MS);
    });
    // A mailer that throws rather than rejecting is refused all the same.
    const answered = new Promise<void>((resolve, reject) => { this.deps.mailer.send(msg).then(resolve, reject); });
    return Promise.race([answered, late]).finally(() => clearTimeout(timer));
  }
}
