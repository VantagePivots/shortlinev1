import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import type { FieldDef, LinkRef, LinkValue, Page, RecordDto } from '@shortline/shared';
import { api } from '../api/client';
import { RetryButton } from './RetryButton';
import { recordsPath } from './useRecords';
import { namesWithNumbers } from './values';

interface Props {
  /** A link field; its config names the table to search. */
  field: FieldDef;
  /**
   * The record linked, or null. A value with no label names a record that is no longer there: the search box is shown, with
   * Clear beside it so the value can be emptied without choosing another record.
   */
  value: LinkValue | LinkRef | null;
  /** Accessible name of the whole picker. */
  label: string;
  error?: string | undefined;
  /**
   * Set (as a new object each time) when the last save of this value failed; with `retry` the same value may be sent again.
   * With `saving`, a newer save is still out: Try saving again waits for it, and the picker says so.
   */
  failure?: { retry: boolean; saving?: boolean } | undefined;
  onCommit(value: LinkValue | null): void;
  /** The value is required where the picker is used (a form's required field): the search box says so to assistive technology. */
  required?: boolean;
  /**
   * The picker stays exactly as it is and takes no change (a form while its save is out): no search opens, and Change,
   * Clear and the results do nothing. Its controls say they are unavailable (`aria-disabled`, which keeps focus).
   */
  readOnly?: boolean;
  /**
   * Escape with the search closed: the holder goes back to the saved value (the grid's cells). Returns whether it did; it
   * keeps the value while a save of it is out or its record is locked.
   */
  onDiscard?: () => boolean;
  /**
   * The id of a message drawn outside the picker (its holder's), which then describes its search box, Change and the
   * Clear of a value whose record is gone, so the control that has focus says it (and the group around them does not say
   * it again).
   */
  describedBy?: string | undefined;
}

/** The results so far for one search text: the pages loaded, the cursor to the next page, and how fetching that page went. */
type Found = { items: RecordDto[]; nextCursor: string | null; query: string; more?: 'loading' | 'failed' };
type Results = Found | { failed: true } | null;
type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

const DEBOUNCE_MS = 250;
const EDGE = 8;

function searchPath(targetTableId: string, text: string, cursor: string | null = null): string {
  const query = new URLSearchParams({ limit: '20', sort: 'id', dir: 'asc' });
  if (text.trim() !== '') query.set('search', text.trim());
  if (cursor !== null) query.set('cursor', cursor);
  return `${recordsPath(targetTableId)}?${query.toString()}`;
}

/** Where the open list goes: fixed to the screen so no scrolling box clips it, kept inside the visible width, above the input when there is no room below. */
function placeBelow(box: DOMRect): Place {
  const view = window.visualViewport;
  const width = view?.width ?? window.innerWidth;
  const top = view?.offsetTop ?? 0;
  const height = view?.height ?? window.innerHeight;
  const left0 = view?.offsetLeft ?? 0;
  const listWidth = Math.min(Math.max(box.width, 260), width - 2 * EDGE);
  const left = Math.min(Math.max(box.left, left0 + EDGE), left0 + width - listWidth - EDGE);
  const below = top + height - box.bottom - EDGE;
  const above = box.top - top - EDGE;
  if (below < 160 && above > below) return { left, width: listWidth, maxHeight: Math.min(280, above), bottom: window.innerHeight - box.top };
  return { left, width: listWidth, maxHeight: Math.min(280, Math.max(below, 96)), top: box.bottom };
}

/** The value as a record to show, or null when there is none or its record is gone (it has no label). */
const shownValue = (value: LinkValue | LinkRef | null): LinkValue | null =>
  (value !== null && value.label !== null ? value as LinkValue : null);

export function LinkPicker({ field, value, label, error, failure, onCommit, onDiscard, required = false, readOnly = false, describedBy }: Props) {
  const targetTableId = field.config?.kind === 'link' ? field.config.targetTableId : '';
  const errorId = `${useId()}-error`;
  const [changing, setChanging] = useState(false);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [results, setResults] = useState<Results>(null);
  const [place, setPlace] = useState<Place | null>(null);

  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Each search takes a number; only the newest one's answer is kept.
  const latest = useRef(0);
  // `kept`: after Escape went back to the saved value, whichever of the search box or Change is then shown.
  const focusNext = useRef<'input' | 'change' | 'kept' | null>(null);
  // Set when focus is put back on the search box by Escape, which must not open the list again.
  const quiet = useRef(false);
  // Set by Show more to the number of results before it; once the next page is in, focus goes to the first new one.
  const focusAfterMore = useRef<number | null>(null);

  // The picker shows its value; whoever holds the value (the grid, the record form) keeps the last pick until it is saved.
  const picked = shownValue(value);
  const editing = picked === null || changing;
  // A value whose record is gone, shown as the search box: it can be cleared.
  const gone = value !== null && picked === null;

  const search = useCallback(async (query: string) => {
    const mine = ++latest.current;
    try {
      const page = await api<Page<RecordDto>>('GET', searchPath(targetTableId, query));
      if (latest.current === mine) setResults({ items: page.items, nextCursor: page.nextCursor, query });
    } catch {
      if (latest.current === mine) setResults({ failed: true });
    }
  }, [targetTableId]);

  // After Show more, focus stays on Show more while it is there; when the last page is in, it moves to the first new result.
  useEffect(() => {
    const from = focusAfterMore.current;
    if (from === null) return;
    focusAfterMore.current = null;
    if (box.current?.querySelector('.show-more')) return;
    box.current?.querySelectorAll<HTMLButtonElement>('.link-results li button')[from]?.focus();
  }, [results]);

  useEffect(() => () => {
    clearTimeout(timer.current);
    latest.current += 1;
  }, []);

  // Moves focus to where the user was heading once the control for it exists.
  // Each intent is used on the render right after it is set, or dropped, so a later render never moves focus.
  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    if (next === 'kept') {
      // Only while focus is still in the picker, or was lost with the control Escape replaced; never taken from elsewhere.
      const active = document.activeElement;
      if (active && active !== document.body && !box.current?.contains(active)) return;
      if (editing) {
        if (active === input.current) return;
        quiet.current = true;
        input.current?.focus();
      } else change.current?.focus();
    } else if (next === 'input' && editing) input.current?.focus();
    else if (next === 'change' && !editing) change.current?.focus();
  });

  const reposition = useCallback(() => {
    if (box.current) setPlace(placeBelow(box.current.getBoundingClientRect()));
  }, []);

  const listed = open && editing;
  useLayoutEffect(() => {
    if (!listed) return;
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    window.visualViewport?.addEventListener('resize', reposition);
    window.visualViewport?.addEventListener('scroll', reposition);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
      window.visualViewport?.removeEventListener('resize', reposition);
      window.visualViewport?.removeEventListener('scroll', reposition);
    };
  }, [listed, reposition, results]);

  // A list open as the picker turns read-only closes, leaving the closed search box or the picked record.
  useEffect(() => {
    if (readOnly) close();
  }, [readOnly]);

  function typed(next: string) {
    if (readOnly) return;
    setText(next);
    setOpen(true);
    // Results for the old text are not offered for the new, and an answer still on its way for it is dropped.
    setResults(null);
    latest.current += 1;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void search(next), DEBOUNCE_MS);
  }

  function opened() {
    if (readOnly) return;
    if (quiet.current) {
      quiet.current = false;
      return;
    }
    setOpen(true);
    clearTimeout(timer.current);
    void search(text);
  }

  /** Appends the next page of the same search; a newer search or closing the list drops its answer. */
  async function showMore() {
    if (!results || !('items' in results) || results.nextCursor === null || results.more === 'loading') return;
    const { items, nextCursor, query } = results;
    const mine = ++latest.current;
    setResults({ items, nextCursor, query, more: 'loading' });
    try {
      const page = await api<Page<RecordDto>>('GET', searchPath(targetTableId, query, nextCursor));
      if (latest.current !== mine) return;
      focusAfterMore.current = items.length;
      setResults({ items: [...items, ...page.items], nextCursor: page.nextCursor, query });
    } catch {
      if (latest.current === mine) setResults({ items, nextCursor, query, more: 'failed' });
    }
  }

  function close() {
    clearTimeout(timer.current);
    latest.current += 1;
    setOpen(false);
    setText('');
    setResults(null);
  }

  function pick(record: RecordDto) {
    if (readOnly) return;
    const next = { id: record.id, label: record.label };
    close();
    setChanging(false);
    focusNext.current = 'change';
    onCommit(next);
  }

  function clear() {
    if (readOnly) return;
    close();
    setChanging(false);
    focusNext.current = 'input';
    onCommit(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (readOnly) return;
    // With the search closed, Escape asks the holder to go back to the saved value; the first Escape closes an open search.
    if (e.key === 'Escape' && onDiscard && !(editing && (open || changing))) {
      e.preventDefault();
      close();
      // Focus follows only a value that was dropped; when the value stays, so does focus.
      if (onDiscard()) focusNext.current = 'kept';
    } else if (e.key === 'Escape' && editing) {
      e.preventDefault();
      close();
      if (picked !== null) {
        setChanging(false);
        focusNext.current = 'change';
      } else if (document.activeElement !== input.current) {
        quiet.current = true;
        input.current?.focus();
      }
    } else if (e.key === 'ArrowDown' && e.target === input.current && listed) {
      const first = box.current?.querySelector<HTMLButtonElement>('.link-results li button');
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onBlur(e: FocusEvent<HTMLDivElement>) {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    if (!editing) return;
    close();
    if (picked !== null) setChanging(false);
  }

  const found = results && 'items' in results ? results : null;
  const shown = found ? namesWithNumbers(found.items) : null;
  const retry = <RetryButton failure={failure} onRetry={() => { if (!gone) onCommit(picked); }} />;

  return (
    <div className="cell link-cell">
      <div ref={box} role="group" aria-label={label} className="link-picker" onKeyDown={onKeyDown} onBlur={onBlur}
        aria-describedby={error ? errorId : undefined}>
        {editing ? (
          <>
            <input
              ref={input}
              type="search"
              aria-label={`Search for ${label}`}
              aria-invalid={error || describedBy ? true : undefined}
              aria-describedby={describedBy}
              aria-required={required ? true : undefined}
              aria-disabled={readOnly ? true : undefined}
              readOnly={readOnly}
              autoComplete="off"
              value={text}
              onChange={(e) => typed(e.target.value)}
              onFocus={opened}
            />
            {gone ? (
              <button type="button" aria-disabled={readOnly ? true : undefined} aria-describedby={describedBy} onClick={clear}>Clear</button>
            ) : null}
            {listed ? (
              <div
                className="link-results"
                style={{ left: place?.left, width: place?.width, maxHeight: place?.maxHeight, top: place?.top, bottom: place?.bottom, visibility: place ? 'visible' : 'hidden' } as CSSProperties}
                // Keeps focus in the search box while a result is pressed, so tapping one is not cut short by the box losing focus.
                onMouseDown={(e) => e.preventDefault()}
              >
                {results === null ? <p role="status" className="hint">Searching...</p> : null}
                {results && 'failed' in results ? <p role="status" className="hint">Could not search. Try again.</p> : null}
                {found && found.items.length === 0 ? <p role="status" className="hint">No matching records</p> : null}
                {found && found.items.length > 0 ? (
                  <ul>
                    {found.items.map((record) => (
                      <li key={record.id}><button type="button" onClick={() => pick(record)}>{shown?.get(record.id) ?? record.label}</button></li>
                    ))}
                  </ul>
                ) : null}
                {found?.more === 'failed' ? <p role="status" className="hint">Could not load more records. Try again.</p> : null}
                {found && found.nextCursor !== null ? (
                  <button type="button" className="show-more" aria-busy={found.more === 'loading' ? true : undefined} onClick={() => void showMore()}>Show more</button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : picked ? (
          <>
            <Link className="link-name" to={`/tables/${targetTableId}/records/${picked.id}`}>{picked.label}</Link>
            <button ref={change} type="button" aria-disabled={readOnly ? true : undefined} aria-describedby={describedBy}
              onClick={() => { if (!readOnly) { setChanging(true); focusNext.current = 'input'; } }}>Change</button>
            <button type="button" aria-disabled={readOnly ? true : undefined} aria-describedby={describedBy} onClick={clear}>Clear</button>
          </>
        ) : null}
      </div>
      {retry}
      {error ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
    </div>
  );
}
