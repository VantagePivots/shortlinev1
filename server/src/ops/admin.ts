// The operator's command: what the person who runs Tabulary uses to see accounts, give one a plan by hand, pause and
// restore one, back one up and delete it, test the mail and ask whether a server is ready. It is reached only by someone
// who can run a command on the host with the server's environment; it opens no port and registers no route.
import { access, constants, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { RESET_MINUTES } from '@tabulary/shared/auth';
import { PLAN_IDS, TRIAL_DAYS, isPlanId, planOf } from '@tabulary/shared/plans';
import { todayIn } from '@tabulary/shared/forms';
import type { AccountState, PausedWhy } from '@tabulary/shared/billing';
import { loadConfig, type Config } from '../config.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { checkName, isUniqueViolation, isUuid } from '../lib/common.js';
import { capOf, MAX_RECORD_CAP, recount } from '../billing/counts.js';
import { isClaimMark, setComp, setPaused, type BillingDeps } from '../billing/service.js';
import { billingOf } from '../billing/standing.js';
import { createAccount, newResetLink } from '../auth/service.js';
import { resetLetter, testLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import { ConsoleMailer, isMailAddress, type Mailer } from '../mail/mailer.js';
import { loadLegal, productionProblems, signUpClosedBecause } from '../startup.js';
import { quoteIdent, schemaName } from '../tenant/names.js';
import { backupAccount, typedPath } from './backup.js';
import { pgTool } from './pgTools.js';

export interface AdminDeps { pool: Pool; config: Config; billing: BillingDeps; mailer: Mailer & { check?(): Promise<void> }; env: NodeJS.ProcessEnv; now?: () => Date }

export const ADMIN_HELP = [
  'The operator\'s command. Usage: npm run admin -- <command>',
  '',
  'An account is named by its id or by its owner\'s email address.',
  '',
  '  add-account "<account name>" <owner\'s email> [--comp]',
  '                                            makes an account and its owner with no password, and a link to choose one;',
  '                                            --comp puts it on a plan given by Tabulary, which no trial ends',
  '  password-link <email>                     a new link to choose a password for a person, with or without one now;',
  '                                            older links of theirs stop working',
  '  list [--state <state>]                    every account: id, name, owner, plan, state, records, last seen',
  '  show <account>                            everything about one account',
  '  comp <account> <plan> [--cap <n>]         a plan with nothing to pay, with a cap of its own when given (1 or more)',
  '  uncomp <account>                          takes that away',
  '  pause <account>                           pauses an account',
  '  restore <account>                         restores a paused account',
  '  recount <account>                         counts an account\'s records afresh (or: recount --all)',
  '  mail                                      mail given up in the last 30 days',
  '  mail-test <address>                       sends one test mail straight through the mail server',
  '  check                                     whether this server may serve real people; nothing is sent to the payment provider',
  '  delete-account <account> --yes "<the account\'s name>" --backup-to <folder>',
  '                                            backs the account up into the folder, then deletes it and its files;',
  '                                            stop its plan at the payment provider by hand',
  '  help                                      this text',
  '',
  'A plan is one of: starter, farm, operation. A state is one of: trial, active, past_due, paused, comp.',
  '',
  'Every command loads the server\'s configuration, so run it with the server\'s environment: DATABASE_URL, PUBLIC_URL,',
  'FILES_DIR and PAYMENTS (with STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and the STRIPE_PRICE_ variables when PAYMENTS=stripe).',
  'Add SMTP_URL and MAIL_FROM for mail-test and check to reach the mail server.',
].join('\n');

const COMMANDS = ['add-account', 'password-link', 'list', 'show', 'comp', 'uncomp', 'pause', 'restore', 'recount', 'mail', 'mail-test', 'check', 'delete-account'];
const STATES: readonly AccountState[] = ['trial', 'active', 'past_due', 'paused', 'comp'];
const num = (n: number) => n.toLocaleString('en-US');
/** A value from the database as one line of plain text: no line break or control character gets through to the terminal. */
const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** Whether the command named needs the server's configuration and a database; help and anything unknown do not. */
export function needsConfig(argv: string[]): boolean {
  return argv[0] !== undefined && COMMANDS.includes(argv[0]);
}

/** The server's configuration as the command's process reads it, or the one line that says what is missing. */
export function loadAdminConfig(env: NodeJS.ProcessEnv): { config: Config } | { refusal: string } {
  try {
    return { config: loadConfig(env) };
  } catch (err) {
    const why = err instanceof Error ? plain(err.message) : 'it could not be read';
    return { refusal: `The server's configuration is not complete: ${why}. Run this command with the same environment as the server (see help).` };
  }
}

interface Parsed { positional: string[]; flags: Map<string, string | true> }
const VALUE_FLAGS = new Set(['--state', '--cap', '--yes', '--backup-to']);
const SWITCH_FLAGS = new Set(['--all', '--comp']);

/** Splits what was typed into words and flags; null when a flag is not one of ours. A flag that takes a value and has none is true. */
function parse(args: string[]): Parsed | null {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (VALUE_FLAGS.has(arg)) {
      const value = args[i + 1];
      if (value !== undefined && !value.startsWith('--')) {
        flags.set(arg, value);
        i += 1;
      } else flags.set(arg, true);
    } else if (SWITCH_FLAGS.has(arg)) flags.set(arg, true);
    else if (arg.startsWith('--')) return null;
    else positional.push(arg);
  }
  return { positional, flags };
}

interface Found { id: string; name: string; owner: string | null; timeZone: string }

async function findAccount(pool: Pool, typed: string): Promise<Found | null> {
  const { rows } = await pool.query<{ id: string; name: string; owner: string | null; time_zone: string }>(
    `select a.id, a.name, a.time_zone, (select o.email::text from core.users o where o.account_id = a.id and o.is_owner) as owner
       from core.accounts a
      where ${isUuid(typed) ? 'a.id = $1::uuid' : 'a.id = (select o.account_id from core.users o where o.email = $1 and o.is_owner)'}`,
    [isUuid(typed) ? typed.toLowerCase() : typed]);
  const row = rows[0];
  return row ? { id: row.id, name: row.name, owner: row.owner, timeZone: row.time_zone } : null;
}

const noAccount = (typed: string) => ({ code: 1, out: `No account matches ${plain(typed)}.` });
const usage = (line: string) => ({ code: 1, out: `Usage: ${line}` });

/** Lines aligned in columns, two spaces apart; the last column is left as it is. */
function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => (c < r.length - 1 ? r[c]!.length : 0))));
  return rows.map((r) => r.map((cell, c) => (c < r.length - 1 ? cell.padEnd(widths[c]!) : cell)).join('  '));
}

const dayOf = (zone: string, at: Date | null): string => (at === null ? 'never' : todayIn(zone, at));

/** Runs one command of the operator's; answers what to print and the exit code. It never throws for something the operator typed. */
export async function admin(deps: AdminDeps, argv: string[]): Promise<{ code: number; out: string }> {
  const [command, ...rest] = argv;
  if (command === 'help' || command === '--help' || command === '-h') return { code: 0, out: ADMIN_HELP };
  if (command === undefined || !COMMANDS.includes(command)) return { code: 1, out: ADMIN_HELP };
  const parsed = parse(rest);
  if (parsed === null) return { code: 1, out: ADMIN_HELP };
  try {
    return await dispatch(deps, command, parsed);
  } catch (err) {
    // Whatever the command could not do is said in one line: never a stack, never the whole error object.
    const why = err instanceof Error ? plain(err.message).slice(0, 300) : 'it failed';
    return { code: 1, out: err instanceof AppError ? why : `That did not work: ${why}` };
  }
}

async function dispatch(deps: AdminDeps, command: string, { positional, flags }: Parsed): Promise<{ code: number; out: string }> {
  const now = deps.now ?? (() => new Date());
  const [first, second] = positional;
  switch (command) {
    case 'add-account': return positional.length === 2 ? addAccount(deps, positional[0]!, positional[1]!, flags.has('--comp')) : usage('add-account "<account name>" <owner\'s email> [--comp]');
    case 'password-link': return positional.length === 1 ? passwordLink(deps, positional[0]!) : usage('password-link <email>');
    case 'list': return list(deps, flags.get('--state'));
    case 'show': return first === undefined ? usage('show <account>') : withAccount(deps, first, (a) => show(deps, a));
    case 'comp': {
      if (first === undefined || second === undefined) return usage('comp <account> <plan> [--cap <n>]');
      if (!isPlanId(second)) return { code: 1, out: `A plan is one of: ${PLAN_IDS.join(', ')}.` };
      const rawCap = flags.get('--cap');
      let cap: number | null = null;
      if (rawCap !== undefined) {
        cap = typeof rawCap === 'string' && /^\d+$/.test(rawCap) ? Number(rawCap) : NaN;
        if (!(Number.isSafeInteger(cap) && cap >= 1 && cap <= MAX_RECORD_CAP)) return { code: 1, out: `A cap is a whole number from 1 to ${num(MAX_RECORD_CAP)}.` };
      }
      return withAccount(deps, first, async (a) => {
        const wasPaused = (await stateOf(deps.pool, a.id)) === 'paused';
        await setComp(deps.billing, a.id, second, cap);
        const plan = planOf(second);
        // Nothing to pay here does not stop what the provider charges: a plan it still has is the operator's to stop.
        const at = await providerIds(deps.pool, a.id);
        const said = [`${a.name} now has the ${plan.name} plan with nothing to pay, and room for ${num(cap ?? plan.records)} records.`];
        if (wasPaused) said.push('It was paused, and is not now.');
        if (at.subscription_id !== null) said.push(`It still has a plan at the payment provider, which goes on charging: stop it there (${namesOf(at).join(', ')}).`);
        return { code: 0, out: said.join(' ') };
      });
    }
    case 'uncomp':
      return first === undefined ? usage('uncomp <account>') : withAccount(deps, first, async (a) => {
        const { rows } = await deps.pool.query<{ state: string; was_comp: boolean }>('select state, was_comp from core.billing where account_id = $1', [a.id]);
        const row = rows[0];
        if (!row || (row.state !== 'comp' && !(row.state === 'paused' && row.was_comp))) return { code: 1, out: `${a.name} has no plan given by hand.` };
        await setComp(deps.billing, a.id, null);
        return { code: 0, out: `${a.name} no longer has a plan given by hand: it is ${(await stateOf(deps.pool, a.id)).replace('_', ' ')}.` };
      });
    case 'pause':
      return first === undefined ? usage('pause <account>') : withAccount(deps, first, async (a) => {
        await setPaused(deps.billing, a.id, true);
        return { code: 0, out: `${a.name} is paused.` };
      });
    case 'restore':
      return first === undefined ? usage('restore <account>') : withAccount(deps, first, async (a) => {
        const before = await pauseOf(deps.pool, a.id);
        if (before.state !== 'paused') return { code: 1, out: `${a.name} is not paused.` };
        await setPaused(deps.billing, a.id, false);
        const now = await pauseOf(deps.pool, a.id);
        if (now.state !== 'paused') return { code: 0, out: `${a.name} is restored: ${now.state}.` };
        // Only a pause of the operator's is the operator's to lift: one for a trial or a payment waits for the owner.
        const why = STILL_PAUSED[now.why ?? 'trial'];
        return before.why === 'operator'
          ? { code: 0, out: `The operator's pause of ${a.name} is lifted, but it is still paused: ${why}` }
          : { code: 1, out: `${a.name} is still paused: ${why}` };
      });
    case 'recount': {
      const log = { warn: () => undefined };
      const one = async (a: { id: string; name: string }): Promise<string> => {
        const done = await recount(deps.pool, a.id, log, now);
        if (done === null) return `${a.name}: it could not be counted just now (a table changed while counting). Try again.`;
        const kept = done.counted - done.drift;
        const diff = done.drift === 0 ? 'no difference' : `corrected by ${num(done.drift)}`;
        return `${a.name}: kept ${num(kept)}, counted ${num(done.counted)}, ${diff}.`;
      };
      if (flags.has('--all')) {
        const { rows } = await deps.pool.query<{ id: string; name: string }>('select id, name from core.accounts order by lower(name), id');
        const lines: string[] = [];
        for (const a of rows) lines.push(await one({ id: a.id, name: plain(a.name) }));
        return { code: 0, out: lines.length > 0 ? lines.join('\n') : 'There are no accounts.' };
      }
      return first === undefined ? usage('recount <account> or recount --all') : withAccount(deps, first, async (a) => ({ code: 0, out: await one(a) }));
    }
    case 'mail': return givenUp(deps, now());
    case 'mail-test': return first === undefined ? usage('mail-test <address>') : mailTest(deps, first);
    case 'check': return check(deps);
    default: {
      if (first === undefined) return usage('delete-account <account> --yes "<the account\'s name>" --backup-to <folder>');
      return withAccount(deps, first, (a) => deleteAccount(deps, a, flags.get('--yes'), flags.get('--backup-to')));
    }
  }
}

async function withAccount(deps: AdminDeps, typed: string, then: (a: Found) => Promise<{ code: number; out: string }>): Promise<{ code: number; out: string }> {
  const found = await findAccount(deps.pool, typed);
  if (!found) return noAccount(typed);
  return then({ ...found, name: plain(found.name) });
}

async function stateOf(pool: Pool, accountId: string): Promise<string> {
  return (await pool.query<{ state: string }>('select state from core.billing where account_id = $1', [accountId])).rows[0]!.state;
}

async function pauseOf(pool: Pool, accountId: string): Promise<{ state: string; why: PausedWhy | null }> {
  return (await pool.query<{ state: string; why: PausedWhy | null }>('select state, paused_why as why from core.billing where account_id = $1', [accountId])).rows[0]!;
}

/** Why an account the operator restored is paused all the same, and what brings it back. */
const STILL_PAUSED: Record<PausedWhy, string> = {
  trial: 'its trial has ended. Payment details added by its owner bring it back.',
  unpaid: 'a payment failed and was not put right. Payment details updated by its owner bring it back.',
  ended: 'its plan has ended. Payment details added by its owner bring it back.',
  operator: 'the operator paused it.',
};

/** What the payment provider calls an account and what it is doing there, as the billing row has it. */
interface ProviderIds { customer_id: string | null; subscription_id: string | null; checkout_id: string | null }
const NO_IDS: ProviderIds = { customer_id: null, subscription_id: null, checkout_id: null };

async function providerIds(q: Pick<Pool, 'query'>, accountId: string, take = false): Promise<ProviderIds> {
  const { rows } = await q.query<ProviderIds>(
    `select customer_id, subscription_id, checkout_id from core.billing where account_id = $1${take ? ' for update' : ''}`, [accountId]);
  return rows[0] ?? NO_IDS;
}

/** The provider's names for an account, for the operator to look it up there by. */
const namesOf = (ids: ProviderIds): string[] =>
  [ids.customer_id ? `customer ${plain(ids.customer_id)}` : null, ids.subscription_id ? `subscription ${plain(ids.subscription_id)}` : null].filter((x) => x !== null);

/** The plan an account made with `--comp` is given: the largest, since a tester's account is not to meet a cap. */
const COMP_PLAN = PLAN_IDS[PLAN_IDS.length - 1]!;

/**
 * Makes an account and its owner as a finished sign-up would, with no password, and a link to choose one, made as the
 * forgotten-password link is. When a mail server is set the letter with the link is queued, in the same transaction, for
 * the server's mail worker; when none is, only the link printed here exists.
 */
async function addAccount(deps: AdminDeps, rawName: string, rawEmail: string, comp: boolean): Promise<{ code: number; out: string }> {
  const checked = checkName(rawName, 'Business');
  if ('problem' in checked) return { code: 1, out: rawName.trim() === '' ? 'The account needs a name.' : `The account's name cannot be used: ${checked.problem.replace(/^Business name /, '')}.` };
  const email = rawEmail.trim();
  if (!isMailAddress(email)) return { code: 1, out: `"${plain(rawEmail)}" is not an email address.` };
  const taken = `${plain(email)} already has an account: password-link ${plain(email)} makes it a new link to choose a password.`;
  if ((await deps.pool.query('select 1 from core.users where email = $1', [email])).rowCount !== 0) return { code: 1, out: taken };
  const accountId = randomUUID();
  const userId = randomUUID();
  const mailSet = !(deps.mailer instanceof ConsoleMailer);
  let link: string;
  try {
    link = await withTransaction(deps.pool, async (c) => {
      await createAccount(c, { accountId, userId, email, passwordHash: null, accountName: checked.name, verified: true });
      return choosePasswordLink(c, deps, { accountId, userId, email });
    });
  } catch (err) {
    if (isUniqueViolation(err) && (err as { constraint?: unknown }).constraint === 'users_email_key') return { code: 1, out: taken };
    throw err;
  }
  const lines = [`${checked.name} is made, with ${email} as its owner and no password yet.`];
  if (comp) {
    await setComp(deps.billing, accountId, COMP_PLAN);
    lines.push(`It has the ${planOf(COMP_PLAN).name} plan, a plan given by Tabulary, so no trial ends on it. Change it with: comp ${email} <plan>`);
  } else lines.push(`It starts a ${TRIAL_DAYS}-day trial.`);
  lines.push(...linkLines(link, email, mailSet));
  return { code: 0, out: lines.join('\n') };
}

/** Makes a person's link to choose a password, as the forgotten-password flow does, and queues its letter when a mail server is set. Answers the link. */
async function choosePasswordLink(c: PoolClient, deps: AdminDeps, who: { accountId: string; userId: string; email: string }): Promise<string> {
  const token = await newResetLink(c, who.userId);
  const letter = resetLetter({ publicUrl: deps.config.publicUrl, to: who.email, token, minutes: RESET_MINUTES });
  if (!(deps.mailer instanceof ConsoleMailer)) await queueMail(c, { kind: 'reset', accountId: who.accountId, to: who.email, ...letter });
  return /https?:\S+/.exec(letter.text)![0];
}

const linkLines = (link: string, email: string, mailSet: boolean): string[] => [
  'The link to choose a password works for one hour, and once:', link,
  mailSet
    ? `A letter with the link is queued for ${email}: the running server sends it within a minute, or when it next starts.`
    : 'No letter was sent: no mail server is set (SMTP_URL). Open the link yourself, or give it to the person.',
];

/** A fresh link to choose a password for a person who has an account, whether or not they have a password: their older links stop working. */
async function passwordLink(deps: AdminDeps, rawEmail: string): Promise<{ code: number; out: string }> {
  const email = rawEmail.trim();
  if (!isMailAddress(email)) return { code: 1, out: `"${plain(rawEmail)}" is not an email address.` };
  const link = await withTransaction(deps.pool, async (c) => {
    // The person's row is held while their links are made, as a reset holds it.
    const { rows } = await c.query<{ id: string; account_id: string; email: string }>(
      'select id, account_id, email::text as email from core.users where email = $1 for update', [email]);
    const person = rows[0];
    return person ? { link: await choosePasswordLink(c, deps, { accountId: person.account_id, userId: person.id, email: person.email }), email: person.email } : null;
  });
  if (link === null) return { code: 1, out: `Nobody has the address ${plain(email)}.` };
  return { code: 0, out: [`A new link for ${link.email}; their older links no longer work.`, ...linkLines(link.link, link.email, !(deps.mailer instanceof ConsoleMailer))].join('\n') };
}

async function list(deps: AdminDeps, state: string | true | undefined): Promise<{ code: number; out: string }> {
  if (state !== undefined && !(typeof state === 'string' && (STATES as readonly string[]).includes(state))) {
    return { code: 1, out: `A state is one of: ${STATES.join(', ')}.` };
  }
  const { rows } = await deps.pool.query<{ id: string; name: string; owner: string | null; plan: string; record_cap: number | null; state: string; records: string; seen: Date | null; time_zone: string }>(
    `select a.id, a.name, a.time_zone, b.plan, b.record_cap, b.state, b.record_count::text as records,
            (select o.email::text from core.users o where o.account_id = a.id and o.is_owner) as owner,
            (select max(u.last_seen_at) from core.users u where u.account_id = a.id) as seen
       from core.accounts a join core.billing b on b.account_id = a.id
      where ($1::text is null or b.state = $1) order by lower(a.name), a.id`, [state ?? null]);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.state, (counts.get(r.state) ?? 0) + 1);
  const summary = STATES.filter((s) => counts.has(s)).map((s) => `${counts.get(s)} ${s}`).join(', ');
  const last = `${rows.length} ${rows.length === 1 ? 'account' : 'accounts'}${summary ? `: ${summary}` : ''}`;
  if (rows.length === 0) return { code: 0, out: last };
  const lines = table(rows.map((r) => [r.id, plain(r.name), plain(r.owner ?? 'no owner'), r.plan, r.state,
    `${num(Number(r.records))} of ${num(capOf(r))}`, dayOf(r.time_zone, r.seen)]));
  return { code: 0, out: [...lines, last].join('\n') };
}

async function show(deps: AdminDeps, a: Found): Promise<{ code: number; out: string }> {
  const at = (deps.now ?? (() => new Date()))();
  const b = await billingOf(deps.pool, a.id, () => at);
  const { rows } = await deps.pool.query<{ seen: Date | null; trial_ends_on: string | null; past_due_since: Date | null; customer: boolean; subscription_id: string | null; checkout_id: string | null;
    apps: string; people: string; files: string; bytes: string; waiting: string; failed: string }>(
    `select (select max(u.last_seen_at) from core.users u where u.account_id = $1) as seen,
            b.trial_ends_on::text as trial_ends_on, b.past_due_since, b.customer_id is not null as customer, b.subscription_id, b.checkout_id,
            (select count(*) from core.apps p where p.account_id = $1)::text as apps,
            (select count(*) from core.users u where u.account_id = $1)::text as people,
            (select count(*) from core.files f where f.account_id = $1)::text as files,
            (select coalesce(sum(f.size_bytes), 0) from core.files f where f.account_id = $1)::text as bytes,
            (select count(*) from core.mail m where m.account_id = $1 and m.status in ('queued', 'sending'))::text as waiting,
            (select count(*) from core.mail m where m.account_id = $1 and m.status = 'failed')::text as failed
       from core.billing b where b.account_id = $1`, [a.id]);
  const r = rows[0]!;
  const dates: string[] = [];
  if (r.trial_ends_on !== null) dates.push(`trial ${r.trial_ends_on >= todayIn(a.timeZone, at) ? 'ends' : 'ended'} ${r.trial_ends_on}`);
  if (b.startsOn) dates.push(`first payment ${b.startsOn}`);
  if (b.nextPaymentOn) dates.push(`paid through ${b.nextPaymentOn}`);
  if (b.endsOn) dates.push(`plan ends ${b.endsOn}`);
  if (r.past_due_since !== null) dates.push(`failing since ${todayIn(a.timeZone, r.past_due_since)}`);
  if (b.payBy) dates.push(`pay by ${b.payBy}`);
  const known = [r.customer ? 'a customer' : null, r.subscription_id !== null ? 'a subscription' : null, r.checkout_id !== null ? 'a checkout' : null].filter((x) => x !== null);
  const events = r.subscription_id === null && r.checkout_id === null ? [] : (await deps.pool.query<{ type: string; received_at: Date; applied_at: Date | null; note: string | null }>(
    `select type, received_at, applied_at, note from core.payment_events
      where ($1::text is not null and subscription_id = $1) or ($2::text is not null and checkout_id = $2)
      order by received_at desc limit 5`, [r.subscription_id, r.checkout_id])).rows;
  const state = b.state === 'paused' ? `paused, ${b.pausedWhy}` : b.state.replace('_', ' ');
  const lines = [
    a.name,
    `Account: ${a.id}`,
    `Owner: ${plain(a.owner ?? 'none')}`,
    `Plan: ${planOf(b.plan).name} (${state})`,
    `Records: ${num(b.usage.records)} of ${num(b.usage.cap)}`,
    `Last seen: ${dayOf(a.timeZone, r.seen)}`,
    `Dates: ${dates.length > 0 ? dates.join('; ') : 'none'}`,
    `Payment provider: ${known.length > 0 ? `knows it (${known.join(', ')})` : 'does not know it'}`,
    `Apps: ${num(Number(r.apps))}`,
    `People: ${num(Number(r.people))}`,
    `Files: ${num(Number(r.files))}, ${num(Number(r.bytes))} bytes`,
    `Mail waiting: ${num(Number(r.waiting))}`,
    `Mail given up: ${num(Number(r.failed))}`,
    'The last five things the payment provider told about it (those of an earlier subscription are not shown):',
    ...(events.length > 0
      ? events.map((e) => `  ${e.received_at.toISOString().slice(0, 16).replace('T', ' ')} UTC  ${plain(e.type)}  ${e.applied_at === null ? 'not yet applied' : 'applied'}${e.note ? `  ${plain(e.note)}` : ''}`)
      : ['  none']),
  ];
  return { code: 0, out: lines.join('\n') };
}

async function givenUp(deps: AdminDeps, at: Date): Promise<{ code: number; out: string }> {
  const { rows } = await deps.pool.query<{ created_at: Date; kind: string; to_address: string; last_error: string | null }>(
    `select created_at, kind, to_address, last_error from core.mail
      where status = 'failed' and created_at > $1::timestamptz - interval '30 days' order by created_at desc, id desc limit 200`, [at]);
  if (rows.length === 0) return { code: 0, out: 'No mail was given up in the last 30 days.' };
  const lines = table(rows.map((m) => [m.created_at.toISOString().slice(0, 16).replace('T', ' '), m.kind, plain(m.to_address), plain(m.last_error ?? 'no answer')]));
  return { code: 0, out: ['Mail given up in the last 30 days (times are UTC):', ...lines].join('\n') };
}

const reasonOf = (err: unknown): string => (err instanceof Error ? plain(err.message).slice(0, 300) : 'no reason was given');

async function mailTest(deps: AdminDeps, to: string): Promise<{ code: number; out: string }> {
  if (!isMailAddress(to)) return { code: 1, out: `${plain(to)} is not an address mail can be sent to.` };
  try {
    await deps.mailer.check?.();
    await deps.mailer.send({ to, ...testLetter({ publicUrl: deps.config.publicUrl, to }) });
  } catch (err) {
    return { code: 1, out: `The test mail was not sent: ${reasonOf(err)}` };
  }
  if (deps.mailer instanceof ConsoleMailer) {
    return { code: 1, out: `The test mail was only printed to the server's log, because no SMTP address (SMTP_URL) is set. Nothing was sent to ${to}.` };
  }
  return { code: 0, out: `Sent. Look for "Tabulary mail test" at ${to}.` };
}

async function check(deps: AdminDeps): Promise<{ code: number; out: string }> {
  const { config } = deps;
  const against: string[] = [];
  const fine: string[] = [];
  if (config.devMode) against.push('TABULARY_DEV=1 is set: this configuration is for development.');
  // Judged as a real server would be, whatever the setting of the command's own environment.
  const real = { ...config, devMode: false };
  const legal = loadLegal();
  against.push(...productionProblems(real, deps.env, legal));
  const closedBy = signUpClosedBecause(real, legal);
  if (config.closedTesting) {
    // What closed testing allows is said as it is, and is no hindrance: the server will not start once sign-up would be open.
    if (closedBy.length > 0) fine.push(`Closed testing: sign-up is closed (${closedBy.join('; ')}).`);
  } else against.push(...closedBy.map((why) => `Sign-up would be closed: ${why}.`));
  try {
    await deps.pool.query('select 1');
    fine.push('The database answers.');
  } catch (err) {
    against.push(`The database does not answer: ${reasonOf(err)}`);
  }
  const probe = join(config.filesDir, `.check-${randomBytes(6).toString('hex')}`);
  try {
    await access(config.filesDir, constants.W_OK);
    await writeFile(probe, 'check');
    await unlink(probe);
    fine.push('The files directory can be written.');
  } catch (err) {
    against.push(`The files directory cannot be written: ${reasonOf(err)}`);
  }
  if (config.closedTesting && config.smtpUrl === null) fine.push('Closed testing: no mail server is set, so letters are only written to the server\'s log.');
  if (deps.mailer.check) {
    try {
      await deps.mailer.check();
      fine.push('The mail server takes a sign-in.');
    } catch (err) {
      against.push(`The mail server did not take a sign-in: ${reasonOf(err)}`);
    }
  }
  if (config.closedTesting && config.payments === 'standin') fine.push('Closed testing: payments are the stand-in, so nobody is charged.');
  else if (config.stripe === null) against.push('No plan has a price configured: PAYMENTS is not stripe.');
  else {
    const missing = PLAN_IDS.filter((id) => !config.stripe!.prices[id]);
    if (missing.length > 0) against.push(`No price is configured for: ${missing.join(', ')}.`);
    else fine.push('Every plan has a price configured.');
  }
  const lines = [...against.map((line) => `Against it: ${line}`), ...fine];
  if (against.length === 0) return { code: 0, out: [...lines, 'Ready.'].join('\n') };
  return { code: 1, out: [...lines, `Not ready: ${against.length} ${against.length === 1 ? 'thing stands' : 'things stand'} against serving real people.`].join('\n') };
}

async function deleteAccount(deps: AdminDeps, a: Found, yes: string | true | undefined, backupTo: string | true | undefined): Promise<{ code: number; out: string }> {
  if (typeof yes !== 'string' || yes !== a.name) {
    return { code: 1, out: `Type the account's name exactly to delete it: --yes "${a.name}". Nothing was deleted.` };
  }
  if (typeof backupTo !== 'string') return { code: 1, out: 'A backup is made first: add --backup-to <folder>. Nothing was deleted.' };
  // The folder is read from where the operator typed the command.
  const outDir = typedPath(backupTo);
  const accountFiles = join(deps.config.filesDir, schemaName(a.id));
  if (outDir === accountFiles || outDir.startsWith(accountFiles + sep)) {
    return { code: 1, out: 'The backup folder is inside the account\'s own files, which are deleted with it. Choose another folder. Nothing was deleted.' };
  }
  // What the backup needs is looked for before anything is changed: a folder it can write to, and the tool that makes it.
  const untouched = `Nothing was deleted, and ${a.name} is as it was.`;
  const probe = join(outDir, `.check-${randomBytes(6).toString('hex')}`);
  try {
    await mkdir(outDir, { recursive: true });
    await writeFile(probe, 'check');
    await unlink(probe);
  } catch (err) {
    return { code: 1, out: `The backup folder cannot be written: ${reasonOf(err)}. ${untouched}` };
  }
  try {
    // The tool is there, is new enough for this database, signs in and reads the account's own tables: it writes their
    // definitions to nowhere.
    await pgTool('pg_dump', ['--schema-only', '--lock-wait-timeout=10s', `--schema=${schemaName(a.id)}`], deps.config.databaseUrl);
  } catch (err) {
    return { code: 1, out: `The backup cannot be made: ${reasonOf(err)} ${untouched}` };
  }
  // Paused first, so no request that begins from here on writes to the account, and no add already begun is counted
  // (`reserve` refuses it): the backup holds every record the drop takes. The owner is told nothing of this pause, whose
  // letter would say that nothing will be deleted. Whatever goes wrong from here on leaves the account paused, and the
  // line says how to restore it.
  await setPaused(deps.billing, a.id, true, { tell: false });
  const left = `${a.name} is left paused: restore it with "restore ${a.id}".`;
  let dir: string;
  try {
    const made = await backupAccount({ pool: deps.pool, databaseUrl: deps.config.databaseUrl, filesDir: deps.config.filesDir, accountId: a.id, outDir });
    dir = made.dir;
    if (made.manifest.missing.length > 0) {
      const n = made.manifest.missing.length;
      return { code: 1, out: `The backup is missing ${n} ${n === 1 ? 'file' : 'files'} that were not found in ${deps.config.filesDir} (is FILES_DIR the server's?). `
        + `Nothing was deleted. ${left} The backup is kept at ${dir}.` };
    }
  } catch (err) {
    return { code: 1, out: `The backup could not be made, so nothing was deleted. ${left} ${reasonOf(err)}` };
  }
  const client = await deps.pool.connect();
  let provider = NO_IDS;
  try {
    await client.query('begin');
    await client.query("set local lock_timeout = '60s'");
    await client.query(`drop schema if exists ${quoteIdent(schemaName(a.id))} cascade`);
    // What the provider knows of the account is read as it goes, after its tables (a write in hand takes the billing row
    // last, so it has finished or is behind the drop): a plan paid for during the backup is not missed.
    provider = await providerIds(client, a.id, true);
    await client.query('delete from core.accounts where id = $1', [a.id]);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    const busy = (err as { code?: unknown }).code === '55P03';
    return { code: 1, out: `${busy ? 'The account was busy and its tables could not be locked within a minute' : `The account could not be deleted and nothing was changed`}. ${reasonOf(err)}. ${left} The backup is kept at ${dir}.` };
  } finally {
    client.release();
  }
  try {
    await rm(accountFiles, { recursive: true, force: true });
  } catch (err) {
    return { code: 1, out: `${a.name} is deleted from the database and backed up to ${dir}, but its files could not be removed from ${accountFiles}: ${reasonOf(err)}. Remove that folder by hand.` };
  }
  const ids = namesOf(provider);
  const hand = ids.length > 0 ? [`Stop its plan at the payment provider: ${ids.join(', ')}.`] : [];
  // A payment page that could not be ended at the pause may still be paid, or may have been.
  if (provider.checkout_id !== null && provider.subscription_id === null) {
    const which = isClaimMark(provider.checkout_id) ? `a checkout with the reference ${a.id}` : `checkout ${plain(provider.checkout_id)}`;
    hand.push(`Payment details were being added to it: look at the payment provider for ${which}, end it if it is open and stop any plan it made.`);
  }
  if (hand.length === 0) hand.push('It had no plan at the payment provider.');
  return { code: 0, out: `${a.name} is backed up to ${dir}, and deleted: its records, its people and its files. ${hand.join(' ')}` };
}
