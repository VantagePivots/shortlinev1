import type { CsvSeparator } from '@shortline/shared/import';

/**
 * What an import's page knows about the source the server holds for it, as one state changed by one function (`next`).
 * Everything the page lets a person do about the source (Check, Choose another file, reading the file again, Try again)
 * is worked out from this state and nothing else, so a check can go out only when the page knows which source the server
 * holds and nothing that could change it is out.
 */

/** A source as a page holds it: its key (version, sheet, first-line choice, separator and column names) and its version. */
export interface Held { source: string; version: number }

/** How the file is read, as the person asked for it. */
export interface Asked { sheet: number; firstLineNames: boolean; separator: CsvSeparator | null }

/**
 * A check or a discard that is out. A check keeps the source it was made for. `orphan` says every page of the import was
 * left since it went out, and none is drawn: its answer moves nobody and says nothing. A page drawn while it is out takes
 * it over, and is told its answer as if it had pressed.
 */
export type Out = { what: 'check'; source: string; orphan: boolean } | { what: 'discard'; orphan: boolean };

/**
 * The import's run, sent from its check page, as far as this page knows: none out (`none`), out (`out`), or ended with
 * an end not known (`unsure`: its answer was lost and the import could not be read). While it is anything but `none`
 * nothing about the source may change and nothing may be checked or let go.
 */
export type Run = 'none' | 'out' | 'unsure';

interface Common {
  /** The import's run. */
  run: Run;
  /** How many reads of the import have failed since the page stopped knowing the server's source; each is said once. */
  failed: number;
  /** The source the page's choices are made for, and its version. */
  source: string;
  version: number;
  /** The source last seen under the import's key, which a page's own read is ahead of until its answer is put there. */
  seen: string;
  out: Out | null;
}

/**
 * - `sure`: the page knows the source the server holds, and no read is out.
 * - `reading`: a read is out. `file` is the page's own read of the file again and `signIn` the same read waiting for the
 *   person to sign in again (both keep what was `asked`); `import` is a read of the import itself, `retried` when the
 *   person asked for it with Try again. `doubt` says an answer was lost before, so only a read's answer ends it.
 * - `unsure`: no read is out and the page does not know which source the server holds.
 */
type Knowing =
  | { phase: 'sure' }
  | { phase: 'reading'; read: 'file' | 'signIn'; asked: Asked; doubt: boolean }
  | { phase: 'reading'; read: 'import'; retried: boolean; doubt: boolean }
  | { phase: 'unsure' };

export type SourceState = Common & Knowing;

export type SourceEvent =
  /** A page is drawn for the import, its choices made for this source. */
  | ({ type: 'mounted' } & Held)
  /** The page is left. */
  | { type: 'left' }
  /** A view is seen under the import's key, however it got there. */
  | ({ type: 'viewArrived' } & Held)
  /** The person changed how the file is read. */
  | { type: 'fileAsked'; asked: Asked }
  /** The read of the file again was answered with the import as it now is. */
  | ({ type: 'fileRead' } & Held)
  /** It was refused in the server's own words (a 4xx): this read was not made. */
  | { type: 'fileRefused' }
  /** It failed with no such word: the file may have been read again all the same. */
  | { type: 'fileFailed' }
  /** It was answered by a session that ended: this read was not made, and goes again once signed in. */
  | { type: 'fileSessionEnded' }
  /** The person signed in again. */
  | { type: 'sessionBack' }
  /** Try again was pressed. */
  | { type: 'tryAgain' }
  /** The read of the import was answered. */
  | ({ type: 'importRead' } & Held)
  | { type: 'importFailed' }
  /** Check was pressed on a page showing the source `shown`. */
  | { type: 'checkPressed'; shown: string }
  /**
   * The check was answered: with the checked import; that the file was read again since (409); refused in the server's
   * own words (`refusedByServer`: a 4xx, a session that ended, or busy); or with no such word (lost, cut short, a page
   * that is not the server's).
   */
  | { type: 'checkPassed' }
  | { type: 'checkConflict' }
  | { type: 'checkRefused' }
  | { type: 'checkFailed' }
  /** Choose another file was pressed; its discard was answered (an import already gone counts), or failed. */
  | { type: 'discardPressed' }
  | { type: 'discarded' }
  | { type: 'discardFailed' }
  /** The import's run is out. */
  | { type: 'runOut' }
  /** The run ended and its end is known: the page settles by the view it is given. */
  | { type: 'runEnded' }
  /** The run ended and its end is not known. */
  | { type: 'runUnsure' }
  /** A read of the import ended the doubt about the run's end. */
  | { type: 'runSettled' };

/** What a step calls for, in order. Whatever follows `readImport` waits until that read has been taken. */
export type Effect =
  /** Send the read of the file again, for the source of this version. */
  | { do: 'readFile'; asked: Asked; version: number }
  /** Read the import, with a request of its own sent after any read already out is dropped. */
  | { do: 'readImport' }
  /** Send the check, made for this source and carrying its version. */
  | { do: 'check'; source: string; version: number }
  | { do: 'discard' }
  /** Make the page's choices again for the event's view; `announce` says it under the list, otherwise the source part does. */
  | { do: 'adopt'; announce: boolean }
  /** Put the answer's view under the import's key. */
  | { do: 'keep' }
  /** Forget the import. */
  | { do: 'forget' }
  /** Move on: to the check, or back to choosing a file. */
  | { do: 'go'; to: 'check' | 'choose' }
  /** Put focus on the source part (the Try again that held it is gone). */
  | { do: 'focus' }
  /** Say a failure: of the read of the file, of the discard, or of the check (`current`: the page still holds its source). */
  | { do: 'report'; of: 'file' | 'discard' }
  | { do: 'report'; of: 'check'; current: boolean };

export interface Step { state: SourceState; effects: Effect[] }

/** The state of a page that knows its source, with nothing out. */
export const starting = (held: Held): SourceState => ({ phase: 'sure', run: 'none', failed: 0, source: held.source, version: held.version, seen: held.source, out: null });

/** Whether the page does not know which source the server holds. */
export const inDoubt = (s: SourceState): boolean => s.phase === 'unsure' || (s.phase === 'reading' && s.doubt);
/** Check, Choose another file and the choices themselves: only when the source is known, nothing is out and no run is. */
export const mayCheck = (s: SourceState): boolean => s.phase === 'sure' && s.out === null && s.run === 'none';
/** A read (of the file another way, or Try again): whenever nothing is out and no run is, sure or not. */
export const mayRead = (s: SourceState): boolean => s.phase !== 'reading' && s.out === null && s.run === 'none';
/** The read of the import offered while a run's end is not known: whenever nothing else is out. */
export const mayReadRun = (s: SourceState): boolean => s.run === 'unsure' && s.phase !== 'reading' && s.out === null;
/** Nothing is out and nothing is unknown: there is nothing to remember once the page is left. */
export const settled = (s: SourceState): boolean => mayCheck(s);

const common = ({ run, failed, source, version, seen, out }: SourceState): Common => ({ run, failed, source, version, seen, out });
const sure = (s: SourceState, to: Partial<Common> = {}): SourceState => ({ ...common(s), ...to, failed: 0, phase: 'sure' });
const unsure = (s: SourceState, failed: number): SourceState => ({ ...common(s), failed, phase: 'unsure' });
const readingFile = (s: SourceState, read: 'file' | 'signIn', asked: Asked, doubt: boolean): SourceState =>
  ({ ...common(s), phase: 'reading', read, asked, doubt });
const readingImport = (s: SourceState, doubt: boolean, retried: boolean, to: Partial<Common> = {}): SourceState =>
  ({ ...common(s), ...to, phase: 'reading', read: 'import', retried, doubt });

/** The state after `event`, and what it calls for. An event the state has no place for changes nothing. */
export function next(s: SourceState, event: SourceEvent): Step {
  const stay: Step = { state: s, effects: [] };
  switch (event.type) {
    case 'mounted': {
      const here = { source: event.source, version: event.version, seen: event.source };
      // A read that still waits for someone to sign in again was asked for on a page since left: it was never made, and
      // is not sent from this one.
      const known = s.phase === 'reading' && s.read === 'signIn' ? (s.doubt ? unsure(s, s.failed) : sure(s)) : s;
      // A page drawn while the source is unknown reads the import before anything can be checked.
      if (known.phase === 'unsure') return { state: readingImport(known, true, false, here), effects: [{ do: 'readImport' }] };
      // A check or discard an earlier visit sent is taken over by this page: its answer moves it or is said on it.
      const out = known.out?.orphan ? { ...known.out, orphan: false } : known.out;
      return { state: { ...known, ...here, out }, effects: [] };
    }
    case 'left':
      // A read that waited for the person to sign in again was never made, and nobody is there to send it.
      if (s.phase === 'reading' && s.read === 'signIn') return { state: s.doubt ? unsure(s, s.failed) : sure(s), effects: [] };
      if (!s.out || s.out.orphan) return stay;
      return { state: { ...s, out: { ...s.out, orphan: true } }, effects: [] };
    case 'viewArrived':
      if (event.source === s.seen) return stay;
      if (event.source === s.source) return { state: { ...s, seen: event.source }, effects: [] };
      // It changes what the page holds, never what the page knows: a view may be older than a read that is out.
      return { state: { ...s, seen: event.source, source: event.source, version: event.version }, effects: [{ do: 'adopt', announce: true }] };
    case 'fileAsked':
      if (!mayRead(s)) return stay;
      return { state: readingFile(s, 'file', event.asked, inDoubt(s)), effects: [{ do: 'readFile', asked: event.asked, version: s.version }] };
    case 'fileRead':
      if (s.phase !== 'reading' || s.read !== 'file') return stay;
      // The answer is the import whole, at the source the server now holds.
      return { state: sure(s, { source: event.source, version: event.version }), effects: [{ do: 'adopt', announce: false }, { do: 'keep' }] };
    case 'fileRefused':
      if (s.phase !== 'reading' || s.read !== 'file') return stay;
      // This read was not made; one before it, unanswered, may have been.
      if (s.doubt) return { state: readingImport(s, true, false), effects: [{ do: 'report', of: 'file' }, { do: 'readImport' }] };
      return { state: sure(s), effects: [{ do: 'report', of: 'file' }] };
    case 'fileFailed':
      if (s.phase !== 'reading' || s.read !== 'file') return stay;
      return { state: readingImport(s, true, false), effects: [{ do: 'report', of: 'file' }, { do: 'readImport' }] };
    case 'fileSessionEnded':
      if (s.phase !== 'reading' || s.read !== 'file') return stay;
      return { state: readingFile(s, 'signIn', s.asked, s.doubt), effects: [] };
    case 'sessionBack':
      // While a run is out or its end is not known, a read of the file that waited for the sign-in is not made: it is
      // dropped as on leaving.
      if (s.run !== 'none' && s.phase === 'reading' && s.read === 'signIn') return { state: s.doubt ? unsure(s, s.failed) : sure(s), effects: [] };
      // A read of the import that the ended session refused left the page unsure: it is made again, as Try again would.
      if (s.phase === 'unsure') return { state: readingImport(s, true, true), effects: [{ do: 'readImport' }] };
      if (s.phase !== 'reading' || s.read !== 'signIn') return stay;
      return { state: readingFile(s, 'file', s.asked, s.doubt), effects: [{ do: 'readFile', asked: s.asked, version: s.version }] };
    case 'tryAgain':
      // Try again in the source part, or the read offered while the run's end is not known.
      if (!mayRead(s) && !mayReadRun(s)) return stay;
      return { state: readingImport(s, inDoubt(s), true), effects: [{ do: 'readImport' }] };
    case 'importRead': {
      if (s.phase !== 'reading' || s.read !== 'import') return stay;
      const effects: Effect[] = [];
      if (event.source !== s.source) effects.push({ do: 'adopt', announce: true });
      if (s.retried) effects.push({ do: 'focus' });
      return { state: sure(s, { source: event.source, version: event.version, seen: event.source }), effects };
    }
    case 'importFailed':
      if (s.phase !== 'reading' || s.read !== 'import') return stay;
      return { state: s.doubt ? unsure(s, s.failed + 1) : sure(s), effects: [] };
    case 'checkPressed':
      // A press on a page that showed another source than the one now held was not a press for this one.
      if (!mayCheck(s) || event.shown !== s.source) return stay;
      return { state: { ...s, out: { what: 'check', source: s.source, orphan: false } }, effects: [{ do: 'check', source: s.source, version: s.version }] };
    case 'checkPassed': {
      if (s.out?.what !== 'check') return stay;
      const { orphan } = s.out;
      if (s.out.source === s.source) return { state: { ...s, out: null }, effects: [{ do: 'keep' }, ...(orphan ? [] : [{ do: 'go', to: 'check' } as const])] };
      // The check was of a source the page no longer holds: its answer is not put over the newer view. The server took a
      // check for the older source, so which one it holds is read from the import.
      return { state: readingImport(s, true, false, { out: null }), effects: [{ do: 'readImport' }, ...(orphan ? [] : [{ do: 'report', of: 'check', current: false } as const])] };
    }
    case 'checkConflict': {
      if (s.out?.what !== 'check') return stay;
      // The server holds another source than the check was made for.
      return { state: readingImport(s, true, false, { out: null }), effects: [{ do: 'readImport' }, ...(s.out.orphan ? [] : [{ do: 'report', of: 'check', current: false } as const])] };
    }
    case 'checkRefused': {
      // The server said in its own words that it did not check: nothing changed there.
      if (s.out?.what !== 'check') return stay;
      return { state: { ...s, out: null }, effects: s.out.orphan ? [] : [{ do: 'report', of: 'check', current: s.out.source === s.source }] };
    }
    case 'checkFailed': {
      // No such word (an answer lost, cut short, or a page that is not the server's): the check may have been made, so
      // which source the server holds is read before anything else can go out.
      if (s.out?.what !== 'check') return stay;
      const current = s.out.source === s.source;
      return { state: readingImport(s, true, false, { out: null }), effects: [{ do: 'readImport' }, ...(s.out.orphan ? [] : [{ do: 'report', of: 'check', current } as const])] };
    }
    case 'discardPressed':
      if (!mayCheck(s)) return stay;
      return { state: { ...s, out: { what: 'discard', orphan: false } }, effects: [{ do: 'discard' }] };
    case 'discarded':
      if (s.out?.what !== 'discard') return stay;
      return { state: { ...s, out: null }, effects: [{ do: 'forget' }, ...(s.out.orphan ? [] : [{ do: 'go', to: 'choose' } as const])] };
    case 'discardFailed':
      if (s.out?.what !== 'discard') return stay;
      return { state: { ...s, out: null }, effects: s.out.orphan ? [] : [{ do: 'report', of: 'discard' }] };
    // The run changes only the run: what the page knows of the source, and what is out, stay as they are.
    case 'runOut':
      return s.run === 'out' ? stay : { state: { ...s, run: 'out' }, effects: [] };
    case 'runEnded':
      return s.run === 'out' ? { state: { ...s, run: 'none' }, effects: [] } : stay;
    case 'runUnsure':
      return s.run === 'unsure' ? stay : { state: { ...s, run: 'unsure' }, effects: [] };
    case 'runSettled':
      return s.run === 'unsure' ? { state: { ...s, run: 'none' }, effects: [] } : stay;
  }
}
