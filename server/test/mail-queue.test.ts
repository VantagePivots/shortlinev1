import { MAIL_WAITS, MailWorker, queueMail } from '../src/mail/queue.js';
import { SmtpRefused, type Mailer } from '../src/mail/mailer.js';
import { withTransaction } from '../src/db.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const rows = async (h: Harness) => (await h.pool.query<{ kind: string; status: string; attempts: number; body: string; last_error: string | null }>(
  'select kind, status, attempts, body, last_error from core.mail order by id')).rows;
const signup = (h: Harness, email: string) => h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password: 'correct horse 1', accountName: 'Calaway Farms' } });
const letter = { kind: 'notice' as const, accountId: null, to: 'dana@example.com', subject: 'Hello', text: 'A line.' };

test('mail is written with its cause and sent only by the worker; a cause that is undone leaves no mail', async () => {
  const h = await makeHarness();
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(201);
  expect(h.mailer.sent).toEqual([]);
  expect(await rows(h)).toMatchObject([{ kind: 'verify', status: 'queued', attempts: 0 }]);
  // The same address again is refused, and its transaction's mail goes with it.
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(409);
  await expect(withTransaction(h.pool, async (c) => { await queueMail(c, letter); throw new Error('undone'); })).rejects.toThrow('undone');
  expect(await rows(h)).toHaveLength(1);
  expect(await h.mail.drain()).toBe(1);
  expect(h.mailer.sent).toMatchObject([{ to: 'ben@example.com', subject: 'Verify your email address' }]);
  expect(h.mailer.sent[0]!.text).toMatch(/^Welcome to Shortline\. Verify your email address to finish setting up Calaway Farms:\n\nhttp:\/\/localhost:5173\/verify\?token=\S+\n\nThis link works for 24 hours\.\n\n--\nShortline \(http:\/\/localhost:5173\) sent this to ben@example\.com because this address was used to sign up for Shortline\.$/);
  // Sent, the row keeps no link.
  expect(await rows(h)).toMatchObject([{ status: 'sent', attempts: 1, body: '' }]);
  expect(await h.mail.drain()).toBe(0);
});

test('a refused mail waits and is tried again after 1, 5 and 30 minutes, 2 and 6 hours, then is given up where the operator can see it', async () => {
  let now = new Date('2026-12-07T12:00:00Z');
  const h = await makeHarness();
  const worker = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  h.mailer.refusing.add('dana@example.com');
  await queueMail(h.pool, letter, now);
  const due = async () => (await h.pool.query<{ at: Date }>('select send_after as at from core.mail')).rows[0]!.at.getTime();
  for (const [i, wait] of MAIL_WAITS.entries()) {
    expect(await worker.drain()).toBe(0);
    expect(await rows(h)).toMatchObject([{ status: 'queued', attempts: i + 1 }]);
    expect(await due() - now.getTime()).toBe(wait * 1000);
    // A pass before it is due takes nothing.
    now = new Date(now.getTime() + wait * 1000 - 1);
    expect(await worker.drain()).toBe(0);
    expect((await rows(h))[0]!.attempts).toBe(i + 1);
    now = new Date(now.getTime() + 1);
  }
  expect(MAIL_WAITS).toEqual([60, 300, 1800, 7200, 21600]);
  expect(await worker.drain()).toBe(0);
  expect(await rows(h)).toMatchObject([{ status: 'failed', attempts: 6, body: '' }]);
  expect((await rows(h))[0]!.last_error).toEqual(expect.any(String));
  // Given up, it is not sent when the provider is back.
  h.mailer.refusing.clear();
  now = new Date(now.getTime() + 86_400_000);
  expect(await worker.drain()).toBe(0);
  expect(h.mailer.sent).toEqual([]);
});

test('an address the provider refuses for good is given up at once', async () => {
  const h = await makeHarness();
  const gone: Mailer = { send: async () => { throw new SmtpRefused('550 5.1.1 no such user', true); } };
  const worker = new MailWorker({ pool: h.pool, mailer: gone, log: quiet });
  await queueMail(h.pool, letter);
  expect(await worker.drain()).toBe(0);
  expect(await rows(h)).toMatchObject([{ status: 'failed', attempts: 1, last_error: '550 5.1.1 no such user' }]);
});

test('a mail left half sent by a server that stopped is sent again ten minutes later, once; two workers never send one mail', async () => {
  let now = new Date('2026-12-07T12:00:00Z');
  const h = await makeHarness();
  await queueMail(h.pool, letter, now);
  await h.pool.query("update core.mail set status = 'sending', claimed_at = $1, attempts = 1", [now]);
  const worker = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  now = new Date(now.getTime() + 599_000);
  expect(await worker.drain()).toBe(0);
  now = new Date(now.getTime() + 2_000);
  expect(await worker.drain()).toBe(1);
  for (let i = 0; i < 20; i += 1) await queueMail(h.pool, { ...letter, subject: `Mail ${i}` }, now);
  const other = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  expect((await Promise.all([worker.drain(), other.drain()])).reduce((a, b) => a + b)).toBe(20);
  expect(h.mailer.sent.map((m) => m.subject).sort()).toEqual(['Hello', ...Array.from({ length: 20 }, (_, i) => `Mail ${i}`)].sort());
});

test('a line break in an address or a name is never queued; a subject is one line', async () => {
  const h = await makeHarness();
  await expect(queueMail(h.pool, { ...letter, to: 'dana@example.com\r\nBcc: x@example.com' })).rejects.toThrow('line break');
  await expect(queueMail(h.pool, { ...letter, fromName: 'Farm\nBcc: x@example.com' })).rejects.toThrow('line break');
  await queueMail(h.pool, { ...letter, subject: '  Overdue:\r\n leak  ' });
  expect((await h.pool.query('select subject from core.mail')).rows).toEqual([{ subject: 'Overdue: leak' }]);
});

test('an address no mail can be sent to is refused at sign-up and at invitation, by the mailer\'s own rule', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  for (const email of ['dana@example.com.', 'dana@sub_dom.com', 'josé@example.com', 'dana..x@example.com', `${'a'.repeat(65)}@example.com`]) {
    const res = await signup(h, email);
    expect([res.statusCode, res.json().error.fields], email).toEqual([422, { email: 'Enter a valid email address' }]);
    const invited = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email } });
    expect([invited.statusCode, invited.json().error.fields], email).toEqual([422, { email: 'Enter a valid email address' }]);
  }
  expect((await h.pool.query('select count(*)::int as n from core.users')).rows[0].n).toBe(1);
  expect(await rows(h)).toMatchObject([{ kind: 'verify', status: 'sent' }]);
});
