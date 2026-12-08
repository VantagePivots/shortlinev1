import { useId, type RefObject } from 'react';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { IMPORT_UNREAD, IMPORT_UNSURE, READING_FILE, separatorOf, SOURCE_UNSURE, type CsvSeparator, type ImportViewWithSeparator } from './api';
import type { Unread } from './reading';
import { inDoubt, mayRead, mayReadRun, type Asked, type SourceState } from './sourceState';

export const REMATCHED = 'The file was read again and its columns matched afresh.';
/** What a CSV file was read with, in words, and the choices of another. */
export const SEPARATOR_TEXT: Record<CsvSeparator, string> = {
  ',': 'Values in this file are separated by commas.',
  ';': 'Values in this file are separated by semicolons.',
  '\t': 'Values in this file are separated by tabs.',
};
export const SEPARATED_BY = 'Separated by';
const SEPARATOR_NAMES: [CsvSeparator, string][] = [[',', 'Commas'], [';', 'Semicolons'], ['\t', 'Tabs']];

interface ImportSourceProps {
  view: ImportViewWithSeparator;
  /** What the page knows of the source the server holds, and what is out: everything here is held or free by it. */
  source: SourceState;
  /** What this part's own last read of the file came to. */
  said: string;
  /** The words of a read of the file that failed. */
  refusal: { message: string; n: number } | null;
  /** A read of the import that failed over the view drawn. */
  unread: Unread | null;
  /** The first-line tick, which takes focus when a Try again that held it is gone. */
  tick: RefObject<HTMLInputElement | null>;
  onAsk(asked: Asked): void;
  onTryAgain(): void;
}

/**
 * How the file is read: which sheet, whether its first line is names, and for a CSV file what its values are separated
 * by. A change asks for the file to be read again (`onAsk`). While a read is out the controls show what was asked for,
 * are held and keep focus; one that waits for the person to sign in again stays so. A read that failed is said in a
 * fresh alert. When the page does not know which source the server holds, or a read of the import failed over what is
 * drawn, the part says so with Try again, which is held while anything is out.
 */
export function ImportSource({ view, source, said, refusal, unread, tick, onAsk, onTryAgain }: ImportSourceProps) {
  const id = useId();
  const separator = separatorOf(view);
  // What was asked for while its read is out, or waits for the person to sign in again; otherwise what the import is.
  const shown: Asked = source.phase === 'reading' && source.read !== 'import' ? source.asked
    : { sheet: view.source.sheet, firstLineNames: view.source.firstLineNames, separator };
  const free = mayRead(source);
  const hold = holdProps(!free);
  const status = source.phase === 'reading' && source.read !== 'signIn' ? READING_FILE : said;
  // Each failure is a new piece of text, so the same words are said again. A run whose end is not known comes first: only
  // a read of the import is offered, as the check page offers it.
  const trouble = source.run === 'unsure' ? { key: `run ${unread?.n ?? 0}`, text: IMPORT_UNSURE, free: mayReadRun(source) }
    : inDoubt(source) ? (source.failed > 0 ? { key: `unsure ${source.failed}`, text: SOURCE_UNSURE, free } : null)
      : unread ? { key: `unread ${unread.n}`, text: `${IMPORT_UNREAD} ${failureMessage(unread.error)}`, free } : null;

  function read(next: Partial<Asked>) {
    if (free) onAsk({ ...shown, ...next });
  }

  return (
    <fieldset className="import-source">
      <legend>The file</legend>
      {view.source.sheets.length > 1 ? (
        <div className="field">
          <label htmlFor={`${id}-sheet`}>Sheet</label>
          <select id={`${id}-sheet`} value={shown.sheet} {...hold} onChange={(e) => read({ sheet: Number(e.target.value) })}>
            {view.source.sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}
          </select>
        </div>
      ) : null}
      {separator !== null && shown.separator !== null ? (
        <div className="field">
          <p className="hint">{SEPARATOR_TEXT[separator]}</p>
          <label htmlFor={`${id}-separator`}>{SEPARATED_BY}</label>
          <select id={`${id}-separator`} value={shown.separator} {...hold} onChange={(e) => read({ separator: e.target.value as CsvSeparator })}>
            {SEPARATOR_NAMES.map(([value, name]) => <option key={name} value={value}>{name}</option>)}
          </select>
        </div>
      ) : null}
      <label className="check">
        <input ref={tick} type="checkbox" checked={shown.firstLineNames} {...hold} onChange={(e) => read({ firstLineNames: e.target.checked })} />
        The first line holds the names of the columns
      </label>
      {refusal ? <p key={refusal.n} role="alert" className="form-alert">{refusal.message}</p> : null}
      {trouble ? (
        // The button stays the same element through a failure again, so focus stays on it.
        <div className="form-alert grid-alert import-alert">
          <span key={trouble.key} role="alert">{trouble.text}</span>
          <button type="button" {...holdProps(!trouble.free)} onClick={() => { if (trouble.free) onTryAgain(); }}>Try again</button>
        </div>
      ) : null}
      <p role="status" className="hint">{status}</p>
    </fieldset>
  );
}
