import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormSummary, TableDef } from '@shortline/shared';
import { DEFAULT_FORM_ID } from '@shortline/shared/forms';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { mayGoThroughAgain } from '../tables/saveFailure';
import { appFormsKey, fetchForms, formPath, formsKey } from './api';

/** A table's forms: the default form and the custom ones, each to fill in, and the ways to make, change and delete them. */
export function FormsSection({ table }: { table: TableDef }) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [deleting, setDeleting] = useState<FormSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // A refusal that sending the delete again will not change: the dialog keeps its message and takes no more presses.
  const [refused, setRefused] = useState(false);
  const [refocus, setRefocus] = useState(0);
  const forms = useQuery({ queryKey: formsKey(table.id), queryFn: () => fetchForms(table.id) });

  // The deleted form's button is gone, so focus goes to the section's heading once the dialog has closed.
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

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
    onError: (err) => {
      setDeleteError(err instanceof ApiFailure ? err.message : UNEXPECTED);
      setRefused(!mayGoThroughAgain(err));
    },
  });

  function confirm() {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    remove.mutate(deleting);
  }

  return (
    <section className="forms-section" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Forms</h2>
      {forms.isPending ? <p role="status" className="hint">Loading forms...</p> : null}
      {forms.isError ? (
        <>
          <p role="alert" className="hint">{forms.error.message}</p>
          <button type="button" onClick={() => void forms.refetch()}>Try again</button>
        </>
      ) : null}
      {forms.data ? (
        <ul className="form-list">
          {forms.data.map((form) => {
            const isDefault = form.id === DEFAULT_FORM_ID;
            return (
              <li key={form.id}>
                <span className="form-name">{form.name}</span>
                <span className="form-actions">
                  <Link className="button" to={isDefault ? `/tables/${table.id}/records/new` : `/forms/${form.id}`} aria-label={`Fill in ${form.name}`}>Fill in</Link>
                  {isDefault ? null : (
                    <>
                      <Link className="button" to={`/forms/${form.id}/edit`} aria-label={`Edit ${form.name}`}>Edit</Link>
                      <button type="button" className="danger" aria-label={`Delete ${form.name}`} onClick={() => { setDeleteError(null); setRefused(false); setDeleting(form); }}>Delete</button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <Link className="button" to={`/tables/${table.id}/forms/new`}>New form</Link>

      {deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending || refused} error={deleteError} onConfirm={confirm} onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
