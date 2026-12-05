import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import type { FieldDef, LinkValue, Page, RecordDto } from '@shortline/shared';
import { api } from '../api/client';
import { sameValue } from './values';

interface Props {
  /** A link field; its config names the table to search. */
  field: FieldDef;
  value: LinkValue | null;
  /** Accessible name of the whole picker. */
  label: string;
  error?: string | undefined;
  /** Set (as a new object each time) when the last save of this value failed; with `retry` the same value may be sent again. */
  failure?: { retry: boolean } | undefined;
  onCommit(value: LinkValue | null): void;
}

type Results = { items: RecordDto[] } | { failed: true } | null;
type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

const DEBOUNCE_MS = 250;
const EDGE = 8;

function searchPath(targetTableId: string, text: string): string {
  const query = new URLSearchParams({ limit: '20', sort: 'id', dir: 'asc' });
  if (text.trim() !== '') query.set('search', text.trim());
  return `/api/tables/${targetTableId}/records?${query.toString()}`;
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

export function LinkPicker({ field, value, label, error, failure, onCommit }: Props) {
  const targetTableId = field.config?.kind === 'link' ? field.config.targetTableId : '';
  const errorId = `${useId()}-error`;
  // What the picker shows: the value last chosen here until a newer saved value arrives, so a failed save keeps what was picked.
  const [shown, setShown] = useState<LinkValue | null>(value);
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
  const focusNext = useRef<'input' | 'change' | null>(null);
  // Set when focus is put back on the search box by Escape, which must not open the list again.
  const quiet = useRef(false);

  // The last value this picker committed that no saved value has confirmed yet; older saved values must not replace it.
  const committed = useRef<{ value: LinkValue | null } | null>(null);

  const editing = shown === null || changing;

  useEffect(() => {
    if (committed.current && !sameValue(committed.current.value, value)) return;
    committed.current = null;
    setShown(value);
  }, [value?.id, value?.label]);

  const search = useCallback(async (query: string) => {
    const mine = ++latest.current;
    try {
      const page = await api<Page<RecordDto>>('GET', searchPath(targetTableId, query));
      if (latest.current === mine) setResults({ items: page.items });
    } catch {
      if (latest.current === mine) setResults({ failed: true });
    }
  }, [targetTableId]);

  useEffect(() => () => {
    clearTimeout(timer.current);
    latest.current += 1;
  }, []);

  // Moves focus to where the user was heading once the control for it exists.
  useEffect(() => {
    if (focusNext.current === 'input' && editing) input.current?.focus();
    else if (focusNext.current === 'change' && !editing) change.current?.focus();
    else return;
    focusNext.current = null;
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

  function typed(next: string) {
    setText(next);
    setOpen(true);
    // Results for the old text are not offered for the new, and an answer still on its way for it is dropped.
    setResults(null);
    latest.current += 1;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void search(next), DEBOUNCE_MS);
  }

  function opened() {
    if (quiet.current) {
      quiet.current = false;
      return;
    }
    setOpen(true);
    clearTimeout(timer.current);
    void search(text);
  }

  function close() {
    clearTimeout(timer.current);
    latest.current += 1;
    setOpen(false);
    setText('');
    setResults(null);
  }

  function pick(record: RecordDto) {
    const next = { id: record.id, label: record.label };
    close();
    setChanging(false);
    setShown(next);
    committed.current = sameValue(next, value) ? null : { value: next };
    focusNext.current = 'change';
    onCommit(next);
  }

  function clear() {
    close();
    setChanging(false);
    setShown(null);
    committed.current = value === null ? null : { value: null };
    focusNext.current = 'input';
    onCommit(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' && editing) {
      e.preventDefault();
      close();
      if (shown !== null) {
        setChanging(false);
        focusNext.current = 'change';
      } else if (document.activeElement !== input.current) {
        quiet.current = true;
        input.current?.focus();
      }
    } else if (e.key === 'ArrowDown' && e.target === input.current && listed) {
      const first = box.current?.querySelector<HTMLButtonElement>('.link-results button');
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
    if (shown !== null) setChanging(false);
  }

  const retry = failure?.retry ? <button type="button" onClick={() => onCommit(shown)}>Try saving again</button> : null;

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
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              value={text}
              onChange={(e) => typed(e.target.value)}
              onFocus={opened}
            />
            {listed ? (
              <div
                className="link-results"
                style={{ left: place?.left, width: place?.width, maxHeight: place?.maxHeight, top: place?.top, bottom: place?.bottom, visibility: place ? 'visible' : 'hidden' } as CSSProperties}
                // Keeps focus in the search box while a result is pressed, so tapping one is not cut short by the box losing focus.
                onMouseDown={(e) => e.preventDefault()}
              >
                {results === null ? <p role="status" className="hint">Searching...</p> : null}
                {results && 'failed' in results ? <p role="status" className="hint">Could not search. Try again.</p> : null}
                {results && 'items' in results && results.items.length === 0 ? <p role="status" className="hint">No matching records</p> : null}
                {results && 'items' in results && results.items.length > 0 ? (
                  <ul>
                    {results.items.map((record) => (
                      <li key={record.id}><button type="button" onClick={() => pick(record)}>{record.label}</button></li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </>
        ) : shown ? (
          <>
            <Link className="link-name" to={`/tables/${targetTableId}/records/${shown.id}`}>{shown.label}</Link>
            <button ref={change} type="button" onClick={() => { setChanging(true); focusNext.current = 'input'; }}>Change</button>
            <button type="button" onClick={clear}>Clear</button>
          </>
        ) : null}
      </div>
      {retry}
      {error ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
    </div>
  );
}
