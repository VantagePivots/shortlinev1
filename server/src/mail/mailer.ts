/** One plain-text email. `fromName` is who the mail is from, as a name; the service's own when not given. */
export interface MailMessage { to: string; subject: string; text: string; fromName?: string }

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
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

export class ConsoleMailer extends MemoryMailer {
  override async send(msg: MailMessage): Promise<void> {
    await super.send(msg);
    const from = msg.fromName === undefined ? '' : ` from=${msg.fromName}`;
    console.log(`[mail] to=${msg.to}${from} subject=${msg.subject}\n${msg.text}`);
  }
}
