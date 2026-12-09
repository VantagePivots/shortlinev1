import { expect, test } from 'vitest';
import { AUTH_MESSAGES, PASSWORD_MIN_LENGTH, RESET_MINUTES, passwordTooShort, THROTTLE_LIMITS, THROTTLE_MESSAGES, forgotSentText, inviteSentAgain, inviteTakenBack, throttleWords } from '../src/auth.js';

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
  expect(THROTTLE_LIMITS).toEqual({
    signUp: { limit: 10, minutes: 60 }, verifyMail: { limit: 3, minutes: 60 }, resetMail: { limit: 3, minutes: 60 },
    inviteAccount: { limit: 20, minutes: 60 }, inviteAddress: { limit: 3, minutes: 1440 },
  });
  expect(THROTTLE_MESSAGES).toEqual({
    signUp: 'Too many sign-ups from this connection. Try again in an hour.',
    verifyMail: 'Too many requests for that address in the last hour. Try again later.',
    resetMail: 'Too many requests for that address in the last hour. Try again later.',
    inviteAccount: 'This account has sent 20 invitations in the last hour. Try again in an hour.',
    inviteAddress: 'That address was sent an invitation three times today. Try again tomorrow.',
  });
  expect([inviteSentAgain('sam@example.com'), inviteTakenBack('sam@example.com')]).toEqual(['The invitation was sent to sam@example.com again.', 'The invitation of sam@example.com was taken back.']);
});

test('a limit changed in its one place changes the words that say it', () => {
  expect(forgotSentText(120)).toBe('If that address has a Shortline account, a link to choose a new password is on its way. It works for 2 hours.');
  expect(forgotSentText(30)).toContain('It works for 30 minutes.');
  expect(throttleWords({
    signUp: { limit: 5, minutes: 120 }, verifyMail: { limit: 4, minutes: 30 }, resetMail: { limit: 6, minutes: 180 },
    inviteAccount: { limit: 1500, minutes: 120 }, inviteAddress: { limit: 12, minutes: 1440 },
  })).toEqual({
    signUp: 'Too many sign-ups from this connection. Try again in 2 hours.',
    verifyMail: 'Too many requests for that address in the last 30 minutes. Try again later.',
    resetMail: 'Too many requests for that address in the last 3 hours. Try again later.',
    inviteAccount: 'This account has sent 1,500 invitations in the last 2 hours. Try again in 2 hours.',
    inviteAddress: 'That address was sent an invitation 12 times today. Try again tomorrow.',
  });
  expect(throttleWords({ ...THROTTLE_LIMITS, inviteAddress: { limit: 2, minutes: 1440 } }).inviteAddress).toBe('That address was sent an invitation two times today. Try again tomorrow.');
});

test('the shortest password is stated once, and its words say it', () => {
  expect([PASSWORD_MIN_LENGTH, passwordTooShort]).toEqual([10, 'Use at least 10 characters']);
});
