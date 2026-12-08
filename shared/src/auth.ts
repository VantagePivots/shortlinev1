// Account keeping: a forgotten password, a changed one, a verification email sent again, an invitation sent again or
// taken back, and the limits on how often each may be asked for. The server answers in these words and the web app
// shows them; neither writes them anywhere else.

/** How long a link to choose a new password works. */
export const RESET_MINUTES = 60;

export const AUTH_MESSAGES = {
  signUpClosed: 'Sign-up is not open yet.',
  forgotSent: 'If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.',
  resetInvalid: 'This link no longer works. Ask for a new one.',
  resetDone: 'Your password is changed. Sign in with the new one.',
  currentWrong: 'That is not your current password',
  passwordChanged: 'Your password is changed. Your other devices have been signed out.',
  verifyAgain: 'If that address is waiting to be verified, the email is on its way again.',
  joined: 'That person has already joined',
} as const;

/** What a person is told when they have asked for something too often. */
export const THROTTLE_MESSAGES: { signUp: string; verifyMail: string; resetMail: string; inviteAccount: string; inviteAddress: string } = {
  signUp: 'Too many sign-ups from this connection. Try again in an hour.',
  verifyMail: 'That address was sent a verification email three times in the last hour. Look in its spam folder, or try again in an hour.',
  resetMail: 'That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.',
  inviteAccount: 'This account has sent 20 invitations in the last hour. Try again in an hour.',
  inviteAddress: 'That address was sent an invitation three times today. Try again tomorrow.',
};

/** The people panel's status line once an invitation was sent again. */
export const inviteSentAgain = (email: string): string => `The invitation was sent to ${email} again.`;

/** The people panel's status line once an invitation was taken back. */
export const inviteTakenBack = (email: string): string => `The invitation of ${email} was taken back.`;
