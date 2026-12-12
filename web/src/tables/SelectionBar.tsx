import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { CellValue, ExportFormat, FieldDef, TableDef } from '@tabulary/shared';
import { BULK_MESSAGES, changesInBulk, selectedText } from '@tabulary/shared/bulk';
import type { ReportFilters } from '@tabulary/shared/report-filters';
import { mayWrite, rightsOf } from '../access';
import { ApiFailure } from '../api/client';
import { useFileDownload } from '../files/useFileDownload';
import { AppScope } from '../people/api';
import { refreshReports, reportPrintPath } from '../reports/api';
import { FormAlert } from '../ui';
import { CellEditor } from './CellEditor';
import { ConfirmDialog, Modal } from './Dialogs';
import { changeRecords, deleteRecords, exportReportRecords, exportTableRecords, recordsChanged, tablePrintPath } from './bulk';
import { holdProps } from './hold';
import { failureMessage } from './saveFailure';
import type { Selection } from './selection';
import { toWire } from './values';

export { EXPORT_PREPARING, EXPORT_STARTED } from '../files/useFileDownload';

const recordsText = (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`;

/** What a bulk request says when it failed: the server's own words, and for records gone meanwhile, what to do. */
export const SOME_GONE = 'Some of the ticked records are no longer there. Reload the list and tick them again.';
function failureWords(err: unknown): string {
  return err instanceof ApiFailure && err.code === 'not_found' ? SOME_GONE : failureMessage(err);
}

const FILES: readonly { format: ExportFormat; label: string }[] = [
  { format: 'csv', label: 'Export CSV' },
  { format: 'xlsx', label: 'Export Excel' },
];

interface Props {
  table: TableDef;
  selection: Selection;
  /** The ids of the rows drawn now, in the order they are drawn. */
  shown: readonly string[];
  /** The fields shown, in the order shown: the columns of an export or a print of a table's records. */
  columns: readonly string[];
  /** On a report's page: the report and the page's own filters, which its export and print are narrowed by. */
  report?: { id: string; filters?: ReportFilters };
}

/**
 * The bar of the records ticked on a page: how many, what can be done with them (delete, change one field, export,
 * print, each only where the reader's role may), and Clear selection. The count is a polite status, so a screen reader
 * hears it when the bar appears and whenever the count changes. Drawn above the rows, and fixed at the foot of the
 * screen on a phone. What an action says about how it went is drawn here too, after the bar has gone.
 */
export function SelectionBar({ table, selection, shown, columns, report }: Props) {
  const rights = rightsOf(table);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const count = selection.count;
  const on = count > 0;
  const changeable = table.fields.filter((f) => changesInBulk(f) && mayWrite(rights, f.id));
  const holdsFiles = table.fields.some((f) => f.type === 'attachment');

  // What was said of the last action goes once records are ticked again.
  useEffect(() => {
    if (count > 0) setResult(null);
  }, [count]);

  const file = useFileDownload((signal, format: ExportFormat) => {
    const ids = selection.ordered(shown);
    return (report ? exportReportRecords(report.id, format, ids, report.filters, signal) : exportTableRecords(table.id, format, ids, columns, signal))
      .then((made) => {
        // The action is finished: the records are no longer ticked.
        selection.clear();
        return made;
      });
  });

  async function refresh() {
    await Promise.all([recordsChanged(queryClient, table.id), report ? refreshReports(queryClient, table) : undefined]);
  }

  async function remove() {
    if (busy) return;
    const ids = selection.ordered(shown);
    setBusy(true);
    setError(null);
    try {
      const { deleted } = await deleteRecords(table.id, ids);
      selection.clear();
      setDeleting(false);
      setResult(`Deleted ${recordsText(deleted)}.`);
      await refresh();
    } catch (err) {
      setError(failureWords(err));
    } finally {
      setBusy(false);
    }
  }

  async function change(field: FieldDef, value: CellValue) {
    const ids = selection.ordered(shown);
    await changeRecords(table.id, ids, field.id, toWire(value));
    selection.clear();
    setChanging(false);
    setResult(`Changed ${field.name} on ${recordsText(ids.length)}.`);
    await refresh();
  }

  function print() {
    const ids = selection.ordered(shown);
    // The ids travel in the navigation's state: 500 of them do not fit in an address.
    if (report) navigate(reportPrintPath(report.id, report.filters), { state: { ids } });
    else navigate(tablePrintPath(table.id), { state: { ids, columns } });
  }

  return (
    <div className={on ? 'selection-bar on' : 'selection-bar'}>
      <p role="status" className="selection-count">{on ? selectedText(count) : ''}</p>
      {on ? (
        <div role="group" aria-label="What to do with the selected records" className="selection-actions">
          {rights.change && changeable.length > 0 ? <button type="button" onClick={() => setChanging(true)}>Change a field</button> : null}
          {rights.export ? FILES.map(({ format, label }) => (
            <button key={format} type="button" onClick={() => void file.start(format)} {...holdProps(file.out)}>{label}</button>
          )) : null}
          {rights.export ? <button type="button" onClick={print}>Print</button> : null}
          {rights.delete ? <button type="button" className="danger" onClick={() => { setError(null); setDeleting(true); }}>Delete</button> : null}
        </div>
      ) : null}
      {on ? <button type="button" className="selection-clear" onClick={() => selection.clear()}>Clear selection</button> : null}
      {selection.full ? <p className="selection-full" role="status">{selection.full}</p> : null}
      <p role="status" className="selection-result">{result ?? (file.said ? file.said.text : '')}</p>
      {file.failure ? <p key={file.failure.n} role="alert" className="form-alert">{failureWords(file.failure.error)}</p> : null}

      {deleting ? (
        <ConfirmDialog
          question={`Delete ${recordsText(count)}${holdsFiles ? ' and their attached files' : ''}? This can't be undone.`}
          busy={busy} error={error} confirmLabel={`Delete ${recordsText(count)}`}
          onConfirm={() => void remove()} onCancel={() => setDeleting(false)} />
      ) : null}
      {changing ? (
        <AppScope.Provider value={table.appId}>
          <ChangeFieldDialog fields={changeable} count={count} onApply={change} onCancel={() => setChanging(false)} />
        </AppScope.Provider>
      ) : null}
    </div>
  );
}

/**
 * Gives one field one value on every ticked record: the field is chosen from those the reader may write and a person
 * can give (never a calculated field, an automatic number or files), then its value is given with the field's own
 * input, or the field is emptied where it may be. A refusal is shown here, with the record that stopped it, and nothing
 * has changed.
 */
function ChangeFieldDialog({ fields, count, onApply, onCancel }: {
  fields: readonly FieldDef[]; count: number; onApply(field: FieldDef, value: CellValue): Promise<void>; onCancel(): void;
}) {
  const choose = useId();
  const [fieldId, setFieldId] = useState('');
  const [value, setValue] = useState<CellValue>(null);
  const [given, setGiven] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const field = fields.find((f) => f.id === fieldId) ?? null;
  // A yes/no field is always one or the other; a required field is never empty.
  const mayEmpty = field !== null && field.type !== 'checkbox' && !field.required;

  function pick(id: string) {
    setFieldId(id);
    const next = fields.find((f) => f.id === id);
    setValue(next?.type === 'checkbox' ? false : null);
    setGiven(false);
    setEmpty(false);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!field) {
      setError(BULK_MESSAGES.noField);
      setAgain((n) => n + 1);
      return;
    }
    if (!empty && !given && field.type !== 'checkbox') {
      setError(BULK_MESSAGES.noValue);
      setAgain((n) => n + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onApply(field, empty ? null : value);
    } catch (err) {
      setError(failureWords(err));
      setAgain((n) => n + 1);
      setBusy(false);
    }
  }

  return (
    <Modal title="Change a field" onClose={() => { if (!busy) onCancel(); }}>
      <form onSubmit={(e) => void submit(e)} noValidate className="change-field">
        <p>{`Give ${recordsText(count)} the same value in one field.`}</p>
        <div className="field">
          <label htmlFor={choose}>Field to change</label>
          <select id={choose} value={fieldId} onChange={(e) => pick(e.target.value)}>
            <option value="">Choose a field</option>
            {fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>
        {field ? (
          <div className="field change-value">
            {empty ? null : (
              <>
                <span className="change-value-name">New value</span>
                <CellEditor key={field.id} field={field} value={value} error={undefined} live quiet
                  label={`New value for ${field.name}`} onCommit={(next) => { setValue(next); setGiven(true); setError(null); }} />
              </>
            )}
            {mayEmpty ? (
              <label className="change-empty">
                <input type="checkbox" checked={empty} onChange={(e) => { setEmpty(e.target.checked); setError(null); }} />
                {` Set ${field.name} to empty`}
              </label>
            ) : null}
          </div>
        ) : null}
        <FormAlert message={error} again={again} />
        <div className="actions">
          <button type="submit" className="primary" aria-disabled={busy || undefined}>{busy ? 'Changing...' : `Change ${recordsText(count)}`}</button>
          <button type="button" aria-disabled={busy || undefined} onClick={() => { if (!busy) onCancel(); }}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
