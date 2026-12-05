import { ApiFailure } from '../api/client';

/** What a failed save means for whoever made it. */
export type SaveFailure =
  | { kind: 'fields'; fields: Record<string, string>; others: string[] } // messages for the given inputs; others: the rest
  | { kind: 'retry'; message: string } // trying the same save again may work
  | { kind: 'conflict'; message: string } // a version conflict: nothing more is sent until Reload
  | { kind: 'refused'; message: string; stuck: boolean }; // trying again is unlikely to help; stuck once seen twice in a row

const UNEXPECTED = 'Something went wrong. Try again.';

/**
 * Sorts a failed save. `inputs` are the ids whose messages the caller shows under its own inputs; `previous` is the
 * caller's last failure (null after a success or a change to what is being saved), which makes a repeated refusal stuck.
 */
export function saveFailure(err: unknown, inputs: readonly string[], previous: SaveFailure | null): SaveFailure {
  if (!(err instanceof ApiFailure)) return { kind: 'retry', message: UNEXPECTED };
  if (err.code === 'busy' || err.code === 'rate_limited' || err.status === 0 || err.status >= 500) return { kind: 'retry', message: err.message };
  if (err.code === 'conflict') return { kind: 'conflict', message: err.message };
  const fields: Record<string, string> = {};
  const others: string[] = [];
  for (const [id, message] of Object.entries(err.fields ?? {})) {
    if (inputs.includes(id)) fields[id] = message;
    else others.push(message);
  }
  if (err.code === 'invalid' && Object.keys(fields).length > 0) return { kind: 'fields', fields, others };
  const message = others.length > 0 ? others.join(' ') : err.message;
  return { kind: 'refused', message, stuck: previous?.kind === 'refused' && previous.message === message };
}

export const notSaved = (message: string): string => `Not saved. ${message}`;

/** True when the same save may be sent again on its own: it may work, or it was refused only once. */
export function maySendAgain(failure: SaveFailure): boolean {
  return failure.kind === 'retry' || (failure.kind === 'refused' && !failure.stuck);
}

/** True when the page should offer to fetch afresh: after a version conflict, or a refusal seen twice in a row. */
export function offersReload(failure: SaveFailure): boolean {
  return failure.kind === 'conflict' || (failure.kind === 'refused' && failure.stuck);
}

/** What a page that saves a whole form offers after its last save. */
export interface SaveOffer {
  /** The alert above the form, or null for none. */
  alert: string | null;
  /** Messages to show under the form's own inputs. */
  fields: Record<string, string>;
  /** Offer `Try again`, which repeats the same save. */
  tryAgain: boolean;
  /** Offer the page's reload (`Reload` for a record, `Reload the form` where there is no record to fetch). */
  reload: boolean;
  /** The inputs and the form's buttons take nothing until the reload. */
  lock: boolean;
}

/** The one place a form page turns its last failed save (or null after a success) into what it shows and offers. */
export function saveOffer(failure: SaveFailure | null): SaveOffer {
  const none: SaveOffer = { alert: null, fields: {}, tryAgain: false, reload: false, lock: false };
  if (failure === null) return none;
  switch (failure.kind) {
    case 'fields':
      return { ...none, alert: failure.others.length > 0 ? failure.others.join(' ') : null, fields: failure.fields };
    case 'retry':
      return { ...none, alert: notSaved(failure.message), tryAgain: true };
    case 'conflict':
      return { ...none, alert: failure.message, reload: true, lock: true };
    case 'refused':
      return { ...none, alert: failure.message, reload: offersReload(failure) };
  }
}
