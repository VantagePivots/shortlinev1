import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormSummary, TableDef } from '@shortline/shared';
import { DEFAULT_FORM_ID } from '@shortline/shared/forms';
import { rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { appFormsKey, fetchForms, formPath, formsKey } from './api';

/**
 * A table's forms: the default form and the custom ones, each to fill in for someone who may add records, and for someone
 * who may design the table, the ways to make, change and delete them.
 */
export function FormsSection({ table }: { table: TableDef }) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [deleting, setDeleting] = useState<FormSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  const forms = useQuery({ queryKey: formsKey(table.id), queryFn: () => fetchForms(table.id) });
  const { add, design } = rightsOf(table);
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const fetching = forms.isFetching;

  // The deleted form's button is gone, so focus goes to the section's heading once the dialog has closed.
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  // Once the list Try again asked for has come, its button is gone: focus goes to the heading, unless the person has
  // already moved on. A failure again keeps focus on the button, which is offered again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    if (forms.data && !forms.isError && (active === null || active === document.body)) heading.current?.focus();
  });

  const remove = useMutation({
    mutationFn: async (form: FormSummary) => {
      try {
        await api<void>('DELETE', formPath(form.id));
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: formsKey(table.id) }),
        queryClient.invalidateQueries({ queryKey: appFormsKey(table.appId) }),
      ]);
      setDeleting(null);
      setRefocus((n) => n + 1);
    },
    // Delete is offered again after any failure, as the other delete dialogs do.
    onError: (err) => setDeleteError(failureMessage(err)),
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

  function confirm() {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    remove.mutate(deleting);
  }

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
                  {isDefault || !design ? null : (
                    <>
                      <Link className="button" to={`/forms/${form.id}/edit`} aria-label={`Edit ${form.name}`}>Edit</Link>
                      <button type="button" className="danger" aria-label={`Delete ${form.name}`} onClick={() => { setDeleteError(null); setDeleting(form); }}>Delete</button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {design ? <Link className="button" to={`/tables/${table.id}/forms/new`}>New form</Link> : null}

      {design && deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError} onConfirm={confirm} onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
