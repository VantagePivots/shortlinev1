import { useId } from 'react';

/** The non-blank lines of the box, trimmed: one choice each. */
export const linesOf = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');

interface Props {
  value: string;
  onChange(value: string): void;
  error?: string | undefined;
  autoFocus?: boolean;
}

/** The choice list box, one choice per line, with the server's message about the choices under it. */
export function ChoicesField({ value, onChange, error, autoFocus }: Props) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>Choices (one per line)</label>
      <textarea
        id={id}
        rows={4}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error ? <p id={errorId} className="field-error">{error}</p> : null}
    </div>
  );
}
