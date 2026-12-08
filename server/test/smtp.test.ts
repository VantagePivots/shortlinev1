import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { SmtpRefused } from '../src/mail/mailer.js';
import { SMTP_TIMEOUT_MS, SmtpMailer, mimeMessage, smtpOptions, type SmtpOptions } from '../src/mail/smtp.js';
import { fakeSmtp } from './fakeSmtp.js';

const ca = readFileSync(new URL('./fixtures/smtp/localhost.crt', import.meta.url));
const mail = { to: 'dana@example.com', subject: 'Calaway Farms is paused', text: 'First line.\n.\nA line after a dot.\n' };
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });
const server = async (opts: Parameters<typeof fakeSmtp>[0] = {}) => { const s = await fakeSmtp(opts); open.push(s); return s; };
const mailer = (port: number, over: Partial<SmtpOptions> = {}) =>
  new SmtpMailer({ ...smtpOptions(`smtp://shortline:s3cret@localhost:${port}`, 'hello@shortline.test', 'https://app.shortline.test'), ca, ...over });
const bodyOf = (data: string) => Buffer.from(data.split('\r\n\r\n')[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8');
/** A text as a mail carries it: every line ending CRLF. */
const canonical = (text: string) => text.replace(/\r\n|\r|\n/g, '\r\n');

test('the URL says where and how; one that cannot be read says so without repeating itself', () => {
  expect(smtpOptions('smtp://u%40x:p%3Aw@mail.example.com', 'hello@example.com', 'https://app.example.com/'))
    .toMatchObject({ host: 'mail.example.com', port: 587, secure: false, user: 'u@x', password: 'p:w', from: 'hello@example.com', helo: 'app.example.com' });
  expect(smtpOptions('smtps://mail.example.com', 'hello@example.com', 'https://app.example.com')).toMatchObject({ port: 465, secure: true, user: null, password: null });
  for (const bad of ['http://mail.example.com', 'smtp://', 'smtp://user@mail.example.com', 'not a url']) {
    expect(() => smtpOptions(bad, 'hello@example.com', 'https://app.example.com')).toThrow(/^SMTP_URL /);
  }
  expect(() => smtpOptions('smtp://user:hunter2@', 'hello@example.com', 'https://app.example.com')).not.toThrow(/hunter2/);
});

test('a mail is handed over under STARTTLS after signing in: what the server was told, line by line', async () => {
  const s = await server();
  await mailer(s.port).send(mail);
  expect(s.said).toEqual(['EHLO app.shortline.test', 'STARTTLS', 'EHLO app.shortline.test', `AUTH PLAIN ${Buffer.from('\0shortline\0s3cret').toString('base64')}`,
    'MAIL FROM:<hello@shortline.test>', 'RCPT TO:<dana@example.com>', 'DATA', 'QUIT']);
  expect(s.data).toMatch(/^From: Shortline <hello@shortline\.test>\r\nTo: dana@example\.com\r\nSubject: Calaway Farms is paused\r\nDate: .+ \+0000\r\nMessage-ID: <[0-9a-f-]{36}@shortline\.test>\r\n/);
  expect(s.data).toContain('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\nAuto-Submitted: auto-generated\r\n\r\n');
  // The text arrives whole, a line that is only a dot included.
  expect(bodyOf(s.data!)).toBe(canonical(mail.text));
});

test('smtps is TLS from the first byte, and LOGIN is used where PLAIN is not offered', async () => {
  const s = await server({ secure: true, offers: ['AUTH LOGIN'] });
  await new SmtpMailer({ ...smtpOptions(`smtps://shortline:s3cret@localhost:${s.port}`, 'hello@shortline.test', 'https://app.shortline.test'), ca }).send(mail);
  expect(s.said.slice(0, 4)).toEqual(['EHLO app.shortline.test', 'AUTH LOGIN', Buffer.from('shortline').toString('base64'), Buffer.from('s3cret').toString('base64')]);
  expect(s.said).not.toContain('STARTTLS');
});

test('a server that offers no STARTTLS is told neither the password nor the mail', async () => {
  const s = await server({ offers: ['AUTH PLAIN'] });
  await expect(mailer(s.port).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false, reply: 'The mail server offers no STARTTLS, so nothing was sent in the clear' });
  expect(s.said).toEqual(['EHLO app.shortline.test']);
});

test('a refusal for now can be tried again; an address refused for good cannot; no error holds the password', async () => {
  const busy = await server({ replies: { MAIL: '451 4.3.2 try again later' } });
  const err = await mailer(busy.port).send(mail).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SmtpRefused);
  expect(err).toMatchObject({ permanent: false, reply: '451 4.3.2 try again later' });
  const gone = await server({ replies: { RCPT: '550 5.1.1 no such user' } });
  await expect(mailer(gone.port).send(mail)).rejects.toMatchObject({ permanent: true, reply: '550 5.1.1 no such user' });
  const locked = await server({ replies: { AUTH: '535 5.7.8 bad credentials' } });
  const refused = (await mailer(locked.port).send(mail).catch((e: unknown) => e)) as SmtpRefused;
  expect([refused.permanent, refused.message.includes('s3cret'), String(refused.stack).includes('s3cret')]).toEqual([false, false, false]);
  // A certificate nobody vouches for is not talked to.
  const s = await server();
  await expect(new SmtpMailer(smtpOptions(`smtp://shortline:s3cret@localhost:${s.port}`, 'hello@shortline.test', 'https://app.shortline.test')).send(mail)).rejects.toBeInstanceOf(SmtpRefused);
  expect(s.said).not.toContain('MAIL FROM:<hello@shortline.test>');
});

test('an address or a subject with a line break is never sent, and no connection is made for it', async () => {
  const s = await server();
  for (const bad of [{ ...mail, to: 'dana@example.com\r\nRCPT TO:<x@example.com>' }, { ...mail, subject: 'Hi\r\nBcc: x@example.com' }, { ...mail, fromName: 'Farm\nX: 1' }, { ...mail, to: 'no address' },
    { ...mail, to: 'a@b.com> <x@y.com' }, { ...mail, to: 'josé@example.com' }]) {
    await expect(mailer(s.port).send(bad)).rejects.toThrow();
  }
  expect(s.said).toEqual([]);
  // An address beyond ASCII can never be handed over by this mailer, so it is refused for good, in words.
  await expect(mailer(s.port).send({ ...mail, to: 'josé@example.com' }))
    .rejects.toMatchObject({ name: 'SmtpRefused', permanent: true, reply: 'That address has characters this mail server cannot send to' });
  expect(s.connections).toBe(0);
});

test('a name and a subject beyond ASCII are written as encoded words; the message is one the mail standards read', () => {
  const at = new Date('2026-12-07T15:04:05Z');
  const m = mimeMessage({ to: 'dana@example.com', subject: `Überfällig: ${'é'.repeat(80)}`, text: 'ä', fromName: 'Calaway Farms "North" Ünit' }, 'hello@shortline.test', at, 'id-1');
  const head = m.split('\r\n\r\n')[0]!;
  expect(head.split('\r\n').every((line) => line.length <= 78 && /^[\x20-\x7e]*$/.test(line))).toBe(true);
  const unfolded = head.replace(/\r\n /g, ' ');
  const decoded = (name: string) => [...unfolded.split('\r\n').find((l) => l.startsWith(`${name}: `))!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((w) => Buffer.from(w[1]!, 'base64').toString('utf8')).join('');
  expect(decoded('Subject')).toBe(`Überfällig: ${'é'.repeat(80)}`);
  expect(decoded('From')).toBe('Calaway Farms "North" Ünit');
  expect(head).toContain('Date: Mon, 07 Dec 2026 15:04:05 +0000');
  expect(head).toContain('Message-ID: <id-1@shortline.test>');
  expect(m.endsWith('\r\n')).toBe(true);
  expect(mimeMessage({ to: 'dana@example.com', subject: 'Plain', text: 'x'.repeat(200) }, 'hello@shortline.test', at, 'id-2').split('\r\n\r\n')[1]!.split('\r\n').every((l) => l.length <= 76)).toBe(true);
});

// One of the few tests that waits on a clock: the mailer's own time limit, set to a tenth of a second.
test('a server that stops answering is given up on, and the wait is the time limit', async () => {
  const s = await server({ silentAt: 'DATA' });
  const started = Date.now();
  await expect(mailer(s.port, { timeoutMs: 100 }).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false });
  expect(Date.now() - started).toBeLessThan(5_000);
  // The limit is for the whole conversation, the greeting included.
  const mute = await server({ silentAt: 'CONNECT' });
  await expect(mailer(mute.port, { timeoutMs: 100 }).send(mail)).rejects.toMatchObject({ permanent: false, reply: 'The mail server did not answer in time' });
  await vi.waitFor(async () => { expect(await s.open()).toBe(0); expect(await mute.open()).toBe(0); });
});

test('check signs in and sends nothing', async () => {
  const s = await server();
  await mailer(s.port).check();
  expect(s.said.at(-1)).toBe('QUIT');
  expect(s.said.some((l) => l.startsWith('MAIL FROM'))).toBe(false);
});

test('the time limit is 25 seconds for the whole conversation unless given', () => {
  expect(smtpOptions('smtp://mail.example.com', 'hello@example.com', 'https://app.example.com').timeoutMs).toBeUndefined();
  expect(SMTP_TIMEOUT_MS).toBe(25_000);
});

test('replies over several lines and in pieces are read whole, and the connection is closed afterwards', async () => {
  const s = await server({ trickle: true, replies: { MAIL: '250-first\r\n250-second\r\n250 third', RCPT: '251 2.1.5 forwarded' } });
  await mailer(s.port).send(mail);
  expect(s.said).toContain('DATA');
  expect(bodyOf(s.data!)).toBe(canonical(mail.text));
  await vi.waitFor(async () => expect(await s.open()).toBe(0));
});

test('a refusal of the message itself is for good; one for now is not; either way the socket is closed', async () => {
  const spam = await server({ replies: { '.': '554 5.7.1 looks like spam' } });
  await expect(mailer(spam.port).send(mail)).rejects.toMatchObject({ permanent: true, reply: '554 5.7.1 looks like spam' });
  const full = await server({ replies: { '.': '452 4.3.1 out of space' } });
  await expect(mailer(full.port).send(mail)).rejects.toMatchObject({ permanent: false, reply: '452 4.3.1 out of space' });
  const sender = await server({ replies: { MAIL: '550 5.7.1 sender not allowed' } });
  await expect(mailer(sender.port).send(mail)).rejects.toMatchObject({ permanent: false, reply: '550 5.7.1 sender not allowed' });
  const noData = await server({ replies: { DATA: '503 5.5.1 no' } });
  await expect(mailer(noData.port).send(mail)).rejects.toMatchObject({ permanent: false, reply: '503 5.5.1 no' });
  expect(noData.data).toBeNull();
  const rude = await server({ replies: { CONNECT: '554 5.3.2 not now' } });
  await expect(mailer(rude.port).send(mail)).rejects.toMatchObject({ permanent: false, reply: '554 5.3.2 not now' });
  expect(rude.said).toEqual([]);
  await vi.waitFor(async () => {
    for (const s of [spam, full, sender, noData, rude]) expect(await s.open()).toBe(0);
  });
});

test('a server that closes mid-conversation, or cannot be reached, is a refusal for now', async () => {
  const s = await server({ closeAt: 'RCPT' });
  await expect(mailer(s.port).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false });
  expect(s.data).toBeNull();
  const gone = await server();
  const port = gone.port;
  await gone.close();
  await expect(mailer(port).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false });
});

test('an answer slipped in before the switch to TLS is not believed', async () => {
  const s = await server({ replies: { STARTTLS: '220 2.0.0 go ahead\r\n250 injected in the clear' } });
  await expect(mailer(s.port).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false });
  expect(s.said).toEqual(['EHLO app.shortline.test', 'STARTTLS']);
});

test('signing in needs a way Shortline has; without a user nothing is signed in', async () => {
  const s = await server({ offers: ['STARTTLS', 'AUTH CRAM-MD5'] });
  await expect(mailer(s.port).send(mail)).rejects.toMatchObject({ permanent: false, reply: 'The mail server offers no way to sign in that Shortline has' });
  expect(s.said.some((l) => l.startsWith('AUTH') || l.startsWith('MAIL'))).toBe(false);
  const anon = await server();
  await new SmtpMailer({ ...smtpOptions(`smtp://localhost:${anon.port}`, 'hello@shortline.test', 'https://app.shortline.test'), ca }).send(mail);
  expect(anon.said.some((l) => l.startsWith('AUTH'))).toBe(false);
  expect(anon.said).toContain('RCPT TO:<dana@example.com>');
});

test('a password the server repeats back is not repeated in the error', async () => {
  const s = await server({ replies: { AUTH: `535 5.7.8 ${Buffer.from('\0shortline\0s3cret').toString('base64')} and s3cret are wrong` } });
  const refused = (await mailer(s.port).send(mail).catch((e: unknown) => e)) as SmtpRefused;
  expect(refused).toBeInstanceOf(SmtpRefused);
  expect(refused.reply).not.toContain('s3cret');
  expect(refused.reply).not.toContain(Buffer.from('\0shortline\0s3cret').toString('base64'));
});

test('a body with bare line feeds and carriage returns, and a header beyond ASCII, travel as lines that end CRLF', async () => {
  const s = await server();
  const text = 'one\ntwo\rthree\r\n.\n..\nfour';
  await mailer(s.port).send({ ...mail, subject: 'Café\tdues', fromName: 'Ünit "7"', text });
  // Every line the server was sent ends CRLF: nothing in the mail can end it early or be read as a command.
  expect(s.raw.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  expect(bodyOf(s.data!)).toBe(canonical(text));
  const head = s.data!.split('\r\n\r\n')[0]!;
  expect(head.split('\r\n').every((line) => /^[\x20-\x7e]*$/.test(line))).toBe(true);
  expect(s.said.filter((l) => !/^(EHLO|STARTTLS|AUTH|MAIL|RCPT|DATA|QUIT)/.test(l))).toEqual([]);
});

test('a plain name that needs quoting is quoted, and a long plain subject is folded, not cut', () => {
  const at = new Date('2026-12-07T15:04:05Z');
  const subject = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
  const m = mimeMessage({ to: 'dana@example.com', subject, text: '', fromName: 'Calaway Farms, "North" \\ Unit' }, 'hello@shortline.test', at, 'id-3');
  const head = m.split('\r\n\r\n')[0]!;
  expect(head).toContain('From: "Calaway Farms, \\"North\\" \\\\ Unit" <hello@shortline.test>');
  expect(head.split('\r\n').every((line) => line.length <= 78)).toBe(true);
  expect(head.replace(/\r\n /g, ' ')).toContain(`Subject: ${subject}\r\n`);
  for (const bad of [{ to: 'a@b.com, c@d.com' }, { to: '"a b"@c.com' }, { subject: 'x\0y' }, { fromName: 'a\rb' }]) {
    expect(() => mimeMessage({ to: 'dana@example.com', subject: 's', text: 't', ...bad }, 'hello@shortline.test', at, 'id-4')).toThrow(SmtpRefused);
  }
  expect(() => mimeMessage({ to: 'dana@example.com', subject: 's', text: 't' }, 'hello@shortline.test\r\nBcc: x@y.com', at, 'id-5')).toThrow(SmtpRefused);
});

test('SMTP_URL needs MAIL_FROM, and a server never starts with either unreadable', () => {
  const base = { DATABASE_URL: 'postgres://x@localhost/x', SHORTLINE_DEV: '1' };
  expect(loadConfig(base)).toMatchObject({ smtpUrl: null, mailFrom: null });
  expect(loadConfig({ ...base, SMTP_URL: '' })).toMatchObject({ smtpUrl: null });
  expect(loadConfig({ ...base, SMTP_URL: 'smtp://u:p@mail.example.com', MAIL_FROM: 'hello@example.com' }))
    .toMatchObject({ smtpUrl: 'smtp://u:p@mail.example.com', mailFrom: 'hello@example.com' });
  expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://u:p@mail.example.com' })).toThrow('MAIL_FROM is required when SMTP_URL is set');
  expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://u:hunter2@', MAIL_FROM: 'hello@example.com' })).toThrow(/^SMTP_URL /);
  expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://u:hunter2@', MAIL_FROM: 'hello@example.com' })).not.toThrow(/hunter2/);
  expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://u:p@mail.example.com', MAIL_FROM: 'not an address' })).toThrow(/^MAIL_FROM /);
});
