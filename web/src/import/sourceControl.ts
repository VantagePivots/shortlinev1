import type { QueryClient } from '@tanstack/react-query';
import type { ImportCheckInput } from '@shortline/shared/import';
import { ApiFailure, refusedByServer } from '../api/client';
import { isSessionEnded } from '../auth/session';
import {
  checkImport, discardImport, importKey, readImportAgain, separatorOf, setImportSource, SOURCE_CHANGED, versionOf, type ImportCheckInputWithVersion,
  type ImportViewWithSeparator,
} from './api';
import { next, settled, starting, type Asked, type Effect, type Held, type SourceEvent, type SourceState } from './sourceState';

/** What a match belongs to: the source's version, the sheet, the first-line choice, the separator and the columns' names. */
export const sourceKey = (view: ImportViewWithSeparator): string =>
  JSON.stringify([view.sourceVersion ?? null, view.source.sheet, view.source.firstLineNames, separatorOf(view), view.source.columns]);
/** A view's source, as a page holds it. */
export const heldOf = (view: ImportViewWithSeparator): Held => ({ source: sourceKey(view), version: view.sourceVersion });

/**
 * A refusal the server stated in its own words: what was asked was not done. Anything else may have been. Unlike
 * `refusedByServer`, its 503 `busy` is left out: here it is a failure that may go through again, offered as such.
 */
const statedRefusal = (err: unknown): boolean => refusedByServer(err) && err.code !== 'busy';
/** What a check that passed says when the page holds another source than it was made for. */
const CHECKED_ANOTHER = new ApiFailure('conflict', SOURCE_CHANGED, undefined, 409);

/** What a drawn page lets the control do to it. */
export interface SourcePage {
  /** Makes the page's choices again for `view`; `announce` says it under the list, otherwise the source part says it. */
  adopt(view: ImportViewWithSeparator, announce: boolean): void;
  /** The read of the file again failed. */
  fileFailed(err: unknown): void;
  go(to: 'check' | 'choose'): void;
  /** Puts focus on the source part. */
  focus(): void;
}

/**
 * The one holder of an import's source state (`sourceState.ts`): it takes the events, and sends the requests the state
 * calls for. It outlives the page, so what is out or unknown when a page is left is still so when one is drawn again.
 */
export interface SourceControl {
  state(): SourceState;
  subscribe(listener: () => void): () => void;
  /** A page is drawn, its choices made for `held`; returns what to call when it is left. */
  attach(page: SourcePage, held: Held): () => void;
  /** A view is seen under the import's key. */
  seen(view: ImportViewWithSeparator): void;
  /** Reads the file again as asked; false when the state has no place for it. */
  ask(asked: Asked): boolean;
  tryAgain(): void;
  sessionBack(): void;
  /**
   * Check pressed on a page showing the source `shown`: when it may go out, `input` gives its body, sent with the
   * version of the source held; a failure is given to `failed` with whether the page still holds the source checked.
   */
  check(shown: string, input: () => ImportCheckInput, failed: (err: unknown, current: boolean) => void): void;
  /** Choose another file pressed. */
  discard(failed: (err: unknown) => void): void;
}

/** What an event brings with it for the effects it calls for. */
interface Given { view?: ImportViewWithSeparator; err?: unknown; input?: () => ImportCheckInput }

function makeControl(queryClient: QueryClient, importId: string, held: Held, keep: () => void, drop: () => void): SourceControl {
  let state = starting(held);
  let page: SourcePage | null = null;
  const listeners = new Set<() => void>();
  // What the page that sent the check or discard now out asked to be told of its failure.
  let checkFailed: ((err: unknown, current: boolean) => void) | null = null;
  let discardFailed: ((err: unknown) => void) | null = null;

  function dispatch(event: SourceEvent, given: Given = {}): Promise<void> {
    const step = next(state, event);
    if (step.state !== state) {
      state = step.state;
      for (const listener of [...listeners]) listener();
      // An answer that leaves nothing out or unknown, with no page drawn: there is nothing left to remember.
      if (!page && settled(state)) drop();
    }
    return run(step.effects, given);
  }

  /** Does what a step calls for, in order; what follows a read of the import waits until that read has been taken. */
  async function run(effects: Effect[], given: Given): Promise<void> {
    for (const effect of effects) {
      switch (effect.do) {
        case 'readFile': void readFile(effect.asked); break;
        case 'readImport': await readImport(); break;
        case 'check': if (given.input) void sendCheck({ ...versionOf(effect.version), ...given.input() }); break;
        case 'discard': void sendDiscard(); break;
        case 'adopt': if (given.view) page?.adopt(given.view, effect.announce); break;
        case 'keep': if (given.view) queryClient.setQueryData(importKey(importId), given.view); break;
        case 'forget':
          queryClient.removeQueries({ queryKey: importKey(importId) });
          drop();
          break;
        case 'go': page?.go(effect.to); break;
        case 'focus': page?.focus(); break;
        case 'report':
          if (effect.of === 'check') checkFailed?.(given.err ?? CHECKED_ANOTHER, effect.current);
          else if (effect.of === 'file') page?.fileFailed(given.err);
          else discardFailed?.(given.err);
          break;
      }
    }
  }

  /**
   * The state follows the view now under the import's key, before a press or an answer that is judged by the source the
   * page holds: a view can be put there and the next thing dealt with before any page has drawn it.
   */
  function catchUp() {
    const view = queryClient.getQueryData<ImportViewWithSeparator>(importKey(importId));
    if (view) seen(view);
  }
  function seen(view: ImportViewWithSeparator) {
    void dispatch({ type: 'viewArrived', ...heldOf(view) }, { view });
  }

  async function readFile(asked: Asked) {
    const input = { sheet: asked.sheet, firstLineNames: asked.firstLineNames, ...(asked.separator !== null ? { separator: asked.separator } : {}) };
    let answer: ImportViewWithSeparator;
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
    const fresh = await readImportAgain(queryClient, importId);
    if (fresh) await dispatch({ type: 'importRead', ...heldOf(fresh) }, { view: fresh });
    else await dispatch({ type: 'importFailed' });
  }

  async function sendCheck(input: ImportCheckInputWithVersion) {
    let answer: ImportViewWithSeparator;
    try {
      answer = await checkImport(importId, input);
    } catch (err) {
      catchUp();
      const conflict = err instanceof ApiFailure && err.code === 'conflict';
      void dispatch({ type: conflict ? 'checkConflict' : statedRefusal(err) && !isSessionEnded(err) ? 'checkRefused' : 'checkFailed' }, { err });
      return;
    }
    // A read of the import still out would put the import as it was back over the answer.
    await queryClient.cancelQueries({ queryKey: importKey(importId) });
    catchUp();
    void dispatch({ type: 'checkPassed' }, { view: answer });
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

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    attach(drawn, made) {
      page = drawn;
      keep();
      void dispatch({ type: 'mounted', ...made });
      return () => {
        if (page === drawn) page = null;
        void dispatch({ type: 'left' });
        if (!page && settled(state)) drop();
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
    check(shown, input, failed) {
      // A source that arrived and is not yet drawn is taken first: the press was for what the page showed.
      catchUp();
      const before = state;
      void dispatch({ type: 'checkPressed', shown }, { input });
      if (state !== before) checkFailed = failed;
    },
    discard(failed) {
      const before = state;
      void dispatch({ type: 'discardPressed' });
      if (state !== before) discardFailed = failed;
    },
  };
}

/** The controls of each client's imports, kept only while a page is drawn or something is out or unknown. */
const controls = new WeakMap<QueryClient, Map<string, SourceControl>>();

/** The control of the import `view` is of: the one already kept for it, or a new one that starts sure of the view's source. */
export function sourceControl(queryClient: QueryClient, view: ImportViewWithSeparator): SourceControl {
  let ofClient = controls.get(queryClient);
  if (!ofClient) {
    ofClient = new Map();
    controls.set(queryClient, ofClient);
  }
  const kept = ofClient.get(view.id);
  if (kept) return kept;
  const all = ofClient;
  const control: SourceControl = makeControl(queryClient, view.id, heldOf(view),
    () => { all.set(view.id, control); },
    () => { if (all.get(view.id) === control) all.delete(view.id); });
  all.set(view.id, control);
  return control;
}
