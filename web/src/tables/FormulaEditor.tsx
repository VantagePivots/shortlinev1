import { useId, useLayoutEffect, useMemo, useRef } from 'react';
import type { TableDef } from '@shortline/shared';
import {
  checkFormula, fieldRef, formulaErrorText, FORMULA_FUNCTIONS, FORMULA_RESULT_NAMES, formulaUsesField, isBlankFormula,
  type FormulaCheck,
} from '@shortline/shared/formula';

/** Checks a formula's text against the table it is in, by the same rules the server applies. */
export function checkFormulaIn(text: string, table: TableDef, tables: readonly TableDef[], fieldId: string | null): FormulaCheck {
  const byId = new Map(tables.map((t) => [t.id, t]));
  byId.set(table.id, table);
  return checkFormula(text, { fields: table.fields, tables: byId, selfId: fieldId });
}

interface Props {
  table: TableDef;
  tables: readonly TableDef[];
  fieldId: string | null;                 // the formula being changed; null when adding
  value: string;
  onChange(value: string): void;
  serverError?: string | undefined;       // shown in place of the result line until the text changes
}

/** The box a formula is written in, with the fields and functions it can use and a line saying what it gives. */
export function FormulaEditor({ table, tables, fieldId, value, onChange, serverError }: Props) {
  const boxId = useId();
  const lineId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<number | null>(null);
  const check = useMemo(() => checkFormulaIn(value, table, tables, fieldId), [value, table, tables, fieldId]);

  // Nothing typed yet is not a problem to show; what counts as nothing is the formula reader's own rule.
  const blank = isBlankFormula(value);
  let line = '';
  if (serverError) line = serverError;
  else if (!blank) line = check.ok ? `Result: ${FORMULA_RESULT_NAMES[check.resultType]}` : formulaErrorText(check.error, value);
  const problem = Boolean(serverError) || (!blank && !check.ok);

  // Put the cursor after an inserted name once the new text is in the box.
  useLayoutEffect(() => {
    if (cursor.current === null || !box.current) return;
    box.current.focus();
    box.current.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  }, [value]);

  function insert(name: string) {
    const el = box.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const text = fieldRef(name);
    cursor.current = start + text.length;
    onChange(value.slice(0, start) + text + value.slice(end));
  }

  // A formula being changed is not offered itself, nor any formula built on it, which it could not use; nor a link or
  // an attachment field, which no formula can use.
  const usable = [...table.fields].sort((a, b) => a.position - b.position)
    .filter((f) => f.type !== 'link' && f.type !== 'attachment' && f.id !== fieldId && !(fieldId !== null && formulaUsesField(f, fieldId, table.fields)));

  return (
    <div className="formula-editor">
      <div className="field">
        <label htmlFor={boxId}>Formula</label>
        <textarea
          id={boxId}
          ref={box}
          className="formula-box"
          rows={4}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={value}
          aria-describedby={lineId}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <p id={lineId} className={problem ? 'formula-result problem' : 'formula-result'} aria-live="polite">{line}</p>
      </div>
      <div className="formula-fields" role="group" aria-label="Fields">
        {usable.map((f) => (
          <button
            key={f.id}
            type="button"
            // Keeping the press from taking focus leaves the on-screen keyboard open.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(f.name)}
          >
            {f.name}
          </button>
        ))}
      </div>
      <details className="formula-functions">
        <summary>Functions</summary>
        <ul>
          {FORMULA_FUNCTIONS.map((fn) => (
            <li key={fn.name}><code>{fn.signature}</code> {fn.describe}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
