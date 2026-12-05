import { useRef, useState, type FormEvent } from 'react';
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
import { saveFailure, saveOffer, type SaveFailure } from './saveFailure';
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
  /** Fetches the record afresh and starts a new form from it; offered as `Reload`. */
  onReload?(): Promise<void>;
  /** Where there is no record to fetch: fetches the table again and keeps every typed value; offered as `Reload the form`. */
  reloadForm?(): Promise<unknown>;
}

function RecordForm({ table, record, initial, afterCreate, onReload, reloadForm }: FormProps) {
  const navigate = useNavigate();
  const mutations = useRecordMutations(table.id);
  const fields = [...table.fields].sort((a, b) => a.position - b.position);

  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...initial, ...record?.values }));
  const saved = record;
  // The last save's failure, or null; what it means for the page comes from saveOffer.
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  // The failure a repeated refusal is compared with: the last one, forgotten after a success or any change to a value.
  const lastFailure = useRef<SaveFailure | null>(null);
  // Messages under inputs, each cleared when its input changes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A message from Reload the form when the table could not be fetched again.
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const label = saved?.label ?? null;
  const inputs = fields.filter((f) => !isCalculated(f)).map((f) => f.id);
  const offer = saveOffer(failure);

  function edit(fieldId: string, value: CellValue) {
    setValues((all) => ({ ...all, [fieldId]: value }));
    setErrors(({ [fieldId]: _gone, ...rest }) => rest);
    lastFailure.current = null;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    await save();
  }

  async function save() {
    if (busy || offer.lock) return;
    setBusy(true);
    setErrors({});
    setFailure(null);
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
      lastFailure.current = null;
      navigate(`/tables/${table.id}`);
    } catch (err) {
      const next = saveFailure(err, inputs, lastFailure.current);
      lastFailure.current = next;
      setFailure(next);
      setErrors(saveOffer(next).fields);
    } finally {
      setBusy(false);
    }
  }

  /** The reload this page offers: the record afresh where there is one, otherwise the table again with every typed value kept. */
  const reload = onReload
    ? { label: 'Reload', run: onReload }
    : reloadForm ? { label: 'Reload the form', run: reloadForm } : null;

  async function runReload() {
    if (!reload) return;
    try {
      await reload.run();
      lastFailure.current = null;
      setFailure(null);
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
          {offer.reload && reload ? <button type="button" onClick={() => void runReload()}>{reload.label}</button> : null}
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
          reloadForm={() => table.refetch({ throwOnError: true })}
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
      {id !== undefined && ready ? <RecordForm key={generation} table={def} record={record.data} onReload={reload} /> : null}
      {id !== undefined && ready ? <LinkedRecords table={def} recordId={id} /> : null}
    </Page>
  );
}
