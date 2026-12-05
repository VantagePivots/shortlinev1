import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { FormDef, TableDef } from '@shortline/shared';
import type { SaveOffer } from '../tables/saveFailure';
import type { ReloadAction } from './useFormSave';

/** The alert above a form after a failed save, with `Try again` and the page's reload when the offer has them. */
export function SaveAlert({ offer, message, busy, onTryAgain, reload }: {
  offer: SaveOffer;
  /** Shown in place of the offer's alert (a reload that failed). */
  message?: string | null;
  busy: boolean;
  onTryAgain(): void;
  reload?: ReloadAction | null;
}) {
  const text = message ?? offer.alert;
  if (text === null) return null;
  return (
    <div role="alert" className="form-alert grid-alert">
      <span>{text}</span>
      {offer.tryAgain ? <button type="button" disabled={busy} onClick={onTryAgain}>Try again</button> : null}
      {reload ? <button type="button" onClick={() => void reload.run()}>{reload.label}</button> : null}
    </div>
  );
}

/** The page a form is filled in on: back link, table name, the form's name, the Saved line, the alert, then the form. */
export function FormFrame({ table, form, back, status, alert, onSubmit, children }: {
  table: TableDef;
  form: FormDef;
  back: { to: string; label: string };
  status: string;
  alert: ReactNode;
  onSubmit(): void;
  children: ReactNode;
}) {
  return (
    <section className="page form-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <p className="form-table">{table.name}</p>
      <h1>{form.name}</h1>
      <p role="status" className="saved">{status}</p>
      {alert}
      <form className="form-fill" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
      </form>
    </section>
  );
}
