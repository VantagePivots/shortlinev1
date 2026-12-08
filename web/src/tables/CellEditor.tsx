import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { CellValue, FieldDef, LinkValue } from '@shortline/shared';
import { NUMBER_TEXT } from '@shortline/shared/formula';
import { PersonPicker } from '../people/PersonPicker';
import { LinkPicker } from './LinkPicker';
import { holdProps, holdTick } from './hold';
import { RetryButton } from './RetryButton';
import { isLinkValue } from './values';

interface Props {
  field: FieldDef;
  value: CellValue;
  error: string | undefined;
  onCommit(value: CellValue): void;
  /** Accessible name when there is no visible label; defaults to the field name. */
  label?: string;
  /** Pass the id of a visible <label> instead of a name. */
  id?: string;
  /**
   * Grid cells save when you leave them (or press Enter). A live editor, used on the record page,
   * reports every change as it happens and leaves saving to its form.
   */
  live?: boolean;
  /** The value is required where the editor is used (a form's required field): the input says so to assistive technology. */
  required?: boolean;
  /**
   * The editor keeps focus but takes no change (a form while its save is out), so it always shows `value`: a text box is
   * read-only, and a list or tick box says it is unavailable (`aria-disabled`, which unlike `disabled` keeps focus).
   */
  readOnly?: boolean;
  /**
   * Set (as a new object each time) when the last save of this cell failed for a reason other than a field message.
   * With `retry`, the cell may send the same value again; after a conflict it may not, the grid must reload first.
   * With `saving`, a newer save of this cell is still out: Try saving again waits for it, and the cell says so.
   */
  failure?: { retry: boolean; saving?: boolean } | undefined;
  /** Set after a conflict: the cell takes no input until the grid reloads. */
  locked?: boolean;
  /** Sends the cell's unsaved value again; offered while `failure.retry` is set. */
  onRetry?: () => void;
  /**
   * Escape in a grid cell: drop the cell's unsaved value, its message and its Not saved mark. Returns whether it did; the
   * value stays while a save of it is out or its record is locked.
   */
  onDiscard?: () => boolean;
  /** A person field says nothing about reading the app's people: the page says it once for all its person fields. */
  quiet?: boolean;
  /**
   * A grid cell: told true as the person starts typing in the box, and false once that typing ends (committed, sent back
   * with Escape, handed over as the record locks, or the box goes away), after any commit it made.
   */
  onTyping?: (typing: boolean) => void;
}

const toDraft = (value: CellValue): string => (value === null || typeof value === 'boolean' || isLinkValue(value) ? '' : String(value));

/** A plain decimal as a person may type it: a sign, digits, a point, digits; `+5`, `.5` and `5.` among them. */
const PLAIN_DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

/**
 * A number typed as the decimal text a number field stores, worked out from the text alone (it never passes through a
 * JavaScript number, so every digit typed is kept): as typed when it is one already, or a plain decimal tidied (`+5` is
 * `5`, `.5` is `0.5`, `5.` is `5`). Anything else (`1e3`, `0x10`, more digits than a number field holds) goes as typed,
 * so the server can say what is wrong.
 */
function numberText(text: string): string {
  if (NUMBER_TEXT.test(text)) return text;
  const plain = PLAIN_DECIMAL.exec(text);
  if (!plain) return text;
  const [, sign = '', whole = '', fraction = ''] = plain;
  if (whole === '' && fraction === '') return text;
  const tidy = `${sign === '-' ? '-' : ''}${whole === '' ? '0' : whole}${fraction === '' ? '' : `.${fraction}`}`;
  return NUMBER_TEXT.test(tidy) ? tidy : text;
}

/** Empty becomes null; a number is its decimal text (`numberText`); anything else goes as typed. */
function parse(field: FieldDef, draft: string): CellValue {
  if (field.type === 'number') {
    const text = draft.trim();
    return text === '' ? null : numberText(text);
  }
  return draft === '' ? null : draft;
}

/** Whether what a box holds means the value it was given: a number the server sent is compared by its text. */
const means = (parsed: CellValue, value: CellValue): boolean => parsed === value || (typeof value === 'number' && parsed === String(value));

const sameLink = (a: LinkValue | null, b: CellValue) => (a === null ? b === null : isLinkValue(b) && b.id === a.id);

export function CellEditor({ field, value, error, onCommit, label, id, live = false, required = false, readOnly = false, failure, locked = false, onRetry, onDiscard, quiet = false, onTyping }: Props) {
  const generated = useId();
  const inputId = id ?? generated;
  const errorId = `${generated}-error`;
  const [draft, setDraft] = useState(() => toDraft(value));
  // The value last sent from this cell; stops blur from repeating what Enter just sent.
  const sent = useRef<{ value: CellValue } | null>(null);
  // Set while the box holds typing not yet committed. A value arriving then must not replace what is being typed.
  const dirty = useRef(false);
  const typingTold = useRef(onTyping);
  typingTold.current = onTyping;
  /** Typing not yet committed is over: the box no longer holds it. */
  const typed = () => {
    if (!dirty.current) return;
    dirty.current = false;
    typingTold.current?.(false);
  };
  useEffect(() => typed, []); // the box goes away

  // A newer value (a save that came back, a reload, a change made elsewhere) replaces the draft, unless the draft
  // already means that value or the box holds typing not yet committed.
  useEffect(() => {
    if (dirty.current) return;
    setDraft((current) => (means(parse(field, current), value) ? current : toDraft(value)));
    sent.current = null;
  }, [field, value]);

  // Typing not yet committed when the cell locks (its record met a version conflict) is handed to the grid, which keeps it
  // on screen and marked with the record's other unsaved values and sends nothing. Before paint, so it is never shown unmarked.
  useLayoutEffect(() => {
    if (!locked || !dirty.current) return;
    const next = parse(field, draft);
    if (!means(next, value)) onCommit(next);
    typed();
  }, [locked]); // runs only as the cell locks

  // A failed save forgets what was sent, so tapping away from the cell and back tries again.
  useEffect(() => {
    if (failure?.retry && !failure.saving) sent.current = null;
  }, [failure]);

  const common = {
    id: inputId,
    ...(id ? {} : { 'aria-label': label ?? field.name }),
    'aria-invalid': error ? true : undefined,
    'aria-required': required ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  };
  // A read-only list is kept from changing at the press, and a read-only tick box takes nothing at its change (`holdTick`),
  // so neither shows a value the record does not hold; Tab still moves on.
  const hold = holdProps(readOnly);
  const message = error ? <p id={errorId} className="field-error cell-error">{error}</p> : null;
  const retryButton = onRetry && !locked ? <RetryButton failure={failure} onRetry={onRetry} className="cell-retry" /> : null;
  // Escape in a grid cell goes back to the saved value (the grid keeps the cell's value while a save of it is out).
  const escape = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && !live) onDiscard?.();
  };

  if (field.type === 'link') {
    const linked = isLinkValue(value) ? value : null;
    // The picker's own Try saving again sends back the value it shows, which is the cell's unsaved value; it goes through the grid's retry.
    const commitLink = (next: LinkValue | null) => (failure?.retry && onRetry && sameLink(next, linked) ? onRetry() : onCommit(next));
    const picker = <LinkPicker field={field} value={linked} label={label ?? field.name} error={error} failure={failure} onCommit={commitLink} {...(live ? {} : { onDiscard })} />;
    return locked ? <fieldset disabled className="cell-lock">{picker}</fieldset> : picker;
  }

  if (field.type === 'checkbox') {
    return (
      <div className="cell">
        {/* The box is drawn 28 px; the label round it is the full tap target, a tap anywhere on it ticks the box. */}
        <label className="cell-check-hit">
          <input {...common} type="checkbox" className="cell-check" disabled={locked} checked={value === true} onChange={(e) => { if (!readOnly) onCommit(e.target.checked); }} onKeyDown={escape} {...holdTick(readOnly)} />
        </label>
        {retryButton}
        {message}
      </div>
    );
  }

  if (field.type === 'user') {
    // As a choice: committed on change, with the cell's own retry, message and Escape. A grid cell sits in a fieldset that
    // is always there, so locking it (it then takes nothing) does not draw the list afresh.
    const cell = (
      <div className="cell" onKeyDown={(e) => { if (e.target instanceof HTMLSelectElement) escape(e); }}>
        <PersonPicker {...(id ? { id } : {})} label={label ?? field.name} value={isLinkValue(value) ? value : null} required={required}
          readOnly={readOnly} error={error} describedBy={error ? errorId : undefined} quiet={quiet} onCommit={onCommit} />
        {retryButton}
        {message}
      </div>
    );
    return live ? cell : <fieldset disabled={locked} className="cell-lock">{cell}</fieldset>;
  }

  if (field.type === 'choice') {
    const options = field.options ?? [];
    const known = typeof value === 'string' && value !== '' && !options.includes(value);
    return (
      <div className="cell">
        <select {...common} disabled={locked} value={typeof value === 'string' ? value : ''} onChange={(e) => { if (!readOnly) onCommit(e.target.value === '' ? null : e.target.value); }} onKeyDown={escape} {...hold}>
          <option value=""></option>
          {known ? <option value={value}>{value}</option> : null}
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {retryButton}
        {message}
      </div>
    );
  }

  function commit(fromEnter: boolean) {
    if (readOnly) return;
    const next = parse(field, draft);
    if (means(next, value)) {
      typed();
      // Nothing new typed: leaving a cell whose save failed (or pressing Enter in it) sends its unsaved value again.
      if (failure?.retry) onRetry?.();
      return;
    }
    if (!fromEnter && sent.current && sent.current.value === next) {
      typed();
      return;
    }
    sent.current = { value: next };
    onCommit(next);
    typed();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (readOnly) return;
    if (e.key === 'Enter' && !live) {
      e.preventDefault();
      commit(true);
    } else if (e.key === 'Escape' && !live) {
      // The box goes back to the cell's value; the grid then drops that value too, unless a save of it is still out.
      setDraft(toDraft(value));
      sent.current = null;
      onDiscard?.();
      typed();
    }
  }

  return (
    <div className="cell">
      <input
        {...common}
        type={field.type === 'date' ? 'date' : 'text'}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        value={draft}
        disabled={locked}
        readOnly={readOnly}
        onChange={(e) => {
          // A change can still reach a read-only box (a date picker, a paste, autofill); it is not taken, and the box
          // goes back to showing its value.
          if (readOnly) return;
          setDraft(e.target.value);
          if (!live && !dirty.current) {
            dirty.current = true;
            onTyping?.(true);
          }
          sent.current = null;
          if (live) onCommit(parse(field, e.target.value));
        }}
        onBlur={live ? undefined : () => commit(false)}
        onKeyDown={onKeyDown}
      />
      {retryButton}
      {message}
    </div>
  );
}
