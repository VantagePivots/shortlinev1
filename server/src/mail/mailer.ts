export interface Mailer {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
}

export class MemoryMailer implements Mailer {
  sent: Array<{ to: string; subject: string; text: string }> = [];

  async send(msg: { to: string; subject: string; text: string }): Promise<void> {
    this.sent.push(msg);
  }
}
