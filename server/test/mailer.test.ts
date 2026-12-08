import { ConsoleMailer } from '../src/mail/mailer.js';

test('the mailer that writes mail to the server\'s output keeps only the last 50 in memory, newest last', async () => {
  const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const mailer = new ConsoleMailer();
    for (let n = 1; n <= 120; n++) await mailer.send({ to: `p${n}@example.com`, subject: `Mail ${n}`, text: 'x' });
    expect([mailer.sent.length, mailer.sent[0]!.subject, mailer.sent.at(-1)!.subject]).toEqual([50, 'Mail 71', 'Mail 120']);
    expect(printed).toHaveBeenCalledTimes(120);
  } finally {
    printed.mockRestore();
  }
});
