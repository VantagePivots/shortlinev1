import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CellValue, FieldDef, RecordDto, TableDef } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';
import { Page } from '../ui';
import { CellEditor } from './CellEditor';
import { ConfirmDialog, deleteQuestion } from './Dialogs';
import { NotFound } from './TablePage';
import { LinkedRecords } from './LinkedRecords';
import { LinkPicker } from './LinkPicker';
import { useSaveFailure } from './saveFailure';
import { fetchTable, recordKey, tableKey, useRecordMutations } from './useRecords';
import { displayText, isCalculated, isLinkValue, sameValue, toWire } from './values';

const GENERIC = 'Something went wrong. Try again.';
const failureText = (err: unknown) => (err instanceof ApiFailure ? err.message : GENERIC);

interface FormProps {
  table: TableDef;
  record: RecordDto | null;
  /** Values a new record starts with, such as the link to the record it was added from. */
  initial?: Record<string, CellValue>;
  /** Where Save goes after creating a record; the table page when not given. */
  afterCreate?: string;
  /** After a version conflict: fetches the record afresh and starts a new form from it, replacing what was typed. */
  onReload?(): Promise<void>;
  /**
   * After a refusal retrying cannot fix: fetches the table (and the record, where there is one) again without starting a
   * new form, so every typed value is kept. Offered as `Reload` on a record and `Reload the form` on a new one.
   */
  reloadForm?(): Promise<unknown>;
}

function RecordForm({ table, record, initial, afterCreate, onReload, reloadForm }: FormProps) {
  const navigate = useNavigate();
  const mutations = useRecordMutations(table.id);
  const fields = [...table.fields].sort((a, b) => a.position - b.position);

  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...initial, ...record?.values }));
  const saved = record;
  // Fields a value was typed or picked in; a fresh copy of the record keeps those values and shows the rest as saved.
  const touched = useRef(new Set<string>());
  const shownRecord = useRef(record);
  const failed = useSaveFailure();
  // Messages under inputs, each cleared when its input changes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A message from Reload the form when the table could not be fetched again.
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const label = saved?.label ?? null;
  const inputs = fields.filter((f) => !isCalculated(f)).map((f) => f.id);
  const offer = failed.offer;

  // A fresh copy of the record (Reload after a refusal) replaces what was not typed and keeps what was, for fields that can
  // still be edited.
  useEffect(() => {
    if (record === shownRecord.current) return;
    shownRecord.current = record;
    if (!record) return;
    setValues((typed) => {
      const next: Record<string, CellValue> = { ...initial, ...record.values };
      for (const id of touched.current) if (inputs.includes(id) && id in typed) next[id] = typed[id] ?? null;
      return next;
    });
  }, [record]);

  function edit(fieldId: string, value: CellValue) {
    touched.current.add(fieldId);
    setValues((all) => ({ ...all, [fieldId]: value }));
    setErrors(({ [fieldId]: _gone, ...rest }) => rest);
    failed.edited();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    await save();
  }

  async function save() {
    if (busy || offer.lock) return;
    setBusy(true);
    setErrors({});
    failed.sending();
    setReloadError(null);
    try {
      if (!saved) {
        const sent = Object.fromEntries(fields.filter((f) => !isCalculated(f) && f.id in values).map((f) => [f.id, toWire(values[f.id] ?? null)]));
        await mutations.create(sent);
        navigate(afterCreate ?? `/tables/${table.id}`);
        return;
      }
      const changed = Object.fromEntries(fields.filter((f) => !isCalculated(f) && !sameValue(values[f.id] ?? null, saved.values[f.id] ?? null)).map((f) => [f.id, toWire(values[f.id] ?? null)]));
      if (Object.keys(changed).length > 0) await mutations.update(saved.id, saved.version, changed);
      failed.succeeded();
      navigate(`/tables/${table.id}`);
    } catch (err) {
      const next = failed.failed(err, inputs);
      setErrors(next.kind === 'fields' ? next.fields : {});
    } finally {
      setBusy(false);
    }
  }

  /**
   * The reload this page offers. After a version conflict the saved record replaces what was typed; after a refusal
   * retrying cannot fix, the table (and record) are fetched again and what was typed is kept.
   */
  const reloadRun = offer.lock ? onReload ?? reloadForm : reloadForm;
  const reloadLabel = saved ? 'Reload' : 'Reload the form';

  async function runReload() {
    if (!reloadRun) return;
    try {
      await reloadRun();
      failed.reloaded();
      setErrors({});
      setReloadError(null);
    } catch (err) {
      setReloadError(failureText(err));
    }
  }

  async function confirmDelete() {
    if (!saved) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await mutations.remove(saved.id);
      navigate(`/tables/${table.id}`, { replace: true });
    } catch (err) {
      setDeleteError(failureText(err));
      setBusy(false);
    }
  }

  if (fields.length === 0) {
    return <p className="hint">This table has no fields yet. Add a field on the table page first.</p>;
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="record-form">
      {offer.alert !== null || reloadError !== null ? (
        <div role="alert" className="form-alert grid-alert">
          <span>{reloadError ?? offer.alert}</span>
          {offer.tryAgain ? <button type="button" disabled={busy} onClick={() => void save()}>Try again</button> : null}
          {offer.reload && reloadRun ? <button type="button" onClick={() => void runReload()}>{reloadLabel}</button> : null}
        </div>
      ) : null}
      <fieldset disabled={offer.lock} className="record-lock">
        {fields.map((field) => {
          const id = `record-field-${field.id}`;
          if (isCalculated(field)) {
            return (
              <div className="field" key={field.id}>
                <label htmlFor={id}>{field.name}</label>
                <output id={id} className="calculated">{displayText(saved?.values[field.id] ?? null, field)}</output>
              </div>
            );
          }
          if (field.type === 'link') {
            const current = values[field.id];
            return (
              <div className="field" key={field.id}>
                <span className="field-caption">{field.name}</span>
                <LinkPicker field={field} value={isLinkValue(current) ? current : null} label={field.name} error={errors[field.id]} onCommit={(v) => edit(field.id, v)} />
              </div>
            );
          }
          return (
            <div className="field" key={field.id}>
              <label htmlFor={id}>{field.name}</label>
              <CellEditor live id={id} field={field} value={values[field.id] ?? null} error={errors[field.id]} onCommit={(v) => edit(field.id, v)} />
            </div>
          );
        })}
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>Save</button>
          {saved ? <button type="button" className="danger" disabled={busy} onClick={() => { setDeleteError(null); setDeleting(true); }}>Delete</button> : null}
        </div>
      </fieldset>
      {deleting ? (
        <ConfirmDialog
          question={label ? deleteQuestion(label) : "Delete this record? This can't be undone."}
          busy={busy}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(false)}
        />
      ) : null}
    </form>
  );
}

// A record id from the address; anything else is never put in a request.
const ID_IN_URL = /^[A-Za-z0-9_-]{1,64}$/;

/** What `?link=<link field>&to=<record>` asks for: the link field and the id, or null when the address does not name a link field of this table. */
function prefillFrom(table: TableDef, params: URLSearchParams): { field: FieldDef; to: string; target: string } | null {
  const link = params.get('link');
  const to = params.get('to');
  if (link === null || to === null || !ID_IN_URL.test(to)) return null;
  const field = table.fields.find((f) => f.id === link);
  if (!field || field.config?.kind !== 'link') return null;
  return { field, to, target: field.config.targetTableId };
}

/** Keyed on the table and record so moving between records always mounts fresh and fetches. */
export function RecordPage() {
  const { tableId = '', id = 'new' } = useParams();
  return <RecordPageBody key={`${tableId}/${id}`} />;
}

function RecordPageBody() {
  const { tableId = '', id } = useParams();
  const queryClient = useQueryClient();
  const [generation, setGeneration] = useState(0);
  const [params] = useSearchParams();
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const record = useQuery({
    queryKey: recordKey(tableId, id ?? ''),
    queryFn: () => api<RecordDto>('GET', `/api/tables/${tableId}/records/${id}`),
    enabled: id !== undefined,
    // Every open fetches the record again; once open, the form keeps its own copy and only Reload fetches again.
    refetchOnMount: 'always',
    staleTime: Infinity,
  });

  const prefill = id === undefined && table.data ? prefillFrom(table.data, params) : null;
  const parent = useQuery({
    queryKey: recordKey(prefill?.target ?? '', prefill?.to ?? ''),
    queryFn: () => api<RecordDto>('GET', `/api/tables/${prefill?.target}/records/${prefill?.to}`),
    enabled: prefill !== null,
    retry: false,
    refetchOnMount: 'always',
    staleTime: Infinity,
  });

  if (table.isPending) return <p role="status" className="page">Loading table...</p>;
  if (table.error instanceof ApiFailure && table.error.code === 'not_found') {
    return <NotFound what="table" backTo="/" backLabel="Back to your apps" />;
  }
  if (!table.data) {
    return <Page title="Record"><p role="alert" className="form-alert">{table.error?.message ?? GENERIC}</p></Page>;
  }
  const def = table.data;
  const back = <Link className="back" to={`/tables/${def.id}`}>{`Back to ${def.name}`}</Link>;

  if (id !== undefined && record.error instanceof ApiFailure && record.error.code === 'not_found') {
    return <Page title="Not found">{back}<p>This record doesn't exist or you don't have access to it.</p></Page>;
  }

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: recordKey(tableId, id ?? '') });
    setGeneration((g) => g + 1);
  }

  /**
   * Fetches the table, and the record when `withRecord`, again and hands them to the open form, which keeps what was typed.
   * A table or record that is gone puts the page in its not-found state; any other failure is thrown for the form to show.
   */
  async function refresh(withRecord: boolean) {
    try {
      const [freshTable, freshRecord] = await Promise.all([
        fetchTable(tableId),
        withRecord ? api<RecordDto>('GET', `/api/tables/${tableId}/records/${id}`) : Promise.resolve(null),
      ]);
      queryClient.setQueryData(tableKey(tableId), freshTable);
      if (freshRecord) queryClient.setQueryData(recordKey(tableId, id ?? ''), freshRecord);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'not_found') {
        await Promise.all([table.refetch(), withRecord ? record.refetch() : null]);
      }
      throw err;
    }
  }

  const ready = record.isSuccess && record.isFetchedAfterMount;
  const loading = id !== undefined && !record.isError && !ready;

  return (
    <Page title={id === undefined ? 'New record' : 'Record'}>
      {back}
      {id === undefined && prefill !== null && parent.isPending ? <p role="status">Loading linked record...</p> : null}
      {id === undefined && (prefill === null || !parent.isPending) ? (
        <RecordForm
          table={def}
          record={null}
          reloadForm={() => refresh(false)}
          {...(prefill && parent.data ? { initial: { [prefill.field.id]: { id: prefill.to, label: parent.data.label } }, afterCreate: `/tables/${prefill.target}/records/${prefill.to}` } : {})}
        />
      ) : null}
      {loading ? <p role="status">Loading record...</p> : null}
      {id !== undefined && record.isError ? (
        <>
          <p role="alert" className="form-alert">{record.error.message}</p>
          <button type="button" onClick={() => void record.refetch()}>Try again</button>
        </>
      ) : null}
      {id !== undefined && ready ? <RecordForm key={generation} table={def} record={record.data} onReload={reload} reloadForm={() => refresh(true)} /> : null}
      {id !== undefined && ready ? <LinkedRecords table={def} recordId={id} /> : null}
    </Page>
  );
}
