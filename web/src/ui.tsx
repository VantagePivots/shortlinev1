import { useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  error?: string | undefined;
}

/** A labelled input whose server message sits right under it and is linked with aria-describedby. */
export function TextField({ label, error, ...input }: TextFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} {...input} />
      {error ? <p id={errorId} className="field-error">{error}</p> : null}
    </div>
  );
}

/**
 * The general error for a form; sits above the submit button. `again` counts the failures: each one is a new alert, so
 * the same words are read out again.
 */
export function FormAlert({ message, again }: { message: string | null; again?: number }) {
  return message ? <p key={again} role="alert" className="form-alert">{message}</p> : null;
}

/** `headingRef` makes the heading somewhere focus can be put (a page naming where focus lands after its alert goes). `panel` sets the page's words in one narrow paper panel under the heading (the sign-in family of pages). */
export function Page({ title, headingRef, panel, children }: { title: string; headingRef?: Ref<HTMLHeadingElement>; panel?: boolean; children: ReactNode }) {
  return (
    <section className={panel ? 'page page-panel' : 'page'}>
      <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
      {panel ? <div className="panel-body">{children}</div> : children}
    </section>
  );
}

/**
 * A line's place in an order: `Move up` and `Move down`, each unavailable at its end. While `held` (a save is out) both
 * say they are unavailable and keep focus, and a press does nothing.
 */
export function MoveButtons({ first, last, held, onMove }: { first: boolean; last: boolean; held: boolean; onMove(dir: 'up' | 'down'): void }) {
  const button = (dir: 'up' | 'down', label: string, arrow: string, disabled: boolean) => (
    <button type="button" className="move" data-move={dir} aria-label={label} title={label} disabled={disabled}
      aria-disabled={held && !disabled ? true : undefined} onClick={() => { if (!held) onMove(dir); }}>
      <span aria-hidden="true">{arrow}</span>
    </button>
  );
  return (
    <div className="move-actions">
      {button('up', 'Move up', '↑', first)}
      {button('down', 'Move down', '↓', last)}
    </div>
  );
}

/**
 * A page's loading line. With `takeFocus` it takes focus once as it is drawn: it stands in for a Try again that had focus
 * and is gone, so focus is never left on the page body while the read is out.
 */
export function LoadingLine({ text, takeFocus = false }: { text: string; takeFocus?: boolean }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takeFocus) line.current?.focus();
  }, []); // once, as the line is drawn
  return <p ref={line} role="status" className="page" tabIndex={takeFocus ? -1 : undefined}>{text}</p>;
}
