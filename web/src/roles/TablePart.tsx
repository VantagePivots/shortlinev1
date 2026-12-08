import { useId } from 'react';
import type { AppReportSummary, FieldDef, FieldRule, Filter, TableDef } from '@shortline/shared';
import { isCalculatedFieldType } from '@shortline/shared/formula';
import { fillsOf, ruleFields } from '@shortline/shared/roles';
import { FilterBuilder } from '../reports/FilterBuilder';
import { holdProps, holdTick } from '../tables/hold';
import { nameFieldOf } from '../tables/values';

/** Beside `Delete records` when it is ticked and the role hides a field of the table. */
export const DELETE_HINT = 'Deleting a record deletes all of it, with any fields and files this role hides.';
export const RULE_NONE = 'No conditions: every record of this table.';

export const alsoHiddenText = (names: readonly string[]) =>
  `Also hidden, because they read a hidden field or a table this role can't open: ${names.join(', ')}.`;
export const namedByNumberText = (field: string) =>
  `This role hides ${field}, which names this table's records, so its people see them as Record 12, Record 13 and so on.`;
export const reportsLostText = (names: readonly string[]) =>
  `People with this role will not see these reports, which use a hidden field: ${names.join(', ')}.`;
export const fillsText = (name: string) => `A new record is given its maker in ${name} when they set no one.`;
/** The line a table's fields fold behind: what the role limits of them, and how many of them have a problem. */
export const fieldsSummaryText = (readOnly: number, hidden: number, attention = 0) => {
  const limits = [readOnly > 0 ? `${readOnly} read-only` : null, hidden > 0 ? `${hidden} hidden` : null].filter(Boolean);
  const needs = attention > 0 ? `. ${attention} ${attention === 1 ? 'needs' : 'need'} attention` : '';
  return `Fields: ${limits.length > 0 ? limits.join(', ') : 'all shown'}${needs}`;
};

/**
 * One table's choices as the page holds them. What is chosen stays while the table is unticked, so ticking it again
 * restores it. `fields` holds only the role's own read-only and hidden choices; a rule with no conditions is none.
 */
export interface Choice { open: boolean; add: boolean; change: boolean; delete: boolean; export: boolean; fields: Record<string, FieldRule>; records: Filter }

export const byPosition = (a: FieldDef, b: FieldDef) => a.position - b.position;

/** How many of a table's fields the role's people receive read-only, and how many they do not receive at all. */
export function limitsOf(table: TableDef, choice: Choice, hidden: ReadonlySet<string>): { readOnly: number; hidden: number } {
  const own = table.fields.filter((f) => !hidden.has(f.id) && choice.fields[f.id] === 'readOnly' && !isCalculatedFieldType(f.type));
  return { readOnly: own.length, hidden: table.fields.filter((f) => hidden.has(f.id)).length };
}

interface TablePartProps {
  table: TableDef;
  /** Every table of the app, for what lookups and rollups read. */
  tables: readonly TableDef[];
  choice: Choice;
  /** The table's fields the role's people do not receive, by its own choice or following from it. */
  hidden: ReadonlySet<string>;
  /** Every problem of the role, by place. */
  problems: Record<string, string>;
  /** The table's reports. */
  reports: AppReportSummary[];
  held: boolean;
  /** Whether the table's fields are shown, or folded behind their summary line. */
  unfolded: boolean;
  /** Folds or unfolds the fields; no choice changes. */
  onFold(): void;
  onChange(next: Choice): void;
}

const RIGHTS = [['add', 'Add records'], ['change', 'Change records'], ['delete', 'Delete records'], ['export', 'Export and print']] as const;

/**
 * One table's part: whether the role opens it, and when it does, what its people may do, each field (folded behind a line
 * that says what the role limits of them), and which records.
 */
export function TablePart({ table, tables, choice, hidden, problems, reports, held, unfolded, onFold, onChange }: TablePartProps) {
  const id = useId();
  const at = `tables.${table.id}`;
  const tick = holdTick(held);
  const take = (next: Partial<Choice>) => { if (!held) onChange({ ...choice, ...next }); };
  const fields = [...table.fields].sort(byPosition);
  const ruleIds = new Set(ruleFields(table).map((f) => f.id));
  const alsoHidden = fields.filter((f) => hidden.has(f.id) && choice.fields[f.id] !== 'hidden');
  const nameId = nameFieldOf(table);
  const label = nameId !== null ? fields.find((f) => f.id === nameId) : undefined;
  const lost = reports.filter((r) => r.uses.some((f) => hidden.has(f)) || (r.kind === 'list' && r.columns.length > 0 && r.columns.every((f) => hidden.has(f))));
  // A field the role hides is not one its people see filled: the rule can't use it, and says so at Save.
  const fills = fillsOf(choice.records, table).flatMap((fieldId) => fields.filter((f) => f.id === fieldId && !hidden.has(f.id)).map((f) => f.name));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const ruleProblems: Record<string, string> = {};
  for (const [place, message] of Object.entries(problems)) {
    if (place === `${at}.records`) ruleProblems.filter = message;
    else if (place.startsWith(`${at}.records.`)) ruleProblems[`filter.${place.slice(`${at}.records.`.length)}`] = message;
  }
  const rightsProblem = problems[`${at}.rights`];
  const fieldsProblem = problems[`${at}.fields`];
  const alsoId = `${id}-also`;
  const deleteHint = choice.delete && hidden.size > 0;
  const limits = limitsOf(table, choice, hidden);
  // Problems in the fields, so a folded part still says one needs attention.
  const attention = Object.keys(problems).filter((place) => place === `${at}.fields` || place.startsWith(`${at}.fields.`)).length;

  return (
    <fieldset className="design-part role-table" data-table={table.id}>
      <legend>{table.name}</legend>
      <label className="check role-open">
        <input type="checkbox" checked={choice.open} {...tick} onChange={(e) => take({ open: e.target.checked })} />
        Can open this table
      </label>
      {choice.open ? (
        <>
          <fieldset className="role-rights" data-part="rights" aria-describedby={rightsProblem ? `${id}-rights` : undefined}>
            <legend>What people may do</legend>
            {RIGHTS.map(([key, text]) => (
              <div key={key}>
                <label className="check">
                  <input type="checkbox" checked={choice[key]} {...tick} aria-describedby={key === 'delete' && deleteHint ? `${id}-delete` : undefined}
                    onChange={(e) => take({ [key]: e.target.checked })} />
                  {text}
                </label>
                {key === 'delete' && deleteHint ? <p id={`${id}-delete`} className="hint role-delete-hint">{DELETE_HINT}</p> : null}
              </div>
            ))}
            {rightsProblem ? <p id={`${id}-rights`} className="field-error">{rightsProblem}</p> : null}
          </fieldset>
          {/* Folding takes and changes nothing, so it is never held. */}
          <button type="button" id={`${id}-fold`} className="role-fold" aria-expanded={unfolded} aria-controls={`${id}-fields`} onClick={onFold}>
            <span className="sr-only">{`${table.name},`}</span>
            {` ${fieldsSummaryText(limits.readOnly, limits.hidden, attention)}`}
          </button>
          <div id={`${id}-fields`}>
            {unfolded ? (
              <>
                <ul className="role-fields" data-part="fields" aria-labelledby={`${id}-fold`} aria-describedby={fieldsProblem ? `${id}-fields-problem` : undefined}>
                  {fields.map((field) => {
                    const ownRule = choice.fields[field.id];
                    const calculated = isCalculatedFieldType(field.type);
                    const follows = hidden.has(field.id) && ownRule !== 'hidden';
                    const value = follows ? 'hidden' : ownRule === 'hidden' ? 'hidden' : ownRule === 'readOnly' && !calculated ? 'readOnly' : 'shown';
                    const problem = problems[`${at}.fields.${field.id}`];
                    const selectId = `${id}-field-${field.id}`;
                    const described = [problem ? `${selectId}-problem` : null, follows ? alsoId : null].filter(Boolean).join(' ');
                    return (
                      <li key={field.id} data-field={field.id} className="role-field">
                        <label htmlFor={selectId}>{field.name}</label>
                        <select id={selectId} value={value} {...holdProps(held || follows)} aria-invalid={problem ? true : undefined}
                          aria-describedby={described || undefined}
                          onChange={(e) => {
                            if (held || follows) return;
                            const rest = Object.fromEntries(Object.entries(choice.fields).filter(([fid]) => fid !== field.id));
                            const next = e.target.value;
                            take({ fields: next === 'readOnly' || next === 'hidden' ? { ...rest, [field.id]: next } : rest });
                          }}>
                          <option value="shown">Shown</option>
                          {calculated ? null : <option value="readOnly">Read-only</option>}
                          <option value="hidden">Hidden</option>
                        </select>
                        {problem ? <p id={`${selectId}-problem`} className="field-error">{problem}</p> : null}
                      </li>
                    );
                  })}
                </ul>
                {fieldsProblem ? <p id={`${id}-fields-problem`} className="field-error">{fieldsProblem}</p> : null}
              </>
            ) : null}
          </div>
          {alsoHidden.length > 0 ? <p id={alsoId} className="hint">{alsoHiddenText(alsoHidden.map((f) => f.name))}</p> : null}
          {label && hidden.has(label.id) ? <p className="hint">{namedByNumberText(label.name)}</p> : null}
          {lost.length > 0 ? <p className="hint">{reportsLostText(lost.map((r) => r.name))}</p> : null}
          <div data-part="rule">
            <FilterBuilder table={table} tables={byId} filter={choice.records} problems={ruleProblems} held={held}
              onChange={(records) => take({ records })} legend="Which records" emptyHint={RULE_NONE}
              offer={(f) => ruleIds.has(f.id) && !hidden.has(f.id)} />
            {fills.map((fieldName) => <p key={fieldName} className="hint">{fillsText(fieldName)}</p>)}
          </div>
        </>
      ) : null}
    </fieldset>
  );
}
