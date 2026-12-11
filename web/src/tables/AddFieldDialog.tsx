import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FieldConfig, FieldDef, FieldType, RollupFn, TableDef } from '@tabulary/shared';
import { lookupTargetProblem, rollupTargetProblem } from '@tabulary/shared/formula';
import { api, ApiFailure, formErrors } from '../api/client';
import { FormAlert, TextField } from '../ui';
import { AutoNumberSettings, checkDraft, startingDraft } from './AutoNumberSettings';
import { ChoicesField, linesOf } from './ChoicesField';
import { Modal } from './Dialogs';
import { checkFormulaIn, FormulaEditor } from './FormulaEditor';
import { refreshForms } from '../forms/api';
import { fetchAppTables, recordsKey, tableKey, tablePath, tablesKey } from './useRecords';
import { offersRequired } from './values';
import { holdProps, holdTick } from './hold';

const KINDS: { type: FieldType; label: string }[] = [
  { type: 'text', label: 'Text' },
  { type: 'number', label: 'Number' },
  { type: 'date', label: 'Date' },
  { type: 'checkbox', label: 'Checkbox' },
  { type: 'choice', label: 'Choice list' },
  { type: 'user', label: 'Person' },
  { type: 'attachment', label: 'Attachment' },
  { type: 'autonumber', label: 'Automatic number' },
];

const LINK_KINDS: { type: FieldType; label: string }[] = [{ type: 'link', label: 'Link to another table' }];
const LOOKUP_KIND = { type: 'lookup', label: 'Lookup' } as const;
const ROLLUP_KIND = { type: 'rollup', label: 'Rollup' } as const;
const FORMULA_KIND = { type: 'formula', label: 'Formula' } as const;

const FUNCTIONS: { fn: RollupFn; label: string }[] = [
  { fn: 'count', label: 'Count' },
  { fn: 'sum', label: 'Sum' },
  { fn: 'avg', label: 'Average' },
  { fn: 'min', label: 'Smallest' },
  { fn: 'max', label: 'Largest' },
];

/** The fields of a table that a lookup may show: plain fields and simple formulas, by the shared rule. */
const lookupable = (table: TableDef | undefined) => (table?.fields ?? []).filter((f) => lookupTargetProblem(f, table!.fields) === null);
const linksTo = (f: FieldDef, tableId?: string) =>
  f.config?.kind === 'link' && (tableId === undefined || f.config.targetTableId === tableId);
const targetOf = (f: FieldDef | undefined) => (f?.config?.kind === 'link' ? f.config.targetTableId : undefined);

/** The fields of a child table a rollup function may total (sum and average: numbers; smallest and largest: numbers or dates), by the shared rule. */
const totalable = (child: TableDef | undefined, fn: RollupFn | undefined) =>
  fn && fn !== 'count' ? (child?.fields ?? []).filter((f) => rollupTargetProblem(fn, f, child!.fields) === null) : [];
const functionsFor = (child: TableDef | undefined) =>
  FUNCTIONS.filter(({ fn }) => fn === 'count' || totalable(child, fn).length > 0);

/** A labelled select that starts on a blank option. */
function PickField({ label, value, onChange, choices }: {
  label: string; value: string; onChange(value: string): void; choices: { value: string; label: string }[];
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="" />
        {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
    </div>
  );
}

/** The server's messages under the boxes of an Automatic number. */
const serverNumbering = (errors: Record<string, string>) => ({
  ...(errors.prefix ? { prefix: errors.prefix } : {}), ...(errors.digits ? { digits: errors.digits } : {}), ...(errors.next ? { next: errors.next } : {}),
});

interface Props {
  tableId: string;
  appId: string;
  onClose(): void;
  onAdded?(field: FieldDef): void;
}

export function AddFieldDialog({ tableId, appId, onClose, onAdded }: Props) {
  const queryClient = useQueryClient();
  const tablesQuery = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  const tables = tablesQuery.data;
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const [choices, setChoices] = useState('');
  const [required, setRequired] = useState(false);
  // The picks of a link, lookup or rollup, in the order the selects appear; changing one clears the rest.
  const [picks, setPicks] = useState<string[]>([]);
  const [expression, setExpression] = useState('');
  const [numbering, setNumbering] = useState(startingDraft);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);

  const options = linesOf(choices);

  const thisTable = tables?.find((t) => t.id === tableId);
  const byId = (id: string | undefined) => tables?.find((t) => t.id === id);
  const myLinks = (thisTable?.fields ?? []).filter((f) => linksTo(f) && lookupable(byId(targetOf(f))).length > 0);
  const childTables = (tables ?? []).filter((t) => t.fields.some((f) => linksTo(f, tableId)));
  const kinds = [
    ...KINDS,
    ...(tables ? LINK_KINDS : []),
    ...(myLinks.length > 0 ? [LOOKUP_KIND] : []),
    ...(childTables.length > 0 ? [ROLLUP_KIND] : []),
    ...(tables ? [FORMULA_KIND] : []),
  ];

  const [p0 = '', p1 = '', p2 = '', p3 = ''] = picks;
  const fn = (p2 || undefined) as RollupFn | undefined;
  const lookupLink = myLinks.find((f) => f.id === p0);
  const rollupChild = childTables.find((t) => t.id === p0);
  const rollupLinks = (rollupChild?.fields ?? []).filter((f) => linksTo(f, tableId));
  const rollupFns = functionsFor(rollupChild);
  const totals = totalable(rollupChild, fn);

  /** Sets one select and blanks every select after it. */
  const pick = (index: number) => (value: string) => setPicks((old) => [...old.slice(0, index), value]);
  const pickKind = (next: FieldType) => {
    setType(next);
    setPicks([]);
  };

  const hasRequired = offersRequired(type);
  let config: FieldConfig | undefined;
  if (type === 'link' && p0) config = { kind: 'link', targetTableId: p0 };
  if (type === 'lookup' && p0 && p1) config = { kind: 'lookup', linkFieldId: p0, targetFieldId: p1 };
  if (type === 'rollup' && p0 && p1 && fn) {
    if (fn === 'count') config = { kind: 'rollup', childTableId: p0, linkFieldId: p1, fn, targetFieldId: null };
    else if (p3) config = { kind: 'rollup', childTableId: p0, linkFieldId: p1, fn, targetFieldId: p3 };
  }
  const numberingCheck = checkDraft(numbering);
  if (type === 'autonumber' && numberingCheck.ok) config = { kind: 'autonumber', ...numberingCheck.settings };
  const needsConfig = type === 'link' || type === 'lookup' || type === 'rollup' || type === 'autonumber';
  const formulaOk = thisTable !== undefined && tables !== undefined && checkFormulaIn(expression, thisTable, tables, null).ok;
  const ready = name.trim() !== '' && (type !== 'choice' || options.length > 0) && (!needsConfig || config !== undefined)
    && (type !== 'formula' || formulaOk);

  const save = useMutation({
    mutationFn: () => api<FieldDef>('POST', `${tablePath(tableId)}/fields`, {
      name,
      type,
      ...(hasRequired ? { required } : {}),
      ...(type === 'choice' ? { options } : {}),
      ...(config ? { config } : {}),
      ...(type === 'formula' ? { config: { expression } } : {}),
    }),
    onSuccess: async (field) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(tableId) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(appId) }),
        // Records already shown have no value for the new field; a lookup or rollup has one to show at once.
        queryClient.invalidateQueries({ queryKey: recordsKey(tableId) }),
        refreshForms(queryClient, { id: tableId, appId }),
      ]);
      onAdded?.(field);
      onClose();
    },
    onError: (err) => {
      const { fields, general: rest } = formErrors(err, ['name', 'options', 'expression', 'prefix', 'digits', 'next']);
      // A taken name comes back as a conflict with no field key; it belongs under the name box.
      if (!fields.name && err instanceof ApiFailure && err.code === 'conflict') {
        setErrors({ ...fields, name: err.message });
        setGeneral(null);
      } else {
        setErrors(fields);
        setGeneral(rest);
      }
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || save.isPending) return;
    setErrors({});
    setGeneral(null);
    save.mutate();
  }

  return (
    <Modal title="Add field" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <TextField label="Field name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} autoFocus />
        <div className="field">
          <label htmlFor="add-field-kind">Kind</label>
          <select id="add-field-kind" value={type} onChange={(e) => pickKind(e.target.value as FieldType)}>
            {kinds.map((k) => <option key={k.type} value={k.type}>{k.label}</option>)}
          </select>
        </div>
        {tablesQuery.isError && !tables ? <p className="hint">Other tables couldn't be loaded, so links, lookups, rollups and formulas aren't offered.</p> : null}
        {type === 'link' ? (
          <PickField label="Table to link to" value={p0} onChange={pick(0)} choices={(tables ?? []).map((t) => ({ value: t.id, label: t.name }))} />
        ) : null}
        {type === 'lookup' ? (
          <>
            <PickField label="Link field" value={p0} onChange={pick(0)} choices={myLinks.map((f) => ({ value: f.id, label: f.name }))} />
            {lookupLink ? (
              <PickField label="Field to show" value={p1} onChange={pick(1)}
                choices={lookupable(byId(targetOf(lookupLink))).map((f) => ({ value: f.id, label: f.name }))} />
            ) : null}
          </>
        ) : null}
        {type === 'rollup' ? (
          <>
            <PickField label="Table that links here" value={p0} onChange={pick(0)} choices={childTables.map((t) => ({ value: t.id, label: t.name }))} />
            {rollupChild ? <PickField label="Link field" value={p1} onChange={pick(1)} choices={rollupLinks.map((f) => ({ value: f.id, label: f.name }))} /> : null}
            {rollupChild && p1 ? (
              <PickField label="Function" value={p2} onChange={pick(2)} choices={rollupFns.map((f) => ({ value: f.fn, label: f.label }))} />
            ) : null}
            {rollupChild && p1 && fn && fn !== 'count' ? (
              <PickField label="Field to total" value={p3} onChange={pick(3)} choices={totals.map((f) => ({ value: f.id, label: f.name }))} />
            ) : null}
          </>
        ) : null}
        {type === 'choice' ? <ChoicesField value={choices} onChange={setChoices} error={errors.options} /> : null}
        {type === 'autonumber' ? (
          <AutoNumberSettings value={numbering} serverErrors={serverNumbering(errors)}
            onChange={(next) => { setNumbering(next); setErrors(({ prefix: _p, digits: _d, next: _n, ...rest }) => rest); }} />
        ) : null}
        {type === 'formula' && thisTable && tables ? (
          <FormulaEditor table={thisTable} tables={tables} fieldId={null} value={expression} serverError={errors.expression}
            onChange={(next) => { setExpression(next); setErrors(({ expression: _gone, ...rest }) => rest); }} />
        ) : null}
        {hasRequired ? (
          <label className="check">
            <input type="checkbox" checked={required} {...holdTick(save.isPending)} onChange={(e) => { if (!save.isPending) setRequired(e.target.checked); }} />
            Required
          </label>
        ) : null}
        <FormAlert message={general} />
        <div className="actions">
          {/* Unavailable until the field is whole; held, keeping focus, while its save is out. */}
          <button type="submit" className="primary" disabled={!ready} {...holdProps(save.isPending)}>Save</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
