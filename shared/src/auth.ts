// Account keeping: a forgotten password, a changed one, a verification email sent again, an invitation sent again or
// taken back, and the limits on how often each may be asked for. The server answers in these words and the web app
// shows them; neither writes them anywhere else. Every number and length of time in them comes from a constant here.

/** The fewest characters a password may have: the server refuses a shorter one, and every page that asks for one says so by `passwordTooShort`. */
export const PASSWORD_MIN_LENGTH = 10;
/** What is said of a password that is too short, and of the hint under a field that asks for one (which adds a full stop). */
export const passwordTooShort = `Use at least ${PASSWORD_MIN_LENGTH} characters`;

/** How long a link to choose a new password works. */
export const RESET_MINUTES = 60;

/** How many of a thing may be asked for in how many minutes. */
export interface ThrottleLimit { limit: number; minutes: number }

/**
 * The limits of the throttles, written once: the server's `THROTTLES` takes its `limit` and `minutes` from here, and
 * `THROTTLE_MESSAGES` says them. `inviteAddress` is by the day: its words say `today` and `tomorrow`.
 */
export const THROTTLE_LIMITS: { signUp: ThrottleLimit; verifyMail: ThrottleLimit; resetMail: ThrottleLimit; inviteAccount: ThrottleLimit; inviteAddress: ThrottleLimit } = {
  signUp: { limit: 10, minutes: 60 },
  verifyMail: { limit: 3, minutes: 60 },
  resetMail: { limit: 3, minutes: 60 },
  inviteAccount: { limit: 20, minutes: 60 },
  inviteAddress: { limit: 3, minutes: 1_440 },
};

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** A count of times in words: `three times`, `20 times`. */
const times = (n: number) => `${NUMBER_WORDS[n] ?? n.toLocaleString('en-US')} times`;

/** A length of time in whole hours, or in minutes when it is not whole hours: `hour` / `2 hours`, `90 minutes`. */
function span(minutes: number): { one: boolean; text: string } {
  if (minutes % 60 !== 0) return { one: false, text: `${minutes.toLocaleString('en-US')} minutes` };
  const hours = minutes / 60;
  return hours === 1 ? { one: true, text: 'hour' } : { one: false, text: `${hours.toLocaleString('en-US')} hours` };
}
/** `in an hour`, `in 2 hours`. */
const inSpan = (minutes: number) => { const s = span(minutes); return s.one ? 'in an hour' : `in ${s.text}`; };
/** `in the last hour`, `in the last 2 hours`. */
const inTheLast = (minutes: number) => `in the last ${span(minutes).text}`;
/** `one hour`, `2 hours`: how long something works, as the forgot page and the reset email say it. */
export const forSpan = (minutes: number) => { const s = span(minutes); return s.one ? 'one hour' : s.text; };

/** The forgot page's words once a link was asked for, with how long it works. */
export const forgotSentText = (resetMinutes: number): string =>
  `If that address has a Shortline account, a link to choose a new password is on its way. It works for ${forSpan(resetMinutes)}.`;

export const AUTH_MESSAGES = {
  signUpClosed: 'Sign-up is not open yet.',
  forgotSent: forgotSentText(RESET_MINUTES),
  resetInvalid: 'This link no longer works. Ask for a new one.',
  resetDone: 'Your password is changed. Sign in with the new one.',
  currentWrong: 'That is not your current password',
  passwordChanged: 'Your password is changed. Your other devices have been signed out.',
  verifyAgain: 'If that address is waiting to be verified, the email is on its way again.',
  joined: 'That person has already joined',
} as const;

/**
 * What a person is told when they have asked for something too often, from the limits given. The two about an address
 * that may have no account say nothing about what was sent: they are true, and the same, whoever the address is.
 */
export function throttleWords(l: typeof THROTTLE_LIMITS): { signUp: string; verifyMail: string; resetMail: string; inviteAccount: string; inviteAddress: string } {
  return {
    signUp: `Too many sign-ups from this connection. Try again ${inSpan(l.signUp.minutes)}.`,
    verifyMail: `Too many requests for that address ${inTheLast(l.verifyMail.minutes)}. Try again later.`,
    resetMail: `Too many requests for that address ${inTheLast(l.resetMail.minutes)}. Try again later.`,
    inviteAccount: `This account has sent ${l.inviteAccount.limit.toLocaleString('en-US')} invitations ${inTheLast(l.inviteAccount.minutes)}. Try again ${inSpan(l.inviteAccount.minutes)}.`,
    inviteAddress: `That address was sent an invitation ${times(l.inviteAddress.limit)} today. Try again tomorrow.`,
  };
}

export const THROTTLE_MESSAGES: { signUp: string; verifyMail: string; resetMail: string; inviteAccount: string; inviteAddress: string } = throttleWords(THROTTLE_LIMITS);

/** The people panel's status line once an invitation was sent again. */
export const inviteSentAgain = (email: string): string => `The invitation was sent to ${email} again.`;

/** The people panel's status line once an invitation was taken back. */
export const inviteTakenBack = (email: string): string => `The invitation of ${email} was taken back.`;
