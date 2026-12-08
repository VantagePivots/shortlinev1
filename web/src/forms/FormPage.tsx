import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { FormView, RecordDto } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { rightsOf } from '../access';
import { usePausedWords } from '../account/api';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { AppScope } from '../people/api';
import { Page } from '../ui';
import { NotFound } from '../tables/TablePage';
import { recordKey, recordPath, recordsKey } from '../tables/useRecords';
import type { WireValue } from '../tables/values';
import { fetchForm, formKey, formRecordPath, formRecordsPath } from './api';
import { FormEdit } from './FormEdit';
import { FormEntry } from './FormEntry';

const isNotFound = (err: unknown) => err instanceof ApiFailure && err.code === 'not_found';

/** `/forms/:formId` fills in a new entry; `/forms/:formId/records/:recordId` shows a saved record through the form. */
export function FormPage() {
  const { formId = '', recordId } = useParams();
  return recordId === undefined
    ? <NewEntryPage key={formId} formId={formId} />
    : <RecordThroughFormPage key={`${formId}/${recordId}`} formId={formId} recordId={recordId} />;
}

function useForm(formId: string) {
  return useQuery({ queryKey: formKey(formId), queryFn: () => fetchForm(formId) });
}

/** What the page shows while the form is not there to fill in: loading, not found, or a failure to try again. */
function formWait(form: UseQueryResult<FormView>) {
  if (form.data) return null;
  if (form.isPending) return <p role="status" className="page">Loading form...</p>;
  if (isNotFound(form.error)) return <NotFound what="form" backTo="/apps" backLabel="Back to your apps" />;
  return (
    <Page title="Form">
      <p role="alert" className="form-alert">{form.error?.message ?? UNEXPECTED}</p>
      <button type="button" onClick={() => void form.refetch()}>Try again</button>
    </Page>
  );
}

const backTo = (view: FormView) => ({ to: `/apps/${view.table.appId}`, label: 'Back to tables' });

/**
 * The form's page for someone whose role does not allow what it is for: the form's name and what the role can't do, in
 * place of the form. Reached after a save that made a record its writer may not change, it says Saved first. In place of
 * a form that was drawn (its Reload found the role no longer allows it), its heading takes focus.
 */
function NotForRole({ view, message, justSaved = false, takeFocus = false }: { view: FormView; message: string; justSaved?: boolean; takeFocus?: boolean }) {
  const back = backTo(view);
  const heading = useRef<HTMLHeadingElement>(null);
  // Put in after the page is drawn, so the status region is there before its text and the text is announced.
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (justSaved) setSaved(true);
    if (justSaved || takeFocus) heading.current?.focus();
  }, []); // once, as the page opens
  return (
    <section className="page form-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <p className="form-table">{view.table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{view.form.name}</h1>
      <p role="status" className="saved">{saved ? 'Saved' : ''}</p>
      <p className="limit-words">{message}</p>
    </section>
  );
}

function NewEntryPage({ formId }: { formId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const form = useForm(formId);
  // While the account is paused nothing can be added, and the page says so in place of the role's words.
  const paused = usePausedWords();
  // Set once the form is drawn: what takes its place later takes focus too.
  const drawn = useRef(false);
  const wait = formWait(form);
  if (wait || !form.data) return wait;
  const view = form.data;
  if (!rightsOf(view.table).add) return <NotForRole view={view} message={paused ?? ROLE_MESSAGES.cantAdd} takeFocus={drawn.current} />;
  drawn.current = true;

  async function create(values: Record<string, WireValue>): Promise<RecordDto> {
    const record = await api<RecordDto>('POST', formRecordsPath(formId), { values });
    // The saved record's page opens from this answer, so it can say Saved whatever its own fetch then meets.
    queryClient.setQueryData(recordKey(view.table.id, record.id), record);
    void queryClient.invalidateQueries({ queryKey: recordsKey(view.table.id) });
    return record;
  }

  async function reloadForm() {
    const fresh = await form.refetch();
    if (fresh.error) throw fresh.error;
  }

  return (
    <AppScope.Provider value={view.table.appId}>
      <FormEntry table={view.table} form={view.form} timeZone={view.timeZone} back={backTo(view)} create={create} reloadForm={reloadForm}
        onSaved={(record) => navigate(`/forms/${formId}/records/${record.id}`, { state: { saved: true } })} />
    </AppScope.Provider>
  );
}

function RecordThroughFormPage({ formId, recordId }: { formId: string; recordId: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // `Saved` belongs to the save that led here. The browser keeps a history entry's state through a reload of the page,
  // so the state is taken off the entry at once: reloading the address later shows the record without claiming a save.
  const [justSaved] = useState(() => (location.state as { saved?: unknown } | null)?.saved === true);
  useEffect(() => {
    if (justSaved) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, []); // once, on arrival
  // Increased after each Reload, so the fresh copy starts a fresh edit; a successful save stays on the same one.
  const [generation, setGeneration] = useState(0);
  const form = useForm(formId);
  // While the account is paused nothing can be changed, and the page says so in place of the role's words.
  const paused = usePausedWords();
  const tableId = form.data?.table.id ?? '';
  const record = useQuery({
    queryKey: recordKey(tableId, recordId),
    queryFn: () => api<RecordDto>('GET', recordPath(tableId, recordId)),
    // Not read for someone whose role may not change it: the form is not drawn for them.
    enabled: form.data !== undefined && rightsOf(form.data.table).change,
    // Every open fetches the record again; once open, the edit keeps its own copy and only Reload starts from a new one.
    refetchOnMount: 'always',
    staleTime: Infinity,
  });

  // Set once this open fetched the record, or at once when the save that led here answered with it (its fresh copy is
  // fetched behind the page). From then on the edit stays, whatever a later fetch answers: a record that has since gone
  // answers the next Save, which keeps what was typed. Only a record that could not be loaded is not found.
  const opened = useRef(false);
  // Set once the form is drawn: what takes its place later takes focus too.
  const drawn = useRef(false);
  if (record.isSuccess && record.isFetchedAfterMount) opened.current = true;
  if (justSaved && record.data) opened.current = true;

  const wait = formWait(form);
  if (wait || !form.data) return wait;
  const view = form.data;
  const back = backTo(view);
  if (!rightsOf(view.table).change) return <NotForRole view={view} message={paused ?? ROLE_MESSAGES.cantChange} justSaved={justSaved} takeFocus={drawn.current} />;

  if (!opened.current || !record.data) {
    if (isNotFound(record.error)) return <NotFound what="record" backTo={back.to} backLabel={back.label} />;
    if (record.isError) {
      return (
        <Page title={view.form.name}>
          <p role="alert" className="form-alert">{record.error.message}</p>
          <button type="button" onClick={() => void record.refetch()}>Try again</button>
        </Page>
      );
    }
    return <p role="status" className="page">Loading record...</p>;
  }

  async function update(version: number, values: Record<string, WireValue>): Promise<RecordDto> {
    const saved = await api<RecordDto>('PATCH', formRecordPath(formId, recordId), { version, values });
    queryClient.setQueryData(recordKey(view.table.id, recordId), saved);
    void queryClient.invalidateQueries({ queryKey: recordsKey(view.table.id) });
    return saved;
  }

  async function reload() {
    const fresh = await record.refetch();
    if (fresh.error) throw fresh.error;
    setGeneration((g) => g + 1);
  }

  /** Fetches the form and the record again for the open edit, which keeps what was typed. */
  async function reloadForm(): Promise<RecordDto> {
    const [freshForm, freshRecord] = await Promise.all([form.refetch(), record.refetch()]);
    if (freshForm.error) throw freshForm.error;
    if (freshRecord.error) throw freshRecord.error;
    if (!freshRecord.data) throw new Error('No record');
    return freshRecord.data;
  }

  drawn.current = true;
  return (
    <AppScope.Provider value={view.table.appId}>
      <FormEdit key={generation} table={view.table} form={view.form} record={record.data} justSaved={justSaved && generation === 0}
        back={back} update={update} reload={reload} reloadForm={reloadForm} />
    </AppScope.Provider>
  );
}
