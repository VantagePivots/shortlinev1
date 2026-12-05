import { useRef, useState } from 'react';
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

/** What a form editing one record says after a version conflict: Reload replaces what was typed. */
export const RECORD_CHANGED = 'This record was changed by someone else. Reload shows the saved record; what you typed will be replaced.';

/** Names in a sentence: `A`, `A and B`, `A, B and C`, or the first three and how many more. */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** What a page that saves a whole form offers after its last save. */
export interface SaveOffer {
  /** The alert above the form, or null for none. */
  alert: string | null;
  /** Messages to show under the form's own inputs. */
  fields: Record<string, string>;
  /** Offer `Try again`, which repeats the same save. */
  tryAgain: boolean;
  /**
   * Offer the page's reload (`Reload` for a record, `Reload the form` where there is no record to fetch), and which:
   * `replace` fetches the saved record and replaces what was typed (after a version conflict); `keep` fetches the form's
   * table and record again and keeps what was typed (after a refusal seen twice); false offers none.
   */
  reload: 'replace' | 'keep' | false;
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
      return { ...none, alert: RECORD_CHANGED, reload: 'replace', lock: true };
    case 'refused':
      return { ...none, alert: failure.message, reload: offersReload(failure) ? 'keep' : false };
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

/** Keeps a form page's failed save and when a refusal counts as the same one twice; the record page and the form pages share it. */
export function useSaveFailure(): SaveFailureState {
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  // Changed by edits without a render, so typing does not redraw the page.
  const last = useRef<SaveFailure | null>(null);
  return {
    failure,
    offer: saveOffer(failure),
    sending: () => setFailure(null),
    failed(err, inputs) {
      const next = saveFailure(err, inputs, last.current);
      last.current = next;
      setFailure(next);
      return saveOffer(next);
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
