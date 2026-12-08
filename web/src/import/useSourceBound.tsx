import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import type { ImportView } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { ARRIVED } from '../reading';
import { importCheckPage, importFailureText, importGone, importKey, importStartPage, NOTHING_ADDED, runKey, type CheckBody, type ImportPlace } from './api';
import { REMATCHED } from './ImportSource';
import type { Unread } from './reading';
import { draftSource, sourceControl, sourceKey, type SourcePage } from './sourceControl';
import { clearDraft, readDraft, writeDraft } from './draft';
import { runUnsureState, settleRunUnsure, subscribeRunUnsure } from './kept';
import { inDoubt, mayCheck, type Asked } from './sourceState';

/** Said when the file was read again and some of the person's own choices were kept. */
export const KEPT = 'The file was read again. Your choices are kept for columns with the same name; check the others.';

/** Where `Choose another file` goes: choosing a file again for the same table, or the same app's new table. */
export const placeOf = (view: ImportView): ImportPlace =>
  (view.target.kind === 'table' ? { tableId: view.target.tableId } : { appId: view.appId });

/** A refusal's words: the messages it gives for the request's own values when it gives any, else its message. */
function refusalText(err: unknown): string {
  const fields = err instanceof ApiFailure ? Object.values(err.fields ?? {}) : [];
  return fields.length > 0 ? fields.join(' ') : importFailureText(err);
}

/** What a page made for one source of the file holds about it: the source's key and version, and its columns' names. */
export interface SourceBound { source: string; version: number; columns: readonly string[] }

/** How a page's own state is made for a source, made again for another, and judged; what it asks before it is left. */
export interface SourceBoundWays<S extends SourceBound> {
  /** The view's own proposal, for its source. */
  make(view: ImportView): S;
  /** The state for the view's source, made from one for another; `kept` says whether any of the person's own changes was kept. */
  remake(previous: S, view: ImportView): { made: S; kept: boolean };
  /** The state was made again for another source: what the page said about the old one (messages, its alert) goes. */
  onAdopt(): void;
  /** Whether the person changed anything, so leaving asks `leaveQuestion` first, and the tab keeps `choices` of it. */
  dirty(state: S): boolean;
  /**
   * What the person chose in the state, made for the view's source, as the tab keeps it (`draft.ts`): nothing of the file
   * itself (no column's name, cell or file name), only what she changed.
   */
  choices(state: S, view: ImportView): unknown;
  /** The state for the view's source with the choices the tab kept for it; null when they do not fit the view as it is. */
  restore(view: ImportView, choices: unknown): S | null;
  leaveQuestion: string;
  /**
   * A check failed: whichever page sent it, this one says it (a page drawn while an earlier visit's check is out takes
   * it over). `stillCurrent` says the state is still the one the check was made for.
   */
  checkFailed(err: unknown, stillCurrent: boolean): void;
  /** Letting the import go failed. */
  discardFailed(err: unknown): void;
}

/**
 * A page's state tied to the source of the file it was made for, as both an import's pages hold it. What the page may do
 * about the source is the import's source state (`sourceState.ts`, held by its control); this wires the page to it.
 * - However another source came under the import's key (the page's own read of the file, or anywhere else), the state is
 *   made again for it (`remake`), once, and said: in the line under the list (`notice`) for a source from elsewhere, in
 *   the source part for the page's own read.
 * - `put` changes the state ahead of the draw, so an answer dealt with before the page draws again is made from the latest.
 * - `check` sends a check of the state as it now stands with its source's version, when the source state lets one out.
 *   Passed, its answer is put under the import's key and the page goes to the check. A failure is given to the page's
 *   `checkFailed` with whether the state is still the one the check was made for, so messages about its places are put
 *   only then.
 * - `chooseAnother` lets the import go and goes back to choosing a file.
 * - The import's run (`runKey`, sent from its check page) is told to the source state as it stands: out while its
 *   mutation is, not known while the store of unsure runs says so (`markRunUnsure`), else none. The state then holds
 *   everything from the first draw; a read of the import since the run's end was found not known settles it.
 * - Leaving after a change asks first (`prompt`), and so does `chooseAnother`, which also asks while the import holds a
 *   check; a check that passed goes through unasked.
 * `unread` is a read of the import that failed over the view drawn, which the source part says with Try again.
 */
export function useSourceBound<S extends SourceBound>(view: ImportView, ways: SourceBoundWays<S>, unread: Unread | null) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { sessionEnded, me } = useAuth();
  const by = me?.userId ?? null;
  const control = sourceControl(queryClient, view);
  const source = useSyncExternalStore(control.subscribe, control.state);
  const runPending = useIsMutating({ mutationKey: runKey(view.id) }) > 0;
  const runDoubt = useSyncExternalStore(subscribeRunUnsure, () => runUnsureState(queryClient, view.id));
  const latestWays = useRef(ways);
  latestWays.current = ways;
  // Choices the tab kept for this source (a reload, or a tab the phone dropped) come back; any that no longer fit go.
  const [state, setState] = useState(() => {
    const kept = by === null ? undefined : readDraft(view.id, by, draftSource(view));
    const restored = kept === undefined ? null : ways.restore(view, kept);
    if (kept !== undefined && restored === null) clearDraft(view.id);
    return restored ?? ways.make(view);
  });
  // The state as last made, ahead of the draw when an answer is dealt with before the page draws again.
  const current = useRef(state);
  const put = (change: (all: S) => S) => {
    current.current = change(current.current);
    setState(current.current);
  };
  // What the last change of source said.
  const lastRead = useRef(REMATCHED);
  // The line under the list. Each is a new piece of text, so the same words are said again.
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const say = (text: string) => setNotice((last) => ({ text, n: (last?.n ?? 0) + 1 }));
  // The source part: what its own last read of the file came to, and the words of one that failed.
  const [said, setSaid] = useState('');
  const [refusal, setRefusal] = useState<{ message: string; n: number } | null>(null);
  const refusals = useRef(0);
  const tick = useRef<HTMLInputElement>(null);
  const leave = useLeaveGuard(ways.dirty(state), ways.leaveQuestion);
  // The tab keeps what the person chose as it changes, and forgets it once there is nothing of theirs to keep. A state
  // not yet made again for the view's source is kept once it has been.
  // Only a change of the state writes: an answer that leaves the page (a check that passed) has forgotten them already.
  const latestView = useRef(view);
  latestView.current = view;
  useEffect(() => {
    const now = latestView.current;
    if (!latestWays.current.dirty(state)) clearDraft(now.id);
    else if (by !== null && state.source === sourceKey(now)) writeDraft(now.id, by, draftSource(now), latestWays.current.choices(state, now));
  }, [state, view.id, by]);

  // A request answered that the import is not there: the import is read, and the page turns to say it is no longer kept.
  const goneFrom = (err: unknown) => {
    if (importGone(err)) void queryClient.invalidateQueries({ queryKey: importKey(view.id) });
  };

  // The page as the control acts on it: always as last drawn.
  const page = useRef<SourcePage>(null);
  page.current = {
    adopt(next, announce) {
      if (current.current.source !== sourceKey(next)) {
        const { made, kept } = ways.remake(current.current, next);
        put(() => made);
        lastRead.current = kept ? KEPT : REMATCHED;
        ways.onAdopt();
        if (announce) say(lastRead.current);
        else setNotice(null);
      }
      // Said once: under the list for a source from elsewhere, by the source part for its own read.
      setSaid(announce ? '' : lastRead.current);
    },
    fileFailed(err) {
      goneFrom(err);
      refusals.current += 1;
      setRefusal({ message: refusalText(err), n: refusals.current });
    },
    checkFailed(err, stillCurrent) {
      goneFrom(err);
      latestWays.current.checkFailed(err, stillCurrent);
    },
    discardFailed(err) {
      latestWays.current.discardFailed(err);
    },
    go(to) {
      leave.allowLeave();
      navigate(to === 'check' ? importCheckPage(view.id) : importStartPage(placeOf(view)), { state: ARRIVED });
    },
    focus() {
      tick.current?.focus();
    },
  };

  // The run, as it stands, before the page is painted: so a first draw already holds what it must.
  useLayoutEffect(() => control.runIs(runPending ? 'out' : runDoubt !== undefined ? 'unsure' : 'none'), [control, runPending, runDoubt]);
  // A read of the import since the run's end was found not known says what became of it: the doubt ends. One that finds
  // it neither imported nor running says so in the source part, once, as the check page does: nothing was added.
  useEffect(() => {
    if (runDoubt !== 'read' || !settleRunUnsure(queryClient, view.id)) return;
    const now = queryClient.getQueryData<ImportView>(importKey(view.id));
    if (now && now.state !== 'imported' && now.state !== 'importing') setSaid(NOTHING_ADDED);
  }, [runDoubt, queryClient, view.id]);
  // However another source came under the import's key, the state follows it, before the page is painted.
  useLayoutEffect(() => control.seen(view), [control, view]);
  // With the page's other effects, so a read of the import that a page drawn in doubt calls for is the one its own
  // first read of the import sends, not a second.
  useEffect(() => control.attach({
    adopt: (next, announce) => page.current?.adopt(next, announce),
    fileFailed: (err) => page.current?.fileFailed(err),
    checkFailed: (err, stillCurrent) => page.current?.checkFailed(err, stillCurrent),
    discardFailed: (err) => page.current?.discardFailed(err),
    go: (to) => page.current?.go(to),
    focus: () => page.current?.focus(),
  }, { source: current.current.source, version: current.current.version }), [control]);

  // A read that waits for the person to sign in again goes once they have: the session was seen ended, then not.
  const ended = useRef(false);
  useEffect(() => {
    if (sessionEnded) ended.current = true;
    else if (ended.current) {
      ended.current = false;
      control.sessionBack();
    }
  }, [sessionEnded, control]);

  function ask(asked: Asked) {
    if (!control.ask(asked)) return;
    setRefusal(null);
    setSaid('');
  }

  return {
    state, put, notice, say,
    sending: source.out?.what ?? null,
    /** The page does not know which source the server holds: Check waits for a read of the import. */
    inDoubt: inDoubt(source),
    /** The import's run is out. */
    importing: source.run === 'out',
    /** The source is not known, something is out, or a run is out or not known: the page's controls keep focus but take no change. */
    locked: !mayCheck(source),
    /** What the source part is given. */
    sourceProps: { source, said, refusal, unread, tick, onAsk: ask, onTryAgain: control.tryAgain },
    check(body: (made: S) => CheckBody) {
      control.check(state.source, () => body(current.current));
    },
    /**
     * Lets the import go and goes back to choosing a file for its place; one already gone counts as let go. It deletes
     * the server's copy, so it asks the leave question first whenever there is anything of the person's to lose: a choice
     * of her own on the page, or a check the import holds (the match she sent with it), even with nothing changed since.
     */
    chooseAnother() {
      if (!mayCheck(control.state())) return;
      leave.ask(() => control.discard(), view.check !== null);
    },
    prompt: leave.prompt,
  };
}
