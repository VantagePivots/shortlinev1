import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { buildPath } from '../apps/buildPath';
import type { CellValue, FieldDef, FormDef, FormField, FormFieldInput, FormInput, TableDef } from '@tabulary/shared';
import { TODAY_DEFAULT, formDesignProblems, isFormInputField } from '@tabulary/shared/forms';
import { rightsOf } from '../access';
import { ApiFailure, formErrors, UNEXPECTED } from '../api/client';
import { CellEditor } from '../tables/CellEditor';
import { holdProps, holdTick } from '../tables/hold';
import { LinkPicker } from '../tables/LinkPicker';
import { NotFound } from '../tables/TablePage';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { fetchTable, tableKey } from '../tables/useRecords';
import { isFilesValue, isLinkValue } from '../tables/values';
import { MoveButtons, Page, TextField } from '../ui';
import { appFormsKey, createForm, fetchForm, formKey, formsKey, updateForm } from './api';
import { useLeaveGuard } from './useLeaveGuard';

const TABLE_CHANGED = "This table's fields have changed since this page was opened. Reload the table to carry on; the choices made here are kept.";
const NO_INPUTS = 'This table has no fields to fill in yet. Add a field in Build first.';
export const LEAVE_DESIGN = 'Leave this page? The changes to this form will be lost.';
/** Why Save is off, beside it: the name left blank, or a line with a problem. */
export const NAME_NEEDED = 'Give the form a name';
export const FIX_LINES = 'Fix the fields marked above';

/** Where a field's line puts it: on the form and shown, on it but not shown (filled with its default), or not on it. */
type OnForm = 'shown' | 'hidden' | 'off';

/**
 * One field's line as the page holds it. What is chosen for required, keep and the default stays while the line is
 * taken off the form, so putting it back restores it. `value` is the default as its input holds it; `today` stands for
 * a date default of the day the form is filled in.
 */
interface Line { fieldId: string; on: OnForm; required: boolean; keep: boolean; value: CellValue; today: boolean }

const byPosition = (a: FieldDef, b: FieldDef) => a.position - b.position;
const blankLine = (fieldId: string, on: OnForm): Line => ({ fieldId, on, required: false, keep: false, value: null, today: false });

/** A field's line by the starting rule of a new form: an input field shown, a calculated field not. */
const newFormLine = (field: FieldDef): Line => blankLine(field.id, isFormInputField(field) ? 'shown' : 'off');

/** A stored entry as a line: its default as the input shows it (a number as its stored decimal text, a link as its record). */
function entryLine(entry: FormField, field: FieldDef): Line {
  if (!isFormInputField(field)) return blankLine(field.id, 'shown');
  // An attachment field is only ever shown or left off: a stored entry is read as shown, with nothing to keep or fill in.
  if (field.type === 'attachment') return { ...blankLine(field.id, 'shown'), required: entry.required };
  // A person field is shown or left off, with no default: a stored entry is read as shown, keeping required and keep.
  if (field.type === 'user') return { ...blankLine(field.id, 'shown'), required: entry.required, keep: entry.keep };
  const given = entry.default;
  const today = field.type === 'date' && given === TODAY_DEFAULT;
  let value: CellValue = given;
  if (today) value = null;
  else if (field.type === 'link') value = isLinkValue(given) ? given : null;
  return { fieldId: field.id, on: entry.hidden ? 'hidden' : 'shown', required: entry.required, keep: entry.keep, value, today };
}

/** A new form: every field in position order. An existing form: its entries in form order, then the table's other fields off it. */
function startingLines(table: TableDef, form: FormDef | null): Line[] {
  const fields = [...table.fields].sort(byPosition);
  if (form === null) return fields.map(newFormLine);
  const byId = new Map(fields.map((f) => [f.id, f]));
  const lines = form.fields.flatMap((entry) => {
    const field = byId.get(entry.fieldId);
    return field ? [entryLine(entry, field)] : [];
  });
  const placed = new Set(lines.map((l) => l.fieldId));
  return [...lines, ...fields.filter((f) => !placed.has(f.id)).map((f) => blankLine(f.id, 'off'))];
}

/**
 * The lines against the table as it now is: a line whose field is gone is dropped, the others keep their place and
 * choices, and a field new to the table is added at the end by `added`.
 */
function linesFor(lines: Line[], table: TableDef, added: (field: FieldDef) => Line): Line[] {
  const ids = new Set(table.fields.map((f) => f.id));
  const kept = lines.filter((l) => ids.has(l.fieldId));
  const have = new Set(kept.map((l) => l.fieldId));
  return [...kept, ...[...table.fields].sort(byPosition).filter((f) => !have.has(f.id)).map(added)];
}

/**
 * A line's default as stored: 'today', a link's record id, or null when blank; any other as the line holds it (a number
 * default is held as its decimal text, never as a rounded number).
 */
function storedDefault(field: FieldDef, line: Line): string | boolean | null {
  if (field.type === 'date' && line.today) return TODAY_DEFAULT;
  const v = line.value;
  if (v === null || v === '') return null;
  if (isFilesValue(v)) return null;
  if (isLinkValue(v)) return v.id;
  return typeof v === 'number' ? String(v) : v;
}

/** What the page would save: the lines on the form, in their order. The design check and Save both use this list. */
function designOf(lines: Line[], table: TableDef): FormFieldInput[] {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  return lines.flatMap((line) => {
    const field = byId.get(line.fieldId);
    if (!field || line.on === 'off') return [];
    if (!isFormInputField(field)) return [{ fieldId: field.id, hidden: false, required: false, default: null, keep: false }];
    if (field.type === 'attachment') return [{ fieldId: field.id, hidden: false, required: line.required || field.required, default: null, keep: false }];
    const shown = line.on === 'shown';
    return [{ fieldId: field.id, hidden: !shown, required: shown && (line.required || field.required), default: storedDefault(field, line), keep: shown && line.keep }];
  });
}

const sameDesign = (a: FormInput, b: FormInput) => JSON.stringify(a) === JSON.stringify(b);

/** `/tables/:tableId/forms/new` designs a new form of the table; `/forms/:formId/edit` changes a form. */
export function FormEditor() {
  const { tableId, formId } = useParams();
  return formId !== undefined ? <EditFormPage key={formId} formId={formId} /> : <NewFormPage key={tableId} tableId={tableId ?? ''} />;
}

/** What the page shows until its design can be drawn: loading, not found, or a failure to try again. */
function waiting(query: UseQueryResult<unknown>, what: 'table' | 'form') {
  if (query.data) return null;
  if (query.isPending) return <p role="status" className="page">{`Loading ${what}...`}</p>;
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') return <NotFound what={what} backTo="/apps" backLabel="Back to your apps" />;
  return (
    <Page title="Form">
      <p role="alert" className="form-alert">{query.error?.message ?? UNEXPECTED}</p>
      <button type="button" onClick={() => void query.refetch()}>Try again</button>
    </Page>
  );
}

/** The designer for someone who may not design the table: as far as they are concerned there is no such page. */
function NoDesign() {
  return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" />;
}

function NewFormPage({ tableId }: { tableId: string }) {
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const wait = waiting(table, 'table');
  if (wait || !table.data) return wait;
  if (!rightsOf(table.data).design) return <NoDesign />;
  async function reload() {
    const fresh = await table.refetch();
    if (fresh.error) throw fresh.error;
  }
  return <Designer table={table.data} form={null} reload={reload} save={(input) => createForm(tableId, input)} />;
}

function EditFormPage({ formId }: { formId: string }) {
  const form = useQuery({ queryKey: formKey(formId), queryFn: () => fetchForm(formId) });
  const wait = waiting(form, 'form');
  if (wait || !form.data) return wait;
  if (!rightsOf(form.data.table).design) return <NoDesign />;
  async function reload() {
    const fresh = await form.refetch();
    if (fresh.error) throw fresh.error;
  }
  return <Designer table={form.data.table} form={form.data.form} reload={reload} save={(input) => updateForm(formId, input)} />;
}

/** What the last failed save shows: messages by name or field id, the alert above Save, and what it offers. */
interface Failure { fields: Record<string, string>; alert: string | null; tryAgain: boolean; reloadTable: boolean }

/**
 * Sorts a failed save. One that may go through if sent again says Not saved and offers Try again; a taken name goes under
 * the name box; a message under the name or a field the page has goes there. A message under the list as a whole or a
 * field the page does not have means the table changed under the page: it is shown with Reload the table.
 */
function failureOf(err: unknown, lineIds: readonly string[]): Failure {
  const none: Failure = { fields: {}, alert: null, tryAgain: false, reloadTable: false };
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) {
    return { ...none, alert: notSaved(failureMessage(err)), tryAgain: true };
  }
  if (err.code === 'conflict') return { ...none, fields: { name: err.message } };
  const { fields, general } = formErrors(err, ['name', ...lineIds]);
  // The page checks the list by the same rules as the server before it sends it, so a list message from the server (or
  // one under a field the page has no line for) can only come from a table whose fields changed after the page drew it.
  const changed = Object.keys(err.fields ?? {}).some((key) => key !== 'name' && !lineIds.includes(key));
  if (changed) return { ...none, fields, alert: [general, TABLE_CHANGED].filter(Boolean).join(' '), reloadTable: true };
  return { ...none, fields, alert: general };
}

interface DesignerProps {
  table: TableDef;
  /** The form being changed, or null for a new one. */
  form: FormDef | null;
  /** Fetches the table (and the form being changed) again. */
  reload(): Promise<void>;
  save(input: FormInput): Promise<FormDef>;
}

/** Keeps the page's scroll padding at the sticky bar's height, so focus moved by Tab is never scrolled under it. */
export function useBarPadding() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('scroll-padding-bottom', `${el.offsetHeight + 16}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('scroll-padding-bottom');
    };
  }, []);
  return bar;
}

function Designer({ table, form, reload, save }: DesignerProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState(form?.name ?? '');
  const [lines, setLines] = useState(() => startingLines(table, form));
  // What the page opened with; it asks before leaving only while what it would save differs from this.
  const [opened] = useState<FormInput>(() => ({ name: form?.name ?? '', fields: designOf(startingLines(table, form), table) }));
  // While a save is out the page takes no change: what it shows stays what was sent.
  const [saving, setSaving] = useState(false);
  // Set from the press until the answer, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloadError, setReloadError] = useState<string | null>(null);
  // While Reload the table is out its button is held (it keeps focus) and a press does nothing.
  const [reloading, setReloading] = useState(false);
  const [moved, setMoved] = useState('');
  // Each failed save, so the page can bring its message to the person once it is drawn.
  const [failures, setFailures] = useState(0);
  const alertBox = useRef<HTMLDivElement>(null);
  // The button to put focus on once a moved line is drawn in its new place.
  const [focusAfterMove, setFocusAfterMove] = useState<{ fieldId: string; dir: 'up' | 'down' } | null>(null);
  const bar = useBarPadding();

  // The table as fetched again (a reload, or a refresh in the background): lines follow it and keep their choices.
  const [seen, setSeen] = useState(table);
  if (seen !== table) {
    setSeen(table);
    setLines((all) => linesFor(all, table, form === null ? newFormLine : (f) => blankLine(f.id, 'off')));
  }

  const design: FormInput = { name, fields: designOf(lines, table) };
  const problems = formDesignProblems(design.fields, table);
  const leave = useLeaveGuard(!sameDesign(design, opened), LEAVE_DESIGN);
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const shownLines = lines.flatMap((line) => {
    const field = byId.get(line.fieldId);
    return field ? [{ line, field }] : [];
  });
  const hasInputs = table.fields.some(isFormInputField);
  // Save is off for these reasons; while a save is out it is held instead, so it keeps focus.
  const fits = name.trim() !== '' && Object.keys(problems).length === 0;
  const ready = fits && !saving;
  // Why Save is off, said beside it: the list as a whole, a blank name, a line with a problem.
  const reasons = [problems.fields, name.trim() === '' ? NAME_NEEDED : null, Object.keys(problems).some((k) => k !== 'fields') ? FIX_LINES : null]
    .flatMap((reason) => (reason ? [reason.endsWith('.') ? reason : `${reason}.`] : []));

  // After a failed save: to the name box when its message is there, else to the first line with one, else to the alert
  // in the bar beside Save.
  useEffect(() => {
    if (failures === 0 || !failure) return;
    if (failure.fields.name) {
      const box = document.querySelector<HTMLInputElement>('.form-design [data-name] input');
      if (box) bringIntoView(box);
      return;
    }
    const line = shownLines.find(({ line: l }) => failure.fields[l.fieldId]);
    if (line) {
      const control = document.querySelector(`[data-line="${CSS.escape(line.line.fieldId)}"] .line-body`)?.querySelector<HTMLElement>('input, select, button');
      if (control) bringIntoView(control);
      return;
    }
    if (alertBox.current) bringIntoView(alertBox.current);
  }, [failures]);

  useEffect(() => {
    if (!focusAfterMove) return;
    const box = document.querySelector(`[data-line="${CSS.escape(focusAfterMove.fieldId)}"]`);
    const wanted = box?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir}"]`);
    const other = box?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir === 'up' ? 'down' : 'up'}"]`);
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  }, [focusAfterMove]);

  const withoutMessage = (key: string) => {
    if (failure?.fields[key]) setFailure({ ...failure, fields: Object.fromEntries(Object.entries(failure.fields).filter(([k]) => k !== key)) });
  };

  function change(fieldId: string, next: Partial<Line>) {
    if (out.current) return;
    setLines((all) => all.map((l) => (l.fieldId === fieldId ? { ...l, ...next } : l)));
    withoutMessage(fieldId);
  }

  function move(index: number, dir: 'up' | 'down') {
    if (out.current) return;
    const to = dir === 'up' ? index - 1 : index + 1;
    if (to < 0 || to >= shownLines.length) return;
    const fieldId = shownLines[index]!.line.fieldId;
    const order = shownLines.map(({ line }) => line);
    [order[index], order[to]] = [order[to]!, order[index]!];
    setLines(order);
    setMoved(`${shownLines[index]!.field.name} moved to position ${to + 1} of ${order.length}`);
    setFocusAfterMove({ fieldId, dir });
  }

  async function submit() {
    if (!ready || out.current) return;
    out.current = true;
    setSaving(true);
    // The last failure stays on screen, its buttons held, until this save's answer replaces it.
    setReloadError(null);
    try {
      const saved = await save(design);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: formsKey(table.id) }),
        queryClient.invalidateQueries({ queryKey: appFormsKey(table.appId) }),
        queryClient.invalidateQueries({ queryKey: formKey(saved.id) }),
      ]);
      leave.allowLeave();
      navigate(buildPath(table.appId));
    } catch (err) {
      setFailure(failureOf(err, shownLines.map(({ line }) => line.fieldId)));
      setFailures((n) => n + 1);
      setSaving(false);
    } finally {
      out.current = false;
    }
  }

  async function reloadTable() {
    if (reloading || saving) return;
    setReloading(true);
    setReloadError(null);
    try {
      await reload();
      setFailure(null);
    } catch (err) {
      setReloadError(err instanceof ApiFailure ? err.message : UNEXPECTED);
    } finally {
      setReloading(false);
    }
  }

  const alert = reloadError ?? failure?.alert ?? null;

  return (
    <section className="page form-page">
      <Link className="back" to={buildPath(table.appId)}>Back to Build</Link>
      <h1>{form ? `Edit ${form.name}` : 'New form'}</h1>
      {form ? <p><Link className="button" to={`/forms/${form.id}`}>Fill in</Link></p> : null}
      {!hasInputs ? (
        <p className="hint">{NO_INPUTS}</p>
      ) : (
        <form className="form-design" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div data-name>
            <TextField label="Form name" value={name} error={failure?.fields.name} readOnly={saving}
              onChange={(e) => {
                if (out.current) return;
                setName(e.target.value);
                withoutMessage('name');
              }} />
          </div>
          <p role="status" className="sr-only">{moved}</p>
          <ol className="design-lines">
            {shownLines.map(({ line, field }, index) => (
              <li key={line.fieldId} data-line={line.fieldId}>
                <DesignLine field={field} line={line} message={problems[field.id] ?? failure?.fields[field.id]} held={saving}
                  first={index === 0} last={index === shownLines.length - 1} onChange={(next) => change(field.id, next)}
                  onMove={(dir) => move(index, dir)} />
              </li>
            ))}
          </ol>
          <div ref={bar} className="design-actions">
            {/* In the bar, right above Save, so the bar never covers it. */}
            {alert ? (
              // A new element for each failure, so words that repeat the last ones are said again.
              <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
                <span>{alert}</span>
                {failure?.tryAgain && !reloadError ? <button type="button" {...holdProps(saving)} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
                {failure?.reloadTable ? <button type="button" {...holdProps(reloading)} onClick={() => void reloadTable()}>Reload the table</button> : null}
              </div>
            ) : null}
            {/* Says why Save is off as the reason appears or changes; an empty region says nothing. */}
            <p role="status" className="field-error list-problem">{reasons.join(' ')}</p>
            <button type="submit" className="primary" disabled={!fits} {...holdProps(saving)}>Save</button>
          </div>
        </form>
      )}
      {leave.prompt}
    </section>
  );
}

interface DesignLineProps {
  field: FieldDef;
  line: Line;
  /** The design problem or the server's message for this line. */
  message: string | undefined;
  /** A save is out: every control keeps focus but takes no change. */
  held: boolean;
  first: boolean;
  last: boolean;
  onChange(next: Partial<Line>): void;
  onMove(dir: 'up' | 'down'): void;
}

/** One field's line: a group named after the field, with its place in the order beside the name, and its choices for the form. */
function DesignLine({ field, line, message, held, first, last, onChange, onMove }: DesignLineProps) {
  const id = useId();
  const messageId = `${id}-message`;
  const input = isFormInputField(field);
  const attachment = field.type === 'attachment';
  // Neither a file nor a person is filled in by a default.
  const noDefault = attachment || field.type === 'user';
  const hold = holdProps(held);
  return (
    <fieldset className="design-line" aria-describedby={message ? messageId : undefined}>
      <legend>{field.name}</legend>
      <MoveButtons first={first} last={last} held={held} onMove={onMove} />
      <div className="line-body">
        {input ? (
          <>
            <div className="field">
              <label htmlFor={`${id}-on`}>On the form</label>
              <select id={`${id}-on`} value={line.on} {...hold} onChange={(e) => { if (!held) onChange({ on: e.target.value as OnForm }); }}>
                <option value="shown">Shown</option>
                {noDefault ? null : <option value="hidden">Not shown, filled with the default</option>}
                <option value="off">Not on the form</option>
              </select>
            </div>
            {line.on === 'shown' ? (
              <>
                <label className="check">
                  <input type="checkbox" checked={line.required || field.required} disabled={field.required}
                    aria-describedby={field.required ? `${id}-table-required` : undefined} {...holdTick(held)}
                    onChange={(e) => { if (!held) onChange({ required: e.target.checked }); }} />
                  Required
                </label>
                {field.required ? <p id={`${id}-table-required`} className="hint">The table requires this field</p> : null}
                {attachment ? null : (
                  <label className="check">
                    <input type="checkbox" checked={line.keep} {...holdTick(held)} onChange={(e) => { if (!held) onChange({ keep: e.target.checked }); }} />
                    Keep for the next entry
                  </label>
                )}
              </>
            ) : null}
            {line.on !== 'off' && !noDefault ? <DefaultInput field={field} line={line} held={held} onChange={onChange} /> : null}
          </>
        ) : (
          <label className="check">
            <input type="checkbox" checked={line.on === 'shown'} {...holdTick(held)} onChange={(e) => { if (!held) onChange({ on: e.target.checked ? 'shown' : 'off' }); }} />
            Show
          </label>
        )}
        {message ? <p id={messageId} className="field-error">{message}</p> : null}
      </div>
    </fieldset>
  );
}

/** The default by the field's kind; number, date, text and choice through the same editor the form itself uses. */
function DefaultInput({ field, line, held, onChange }: { field: FieldDef; line: Line; held: boolean; onChange(next: Partial<Line>): void }) {
  const id = useId();
  const take = (next: Partial<Line>) => { if (!held) onChange(next); };
  if (field.type === 'link') {
    return (
      <div className="field">
        <span className="field-caption">Default</span>
        <LinkPicker field={field} value={isLinkValue(line.value) ? line.value : null} label="Default" readOnly={held} onCommit={(value) => take({ value })} />
      </div>
    );
  }
  if (field.type === 'checkbox') {
    const shown = line.value === true ? 'yes' : line.value === false ? 'no' : '';
    return (
      <div className="field">
        <label htmlFor={id}>Default</label>
        <select id={id} value={shown} {...holdProps(held)}
          onChange={(e) => take({ value: e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null })}>
          <option value="" />
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={id}>Default</label>
      {/* A number default stays the decimal text it is stored as, so no digit is rounded away. */}
      <CellEditor live id={id} field={field} value={field.type === 'date' && line.today ? null : line.value} error={undefined}
        readOnly={held} locked={field.type === 'date' && line.today} onCommit={(value) => take({ value })} />
      {field.type === 'date' ? (
        <label className="check">
          <input type="checkbox" checked={line.today} {...holdTick(held)} onChange={(e) => take({ today: e.target.checked, value: null })} />
          Today
        </label>
      ) : null}
    </div>
  );
}
