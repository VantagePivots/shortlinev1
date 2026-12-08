import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { defaultForm } from '@shortline/shared/forms';
import type { AttachmentValue, CellValue, FieldDef, RecordDto, TableDef } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { mayWrite, rightsOf } from '../access';
import { usePausedWords } from '../account/api';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { AttachmentFiles, AttachmentInput } from '../files/AttachmentInput';
import { UploadsHold } from '../files/UploadsHold';
import { useUploads, withUploadedFile } from '../files/useUploads';
import { FormEntry, NONE_TO_FILL, NONE_TO_FILL_ROLE } from '../forms/FormEntry';
import { changedSince, useLeaveGuard } from '../forms/useLeaveGuard';
import { AppScope } from '../people/api';
import { Page } from '../ui';
import { CellEditor } from './CellEditor';
import { ConfirmDialog, deleteQuestion } from './Dialogs';
import { holdProps } from './hold';
import { NotFound } from './TablePage';
import { LinkedRecords } from './LinkedRecords';
import { LinkPicker } from './LinkPicker';
import { NO_FIELDS_SEEN } from './RecordGrid';
import { sendAgainIfUntouched } from './afterChange';
import { SaveAlert } from './SaveAlert';
import { useSaveFailure } from './saveFailure';
import { fetchRecord, fetchTable, recordKey, recordPath, tableKey, useRecordMutations } from './useRecords';
import { displayText, filesOf, isCalculated, isLinkValue, sameValue, toWire } from './values';

const failureText = (err: unknown) => (err instanceof ApiFailure ? err.message : UNEXPECTED);

/** Above a record's fields for someone whose role may view the table's records but not change them. */
export const READ_ONLY_NOTE = 'Your role can view this record but not change it.';
// A table with nothing to fill in: told how to change that only to someone who may design the table.
export const NO_FIELDS_DESIGN = `${NO_FIELDS_SEEN} Add a field on the table page first.`;
export const NONE_TO_FILL_DESIGN = `${NONE_TO_FILL} Add a field on the table page first.`;

interface FormProps {
  /** The page's heading, where focus lands when the save alert goes away holding it. */
  heading: RefObject<HTMLElement | null>;
  table: TableDef;
  record: RecordDto;
  /** After a version conflict: fetches the record afresh and starts a new form from it, replacing what was typed. */
  onReload(): Promise<void>;
  /**
   * After a refusal retrying cannot fix: fetches the table and the record again without starting a new form, so every
   * typed value is kept. Offered as `Reload`.
   */
  reloadForm(): Promise<unknown>;
}

/** The record page saves through the table's design, which can change under it, for a saved record. */
const RECORD_FORM = { form: true, record: true, everyField: true } as const;

/**
 * A saved record: every field of the table, Save and Delete. Leaving with changes not yet saved asks first; while a save
 * is out the inputs take nothing; a message saying a field has left the table offers the reload that keeps what was typed.
 */
function RecordForm({ table, record, heading, onReload, reloadForm }: FormProps) {
  const navigate = useNavigate();
  const mutations = useRecordMutations(table.id);
  const fields = [...table.fields].sort((a, b) => a.position - b.position);
  const rights = rightsOf(table);
  // The fields typed in: not calculated ones, nor those the reader's role does not let them change.
  const writable = (field: FieldDef) => !isCalculated(field) && mayWrite(rights, field.id);

  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...record.values }));
  const saved = record;
  // Fields a value was typed or picked in; a fresh copy of the record keeps those values and shows the rest as saved.
  const touched = useRef(new Set<string>());
  const shownRecord = useRef(record);
  const failed = useSaveFailure(RECORD_FORM);
  // While the account is paused nothing can be changed, and the page says so where a role's limit would be said.
  const paused = usePausedWords();
  // Messages under inputs, each cleared when its input changes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A message from Reload the form when the table could not be fetched again.
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const label = saved.label;
  const inputs = fields.filter(writable).map((f) => f.id);
  // Nothing here the reader may change: no right to change, or every field that could be typed in is read-only for them.
  const viewOnly = !rights.change || (inputs.length === 0 && fields.some((f) => !isCalculated(f)));
  const offer = failed.offer;
  // A finished upload joins its field's files as they are then, so two finishing together both land.
  const uploads = useUploads(table.id, (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => {
    touched.current.add(fieldId);
    setValues(withUploadedFile(fieldId, file, laterIds));
    setErrors(({ [fieldId]: _gone, ...rest }) => rest);
    failed.edited();
  });
  // A file picked counts as a change from the moment it is picked, whether it is uploading, failed or uploaded.
  const leave = useLeaveGuard(changedSince(inputs, values, saved.values) || uploads.items.length > 0);

  // A fresh copy of the record (Reload after a refusal) replaces what was not typed and keeps what was, for fields that can
  // still be edited.
  useEffect(() => {
    if (record === shownRecord.current) return;
    shownRecord.current = record;
    setValues((typed) => {
      const next: Record<string, CellValue> = { ...record.values };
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
    // While a file of the page is uploading nothing is sent (an Enter in a text box included); the status line says why.
    if (busy || offer.lock || uploads.running || viewOnly) return;
    setBusy(true);
    setErrors({});
    failed.sending();
    setReloadError(null);
    try {
      const changed = Object.fromEntries(fields.filter((f) => writable(f) && !sameValue(values[f.id] ?? null, saved.values[f.id] ?? null)).map((f) => [f.id, toWire(values[f.id] ?? null)]));
      if (Object.keys(changed).length > 0) {
        const send = (version: number) => mutations.update(saved.id, version, changed);
        // Refused because the record changed after it was read (an automation's change, say): sent once more under the new
        // version when none of the fields changed here was changed there.
        await send(saved.version).catch((refusal: unknown) =>
          sendAgainIfUntouched(refusal, saved.version, saved.values, Object.keys(changed), () => fetchRecord(table.id, saved.id), send));
      }
      failed.succeeded();
      leave.allowLeave();
      navigate(`/tables/${table.id}`);
    } catch (err) {
      setErrors(failed.failed(err, inputs).fields);
    } finally {
      setBusy(false);
    }
  }

  // The reload the offer names: `replace` starts a new form from the saved record, `keep` refetches and keeps what was typed.
  const reloadRun = offer.reload ? { replace: onReload, keep: reloadForm }[offer.reload] : undefined;

  async function runReload() {
    if (!reloadRun) return;
    setReloadError(null);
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
    setBusy(true);
    setDeleteError(null);
    try {
      await mutations.remove(saved.id);
      leave.allowLeave();
      navigate(`/tables/${table.id}`, { replace: true });
    } catch (err) {
      setDeleteError(failureText(err));
      setBusy(false);
    }
  }

  if (fields.length === 0) {
    return <p className="hint">{rights.design ? NO_FIELDS_DESIGN : NO_FIELDS_SEEN}</p>;
  }
  // Only the first person field says while the app's people are read and why they could not be; the others are quiet.
  const speaker = fields.find((f) => f.type === 'user' && writable(f))?.id;

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="record-form">
      {viewOnly ? <p className="hint limit-words">{(!rights.change && paused) || READ_ONLY_NOTE}</p> : null}
      <fieldset disabled={offer.lock} className="record-lock">
        {fields.map((field) => {
          const id = `record-field-${field.id}`;
          // Files the reader may not change still open, each one.
          if (!writable(field) && field.type === 'attachment' && filesOf(saved.values[field.id]).length > 0) {
            return (
              <div className="field" key={field.id}>
                <span className="field-caption">{field.name}</span>
                <AttachmentFiles files={filesOf(saved.values[field.id])} label={field.name} />
              </div>
            );
          }
          // A calculated field, and one the reader may not change, is its value as text.
          if (!writable(field)) {
            return (
              <div className="field" key={field.id}>
                <label htmlFor={id}>{field.name}</label>
                <output id={id} className="calculated">{displayText(saved.values[field.id] ?? null, field)}</output>
              </div>
            );
          }
          if (field.type === 'attachment') {
            return (
              <div className="field" key={field.id}>
                <span className="field-caption">{field.name}</span>
                <AttachmentInput field={field} label={field.name} value={filesOf(values[field.id])} uploads={uploads} error={errors[field.id]} readOnly={busy}
                  onChange={(v) => { if (!busy) edit(field.id, v); }} />
              </div>
            );
          }
          if (field.type === 'link') {
            const current = values[field.id];
            return (
              <div className="field" key={field.id}>
                <span className="field-caption">{field.name}</span>
                <LinkPicker field={field} value={isLinkValue(current) ? current : null} label={field.name} error={errors[field.id]} readOnly={busy}
                  onCommit={(v) => { if (!busy) edit(field.id, v); }} />
              </div>
            );
          }
          return (
            <div className="field" key={field.id}>
              <label htmlFor={id}>{field.name}</label>
              <CellEditor live id={id} field={field} value={values[field.id] ?? null} error={errors[field.id]} readOnly={busy}
                quiet={field.id !== speaker} onCommit={(v) => { if (!busy) edit(field.id, v); }} />
            </div>
          );
        })}
      </fieldset>
      {/* Outside the locked fields, so Reload can be pressed after a conflict; right above the buttons that were pressed. */}
      <SaveAlert landing={heading} offer={offer} message={reloadError} busy={busy} onTryAgain={() => void save()}
        reload={reloadRun ? { label: 'Reload', run: runReload } : null} />
      {!viewOnly || rights.delete ? (
        <fieldset disabled={offer.lock} className="record-lock">
          <div className="actions">
            {/* Held while a save is out, so it keeps focus; off only while uploads are running or the record is locked. */}
            {!viewOnly ? <button type="submit" className="primary" disabled={uploads.running} {...holdProps(busy)}>Save</button> : null}
            {rights.delete ? (
              <button type="button" className="danger" disabled={busy} onClick={() => { setDeleteError(null); setDeleting(true); }}>Delete</button>
            ) : null}
          </div>
        </fieldset>
      ) : null}
      <UploadsHold uploads={uploads} />
      {deleting ? (
        <ConfirmDialog
          question={label ? deleteQuestion(label) : "Delete this record? This can't be undone."}
          busy={busy}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(false)}
        />
      ) : null}
      {leave.prompt}
    </form>
  );
}

// A record id from the address; anything else is never put in a request.
const ID_IN_URL = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * What `?link=<link field>&to=<record>` asks for: the link field and the id, or null when the address does not name a
 * link field of this table the reader may set.
 */
function prefillFrom(table: TableDef, params: URLSearchParams): { field: FieldDef; to: string; target: string } | null {
  const link = params.get('link');
  const to = params.get('to');
  if (link === null || to === null || !ID_IN_URL.test(to)) return null;
  const field = table.fields.find((f) => f.id === link);
  if (!field || field.config?.kind !== 'link' || rightsOf(table).readOnly.includes(field.id)) return null;
  return { field, to, target: field.config.targetTableId };
}

/** Keyed on the table and record so moving between records always mounts fresh and fetches. */
export function RecordPage() {
  const { tableId = '', id } = useParams();
  return id === undefined ? <NewRecordPage key={tableId} /> : <RecordPageBody key={`${tableId}/${id}`} />;
}

const isNotFound = (err: unknown) => err instanceof ApiFailure && err.code === 'not_found';

/** What the page shows while the table is not there: loading, not found, or the failure. */
function tableWait(table: UseQueryResult<TableDef>) {
  if (table.isPending) return <p role="status" className="page">Loading table...</p>;
  if (isNotFound(table.error)) return <NotFound what="table" backTo="/apps" backLabel="Back to your apps" />;
  if (!table.data) return <Page title="Record"><p role="alert" className="form-alert">{table.error?.message ?? UNEXPECTED}</p></Page>;
  return null;
}

/**
 * A new record's page for someone who may not add one (their role, or a paused account): why, in place of the form. In
 * place of a form that was drawn (its Reload found nothing can be added), its heading takes focus.
 */
function CantAdd({ back, message, takeFocus }: { back: { to: string; label: string }; message: string; takeFocus: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // As first drawn: a heading that took focus stays one that can hold it.
  const [focusing] = useState(takeFocus);
  useEffect(() => {
    if (focusing) heading.current?.focus();
  }, []); // once, as the page is drawn
  return (
    <Page title="New record" headingRef={focusing ? heading : undefined}>
      <Link className="back" to={back.to}>{back.label}</Link>
      <p className="limit-words">{message}</p>
    </Page>
  );
}

/**
 * `/tables/:tableId/records/new`: the table's default form. `?link=<link field>&to=<record>` starts every entry linked to
 * that record, and Save then goes back to it.
 */
function NewRecordPage() {
  const { tableId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mutations = useRecordMutations(tableId);
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  // Drawn from the table, and drawn again only when the table is fetched again. A field the reader's role makes read-only
  // is left out: a new entry cannot set it.
  const form = useMemo(() => {
    if (!table.data) return null;
    const { readOnly } = rightsOf(table.data);
    return defaultForm({ ...table.data, fields: table.data.fields.filter((f) => !readOnly.includes(f.id)) });
  }, [table.data]);
  const mayAdd = table.data ? rightsOf(table.data).add : false;
  // While the account is paused nothing can be added, and the page says so in place of the role's words.
  const paused = usePausedWords();
  // Set once the entry is drawn: what takes its place later (a Reload found nothing can be added) takes focus.
  const drawn = useRef(false);

  const prefill = table.data ? prefillFrom(table.data, params) : null;
  const parent = useQuery({
    queryKey: recordKey(prefill?.target ?? '', prefill?.to ?? ''),
    queryFn: () => api<RecordDto>('GET', recordPath(prefill?.target ?? '', prefill?.to ?? '')),
    // Nothing is read for an entry the reader may not make.
    enabled: prefill !== null && mayAdd,
    retry: false,
    refetchOnMount: 'always',
    staleTime: Infinity,
  });

  const wait = tableWait(table);
  if (wait || !table.data || !form) return wait;
  const def = table.data;
  const back = { to: `/tables/${def.id}`, label: `Back to ${def.name}` };
  const design = rightsOf(def).design;

  if (!mayAdd) return <CantAdd back={back} message={paused ?? ROLE_MESSAGES.cantAdd} takeFocus={drawn.current} />;
  if (prefill !== null && parent.isPending) return <p role="status" className="page">Loading linked record...</p>;
  if (form.fields.length === 0) {
    return (
      <Page title="New record">
        <Link className="back" to={back.to}>{back.label}</Link>
        <p className="hint">{def.fields.length === 0
          ? (design ? NO_FIELDS_DESIGN : NO_FIELDS_SEEN)
          : (design ? NONE_TO_FILL_DESIGN : def.fields.some((f) => !isCalculated(f)) ? NONE_TO_FILL_ROLE : NONE_TO_FILL)}</p>
      </Page>
    );
  }

  // A link to a record that could not be fetched is left blank, and Save goes to the table.
  const from = prefill && parent.data ? { ...prefill, label: parent.data.label } : null;
  const initial = from ? { [from.field.id]: { id: from.to, label: from.label } } : undefined;

  /** Fetches the table again for the open entry, which keeps what was typed; a table that is gone shows the not-found page. */
  async function reloadForm() {
    try {
      queryClient.setQueryData(tableKey(tableId), await fetchTable(tableId));
    } catch (err) {
      if (isNotFound(err)) await table.refetch();
      throw err;
    }
  }

  drawn.current = true;
  return (
    <AppScope.Provider value={def.appId}>
      <FormEntry table={def} form={form} timeZone="UTC" back={back} create={mutations.create} reloadForm={reloadForm}
        {...(initial ? { initial } : {})}
        onSaved={() => navigate(from ? `/tables/${from.target}/records/${from.to}` : `/tables/${def.id}`)} />
    </AppScope.Provider>
  );
}

function RecordPageBody() {
  const { tableId = '', id = '' } = useParams();
  const queryClient = useQueryClient();
  const [generation, setGeneration] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const record = useQuery({
    queryKey: recordKey(tableId, id),
    queryFn: () => api<RecordDto>('GET', recordPath(tableId, id)),
    // Every open fetches the record again; once open, the form keeps its own copy and only Reload fetches again.
    refetchOnMount: 'always',
    staleTime: Infinity,
  });

  const wait = tableWait(table);
  if (wait || !table.data) return wait;
  const def = table.data;
  const back = <Link className="back" to={`/tables/${def.id}`}>{`Back to ${def.name}`}</Link>;

  if (isNotFound(record.error)) {
    return <Page title="Not found">{back}<p>This record doesn't exist or you don't have access to it.</p></Page>;
  }

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: recordKey(tableId, id) });
    setGeneration((g) => g + 1);
  }

  /**
   * Fetches the table and the record again and hands them to the open form, which keeps what was typed. A table or record
   * that is gone puts the page in its not-found state; any other failure is thrown for the form to show.
   */
  async function refresh() {
    try {
      const [freshTable, freshRecord] = await Promise.all([fetchTable(tableId), api<RecordDto>('GET', recordPath(tableId, id))]);
      queryClient.setQueryData(tableKey(tableId), freshTable);
      queryClient.setQueryData(recordKey(tableId, id), freshRecord);
    } catch (err) {
      if (isNotFound(err)) await Promise.all([table.refetch(), record.refetch()]);
      throw err;
    }
  }

  const ready = record.isSuccess && record.isFetchedAfterMount;

  return (
    <AppScope.Provider value={def.appId}>
      <Page title="Record" headingRef={heading}>
        {back}
        {!record.isError && !ready ? <p role="status">Loading record...</p> : null}
        {record.isError ? (
          <>
            <p role="alert" className="form-alert">{record.error.message}</p>
            <button type="button" onClick={() => void record.refetch()}>Try again</button>
          </>
        ) : null}
        {ready ? <RecordForm key={generation} heading={heading} table={def} record={record.data} onReload={reload} reloadForm={refresh} /> : null}
        {ready ? <LinkedRecords table={def} recordId={id} /> : null}
      </Page>
    </AppScope.Provider>
  );
}
