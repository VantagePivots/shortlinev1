/** One plain-text email. `fromName` is who the mail is from, as a name; the service's own when not given. */
export interface MailMessage { to: string; subject: string; text: string; fromName?: string }

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

/** A mail server did not take a mail. `permanent` is true when trying the same mail again cannot succeed. */
export class SmtpRefused extends Error {
  constructor(readonly reply: string, readonly permanent: boolean) { super(reply); this.name = 'SmtpRefused'; }
}

/** A line break or a NUL: what no header, name or address of a mail may hold. */
export const LINE_BREAKS = /[\r\n\0]/;

/** The characters of an atom (RFC 5322), as a class for a pattern: a plain address's local part, and a name written as it is. */
export const ATOM_CHARS = "A-Za-z0-9!#$%&'*+/=?^_`{|}~\\-";
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const ADDRESS = new RegExp(`^[${ATOM_CHARS}](?:[.${ATOM_CHARS}]*[${ATOM_CHARS}])?@${LABEL}(?:\\.${LABEL})*$`);

/**
 * One plain address, local@domain, that mail can be sent to: printable ASCII, nothing a header or a command could read as
 * more than one, a local part of at most 64 characters and 254 in all. The one rule for an address someone is to be mailed
 * at: the mailer keeps to it, and sign-up and invitations take no other.
 */
export function isMailAddress(text: string): boolean {
  return text.length <= 254 && ADDRESS.test(text) && text.indexOf('@') <= 64 && !text.includes('..');
}

export class MemoryMailer implements Mailer {
  sent: MailMessage[] = [];
  /** Addresses whose mail is refused, as a provider refuses one: `send` rejects and keeps nothing. For tests and the development server. */
  readonly refusing = new Set<string>();

  async send(msg: MailMessage): Promise<void> {
    const to = msg.to.toLowerCase();
    for (const refused of this.refusing) if (refused.toLowerCase() === to) throw new Error('refused');
    this.sent.push(msg);
  }
}

/** How many of the mails it has sent the console mailer keeps in memory, for the development route that reads them. */
const KEPT = 50;

/** Writes each mail to the server's output, whole. It keeps only the last `KEPT` in memory: it is the mailer of a running server. */
export class ConsoleMailer extends MemoryMailer {
  override async send(msg: MailMessage): Promise<void> {
    await super.send(msg);
    if (this.sent.length > KEPT) this.sent.splice(0, this.sent.length - KEPT);
    const from = msg.fromName === undefined ? '' : ` from=${msg.fromName}`;
    console.log(`[mail] to=${msg.to}${from} subject=${msg.subject}\n${msg.text}`);
  }
}
