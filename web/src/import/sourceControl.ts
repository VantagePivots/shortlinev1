import type { QueryClient } from '@tanstack/react-query';
import { IMPORT_MESSAGES, type ImportCheckInput, type ImportView } from '@shortline/shared/import';
import { ApiFailure, refusedByServer } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { checkImport, discardImport, importKey, readImportAgain, separatorOf, setImportSource, type CheckBody } from './api';
import { clearDraft } from './draft';
import { sameImport, whenImportOver } from './kept';
import { next, settled, starting, type Asked, type Effect, type Held, type Run, type SourceEvent, type SourceState } from './sourceState';

/** What a match belongs to: the source's version, the sheet, the first-line choice, the separator and the columns' names. */
export const sourceKey = (view: ImportView): string =>
  JSON.stringify([view.sourceVersion, view.source.sheet, view.source.firstLineNames, separatorOf(view), view.source.columns]);
/**
 * The reading of the file the tab keeps a person's choices for (`draft.ts`): the source's version, the sheet, the
 * first-line choice and the separator, and nothing of the file itself. The version is raised by every new reading, so it
 * names the same source as `sourceKey` does.
 */
export const draftSource = (view: ImportView): string =>
  JSON.stringify([view.sourceVersion, view.source.sheet, view.source.firstLineNames, separatorOf(view)]);
/** A view's source, as a page holds it. */
export const heldOf = (view: ImportView): Held => ({ source: sourceKey(view), version: view.sourceVersion });

/**
 * A refusal the server stated in its own words: what was asked was not done. Anything else may have been. Unlike
 * `refusedByServer`, its 503 `busy` is left out: here it is a failure that may go through again, offered as such.
 */
const statedRefusal = (err: unknown): boolean => refusedByServer(err) && err.code !== 'busy';
/** What a check that passed says when the page holds another source than it was made for. */
const CHECKED_ANOTHER = new ApiFailure('conflict', IMPORT_MESSAGES.sourceChanged, undefined, 409);

/** What a drawn page lets the control do to it. */
export interface SourcePage {
  /** Makes the page's choices again for `view`; `announce` says it under the list, otherwise the source part says it. */
  adopt(view: ImportView, announce: boolean): void;
  /** The read of the file again failed. */
  fileFailed(err: unknown): void;
  /** The check failed; `current` says the page still holds the source it was made for. */
  checkFailed(err: unknown, current: boolean): void;
  /** Letting the import go failed. */
  discardFailed(err: unknown): void;
  go(to: 'check' | 'choose'): void;
  /** Puts focus on the source part. */
  focus(): void;
}

/**
 * The one holder of an import's source state (`sourceState.ts`): it takes the events, and sends the requests the state
 * calls for. It outlives the page, so what is out or unknown when a page is left is still so when one is drawn again. It
 * does not outlive the import's query (`whenImportOver`): once that leaves the cache (a clear when someone signs out or
 * in), or the import is imported or gone, the control is dropped, and an answer that lands after writes nothing and
 * moves nobody.
 */
export interface SourceControl {
  state(): SourceState;
  subscribe(listener: () => void): () => void;
  /** A page is drawn, its choices made for `held`; returns what to call when it is left. */
  attach(page: SourcePage, held: Held): () => void;
  /** A view is seen under the import's key. */
  seen(view: ImportView): void;
  /** Reads the file again as asked; false when the state has no place for it. */
  ask(asked: Asked): boolean;
  tryAgain(): void;
  sessionBack(): void;
  /**
   * Check pressed on a page showing the source `shown`: when it may go out, `input` gives its body, sent with the
   * version of the source held; a failure is given to the pages drawn, with whether they still hold the source checked.
   */
  check(shown: string, input: () => CheckBody): void;
  /** Choose another file pressed. */
  discard(): void;
  /** What the page knows of the import's run: none out, out, or ended with an end not known. */
  runIs(run: Run): void;
}

/** What an event brings with it for the effects it calls for. */
interface Given { view?: ImportView; err?: unknown; input?: () => CheckBody }

/** Where a control is kept: `keep` and `release` put it in and take it out of its client's map; `dead` says its import left the cache. */
interface Kept { keep(): void; release(): void; dead(): boolean }

function makeControl(queryClient: QueryClient, importId: string, held: Held, kept: Kept): { control: SourceControl; died(): void } {
  let state = starting(held);
  // The pages drawn, in the order they were drawn: each makes its own choices again and says a failure; the last drawn
  // moves and takes focus. The import's pages are left (`left`) only when none is drawn.
  const pages: SourcePage[] = [];
  const latest = (): SourcePage | undefined => pages[pages.length - 1];
  const listeners = new Set<() => void>();

  function dispatch(event: SourceEvent, given: Given = {}): Promise<void> {
    // A dead control takes nothing more: its import is no longer in the cache it belonged to.
    if (kept.dead()) return Promise.resolve();
    const step = next(state, event);
    if (step.state !== state) {
      state = step.state;
      for (const listener of [...listeners]) listener();
      // An answer that leaves nothing out or unknown, with no page drawn: there is nothing left to remember.
      if (pages.length === 0 && settled(state)) kept.release();
    }
    return run(step.effects, given);
  }

  /** Does what a step calls for, in order; what follows a read of the import waits until that read has been taken. */
  async function run(effects: Effect[], given: Given): Promise<void> {
    // The control's own forgetting drops it; what that step calls for after it (going back to choosing) still goes.
    let forgot = false;
    for (const effect of effects) {
      // Dead meanwhile (a clear while a read was waited on): nothing is written, sent or said.
      if (kept.dead() && !forgot) return;
      switch (effect.do) {
        case 'readFile': void readFile(effect.asked, effect.version); break;
        case 'readImport': await readImport(); break;
        case 'check': if (given.input) void sendCheck({ ...given.input(), sourceVersion: effect.version }); break;
        case 'discard': void sendDiscard(); break;
        case 'adopt': if (given.view) for (const page of [...pages]) page.adopt(given.view, effect.announce); break;
        case 'keep': if (given.view) queryClient.setQueryData(importKey(importId), given.view); break;
        case 'forget':
          forgot = true;
          clearDraft(importId);
          kept.release();
          queryClient.removeQueries({ queryKey: importKey(importId) });
          break;
        case 'go': latest()?.go(effect.to); break;
        case 'focus': latest()?.focus(); break;
        case 'report':
          for (const page of [...pages]) {
            if (effect.of === 'check') page.checkFailed(given.err ?? CHECKED_ANOTHER, effect.current);
            else if (effect.of === 'file') page.fileFailed(given.err);
            else page.discardFailed(given.err);
          }
          break;
      }
    }
  }

  /**
   * The state follows the view now under the import's key, before a press or an answer that is judged by the source the
   * page holds: a view can be put there and the next thing dealt with before any page has drawn it.
   */
  function catchUp() {
    const view = queryClient.getQueryData<ImportView>(importKey(importId));
    if (view) seen(view);
  }
  function seen(view: ImportView) {
    void dispatch({ type: 'viewArrived', ...heldOf(view) }, { view });
  }

  async function readFile(asked: Asked, version: number) {
    const input = {
      sheet: asked.sheet, firstLineNames: asked.firstLineNames, ...(asked.separator !== null ? { separator: asked.separator } : {}), sourceVersion: version,
    };
    let answer: ImportView;
    try {
      answer = await setImportSource(importId, input);
    } catch (err) {
      void dispatch({ type: isSessionEnded(err) ? 'fileSessionEnded' : statedRefusal(err) ? 'fileRefused' : 'fileFailed' }, { err });
      return;
    }
    // A read of the import still out would put the source it had back over this one.
    await queryClient.cancelQueries({ queryKey: importKey(importId) });
    void dispatch({ type: 'fileRead', ...heldOf(answer) }, { view: answer });
  }

  async function readImport() {
    if (kept.dead()) return;
    const fresh = await readImportAgain(queryClient, importId, sameImport(queryClient, importId));
    if (fresh) await dispatch({ type: 'importRead', ...heldOf(fresh) }, { view: fresh });
    else await dispatch({ type: 'importFailed' });
  }

  async function sendCheck(input: ImportCheckInput) {
    let answer: ImportView;
    try {
      answer = await checkImport(importId, input);
    } catch (err) {
      catchUp();
      // Only the server's own refusal (a session that ended and busy among them) says the check was not made. A 503 busy is
      // a refusal here (nothing was checked; Check is free again with its words), where for the re-read it is a failure.
      const refused = refusedByServer(err);
      void dispatch({ type: refused && err.code === 'conflict' ? 'checkConflict' : refused ? 'checkRefused' : 'checkFailed' }, { err });
      return;
    }
    // A read of the import still out would put the import as it was back over the answer.
    await queryClient.cancelQueries({ queryKey: importKey(importId) });
    catchUp();
    // A check of the source held takes the choices the tab kept: the import holds them now.
    const tookChoices = !kept.dead() && state.out?.what === 'check' && state.out.source === state.source;
    void dispatch({ type: 'checkPassed' }, { view: answer });
    if (tookChoices) clearDraft(importId);
  }

  async function sendDiscard() {
    try {
      await discardImport(importId);
    } catch (err) {
      // One already gone counts as let go.
      if (!(err instanceof ApiFailure && err.code === 'not_found')) {
        void dispatch({ type: 'discardFailed' }, { err });
        return;
      }
    }
    void dispatch({ type: 'discarded' });
  }

  const control: SourceControl = {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    attach(drawn, made) {
      pages.push(drawn);
      kept.keep();
      void dispatch({ type: 'mounted', ...made });
      return () => {
        const at = pages.indexOf(drawn);
        if (at >= 0) pages.splice(at, 1);
        if (pages.length > 0) return;
        void dispatch({ type: 'left' });
        if (settled(state)) kept.release();
      };
    },
    seen,
    ask(asked) {
      const before = state;
      void dispatch({ type: 'fileAsked', asked });
      return state !== before;
    },
    tryAgain() {
      void dispatch({ type: 'tryAgain' });
    },
    sessionBack() {
      void dispatch({ type: 'sessionBack' });
    },
    check(shown, input) {
      // A source that arrived and is not yet drawn is taken first: the press was for what the page showed.
      catchUp();
      void dispatch({ type: 'checkPressed', shown }, { input });
    },
    discard() {
      void dispatch({ type: 'discardPressed' });
    },
    runIs(run) {
      if (run === state.run) return;
      const event: SourceEvent['type'] = run === 'out' ? 'runOut' : run === 'unsure' ? 'runUnsure' : state.run === 'out' ? 'runEnded' : 'runSettled';
      void dispatch({ type: event } as SourceEvent);
    },
  };
  return {
    control,
    // The pages drawn from it draw again, and take a new control: they then show what a first draw would.
    died() {
      state = { ...state };
      for (const listener of [...listeners]) listener();
    },
  };
}

/**
 * The controls of each client's imports, kept only while a page is drawn or something is out or unknown, and only while
 * the import's query is in that client's cache.
 */
const controls = new WeakMap<QueryClient, Map<string, SourceControl>>();

/** The control of the import `view` is of: the one already kept for it, or a new one that starts sure of the view's source. */
export function sourceControl(queryClient: QueryClient, view: ImportView): SourceControl {
  let ofClient = controls.get(queryClient);
  if (!ofClient) {
    ofClient = new Map();
    controls.set(queryClient, ofClient);
  }
  const found = ofClient.get(view.id);
  if (found) return found;
  const all = ofClient;
  let dead = false;
  // While it is kept it listens for its import leaving the cache (or being over): then it is let go, and acts on nothing
  // more. Released, it listens no longer, so nothing of it stays behind.
  let stop: (() => void) | null = null;
  const release = () => {
    stop?.();
    stop = null;
    if (all.get(view.id) === control) all.delete(view.id);
  };
  const keep = () => {
    if (dead) return;
    all.set(view.id, control);
    stop ??= whenImportOver(queryClient, view.id, () => {
      dead = true;
      release();
      made.died();
    });
  };
  const made = makeControl(queryClient, view.id, heldOf(view), { keep, release, dead: () => dead });
  const control = made.control;
  keep();
  return control;
}
