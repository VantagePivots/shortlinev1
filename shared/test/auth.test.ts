import { expect, test } from 'vitest';
import { AUTH_MESSAGES, RESET_MINUTES, THROTTLE_MESSAGES, inviteSentAgain, inviteTakenBack } from '../src/auth.js';

test('the words of account keeping are the ones the plan lists', () => {
  expect(RESET_MINUTES).toBe(60);
  expect(AUTH_MESSAGES).toEqual({
    signUpClosed: 'Sign-up is not open yet.',
    forgotSent: 'If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.',
    resetInvalid: 'This link no longer works. Ask for a new one.',
    resetDone: 'Your password is changed. Sign in with the new one.',
    currentWrong: 'That is not your current password',
    passwordChanged: 'Your password is changed. Your other devices have been signed out.',
    verifyAgain: 'If that address is waiting to be verified, the email is on its way again.',
    joined: 'That person has already joined',
  });
  expect(THROTTLE_MESSAGES).toEqual({
    signUp: 'Too many sign-ups from this connection. Try again in an hour.',
    verifyMail: 'That address was sent a verification email three times in the last hour. Look in its spam folder, or try again in an hour.',
    resetMail: 'That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.',
    inviteAccount: 'This account has sent 20 invitations in the last hour. Try again in an hour.',
    inviteAddress: 'That address was sent an invitation three times today. Try again tomorrow.',
  });
  expect([inviteSentAgain('sam@example.com'), inviteTakenBack('sam@example.com')]).toEqual(['The invitation was sent to sam@example.com again.', 'The invitation of sam@example.com was taken back.']);
});
