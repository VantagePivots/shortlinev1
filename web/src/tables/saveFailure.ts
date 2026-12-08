import { useMemo, useRef, useState } from 'react';
import { NOT_ON_FORM, UNKNOWN_FIELD } from '@shortline/shared/forms';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { isSessionEnded, SESSION_ENDED_SAVE } from '../auth/session';

/** What a failed save means for whoever made it. */
export type SaveFailure =
  | { kind: 'fields'; fields: Record<string, string>; others: string[] } // messages for the given inputs; others: the rest
  | { kind: 'retry'; message: string } // trying the same save again may work
  | { kind: 'unauthenticated'; message: string } // the session ended: the same save may work once signed in again
  | { kind: 'conflict'; message: string } // a version conflict: nothing more is sent until Reload
  | { kind: 'refused'; message: string; stuck: boolean } // trying again is unlikely to help; stuck once seen twice in a row
  | { kind: 'formChanged'; fields: Record<string, string> }; // the form changed under the page; fields: messages still under its inputs

/** Where a save was made from: through a form (whose design can change under the page), and for a saved record or a new one. */
export interface SavePage {
  form: boolean;
  record: boolean;
  /** The page shows every field of the table (the record page), so a change under it is a change to the table's fields. */
  everyField?: boolean;
}

/** The record page: every field of the table, for a record that may or may not be saved yet. */
const RECORD_PAGE: SavePage = { form: false, record: true };

/** A field message saying the field has left what the page was drawn from: the form, or (for the default form) the table. */
const leftTheForm = (message: string) => message === NOT_ON_FORM || message === UNKNOWN_FIELD;

/**
 * True when the same request sent again may go through: the server was busy or not reached, the session ended (it may
 * once signed in again), or the failure is not one the server explained.
 */
export function mayGoThroughAgain(err: unknown): boolean {
  if (!(err instanceof ApiFailure)) return true;
  return isSessionEnded(err) || err.code === 'busy' || err.code === 'rate_limited' || err.status === 0 || err.status >= 500;
}

/**
 * True for the server's refusal of every write while a designer sees the app as a role. It is not a role changed under
 * the page: what the role may do is what the page shows, so nothing is offered but the words.
 */
export function refusedWhileSeeing(err: unknown): boolean {
  return err instanceof ApiFailure && err.code === 'forbidden' && err.message === ROLE_MESSAGES.seeingAs;
}

/** What a failure says: a session that ended, to sign in and try again; any other, the server's message. */
export function failureMessage(err: unknown): string {
  if (isSessionEnded(err)) return SESSION_ENDED_SAVE;
  return err instanceof ApiFailure ? err.message : UNEXPECTED;
}

/**
 * True when a save through a form was answered as if the form had changed under the page: a message says a field is not on
 * the form or no longer in the table, or a message is under a field the page does not show as an input.
 */
export function formChangedUnder(err: unknown, inputs: readonly string[]): boolean {
  if (!(err instanceof ApiFailure)) return false;
  return Object.entries(err.fields ?? {}).some(([id, message]) => leftTheForm(message) || !inputs.includes(id));
}

/**
 * Sorts a failed save. `inputs` are the ids whose messages the caller shows under its own inputs; `previous` is the
 * caller's last failure (null after a success or a change to what is being saved), which makes a repeated refusal stuck;
 * `page` says where the save was made from.
 */
export function saveFailure(err: unknown, inputs: readonly string[], previous: SaveFailure | null): Exclude<SaveFailure, { kind: 'formChanged' }>;
export function saveFailure(err: unknown, inputs: readonly string[], previous: SaveFailure | null, page: SavePage): SaveFailure;
export function saveFailure(err: unknown, inputs: readonly string[], previous: SaveFailure | null, page: SavePage = RECORD_PAGE): SaveFailure {
  // Never counted towards the same refusal twice: signing in again is all it needs.
  if (isSessionEnded(err)) return { kind: 'unauthenticated', message: failureMessage(err) };
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) return { kind: 'retry', message: failureMessage(err) };
  if (page.form && formChangedUnder(err, inputs)) {
    // Messages the person can act on stay under their inputs; one saying a field left the form goes with the reload.
    const fields = Object.fromEntries(Object.entries(err.fields ?? {}).filter(([id, message]) => inputs.includes(id) && !leftTheForm(message)));
    return { kind: 'formChanged', fields };
  }
  // A form with no saved record behind it has no version to conflict with: what changed is what the page was drawn from,
  // so it is offered the way a changed form is, never a Reload of a record there is not.
  if (err.code === 'conflict') return page.form && !page.record ? { kind: 'formChanged', fields: {} } : { kind: 'conflict', message: err.message };
  const fields: Record<string, string> = {};
  const others: string[] = [];
  for (const [id, message] of Object.entries(err.fields ?? {})) {
    if (inputs.includes(id)) fields[id] = message;
    else others.push(message);
  }
  if (err.code === 'invalid' && Object.keys(fields).length > 0) return { kind: 'fields', fields, others };
  const message = others.length > 0 ? others.join(' ') : err.message;
  // Refused because the app is being seen as a role: nothing changed under the page, so there is nothing to reload.
  if (refusedWhileSeeing(err)) return { kind: 'refused', message, stuck: false };
  return { kind: 'refused', message, stuck: previous?.kind === 'refused' && previous.message === message };
}

export const notSaved = (message: string): string => `Not saved. ${message}`;

/** True when the same save may be sent again on its own: it may work, or it was refused only once. */
export function maySendAgain(failure: SaveFailure): boolean {
  // Refused because the app is being seen as a role: sent again it is refused again, so it is not offered.
  if (failure.kind === 'refused' && failure.message === ROLE_MESSAGES.seeingAs) return false;
  return failure.kind === 'retry' || failure.kind === 'unauthenticated' || (failure.kind === 'refused' && !failure.stuck);
}

/** True when the page should offer to fetch afresh: after a version conflict, or a refusal seen twice in a row. */
export function offersReload(failure: SaveFailure): boolean {
  return failure.kind === 'conflict' || (failure.kind === 'refused' && failure.stuck);
}

/** What a form editing one record says after a version conflict: Reload replaces what was typed. */
export const RECORD_CHANGED = 'This record was changed by someone else. Reload shows the saved record; what you typed or added will be replaced.';

/**
 * The server's words for a record whose version moved under the page when it cannot say who moved it. Any other words it
 * sends for a conflict (an automation's change, say) are shown as they come, with the page's own choice after them.
 */
export const SOMEONE_ELSE_CHANGED = 'Someone else changed this record. Reload to see their changes.';

/** What a form editing one record says after a version conflict whose words came from the server. */
export function recordChanged(message: string): string {
  return message === SOMEONE_ELSE_CHANGED ? RECORD_CHANGED : `${message} Reload shows the saved record; what you typed or added will be replaced.`;
}

/** What a page filled in through a form says when the form changed under it: the reload keeps what was typed. */
export const FORM_CHANGED = 'This form has changed since you opened it. Reload it to carry on; what you typed is kept.';

/** What the record page says when the table's fields changed under it: the reload keeps what was typed. */
export const RECORD_FIELDS_CHANGED = "This table's fields have changed since you opened this record. Reload to carry on; what you typed is kept.";

/** Names in a sentence: `A`, `A and B`, `A, B and C`, or the first three and how many more. */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** What a page that saves a whole form offers after its last save. */
export interface SaveOffer {
  /** The alert beside the form's buttons, or null for none. */
  alert: string | null;
  /** Messages to show under the form's own inputs. */
  fields: Record<string, string>;
  /** Offer `Try again`, which repeats the same save. */
  tryAgain: boolean;
  /**
   * Offer the page's reload (`Reload` for a record, `Reload the form` where there is no record to fetch), and which:
   * `replace` fetches the saved record and replaces what was typed (after a version conflict); `keep` fetches the form's
   * form or table, and the record where there is one, again and keeps what was typed (after a refusal seen twice, or the
   * form changing under the page); false offers none.
   */
  reload: 'replace' | 'keep' | false;
  /** The inputs and the form's buttons take nothing until the reload. */
  lock: boolean;
}

/** The one place a form page turns its last failed save (or null after a success) into what it shows and offers. */
export function saveOffer(failure: SaveFailure | null, page: SavePage = RECORD_PAGE): SaveOffer {
  const none: SaveOffer = { alert: null, fields: {}, tryAgain: false, reload: false, lock: false };
  if (failure === null) return none;
  switch (failure.kind) {
    case 'fields':
      return { ...none, alert: failure.others.length > 0 ? failure.others.join(' ') : null, fields: failure.fields };
    case 'retry':
    case 'unauthenticated':
      return { ...none, alert: notSaved(failure.message), tryAgain: true };
    case 'conflict':
      return { ...none, alert: recordChanged(failure.message), reload: 'replace', lock: true };
    case 'refused':
      return { ...none, alert: failure.message, reload: offersReload(failure) ? 'keep' : false };
    case 'formChanged':
      return { ...none, alert: page.everyField && page.record ? RECORD_FIELDS_CHANGED : FORM_CHANGED, fields: failure.fields, reload: 'keep' };
  }
}

/** A form page's failed-save state: what it shows now, and the failure a repeated refusal is compared with. */
export interface SaveFailureState {
  /** The last save's failure, or null. */
  failure: SaveFailure | null;
  /** What the page shows and offers for it (`saveOffer(failure)`). */
  offer: SaveOffer;
  /** A save is on its way: nothing is shown until it answers, and the count of refusals is kept. */
  sending(): void;
  /** The save failed: sorts it against the last failure (so a repeated refusal is stuck), shows it, and returns its offer. */
  failed(err: unknown, inputs: readonly string[]): SaveOffer;
  /** The save went through: nothing shown, and the count starts again. */
  succeeded(): void;
  /** A value changed: what is shown stays, and the next refusal is counted from the start. */
  edited(): void;
  /** The page fetched afresh: nothing shown, and the count starts again. */
  reloaded(): void;
}

/**
 * Keeps a form page's failed save and when a refusal counts as the same one twice; the record page and the form pages share
 * it. `page` says where the saves are made from (the record page when not given).
 */
export function useSaveFailure(page: SavePage = RECORD_PAGE): SaveFailureState {
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  // Changed by edits without a render, so typing does not redraw the page.
  const last = useRef<SaveFailure | null>(null);
  // One offer per failure, so a page can tell a new failure from the same one drawn again.
  const offer = useMemo(() => saveOffer(failure, page), [failure]);
  return {
    failure,
    offer,
    sending: () => setFailure(null),
    failed(err, inputs) {
      const next = saveFailure(err, inputs, last.current, page);
      last.current = next;
      setFailure(next);
      return saveOffer(next, page);
    },
    succeeded() {
      last.current = null;
      setFailure(null);
    },
    edited() {
      last.current = null;
    },
    reloaded() {
      last.current = null;
      setFailure(null);
    },
  };
}
