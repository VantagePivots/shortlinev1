import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldDef, ReportSummary, TableDef } from '@tabulary/shared';
import { api, ApiFailure, formErrors } from '../api/client';
import { FormAlert, TextField } from '../ui';
import { AutoNumberSettings, checkDraft, startingDraft } from './AutoNumberSettings';
import { ChoicesField, linesOf } from './ChoicesField';
import { ConfirmDialog, ConfirmWithFilesDialog, deleteQuestion, Modal } from './Dialogs';
import { holdProps } from './hold';
import { checkFormulaIn, FormulaEditor } from './FormulaEditor';
import { refreshForms } from '../forms/api';
import { fetchReports, refreshReports, reportsKey } from '../reports/api';
import { fetchAppTables, recordsKey, tableKey, tablePath, tablesKey } from './useRecords';
import { isSimpleValue, offersRequired, recordNameField } from './values';

type View = 'closed' | 'options' | 'rename' | 'choices' | 'formula' | 'numbering' | 'delete';

/** Whether the report stops the field's delete, as the server decides (`blocks` in server/src/reports/fields.ts). */
const blocksDelete = (r: ReportSummary, fieldId: string): boolean =>
  r.uses.includes(fieldId) || (r.kind === 'list' && r.columns.length === 1 && r.columns[0] === fieldId);

/**
 * The lists a field's delete takes it off, as the server decides (`reportsWithoutField`): when no report stops the
 * delete, each list that shows the field. When any report stops it (it filters, sorts, groups or totals by the field,
 * or is a list of that field alone), the server refuses the whole delete and says which reports, so no list is named.
 */
const listsLosing = (reports: readonly ReportSummary[], fieldId: string): string[] =>
  reports.some((r) => blocksDelete(r, fieldId)) ? [] : reports.filter((r) => r.kind === 'list' && r.columns.includes(fieldId)).map((r) => r.name);

/** Change a formula's text. Values in other tables can depend on it, so every record list is refreshed on success. */
function EditFormulaDialog({ field, table, onClose }: { field: FieldDef; table: TableDef; onClose(): void }) {
  const queryClient = useQueryClient();
  const appId = table.appId;
  const tablesQuery = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  const current = field.config?.kind === 'formula' ? field.config.expression : '';
  const [text, setText] = useState(current);
  const [expressionError, setExpressionError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);
  const tables = tablesQuery.data;
  // The dialog may be open while the tables refresh; the table as the app now has it is the one to check against.
  const here = tables?.find((t) => t.id === table.id) ?? table;

  const save = useMutation({
    mutationFn: () => api<FieldDef>('PATCH', `/api/fields/${field.id}`, { config: { expression: text } }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        queryClient.invalidateQueries({ queryKey: ['records'] }),
        refreshForms(queryClient, table),
        refreshReports(queryClient, table),
      ]);
      onClose();
    },
    onError: (err) => {
      const { fields, general: rest } = formErrors(err, ['expression']);
      setExpressionError(fields.expression);
      setGeneral(rest);
    },
  });

  // A refusal of this text stands until the text changes (which clears it), so the same text is not sent again.
  const ok = tables !== undefined && checkFormulaIn(text, here, tables, field.id).ok && expressionError === undefined;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ok || text === current || save.isPending) return;
    setExpressionError(undefined);
    setGeneral(null);
    save.mutate();
  }

  return (
    <Modal title={`Edit formula for ${field.name}`} onClose={onClose}>
      {tables ? (
        <form onSubmit={submit} noValidate>
          <FormulaEditor table={here} tables={tables} fieldId={field.id} value={text} serverError={expressionError}
            onChange={(next) => { setText(next); setExpressionError(undefined); }} />
          <FormAlert message={general} />
          <div className="actions">
            <button type="submit" className="primary" disabled={!ok || text === current || save.isPending}>Save</button>
            <button type="button" onClick={onClose}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <p className="hint" role={tablesQuery.isError ? 'alert' : undefined}>
            {tablesQuery.isError ? "The tables couldn't be loaded. Close this and try again." : 'Loading...'}
          </p>
          <div className="actions"><button type="button" onClick={onClose}>Cancel</button></div>
        </>
      )}
    </Modal>
  );
}

/**
 * Change an Automatic number's start, least digits and next number. The numbers already given keep what they were
 * given: only records made from now on follow the new settings, and the next number can only be raised.
 */
function EditNumberingDialog({ field, table, onClose }: { field: FieldDef; table: TableDef; onClose(): void }) {
  const queryClient = useQueryClient();
  const config = field.config?.kind === 'autonumber' ? field.config : undefined;
  const [draft, setDraft] = useState(() => startingDraft(config));
  const [errors, setErrors] = useState<{ prefix?: string; digits?: string; next?: string }>({});
  const [general, setGeneral] = useState<string | null>(null);
  const checked = checkDraft(draft, config?.next);
  const unchanged = config !== undefined && checked.ok
    && checked.settings.prefix === config.prefix && checked.settings.digits === config.digits && checked.settings.next === config.next;

  const save = useMutation({
    mutationFn: (body: { prefix: string; digits: number; next: number }) => api<FieldDef>('PATCH', `/api/fields/${field.id}`, { config: body }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(table.appId) }),
      ]);
      onClose();
    },
    onError: (err) => {
      const { fields, general: rest } = formErrors(err, ['prefix', 'digits', 'next']);
      setErrors({ ...(fields.prefix ? { prefix: fields.prefix } : {}), ...(fields.digits ? { digits: fields.digits } : {}), ...(fields.next ? { next: fields.next } : {}) });
      setGeneral(rest);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!checked.ok || unchanged || save.isPending) return;
    setErrors({});
    setGeneral(null);
    save.mutate(checked.settings);
  }

  return (
    <Modal title={`Edit numbering for ${field.name}`} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <p className="hint">Numbers already given stay as they are. A new start or digits apply to the records made from now on, and the next number can only be raised.</p>
        <AutoNumberSettings value={draft} serverErrors={errors} {...(config ? { lowest: config.next } : {})} autoFocus
          onChange={(next) => { setDraft(next); setErrors({}); }} />
        <FormAlert message={general} />
        <div className="actions">
          <button type="submit" className="primary" disabled={!checked.ok || unchanged || save.isPending}>Save</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The small menu on a grid header: rename the field, edit a choice list, make it required, name the table's records by
 * it, or delete it. It opens as a dialog so a narrow screen can't clip it. `table` is the field's table; the app's
 * tables list is refreshed too, since record pages build their linked lists from it.
 */
export function FieldMenu({ field, table }: { field: FieldDef; table: TableDef }) {
  const queryClient = useQueryClient();
  const appId = table.appId;
  const namesRecords = recordNameField(table)?.id === field.id;
  const canNameRecords = isSimpleValue(field, table);
  const holdsFiles = field.type === 'attachment';
  const [view, setView] = useState<View>('closed');
  const [name, setName] = useState(field.name);
  const [nameError, setNameError] = useState<string | undefined>();
  const [choices, setChoices] = useState('');
  const [choicesError, setChoicesError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);
  // The table's reports are asked for once the menu opens, so a delete question can name the lists that lose the field.
  // Only an answer that came after the menu opened counts (one held from before may be out of date): until then, or if
  // the list cannot be had, the question says nothing about reports and the server's answer to the delete decides.
  // `isFetching` is read on every draw, so the menu is drawn again when its request is answered, even by a list equal
  // to the one held (which keeps the same `data`); the number of answers is then read from the cache.
  const reports = useQuery({ queryKey: reportsKey(table.id), queryFn: () => fetchReports(table.id), enabled: view !== 'closed' });
  const [answersAtOpen, setAnswersAtOpen] = useState(0);
  const answered = !reports.isFetching && (queryClient.getQueryState(reportsKey(table.id))?.dataUpdateCount ?? 0) > answersAtOpen;
  const losing = reports.data && answered ? listsLosing(reports.data, field.id) : [];

  const close = () => {
    setView('closed');
    setGeneral(null);
    setNameError(undefined);
    setChoicesError(undefined);
  };

  const patch = useMutation({
    mutationFn: (body: { name?: string; required?: boolean; options?: string[] }) => api<FieldDef>('PATCH', `/api/fields/${field.id}`, body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        refreshForms(queryClient, table),
        refreshReports(queryClient, table),
      ]);
      close();
    },
    onError: (err, body) => {
      const { fields, general: rest } = formErrors(err, ['name', 'options']);
      // A conflict on a rename is a name another field has; any other refused change (a choice a role's rule uses, a
      // field others depend on) is said as the dialog's alert.
      const renaming = body.name !== undefined;
      const taken = renaming && !fields.name && err instanceof ApiFailure && err.code === 'conflict' ? err.message : fields.name;
      setNameError(taken);
      setChoicesError(fields.options);
      setGeneral(taken ? null : rest);
    },
  });

  // A record's name shows through links in other tables too, so every record list is refreshed.
  const nameRecords = useMutation({
    mutationFn: () => api<TableDef>('PATCH', tablePath(table.id), { labelFieldId: field.id }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(table.id) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        queryClient.invalidateQueries({ queryKey: ['records'] }),
        refreshReports(queryClient, table),
      ]);
      close();
    },
    onError: (err) => setGeneral(formErrors(err, []).general),
  });

  const remove = useMutation({
    mutationFn: () => api<void>('DELETE', `/api/fields/${field.id}`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: recordsKey(field.tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        refreshForms(queryClient, table),
        refreshReports(queryClient, table),
      ]);
      close();
    },
    onError: (err) => setGeneral(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });

  function open() {
    setAnswersAtOpen(queryClient.getQueryState(reportsKey(table.id))?.dataUpdateCount ?? 0);
    setName(field.name);
    setGeneral(null);
    setNameError(undefined);
    setView('options');
  }

  function askDelete() {
    setGeneral(null);
    setView('delete');
  }

  function editChoices() {
    setChoices((field.options ?? []).join('\n'));
    setChoicesError(undefined);
    setGeneral(null);
    setView('choices');
  }

  function saveChoices(e: FormEvent) {
    e.preventDefault();
    setChoicesError(undefined);
    setGeneral(null);
    patch.mutate({ options: linesOf(choices) });
  }

  function rename(e: FormEvent) {
    e.preventDefault();
    setNameError(undefined);
    setGeneral(null);
    patch.mutate({ name });
  }

  return (
    <>
      <button type="button" className="icon-button" aria-label={`Field options for ${field.name}`} aria-haspopup="dialog" onClick={open}>
        <span aria-hidden="true">&#8943;</span>
      </button>

      {view === 'options' ? (
        <Modal title={`Field options for ${field.name}`} onClose={close}>
          <div className="menu-list">
            <button type="button" onClick={() => setView('rename')}>Rename</button>
            {field.type === 'choice' ? <button type="button" onClick={editChoices}>Edit choices</button> : null}
            {field.type === 'formula' ? <button type="button" onClick={() => setView('formula')}>Edit formula</button> : null}
            {field.type === 'autonumber' ? <button type="button" onClick={() => setView('numbering')}>Edit numbering</button> : null}
            {offersRequired(field.type) ? (
              <button type="button" aria-pressed={field.required} {...holdProps(patch.isPending)}
                onClick={() => { if (patch.isPending) return; setGeneral(null); patch.mutate({ required: !field.required }); }}>
                Required
              </button>
            ) : null}
            {canNameRecords && namesRecords ? <p className="menu-note">Records are named by this field</p> : null}
            {canNameRecords && !namesRecords ? (
              <button type="button" disabled={nameRecords.isPending} onClick={() => { setGeneral(null); nameRecords.mutate(); }}>Use as record name</button>
            ) : null}
            <button type="button" className="danger" onClick={askDelete}>Delete field</button>
          </div>
          <FormAlert message={general} />
          <div className="actions"><button type="button" onClick={close}>Close</button></div>
        </Modal>
      ) : null}

      {view === 'rename' ? (
        <Modal title="Rename field" onClose={close}>
          <form onSubmit={rename} noValidate>
            <TextField label="Field name" value={name} onChange={(e) => setName(e.target.value)} error={nameError} autoFocus />
            <FormAlert message={general} />
            <div className="actions">
              <button type="submit" className="primary" disabled={patch.isPending || name.trim() === ''}>Save</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {view === 'choices' ? (
        <Modal title={`Edit choices for ${field.name}`} onClose={close}>
          <form onSubmit={saveChoices} noValidate>
            <ChoicesField value={choices} onChange={setChoices} error={choicesError} autoFocus />
            <FormAlert message={general} />
            <div className="actions">
              <button type="submit" className="primary" disabled={patch.isPending || linesOf(choices).length === 0}>Save</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {view === 'formula' ? <EditFormulaDialog field={field} table={table} onClose={close} /> : null}
      {view === 'numbering' ? <EditNumberingDialog field={field} table={table} onClose={close} /> : null}

      {view === 'delete' && holdsFiles ? (
        <ConfirmWithFilesDialog name={field.name} tableId={table.id} filesOf={(counts) => counts.byField[field.id] ?? 0} reports={losing}
          busy={remove.isPending} error={general} onConfirm={() => remove.mutate()} onCancel={close} />
      ) : null}
      {view === 'delete' && !holdsFiles ? (
        <ConfirmDialog question={deleteQuestion(field.name, 0, losing)} busy={remove.isPending} error={general} onConfirm={() => remove.mutate()} onCancel={close} />
      ) : null}
    </>
  );
}
