import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { TableDef } from '@tabulary/shared';
import { DEFAULT_FORM_ID } from '@tabulary/shared/forms';
import { rightsOf } from '../access';
import { fetchForms, formsKey } from './api';

/** A table's forms: the default form and the custom ones, each to fill in for someone who may add records. Changing them is done in Build. */
export function FormsSection({ table }: { table: TableDef }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const forms = useQuery({ queryKey: formsKey(table.id), queryFn: () => fetchForms(table.id) });
  const { add } = rightsOf(table);
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const fetching = forms.isFetching;

  // Once the list Try again asked for has come, its button is gone: focus goes to the heading, unless the person has
  // already moved on. A failure again keeps focus on the button, which is offered again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    if (forms.data && !forms.isError && (active === null || active === document.body)) heading.current?.focus();
  });

  /** Asks for the list again; while it is asked for, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !forms.error) return;
    setRetrying({ error: forms.error, at: forms.errorUpdatedAt });
    void forms.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying : forms.isError ? { error: forms.error, at: forms.errorUpdatedAt } : null;
  const loading = rerunning || (forms.isPending && failure === null);

  return (
    <section className="forms-section" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Forms</h2>
      <p role="status" className="hint">{loading ? 'Loading forms...' : ''}</p>
      {failure ? (
        <>
          <p key={failure.at} role="alert" className="hint">{failure.error.message}</p>
          <button type="button" aria-disabled={rerunning || undefined} onClick={tryAgain}>Try again</button>
        </>
      ) : null}
      {forms.data ? (
        <ul className="form-list">
          {forms.data.map((form) => {
            const isDefault = form.id === DEFAULT_FORM_ID;
            return (
              <li key={form.id}>
                <span className="form-name">{form.name}</span>
                <span className="form-row-actions">
                  {add ? <Link className="button" to={isDefault ? `/tables/${table.id}/records/new` : `/forms/${form.id}`} aria-label={`Fill in ${form.name}`}>Fill in</Link> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
