import { randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type { Mailer } from './mailer.js';

/** A mail server did not take a mail. `permanent` is true when trying the same mail again cannot succeed. */
export class SmtpRefused extends Error {
  constructor(readonly reply: string, readonly permanent: boolean) { super(reply); this.name = 'SmtpRefused'; }
}

/** One mail as the mailer is given it. */
export interface SmtpMessage { to: string; subject: string; text: string; fromName?: string }

export interface SmtpOptions {
  host: string; port: number; secure: boolean; user: string | null; password: string | null;
  /** The envelope sender and the From address. */
  from: string;
  /** The name this server gives: the host of PUBLIC_URL. */
  helo: string;
  /** For the whole conversation, SMTP_TIMEOUT_MS unless given. */
  timeoutMs?: number;
  /** Trusted in place of the system's authorities (tests). */
  ca?: string | Buffer;
  now?: () => Date;
}

/** How long one conversation may take in all: less than the 30 seconds its callers give a send, so the mailer has always given up first. */
export const SMTP_TIMEOUT_MS = 25_000;
/** How long a QUIT is waited on once the mail is handed over; the mail is not refused if it is not answered. */
const QUIT_WAIT_MS = 2_000;
/** The most a reply may hold before the server is taken to be talking nonsense. */
const MAX_REPLY_CHARS = 64 * 1024;

const NO_STARTTLS = 'The mail server offers no STARTTLS, so nothing was sent in the clear';
const NO_SIGN_IN = 'The mail server offers no way to sign in that Shortline has';
const NOT_IN_TIME = 'The mail server did not answer in time';
const CLOSED = 'The mail server closed the connection before it answered';
const UNREADABLE = 'The mail server answered in a way Shortline cannot read';
const TOO_MUCH = 'The mail server said more than it was asked';
const ADDRESS_BEYOND_ASCII = 'That address has characters this mail server cannot send to';
const NOT_AN_ADDRESS = 'That is not an address mail can be sent to';
const LINE_BREAK = 'A subject or a name in an email cannot hold a line break';

const URL_EXAMPLE = 'smtp://user:password@smtp.example.com:587';

/** Reads SMTP_URL. Throws for a scheme other than smtp or smtps, a missing host, or a user without a password; the error never repeats the URL. */
export function smtpOptions(url: string, from: string, publicUrl: string): SmtpOptions {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`SMTP_URL is not a URL such as ${URL_EXAMPLE}`); }
  const secure = parsed.protocol === 'smtps:';
  if (!secure && parsed.protocol !== 'smtp:') throw new Error('SMTP_URL must start with smtp:// (upgraded with STARTTLS) or smtps:// (TLS from the start)');
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (!host) throw new Error('SMTP_URL has no host');
  if (!/^[a-z0-9._:-]+$/.test(host)) throw new Error('SMTP_URL has a host that is not a name or an address');
  const port = parsed.port ? Number(parsed.port) : (secure ? 465 : 587);
  if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error('SMTP_URL has a port that is not a port number');
  let user: string | null;
  let password: string | null;
  try {
    user = parsed.username ? decodeURIComponent(parsed.username) : null;
    password = parsed.password ? decodeURIComponent(parsed.password) : null;
  } catch {
    throw new Error('SMTP_URL has a user or a password that is not written correctly');
  }
  if (user !== null && password === null) throw new Error('SMTP_URL has a user but no password');
  if (user === null && password !== null) throw new Error('SMTP_URL has a password but no user');
  if (!isAddress(from)) throw new Error('MAIL_FROM must be one address such as hello@example.com');
  let helo: string;
  try { helo = heloName(new URL(publicUrl).hostname); } catch { throw new Error('PUBLIC_URL is not a URL'); }
  return { host, port, secure, user, password, from, helo };
}

/** The name given in EHLO: a host name as it is, an address in brackets as the standard writes it. */
function heloName(hostname: string): string {
  const bare = hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (!bare) throw new Error('no host');
  const kind = net.isIP(bare);
  return kind === 4 ? `[${bare}]` : kind === 6 ? `[IPv6:${bare}]` : bare;
}

const ATOM_CHARS = "A-Za-z0-9!#$%&'*+/=?^_`{|}~\\-";
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const ADDRESS = new RegExp(`^[${ATOM_CHARS}](?:[.${ATOM_CHARS}]*[${ATOM_CHARS}])?@${LABEL}(?:\\.${LABEL})*$`);

/** One plain address, local@domain: nothing a header or a command could read as more than one. */
function isAddress(text: string): boolean {
  return text.length <= 254 && ADDRESS.test(text) && text.indexOf('@') <= 64 && !text.includes('..');
}

const PRINTABLE = /^[\x20-\x7e]*$/;
const BREAKS = /[\r\n\0]/;
const MAX_LINE = 78;

/** One mail as it is handed over: headers, a blank line, the text as base64 in lines of 76. Lines end CRLF. */
export function mimeMessage(msg: SmtpMessage, from: string, at: Date, id: string): string {
  if (!PRINTABLE.test(msg.to)) throw new SmtpRefused(ADDRESS_BEYOND_ASCII, true);
  if (!isAddress(msg.to) || !isAddress(from)) throw new SmtpRefused(NOT_AN_ADDRESS, true);
  if (BREAKS.test(msg.subject) || BREAKS.test(msg.fromName ?? '')) throw new SmtpRefused(LINE_BREAK, true);
  const domain = from.slice(from.indexOf('@') + 1);
  const head = [
    fromHeader(msg.fromName || 'Shortline', from),
    `To: ${msg.to}`,
    subjectHeader(msg.subject),
    `Date: ${at.toUTCString().replace(/GMT$/, '+0000')}`,
    `Message-ID: <${id}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
  ];
  const body = Buffer.from(msg.text, 'utf8').toString('base64').match(/.{1,76}/g) ?? [];
  return `${head.join('\r\n')}\r\n\r\n${body.map((line) => `${line}\r\n`).join('')}`;
}

function fromHeader(name: string, from: string): string {
  if (PRINTABLE.test(name) && !name.includes('=?')) {
    const atom = new RegExp(`^[${ATOM_CHARS} ]+$`).test(name);
    const phrase = atom ? name : `"${name.replace(/(["\\])/g, '\\$1')}"`;
    const line = `From: ${phrase} <${from}>`;
    if (line.length <= MAX_LINE) return line;
  }
  return fold('From', [...encodedWords(name, MAX_LINE - 'From: '.length), `<${from}>`]);
}

function subjectHeader(subject: string): string {
  if (PRINTABLE.test(subject) && !subject.includes('=?')) {
    const folded = fold('Subject', subject.split(' '));
    // A word too long to fold is still within the standard's hard limit; past it the subject is encoded.
    if (folded.split('\r\n').every((line) => line.length <= 998)) return folded;
  }
  return fold('Subject', encodedWords(subject, MAX_LINE - 'Subject: '.length));
}

/** Writes `Name: token token …`, starting a new line (CRLF and a space) before a token that would pass 78 characters. */
function fold(name: string, tokens: string[]): string {
  const lines: string[] = [];
  let line = `${name}:`;
  for (const token of tokens) {
    if (token !== '' && line.length + 1 + token.length > MAX_LINE && line.trim() !== `${name}:`) {
      lines.push(line);
      line = ` ${token}`;
    } else {
      line = `${line} ${token}`;
    }
  }
  lines.push(line);
  return lines.join('\r\n');
}

/** UTF-8 text as `=?UTF-8?B?…?=` words, each at most 75 characters (the first at most `firstMax`), never splitting a character. */
function encodedWords(text: string, firstMax: number): string[] {
  const words: string[] = [];
  const bytesFor = (max: number) => Math.floor((Math.min(max, 75) - 12) / 4) * 3;
  let limit = bytesFor(firstMax);
  let part: Buffer[] = [];
  let size = 0;
  const flush = () => {
    words.push(`=?UTF-8?B?${Buffer.concat(part).toString('base64')}?=`);
    part = [];
    size = 0;
    limit = bytesFor(75);
  };
  for (const char of text) {
    const bytes = Buffer.from(char, 'utf8');
    if (size + bytes.length > limit && size > 0) flush();
    part.push(bytes);
    size += bytes.length;
  }
  if (size > 0 || words.length === 0) flush();
  return words;
}

interface Reply { code: number; lines: string[]; last: string }
interface Waiter { resolve(reply: Reply): void; reject(refusal: SmtpRefused): void }

/** One connection to the mail server: commands written, replies read in order, one time limit for all of it. */
class Conversation {
  private socket: net.Socket;
  private plain: net.Socket | null = null;
  private buffer = '';
  private pending: string[] = [];
  private replies: Reply[] = [];
  private waiter: Waiter | null = null;
  private secureWaiter: Waiter | null = null;
  private failure: SmtpRefused | null = null;
  private greeted = false;
  private readonly deadline: number;
  private timer: NodeJS.Timeout;

  private readonly onData = (chunk: Buffer) => this.take(chunk);
  private readonly onError = (err: Error & { code?: unknown }) => this.fail(new SmtpRefused(this.describe(err), false));
  private readonly onClose = () => this.fail(new SmtpRefused(CLOSED, false));

  constructor(private readonly options: SmtpOptions, private readonly redact: (text: string) => string) {
    const timeoutMs = options.timeoutMs ?? SMTP_TIMEOUT_MS;
    this.deadline = Date.now() + timeoutMs;
    this.timer = setTimeout(() => this.fail(new SmtpRefused(NOT_IN_TIME, false)), timeoutMs);
    const { host, port } = options;
    this.socket = options.secure ? tls.connect(this.tlsOptions({ host, port })) : net.connect({ host, port });
    this.listen(this.socket);
  }

  private tlsOptions<T extends object>(base: T): T & tls.ConnectionOptions {
    const { host, ca } = this.options;
    return { ...base, host, ...(net.isIP(host) ? {} : { servername: host }), ...(ca === undefined ? {} : { ca }) };
  }

  private listen(socket: net.Socket) {
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  private describe(err: Error & { code?: unknown }): string {
    const code = typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code) ? err.code : null;
    const why = code ? ` (${code})` : '';
    if (code && /CERT|SIGNATURE|ISSUER|SELF_SIGNED|ALTNAME/.test(code)) return `The mail server's certificate could not be trusted${why}`;
    return this.greeted ? `The connection to the mail server was lost${why}` : `The mail server could not be reached${why}`;
  }

  private take(chunk: Buffer) {
    if (this.failure) return;
    this.buffer += chunk.toString('latin1');
    let end: number;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + 1);
      const match = /^([2-5]\d\d)(?:([ -])(.*))?$/.exec(line);
      const code = match ? Number(match[1]) : 0;
      const first = this.pending[0];
      if (!match || (first !== undefined && Number(first.slice(0, 3)) !== code)) return this.fail(new SmtpRefused(UNREADABLE, false));
      this.pending.push(line);
      if (match[2] === '-') continue;
      this.replies.push({ code, lines: this.pending.map((l) => l.slice(4)), last: line });
      this.pending = [];
    }
    if (this.buffer.length + this.pending.reduce((n, l) => n + l.length, 0) > MAX_REPLY_CHARS) return this.fail(new SmtpRefused(UNREADABLE, false));
    this.deliver();
  }

  private deliver() {
    if (!this.waiter) return;
    const reply = this.replies.shift();
    if (!reply) return;
    const waiter = this.waiter;
    this.waiter = null;
    waiter.resolve(reply);
  }

  private fail(refusal: SmtpRefused) {
    if (this.failure) return;
    this.failure = refusal;
    this.destroy();
    for (const waiter of [this.waiter, this.secureWaiter]) waiter?.reject(refusal);
    this.waiter = null;
    this.secureWaiter = null;
  }

  /** The next reply; a reply that came before the connection failed is still read first. */
  private read(): Promise<Reply> {
    const reply = this.replies.shift();
    if (reply) return Promise.resolve(reply);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }

  private write(text: string) {
    if (this.failure) throw this.failure;
    // Nothing is pipelined, so anything already waiting was never asked for and would be read as the answer to what comes next.
    if (this.replies.length || this.pending.length || this.buffer.length) {
      this.fail(new SmtpRefused(TOO_MUCH, false));
      throw this.failure!;
    }
    this.socket.write(text);
  }

  /** Reads a reply, and refuses the mail for any code but those expected. */
  async expect(codes: number[], permanentIfRefused = false): Promise<Reply> {
    const reply = await this.read();
    if (!this.greeted) this.greeted = true;
    if (codes.includes(reply.code)) return reply;
    const last = this.redact(reply.last);
    throw new SmtpRefused(last, reply.code >= 500 && permanentIfRefused);
  }

  /** Writes one command (which can never hold a line break) and reads its reply. */
  async command(line: string, codes: number[], permanentIfRefused = false): Promise<Reply> {
    if (BREAKS.test(line)) throw new SmtpRefused(LINE_BREAK, true);
    this.write(`${line}\r\n`);
    return this.expect(codes, permanentIfRefused);
  }

  /** Writes the message with any line that starts with a dot doubled, then the line that ends it. */
  async message(text: string): Promise<void> {
    this.write(`${text.replace(/^\./gm, '..')}.\r\n`);
    await this.expect([250], true);
  }

  /** Switches the connection to TLS. Anything the server sent after its 220 was sent in the clear and is refused. */
  async startTls(): Promise<void> {
    if (this.replies.length || this.pending.length || this.buffer.length) {
      this.fail(new SmtpRefused(TOO_MUCH, false));
      throw this.failure!;
    }
    const plain = this.socket;
    plain.off('data', this.onData);
    plain.off('error', this.onError);
    plain.off('close', this.onClose);
    plain.on('error', () => {});
    this.plain = plain;
    const secure = tls.connect(this.tlsOptions({ socket: plain }));
    this.socket = secure;
    this.listen(secure);
    await new Promise<void>((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      this.secureWaiter = { resolve: () => resolve(), reject };
      secure.once('secureConnect', () => { this.secureWaiter = null; resolve(); });
    });
  }

  /** Says QUIT and ends the connection, whatever the server answers or does not. Never throws. */
  async quit(): Promise<void> {
    clearTimeout(this.timer);
    const wait = Math.min(QUIT_WAIT_MS, this.deadline - Date.now());
    if (!this.failure && wait > 0) {
      this.timer = setTimeout(() => this.fail(new SmtpRefused(NOT_IN_TIME, false)), wait);
      try {
        this.write('QUIT\r\n');
        await this.read();
      } catch {
        // The mail is already handed over or the check already passed: how the server says goodbye changes nothing.
      }
      clearTimeout(this.timer);
    }
    if (this.failure) return;
    this.failure = new SmtpRefused(CLOSED, false);
    for (const socket of [this.socket, this.plain]) {
      if (!socket) continue;
      socket.end();
      setTimeout(() => socket.destroy(), 1_000).unref();
    }
  }

  destroy() {
    clearTimeout(this.timer);
    this.socket.destroy();
    this.plain?.destroy();
  }
}

export class SmtpMailer implements Mailer {
  constructor(private readonly options: SmtpOptions) {}

  /** Hands one mail over on a connection of its own. Throws `SmtpRefused` for anything but the provider taking it. */
  async send(msg: SmtpMessage): Promise<void> {
    const at = (this.options.now ?? (() => new Date()))();
    const message = mimeMessage(msg, this.options.from, at, randomUUID());
    await this.converse(async (c) => {
      await c.command(`MAIL FROM:<${this.options.from}>`, [250]);
      await c.command(`RCPT TO:<${msg.to}>`, [250, 251], true);
      await c.command('DATA', [354]);
      await c.message(message);
    });
  }

  /** Connects, upgrades and signs in, and sends nothing: what the operator's check runs (8b). */
  async check(): Promise<void> {
    await this.converse(async () => {});
  }

  private async converse(work: (c: Conversation) => Promise<void>): Promise<void> {
    const c = new Conversation(this.options, (text) => this.redact(text));
    try {
      await c.expect([220]);
      await this.greet(c);
      await work(c);
    } catch (err) {
      c.destroy();
      if (err instanceof SmtpRefused) throw err;
      throw new SmtpRefused('The mail could not be handed over', false);
    }
    await c.quit();
  }

  private async greet(c: Conversation): Promise<void> {
    const { helo, secure, user, password } = this.options;
    let offers = (await c.command(`EHLO ${helo}`, [250])).lines.slice(1).map((l) => l.toUpperCase());
    if (!secure) {
      if (!offers.some((l) => l === 'STARTTLS' || l.startsWith('STARTTLS '))) throw new SmtpRefused(NO_STARTTLS, false);
      await c.command('STARTTLS', [220]);
      await c.startTls();
      offers = (await c.command(`EHLO ${helo}`, [250])).lines.slice(1).map((l) => l.toUpperCase());
    }
    if (user === null) return;
    const auth = offers.find((l) => /^AUTH[ =]/.test(l));
    const ways = auth ? auth.slice(5).split(/[\s=]+/) : [];
    const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
    if (ways.includes('PLAIN')) {
      await c.command(`AUTH PLAIN ${b64(`\0${user}\0${password ?? ''}`)}`, [235]);
    } else if (ways.includes('LOGIN')) {
      await c.command('AUTH LOGIN', [334]);
      await c.command(b64(user), [334]);
      await c.command(b64(password ?? ''), [235]);
    } else {
      throw new SmtpRefused(NO_SIGN_IN, false);
    }
  }

  /** A server's reply as it may be kept: one line of printable text, without the password in any form it was sent. */
  private redact(text: string): string {
    const { user, password } = this.options;
    let kept = text.replace(/[^\x20-\x7e]/g, '?').slice(0, 512);
    if (password) {
      const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64');
      for (const secret of [b64(`\0${user ?? ''}\0${password}`), b64(password), password]) {
        if (secret) kept = kept.split(secret).join('[hidden]');
      }
    }
    return kept;
  }
}
