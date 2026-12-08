// A mail server on a port of its own, for the mailer's tests.
//
// Its key and certificate (fixtures/smtp/localhost.key and localhost.crt) were made once with
//   openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout localhost.key -out localhost.crt
// and are committed. They protect nothing: they only let the tests speak TLS to a server on this machine,
// trusted by passing the certificate as the mailer's `ca`.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

const key = readFileSync(new URL('./fixtures/smtp/localhost.key', import.meta.url));
const cert = readFileSync(new URL('./fixtures/smtp/localhost.crt', import.meta.url));

export interface FakeSmtpOptions {
  /** TLS from the first byte (smtps); otherwise the clear, upgraded on STARTTLS. */
  secure?: boolean;
  /** What EHLO offers, one keyword line each (STARTTLS is left out once upgraded). */
  offers?: string[];
  /** A reply in place of the usual one, by the command's first word; `CONNECT` is the greeting and `.` the answer to the message. Lines are split by CRLF. */
  replies?: Record<string, string>;
  /** Stops answering at this command (`CONNECT`: never greets). */
  silentAt?: string;
  /** Closes the connection when sent this command. */
  closeAt?: string;
  /** Writes every reply a few bytes at a time. */
  trickle?: boolean;
}

export interface FakeSmtp {
  port: number;
  /** Every command line it was sent, in order (the message's lines are in `data`). */
  said: string[];
  /** The message, its dots unstuffed, lines ending CRLF; null until one arrives. */
  data: string | null;
  /** Every character it was sent, after TLS. */
  raw: string;
  /** How many connections it has taken. */
  connections: number;
  /** How many connections are open now. */
  open(): Promise<number>;
  close(): Promise<void>;
}

const usual: Record<string, string> = {
  CONNECT: '220 localhost ESMTP ready',
  STARTTLS: '220 2.0.0 ready to start TLS',
  MAIL: '250 2.1.0 OK',
  RCPT: '250 2.1.5 OK',
  DATA: '354 end with a dot',
  '.': '250 2.0.0 queued',
  RSET: '250 2.0.0 OK',
  NOOP: '250 2.0.0 OK',
  QUIT: '221 2.0.0 bye',
};

export async function fakeSmtp(opts: FakeSmtpOptions = {}): Promise<FakeSmtp> {
  const secure = opts.secure ?? false;
  const offers = opts.offers ?? (secure ? ['AUTH PLAIN LOGIN'] : ['STARTTLS', 'AUTH PLAIN LOGIN']);
  const replies = { ...usual, ...opts.replies };
  const sockets = new Set<net.Socket>();

  const handle = (first: net.Socket) => {
    state.connections += 1;
    sockets.add(first);
    first.on('close', () => sockets.delete(first));
    first.on('error', () => {});
    first.setNoDelay(true);
    let socket = first;
    let upgraded = secure;
    let buffer = '';
    let silent = false;
    let inData = false;
    let message: string[] = [];
    let login = 0;

    const send = (text: string) => {
      const out = `${text}\r\n`;
      if (!opts.trickle) return void socket.write(out);
      const target = socket;
      let at = 0;
      const next = () => {
        if (at >= out.length || target.destroyed) return;
        target.write(out.slice(at, at + 3));
        at += 3;
        setTimeout(next, 1);
      };
      next();
    };
    const answer = (word: string) => send(replies[word]!);

    const onLine = (line: string) => {
      if (silent) return;
      if (inData) {
        if (line !== '.') return void message.push(line.startsWith('.') ? line.slice(1) : line);
        inData = false;
        state.data = message.map((l) => `${l}\r\n`).join('');
        message = [];
        return answer('.');
      }
      state.said.push(line);
      if (login === 1) { login = 2; return send('334 UGFzc3dvcmQ6'); }
      if (login === 2) { login = 0; return send('235 2.7.0 signed in'); }
      const word = line.split(' ')[0]!.toUpperCase();
      if (word === opts.silentAt) return void (silent = true);
      if (word === opts.closeAt) return void socket.destroy();
      if (opts.replies?.[word] !== undefined && word !== 'STARTTLS' && word !== 'DATA' && word !== 'QUIT') return answer(word);
      switch (word) {
        case 'EHLO': {
          const lines = ['localhost', ...(upgraded ? offers.filter((o) => o !== 'STARTTLS') : offers)];
          return send(lines.map((l, i) => `250${i === lines.length - 1 ? ' ' : '-'}${l}`).join('\r\n'));
        }
        case 'STARTTLS': {
          answer('STARTTLS');
          if (upgraded || !replies.STARTTLS!.startsWith('220')) return;
          upgraded = true;
          socket.off('data', onData);
          buffer = '';
          const wrapped = new tls.TLSSocket(socket, { isServer: true, key, cert });
          wrapped.on('error', () => {});
          wrapped.on('data', onData);
          socket = wrapped;
          return;
        }
        case 'AUTH':
          if (line.toUpperCase() === 'AUTH LOGIN') { login = 1; return send('334 VXNlcm5hbWU6'); }
          return send('235 2.7.0 signed in');
        case 'DATA':
          answer('DATA');
          if (replies.DATA!.startsWith('354')) inData = true;
          return;
        case 'QUIT':
          answer('QUIT');
          return void socket.end();
        default:
          return replies[word] === undefined ? send('502 5.5.2 not known') : answer(word);
      }
    };

    const onData = (chunk: Buffer) => {
      const text = chunk.toString('latin1');
      state.raw += text;
      buffer += text;
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        onLine(line);
      }
    };

    socket.on('data', onData);
    if (opts.silentAt === 'CONNECT') silent = true;
    else answer('CONNECT');
  };

  const server = secure ? tls.createServer({ key, cert }, handle) : net.createServer(handle);
  server.on('tlsClientError', () => {});
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const state: FakeSmtp = {
    port: (server.address() as net.AddressInfo).port,
    said: [],
    data: null,
    raw: '',
    connections: 0,
    open: () => new Promise((resolve, reject) => server.getConnections((err, count) => (err ? reject(err) : resolve(count)))),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return state;
}
