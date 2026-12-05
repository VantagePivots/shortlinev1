import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CellValue, RecordDto, TableDef } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';
import { Page } from '../ui';
import { CellEditor } from './CellEditor';
import { ConfirmDialog, deleteQuestion } from './Dialogs';
import { NotFound } from './TablePage';
import { LinkPicker } from './LinkPicker';
import { fetchTable, recordKey, tableKey, useRecordMutations } from './useRecords';
import { displayText, isCalculated, isLinkValue, sameValue, toWire } from './values';

const GENERIC = 'Something went wrong. Try again.';
const failureText = (err: unknown) => (err instanceof ApiFailure ? err.message : GENERIC);

interface FormProps {
  table: TableDef;
  record: RecordDto | null;
  onReload?(): Promise<void>;
}

function RecordForm({ table, record, onReload }: FormProps) {
  const navigate = useNavigate();
  const mutations = useRecordMutations(table.id);
  const fields = [...table.fields].sort((a, b) => a.position - b.position);

  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...record?.values }));
  const saved = record;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<{ message: string; conflict: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const label = saved?.label ?? null;

  function edit(fieldId: string, value: CellValue) {
    setValues((all) => ({ ...all, [fieldId]: value }));
    setErrors(({ [fieldId]: _gone, ...rest }) => rest);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrors({});
    setAlert(null);
    try {
      if (!saved) {
        const sent = Object.fromEntries(fields.filter((f) => !isCalculated(f) && f.id in values).map((f) => [f.id, toWire(values[f.id] ?? null)]));
        await mutations.create(sent);
        navigate(`/tables/${table.id}`);
        return;
      }
      const changed = Object.fromEntries(fields.filter((f) => !isCalculated(f) && !sameValue(values[f.id] ?? null, saved.values[f.id] ?? null)).map((f) => [f.id, toWire(values[f.id] ?? null)]));
      if (Object.keys(changed).length > 0) await mutations.update(saved.id, saved.version, changed);
      navigate(`/tables/${table.id}`);
    } catch (err) {
      if (!(err instanceof ApiFailure)) {
        setAlert({ message: GENERIC, conflict: false });
      } else if (err.code === 'conflict') {
        setAlert({ message: err.message, conflict: true });
      } else {
        const known = Object.fromEntries(Object.entries(err.fields ?? {}).filter(([id]) => fields.some((f) => f.id === id)));
        setErrors(known);
        setAlert(Object.keys(known).length > 0 ? null : { message: err.message, conflict: false });
      }
    } finally {
      setBusy(false);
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
    <form onSubmit={(e) => void save(e)} noValidate className="record-form">
      {alert ? (
        <div role="alert" className="form-alert grid-alert">
          <span>{alert.message}</span>
          {alert.conflict && onReload ? <button type="button" onClick={() => void onReload()}>Reload</button> : null}
        </div>
      ) : null}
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

/** Keyed on the table and record so moving between records always mounts fresh and fetches. */
export function RecordPage() {
  const { tableId = '', id = 'new' } = useParams();
  return <RecordPageBody key={`${tableId}/${id}`} />;
}

function RecordPageBody() {
  const { tableId = '', id } = useParams();
  const queryClient = useQueryClient();
  const [generation, setGeneration] = useState(0);
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const record = useQuery({
    queryKey: recordKey(tableId, id ?? ''),
    queryFn: () => api<RecordDto>('GET', `/api/tables/${tableId}/records/${id}`),
    enabled: id !== undefined,
    // Every open fetches the record again; once open, the form keeps its own copy and only Reload fetches again.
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
      {id === undefined ? <RecordForm table={def} record={null} /> : null}
      {loading ? <p role="status">Loading record...</p> : null}
      {id !== undefined && record.isError ? (
        <>
          <p role="alert" className="form-alert">{record.error.message}</p>
          <button type="button" onClick={() => void record.refetch()}>Try again</button>
        </>
      ) : null}
      {id !== undefined && ready ? <RecordForm key={generation} table={def} record={record.data} onReload={reload} /> : null}
    </Page>
  );
}
