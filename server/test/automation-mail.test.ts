import type { AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { listRuns, runAgain } from '../src/automations/log.js';
import { Worker } from '../src/automations/worker.js';
import type { Mailer } from '../src/mail/mailer.js';
import { RecordStore } from '../src/records/store.js';
import { addField, updateField } from '../src/schema/service.js';
import { tickWindow } from '../src/automations/tick.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { NOW, buildFarm, overdue, person, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

// Every text an email is filled into, by its length: what a fill makes is counted, not how long it takes.
const filled = vi.hoisted(() => ({ lengths: [] as number[] }));
vi.mock('@shortline/shared/automations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shortline/shared/automations')>();
  return {
    ...actual,
    fillTemplate: (...args: Parameters<typeof actual.fillTemplate>) => {
      const text = actual.fillTemplate(...args);
      filled.lengths.push(text.length);
      return text;
    },
  };
});

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const FOOTER = '\n\nSent by the automation "New work order" in the Farm app.';
const LIMIT = 'This account has sent its 200 automation emails for today, so this one was not sent. More can be sent tomorrow.';
type Email = Extract<AutomationInput['actions'][number], { kind: 'email' }>;
const mail = (to: Email['to'], subject = 'Overdue: {Title}', body = 'Machine: {Machine}\nDue: {Due}'): Pick<AutomationInput, 'trigger' | 'actions'> =>
  ({ trigger: { kind: 'added' }, actions: [{ id: '', kind: 'email', to, subject, body }] });
const typed = (...addresses: string[]) => addresses.map((address) => ({ kind: 'address' as const, address }));
const order = (m: Farm, values: Record<string, unknown> = {}) =>
  m.store.create(m.ctx, m.orders, { [m.f.title]: 'Hydraulic leak', [m.f.machine]: m.r.jd.id, [m.f.due]: '2026-12-09', [m.f.status]: 'Open', [m.f.hours]: '1.50', ...values });
const last = async (m: Farm) => {
  const r = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  return [r.status, r.outcomes.map((o) => `${o.status}: ${o.text}`)];
};
const sentToday = async (m: Farm) => (await m.h.pool.query(`select day::text as day, sent from core.automation_mail order by day`)).rows;

test('an email is sent as plain text from the account, its placeholders filled with the record\'s values as they are shown, with a line saying what sent it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), 'Overdue: {Title}',
    'Machine: {Machine}\nDue: {Due}\nHours: {Hours}\nTotal: {Total}\nStatus: {Status}\nClosed: {Closed on}'));
  await order(m);
  const before = m.h.mailer.sent.length;                                              // the sign-up's own mail
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before)).toEqual([{ to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Hydraulic leak',
    text: `Machine: JD 8245R\nDue: 2026-12-09\nHours: 1.5\nTotal: 142.5\nStatus: Open\nClosed: ${FOOTER}` }]);
  expect(await last(m)).toEqual(['done', ['done: Sent to foreman@example.com.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 1 }]);
});

test('a template is filled once: what a record holds is text, never a placeholder, and a subject is one line', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), '{Title}', 'About {Title}.'));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.title]: 'Leak\r\n{Due} {Title}  again' });
  await order(m, { [m.f.title]: '   ' });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => [s.subject, s.text])).toEqual([
    ['Leak {Due} {Title} again', `About Leak\r\n{Due} {Title}  again.${FOOTER}`],
    ['New work order', `About    .${FOOTER}`]]);                                       // a subject left with nothing is the automation's name
});

test('an address held in a field is used as it is written there; one that is empty, or not an address, fails the action before anything is sent', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail([...typed('office@example.com'), { kind: 'field', fieldId: m.f.foreman }, ...typed('OFFICE@example.com')]));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.foreman]: '  boss@example.com ' });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['office@example.com', 'boss@example.com']);   // the same address twice is sent to once
  expect(await last(m)).toEqual(['done', ['done: Sent to office@example.com, boss@example.com.']]);
  await order(m);
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email is empty on this record, so there was no address to send to.']]);
  await order(m, { [m.f.foreman]: 'ask Dave' });
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email holds "ask Dave", which is not an email address.']]);
  expect(m.h.mailer.sent.length).toBe(before + 2);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 2 }]);
});

test('an email refused for one of three addresses fails the run and is counted for none it did not reach; Run again sends only to those not yet sent to', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com', 'b@example.com', 'c@example.com')));
  const warned: unknown[][] = [];
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  const worker = new Worker({ pool: m.h.pool, mailer: m.h.mailer, store, now: () => NOW, log: { warn: (...args) => { warned.push(args); }, error: () => undefined } });
  const before = m.h.mailer.sent.length;
  m.h.mailer.refusing.add('b@example.com');
  await order(m);
  await worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['a@example.com']);
  expect(await last(m)).toEqual(['failed', ['failed: The email to b@example.com could not be sent.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 1 }]);
  // The refusal is in the server's log by its run, with no address and nothing of the mail.
  expect(JSON.stringify(warned)).not.toMatch(/example\.com|Hydraulic/);
  expect(warned).toHaveLength(1);
  m.h.mailer.refusing.clear();
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  await runAgain(m.h.pool, m.store, m.ctx, failed.id, m.h.outbox);
  await worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
  expect(await last(m)).toEqual(['done', ['done: Sent to a@example.com, b@example.com, c@example.com.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 3 }]);
});

test('the 201st email of a day is not sent, and says so; the count is the account\'s own, by its own day', async () => {
  let clock = NOW;
  const m = await buildFarm(makeHarness, { now: () => clock });
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com', 'b@example.com')));
  await m.h.pool.query(`insert into core.automation_mail (account_id, day, sent) values ($1, '2026-12-10', 199)`, [m.ctx.accountId]);
  const before = m.h.mailer.sent.length;
  await order(m);
  await m.h.worker.drain();
  expect([await last(m), m.h.mailer.sent.length - before]).toEqual([['failed', [`failed: ${LIMIT}`]], 0]);   // two would make 201: neither is sent
  await m.h.pool.query(`update core.automation_mail set sent = 198`);
  await order(m);
  await m.h.worker.drain();
  expect([(await last(m))[0], m.h.mailer.sent.length - before]).toEqual(['done', 2]);
  await order(m);
  await m.h.worker.drain();
  expect((await last(m))[0]).toBe('failed');
  // 07:30 UTC on the 11th is still the 10th in Los Angeles; at 09:00 it is the 11th there, and a new count.
  clock = new Date('2026-12-11T07:30:00Z');
  await order(m);
  await m.h.worker.drain();
  expect((await last(m))[0]).toBe('failed');
  clock = new Date('2026-12-11T09:00:00Z');
  await order(m);
  await m.h.worker.drain();
  expect([(await last(m))[0], await sentToday(m)]).toEqual(['done', [{ day: '2026-12-10', sent: 200 }, { day: '2026-12-11', sent: 2 }]]);
});

test('a morning of 220 overdue work orders over a limit of 200: 200 are sent, 20 fail saying more can be sent tomorrow, and the automation stays on', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue work orders', overdue(m));
  await m.h.pool.query(
    `insert into ${qualified(m.ctx.accountId, m.orders.id)} (created_by, updated_by, ${[m.f.title, m.f.status, m.f.due].map((id) => quoteIdent(columnName(id))).join(', ')})
     select $1, $1, 'Order ' || n, 'Open', '2026-12-01' from generate_series(1, 220) n`, [m.ctx.userId]);
  const before = m.h.mailer.sent.length;
  await tickWindow(m.h.pool, quiet, new Date('2026-12-10T13:59:00Z'), NOW);
  expect(await m.h.worker.drain()).toBe(221);
  const runs = (await m.h.pool.query<{ status: string; text: string }>(
    `select status, outcomes->0->>'text' as text from core.automation_runs where record_id is not null order by id`)).rows;
  expect([runs.filter((r) => r.status === 'done').length, runs.filter((r) => r.status === 'failed' && r.text === LIMIT).length]).toEqual([200, 20]);
  expect([m.h.mailer.sent.length - before, await sentToday(m)]).toEqual([200, [{ day: '2026-12-10', sent: 200 }]]);
  expect((await m.h.pool.query('select enabled, off_reason, failed_in_a_row from core.automations where id = $1', [a.id])).rows[0])
    .toEqual({ enabled: true, off_reason: null, failed_in_a_row: 0 });
}, 180_000);

test('a mail provider that refuses twenty times in a row does not turn the automation off', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'New work order', mail(typed('a@example.com')));
  m.h.mailer.refusing.add('a@example.com');
  for (let n = 0; n < 20; n++) await order(m);
  await m.h.worker.drain();
  expect((await m.h.pool.query(`select count(*)::int as n from core.automation_runs where status = 'failed'`)).rows[0].n).toBe(20);
  expect((await m.h.pool.query('select enabled, off_reason, failed_in_a_row from core.automations where id = $1', [a.id])).rows[0])
    .toEqual({ enabled: true, off_reason: null, failed_in_a_row: 0 });
});

test('an action sees what the action before it changed on the run\'s record: a first delivery and a Run again send the same words', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', { trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Done' }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.closedOn, source: { from: 'today' } }] },
      { id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'field', fieldId: m.f.machine } }, { fieldId: m.f.hDay, source: { from: 'field', fieldId: m.f.closedOn } }] },
      { id: '', kind: 'email', to: typed('office@example.com'), subject: '{Title} closed on {Closed on}', body: 'Closed on {Closed on}' }] });
  await order(m, { [m.f.status]: 'Done' });
  // The first delivery's provider refuses the mail, and keeps what it was given.
  const given: string[] = [];
  const refusing: Mailer = { send: async (msg) => { given.push(`${msg.subject} | ${msg.text}`); throw new Error('refused'); } };
  const first = new Worker({ pool: m.h.pool, mailer: refusing, now: () => NOW, log: quiet, store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  await first.drain();
  expect((await last(m))[0]).toBe('failed');
  // The copy made by the second action holds the day the first one set.
  expect((await m.store.list(m.ctx, m.history, {})).items.map((r) => r.values[m.f.hDay])).toEqual(['2026-12-10']);
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  await runAgain(m.h.pool, m.store, m.ctx, failed.id, m.h.outbox);
  const before = m.h.mailer.sent.length;
  await m.h.worker.drain();
  const again = m.h.mailer.sent.slice(before).map((msg) => `${msg.subject} | ${msg.text}`);
  expect(given).toEqual([`Hydraulic leak closed on 2026-12-10 | Closed on 2026-12-10\n\nSent by the automation "Close finished" in the Farm app.`]);
  expect(again).toEqual(given);
});

test('an action sees a record an action before it added: an email of a rollup that counts it sends the same words first and on Run again', async () => {
  const m = await buildFarm(makeHarness);
  await addField(m.h.pool, m.ctx, m.equipment.id, { name: 'Services', type: 'rollup',
    config: { childTableId: m.history.id, linkFieldId: m.f.hMachine, fn: 'count', targetFieldId: null } });
  await m.reload();
  await m.automate(m.equipment, 'Log a service', { trigger: { kind: 'changed', fieldIds: [m.f.machineName] },
    actions: [{ id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: 'JD 8245R' } } }] },
      { id: '', kind: 'email', to: typed('office@example.com'), subject: '{Name}: {Services} services', body: 'Services so far: {Services}' }] });
  await m.store.update(m.ctx, m.equipment, m.r.jd.id, m.r.jd.version, { [m.f.machineName]: 'JD 8245R tractor' });
  const given: string[] = [];
  const refusing: Mailer = { send: async (msg) => { given.push(`${msg.subject} | ${msg.text}`); throw new Error('refused'); } };
  const first = new Worker({ pool: m.h.pool, mailer: refusing, now: () => NOW, log: quiet, store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  await first.drain();
  expect((await last(m))[0]).toBe('failed');
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  await runAgain(m.h.pool, m.store, m.ctx, failed.id, m.h.outbox);
  const before = m.h.mailer.sent.length;
  await m.h.worker.drain();
  const again = m.h.mailer.sent.slice(before).map((msg) => `${msg.subject} | ${msg.text}`);
  expect(given).toEqual([`JD 8245R tractor: 1 services | Services so far: 1\n\nSent by the automation "Log a service" in the Farm app.`]);
  expect(again).toEqual(given);
});

test('a record deleted between two actions stops the run in words true of the actions already done', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', { trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Done' }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.closedOn, source: { from: 'today' } }] },
      { id: '', kind: 'email', to: typed('office@example.com'), subject: '{Title} closed', body: 'Closed on {Closed on}' }] });
  const made = await order(m, { [m.f.status]: 'Done' });
  // The record is deleted the moment the first action's change is made, before the second action reads it.
  class Deleting extends RecordStore {
    override async changeFor(...args: Parameters<RecordStore['changeFor']>) {
      const done = await super.changeFor(...args);
      await m.store.delete(m.ctx, m.orders, made.id);
      return done;
    }
  }
  const worker = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: quiet, store: new Deleting(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  const before = m.h.mailer.sent.length;
  await worker.drain();
  const run = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([run.status, run.note, run.outcomes.map((o) => `${o.status}: ${o.text}`)]).toEqual(['stopped',
    'Stopped: the record this run was for no longer exists. The actions before this one were done.',
    ['done: Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.']]);
  expect(m.h.mailer.sent.length).toBe(before);
});

test('a mail provider that never answers is given up on, and the run fails as for a refusal', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com')));
  const silent: Mailer = { send: () => new Promise<void>(() => undefined) };
  const worker = new Worker({ pool: m.h.pool, mailer: silent, mailTimeoutMs: 20, now: () => NOW, log: { warn: () => undefined, error: () => undefined },
    store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  await order(m);
  await worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: The email to a@example.com could not be sent.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 0 }]);
});

test('an address held in a field never carries a line break into a header: a value with CR and LF in it is not an address, and is not sent to', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail([{ kind: 'field', fieldId: m.f.foreman }]));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.foreman]: 'boss@example.com\r\nBcc: spy@example.com' });
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email holds "boss@example.com\r\nBcc: spy@example.com", which is not an email address.']]);
  expect(m.h.mailer.sent.length).toBe(before);
  expect(await sentToday(m)).toEqual([]);
});

test('a message is cut at 100,000 characters before the line saying what sent it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), 'Long', '{Title}'.repeat(11)));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.title]: 'x'.repeat(10_000) });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.text)).toEqual([`${'x'.repeat(100_000)}${FOOTER}`]);
});

test('a message of thousands of placeholders over a long value is filled only to its limit: the body to 100,000 characters, the subject to one line of 200', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), '{Title}'.repeat(28), `a${'{Title}'.repeat(1428)}`));
  const before = m.h.mailer.sent.length;
  const tractor = '\u{1F69C}';
  await order(m, { [m.f.title]: tractor.repeat(5_000) });                             // 10,000 units of text, 5,000 characters
  filled.lengths = [];
  await m.h.worker.drain();
  // Filled whole, the body alone would be 14 million units of text; neither fill made more than the limit.
  expect(filled.lengths).toEqual([200_000, 199_999]);
  const [sent] = m.h.mailer.sent.slice(before);
  // 'a' and 99,999 tractors: the last one whole.
  expect([sent!.subject, sent!.text]).toEqual([tractor.repeat(200), `a${tractor.repeat(99_999)}${FOOTER}`]);
});

test('a text in an address field that is not an address is repeated in the run\'s words only to its first 40 characters', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail([{ kind: 'field', fieldId: m.f.foreman }]));
  await order(m, { [m.f.foreman]: `Ask Dave in the shop about it, he knows ${'who to send it to '.repeat(5)}` });
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email holds "Ask Dave in the shop about it, he knows …", which is not an email address.']]);
});

test('a field renamed so that it can no longer be named in braces fails the run as needing changes, and nothing is sent', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), 'Overdue: {Title}', 'About it.'));
  await updateField(m.h.pool, m.ctx, m.f.title, { name: 'Title {old}' });
  const before = m.h.mailer.sent.length;
  await order(m);
  await m.h.worker.drain();
  const run = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([run.status, run.note, run.outcomes]).toEqual(['failed',
    'This automation needs changing before it can run. Action 1, Subject: There is no field named "A field no longer in this table" in this table.', []]);
  expect(m.h.mailer.sent.length).toBe(before);
});

test('a mail is noted as sent only once it is sent: a worker stopped between the two leaves the run to be taken again, and that one mail is sent again, never lost', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com', 'b@example.com')));
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  // The first worker's provider takes the mail to a@ and then does not answer until the test lets it.
  const stalled: string[] = [];
  let reached!: () => void;
  let answer!: () => void;
  const atSend = new Promise<void>((resolve) => { reached = resolve; });
  const held = new Promise<void>((resolve) => { answer = resolve; });
  const stalling: Mailer = { send: async (msg) => { stalled.push(msg.to); reached(); await held; } };
  const first = new Worker({ pool: m.h.pool, mailer: stalling, mailTimeoutMs: 600_000, now: () => NOW, log: quiet, store });
  const before = m.h.mailer.sent.length;
  await order(m);
  const firstPass = first.drain();
  await atSend;
  // Nothing is noted yet for the mail in hand: a server stopped now has sent it and not said so.
  expect((await m.h.pool.query(`select part from core.automation_effects`)).rows).toEqual([]);
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '11 minutes'`);
  const second = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: quiet, store });
  expect(await second.drain()).toBe(1);
  expect(await last(m)).toEqual(['done', ['done: Sent to a@example.com, b@example.com.']]);
  answer();
  await firstPass;
  // a@ was sent twice, once by each worker; each address is noted once, and the run's result is the second worker's.
  expect([stalled, m.h.mailer.sent.slice(before).map((s) => s.to)]).toEqual([['a@example.com'], ['a@example.com', 'b@example.com']]);
  expect((await m.h.pool.query(`select part from core.automation_effects order by part`)).rows).toEqual([{ part: 1 }, { part: 2 }]);
  expect(await last(m)).toEqual(['done', ['done: Sent to a@example.com, b@example.com.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 3 }]);
});

test('an email goes to the person a field holds; an empty field, and a person no longer in the app, fail the action in plain words', async () => {
  const m = await buildFarm(makeHarness);
  const who = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Assigned to', type: 'user' })).id;
  await m.reload();
  const dana = await person(m, 'dana@example.com', { name: 'Crew', tables: {} });
  const sam = await person(m, 'sam@example.com');
  await m.automate(m.orders, 'New work order', mail([{ kind: 'person', fieldId: who }, ...typed('Dana@Example.com')], 'For {Assigned to}: {Title}', 'Hello {Assigned to}'));
  const before = m.h.mailer.sent.length;
  await order(m, { [who]: dana.userId });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => [s.to, s.subject])).toEqual([['dana@example.com', 'For dana@example.com: Hydraulic leak']]);   // the same address typed too is one recipient
  expect(await last(m)).toEqual(['done', ['done: Sent to dana@example.com.']]);

  await order(m);
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Assigned to is empty on this record, so there was no one to send to.']]);

  await m.h.pool.query('insert into core.app_members (app_id, user_id, role_id) select $1, $2, role_id from core.app_members where user_id = $3', [m.appId, sam.userId, dana.userId]);
  await order(m, { [who]: sam.userId });
  await m.h.pool.query('delete from core.app_members where app_id = $1 and user_id = $2', [m.appId, sam.userId]);
  const sent = m.h.mailer.sent.length;
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Assigned to names someone who is no longer in this app.']]);
  expect(m.h.mailer.sent.length).toBe(sent);

  // A stored address the rule refuses is refused, as a typed one is; a person whose account is gone reads as empty.
  await m.h.pool.query(`update core.users set email = 'a,b@c.com' where id = $1`, [dana.userId]);
  await order(m, { [who]: dana.userId });
  const refused = m.h.mailer.sent.length;
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Assigned to holds "a,b@c.com", which is not an email address.']]);
  expect(m.h.mailer.sent.length).toBe(refused);
  await order(m, { [who]: dana.userId });
  await m.h.pool.query('delete from core.users where id = $1', [dana.userId]);
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Assigned to is empty on this record, so there was no one to send to.']]);
});
