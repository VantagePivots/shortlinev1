import { ApiFailure } from '../api/client';

/** The dialog over the page when a signed-in person's session ends. */
export const SESSION_ENDED_TITLE = 'Your session ended';
export const SESSION_ENDED_TEXT = 'Sign in to carry on. What you typed is kept.';
/** What a save answered by a session that ended says, after `Not saved.`; sending it again once signed in may work. */
export const SESSION_ENDED_SAVE = 'Your session ended. Sign in, then try again.';

/** True when the server answered that nobody is signed in: the session ended (outside sign-in itself). */
export const isSessionEnded = (err: unknown): boolean => err instanceof ApiFailure && err.code === 'unauthenticated';
