import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { CellValue, FieldDef } from '@shortline/shared';
import { LinkPicker } from './LinkPicker';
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
  /**
   * Set (as a new object each time) when the last save of this cell failed for a reason other than a field message.
   * With `retry`, the cell may send the same value again; after a conflict it may not, the grid must reload first.
   */
  failure?: { retry: boolean } | undefined;
}

const toDraft = (value: CellValue): string => (value === null || typeof value === 'boolean' || isLinkValue(value) ? '' : String(value));

/** Empty becomes null. A number that parses is sent as a number; anything else goes as typed so the server can say what is wrong. */
function parse(field: FieldDef, draft: string): CellValue {
  if (field.type === 'number') {
    const text = draft.trim();
    if (text === '') return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : text;
  }
  return draft === '' ? null : draft;
}

export function CellEditor({ field, value, error, onCommit, label, id, live = false, failure }: Props) {
  const generated = useId();
  const inputId = id ?? generated;
  const errorId = `${generated}-error`;
  const [draft, setDraft] = useState(() => toDraft(value));
  // The value last sent from this cell; stops blur from repeating what Enter just sent.
  const sent = useRef<{ value: CellValue } | null>(null);

  // A newer saved value (a save that came back, a reload) replaces the draft, unless the draft already means that value.
  useEffect(() => {
    setDraft((current) => (parse(field, current) === value ? current : toDraft(value)));
    sent.current = null;
  }, [field, value]);

  // A failed save forgets what was sent, so tapping away from the cell and back tries again.
  useEffect(() => {
    if (failure?.retry) sent.current = null;
  }, [failure]);

  const common = {
    id: inputId,
    ...(id ? {} : { 'aria-label': label ?? field.name }),
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  };
  const message = error ? <p id={errorId} className="field-error cell-error">{error}</p> : null;

  if (field.type === 'link') {
    return <LinkPicker field={field} value={isLinkValue(value) ? value : null} label={label ?? field.name} error={error} failure={failure} onCommit={onCommit} />;
  }

  if (field.type === 'checkbox') {
    return (
      <div className="cell">
        <input {...common} type="checkbox" className="cell-check" checked={value === true} onChange={(e) => onCommit(e.target.checked)} />
        {message}
      </div>
    );
  }

  if (field.type === 'choice') {
    const options = field.options ?? [];
    const known = typeof value === 'string' && value !== '' && !options.includes(value);
    return (
      <div className="cell">
        <select {...common} value={typeof value === 'string' ? value : ''} onChange={(e) => onCommit(e.target.value === '' ? null : e.target.value)}>
          <option value=""></option>
          {known ? <option value={value}>{value}</option> : null}
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {message}
      </div>
    );
  }

  function commit(fromEnter: boolean) {
    const next = parse(field, draft);
    if (next === value) return;
    if (!fromEnter && sent.current && sent.current.value === next) return;
    sent.current = { value: next };
    onCommit(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && !live) {
      e.preventDefault();
      commit(true);
    } else if (e.key === 'Escape' && !live) {
      setDraft(toDraft(value));
      sent.current = null;
    }
  }

  return (
    <div className="cell">
      <input
        {...common}
        type={field.type === 'date' ? 'date' : 'text'}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          sent.current = null;
          if (live) onCommit(parse(field, e.target.value));
        }}
        onBlur={live ? undefined : () => commit(false)}
        onKeyDown={onKeyDown}
      />
      {message}
    </div>
  );
}
