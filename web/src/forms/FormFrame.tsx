import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import type { FormDef, TableDef } from '@shortline/shared';

/**
 * The page a form is filled in on: back link, table name, the form's name, the Saved line, then the form: its fields, the
 * alert after a failed save, and right under it the buttons that were pressed. `arrived` puts focus on the form's name
 * as the page opens (after a save that led here).
 */
export function FormFrame({ table, form, back, status, alert, actions, arrived = false, statusRef, onSubmit, children }: {
  table: TableDef;
  form: FormDef;
  back: { to: string; label: string };
  status: string;
  alert: ReactNode;
  actions: ReactNode;
  arrived?: boolean;
  /** The status line, where focus lands when the page's save alert goes away holding it. */
  statusRef?: RefObject<HTMLParagraphElement | null>;
  onSubmit(): void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (arrived) heading.current?.focus();
  }, []); // once, as the page opens
  return (
    <section className="page form-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <p className="form-table">{table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{form.name}</h1>
      <p ref={statusRef} role="status" className="saved" tabIndex={-1}>{status}</p>
      <form className="form-fill" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
        {alert}
        {actions}
      </form>
    </section>
  );
}
