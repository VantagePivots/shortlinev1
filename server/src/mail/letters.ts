// What every email of the account's own says: its subject and its text. Each ends with a blank line and `whyLine`.

export interface Letter { subject: string; text: string }

/** The last lines of every letter: who sent it and why this address got it. */
export function whyLine(publicUrl: string, to: string, why: string): string {
  return `--\nShortline (${publicUrl}) sent this to ${to} because ${why}.`;
}

export function verifyLetter(a: { publicUrl: string; to: string; accountName: string; token: string }): Letter {
  return {
    subject: 'Verify your email address',
    text: `Welcome to Shortline. Verify your email address to finish setting up ${a.accountName}:\n\n`
      + `${a.publicUrl}/verify?token=${a.token}\n\nThis link works for 24 hours.\n\n`
      + whyLine(a.publicUrl, a.to, 'this address was used to sign up for Shortline'),
  };
}

export function inviteLetter(a: { publicUrl: string; to: string; accountName: string; token: string; days: number }): Letter {
  return {
    subject: `You're invited to ${a.accountName} on Shortline`,
    text: `You've been invited to join ${a.accountName} on Shortline. Choose a password to accept:\n\n`
      + `${a.publicUrl}/accept-invite?token=${a.token}\n\nThis link works for ${a.days} days.\n\n`
      + whyLine(a.publicUrl, a.to, `the owner of ${a.accountName} invited this address`),
  };
}
