import { useEffect, useId, useRef, useState } from 'react';
import type { Condition, ConditionValue, FieldDef, Filter, FilterOp, LinkRef, LinkValue, PeriodName, TableDef, ValueKind } from '@shortline/shared';
import { PERIODS, PERIOD_NAMES, takesDays } from '@shortline/shared/dates';
import { FIELD_GONE_NAME, FILTER_LIMITS, FILTER_MESSAGES, OPERATORS, OP_NAMES, fieldValueKind, takesNoValue } from '@shortline/shared/filter';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { AppScope } from '../people/api';
import { PersonPicker } from '../people/PersonPicker';
import { LinkPicker } from '../tables/LinkPicker';
import { holdProps, holdTick } from '../tables/hold';

export interface FilterBuilderProps {
  table: TableDef;
  /** The table and every table its lookups and rollups read from. */
  tables: ReadonlyMap<string, TableDef>;
  filter: Filter;
  /** By place: `filter` for the whole, `filter.<n>` for a condition. */
  problems: Record<string, string>;
  /** A save is out: every control keeps focus and takes no change. */
  held: boolean;
  onChange(filter: Filter): void;
  /** The builder's name, in place of `Filter`. */
  legend?: string;
  /** Said when there are no conditions, in place of the words for a report. */
  emptyHint?: string;
  /** Which of the fields records can be filtered by are offered: in each Field list, for a new condition and for the no-fields hint. */
  offer?: (field: FieldDef) => boolean;
  /** Conditions not offered for any field; one already chosen is shown as no longer fitting. */
  without?: readonly FilterOp[];
}

const EMPTY_HINT = 'No conditions: every record is in the report.';

/** Said when `Add condition` is pressed on a table none of whose fields records can be filtered by. */
export const NO_FILTER_FIELDS = 'This table has no fields to filter by yet.';

const DEFAULT_DAYS = 7;

/** The fields records can be filtered by, in position order, each with the kind of value it is filtered by. */
export function filterFields(table: TableDef, tables: ReadonlyMap<string, TableDef>): { field: FieldDef; kind: ValueKind }[] {
  const scope = { fields: table.fields, tables };
  return [...table.fields].sort((a, b) => a.position - b.position).flatMap((field) => {
    const kind = fieldValueKind(field, scope);
    return kind ? [{ field, kind }] : [];
  });
}

/** The shape of value an operator of a kind takes; a value is kept across a change of operator only within one shape. */
function shapeOf(kind: ValueKind | null, op: FilterOp): string {
  if (takesNoValue(op)) return 'none';
  return kind === 'choice' && op === 'anyOf' ? 'choices' : (kind ?? 'none');
}

/** The value a condition starts with: nothing typed yet, today for a date, and none for an operator that takes none. */
function startValue(kind: ValueKind, op: FilterOp): ConditionValue {
  switch (shapeOf(kind, op)) {
    case 'text': case 'number': case 'choice': return '';
    case 'choices': return [];
    case 'date': return { period: 'today' };
    default: return null;
  }
}

/** The fields records can be filtered by that `offer` accepts (all of them without it). */
const offeredFields = (table: TableDef, tables: ReadonlyMap<string, TableDef>, offer?: (field: FieldDef) => boolean) =>
  (offer ? filterFields(table, tables).filter((f) => offer(f.field)) : filterFields(table, tables));

/** The conditions offered for a kind of value: the kind's own, less those left out. */
const opsOf = (kind: ValueKind, without: readonly FilterOp[] = []): readonly FilterOp[] =>
  (without.length === 0 ? OPERATORS[kind] : OPERATORS[kind].filter((op) => !without.includes(op)));

/**
 * A condition on the first field records can be filtered by (of those `offer` accepts), with its first operator (of those
 * not left out); null when there is none.
 */
export function newCondition(table: TableDef, tables: ReadonlyMap<string, TableDef>, offer?: (field: FieldDef) => boolean,
  without?: readonly FilterOp[]): Condition | null {
  const first = offeredFields(table, tables, offer).find((f) => opsOf(f.kind, without).length > 0);
  if (!first) return null;
  const op = opsOf(first.kind, without)[0]!;
  return { fieldId: first.field.id, op, value: startValue(first.kind, op) };
}

/**
 * The value carried from one operator to another of the same field: kept within a shape, one choice to a list and back.
 * An operator that is not the field's kind's (the field changed kind since it was saved) carries nothing: its value is
 * of the old kind.
 */
function carried(kind: ValueKind | null, from: FilterOp, to: FilterOp, value: ConditionValue): ConditionValue {
  if (!kind) return null;
  if (!OPERATORS[kind].includes(from)) return startValue(kind, to);
  const was = shapeOf(kind, from);
  const next = shapeOf(kind, to);
  if (was === next) return value;
  if (was === 'choice' && next === 'choices') return typeof value === 'string' && value !== '' ? [value] : [];
  if (was === 'choices' && next === 'choice') return Array.isArray(value) && value.length === 1 ? value[0]! : '';
  return startValue(kind, to);
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** A link condition's record or a person condition's person, as read: its id, and its name or null when it is gone. */
function linkRef(v: unknown): LinkRef | null {
  if (!isObject(v) || typeof v.id !== 'string') return null;
  return { id: v.id, label: typeof v.label === 'string' ? v.label : null };
}

/** The builder's place for a condition's problem: the control the message is about. */
function problemPlace(message: string): 'field' | 'op' | 'value' {
  if (message === FILTER_MESSAGES.field || message === FILTER_MESSAGES.cantFilter) return 'field';
  return message === FILTER_MESSAGES.op ? 'op' : 'value';
}

/**
 * Which records a report holds: all or any of up to 20 conditions, each a field, a condition that fits the field and the
 * value it needs. Controlled: the filter comes in and every change goes out whole through `onChange`.
 */
export function FilterBuilder({ table, tables, filter, problems, held, onChange, legend = 'Filter', emptyHint = EMPTY_HINT, offer, without }: FilterBuilderProps) {
  const id = useId();
  const fields = offeredFields(table, tables, offer);
  const conditions = filter.conditions;
  const full = conditions.length >= FILTER_LIMITS.maxConditions;
  const none = fields.length === 0;
  const hold = holdProps(held);
  const list = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);

  // The Add or Remove last asked of the holder: the conditions it was asked on, how many it leaves, the line it removes,
  // and where focus goes once it is drawn. The holder may let a change go by; then nothing of it is acted on.
  const pending = useRef<{ from: Condition[]; length: number; removed: number | null; focus: number | 'add' } | null>(null);
  // Whether the conditions drawn are the ones that change left: the next conditions drawn, with the length it gives.
  const taken = (p: NonNullable<typeof pending.current>, prev: Condition[] | null) =>
    p.from === prev && conditions !== prev && conditions.length === p.length;

  // A key for each line, worked out once per list of conditions, so a line keeps its own controls when one before it is
  // removed. Only keys: never the conditions.
  const keys = useRef<{ of: Condition[] | null; keys: number[] }>({ of: null, keys: [] });
  const nextKey = useRef(0);
  if (keys.current.of !== conditions) {
    const next = keys.current.keys.slice();
    const p = pending.current;
    if (p && p.removed !== null && taken(p, keys.current.of)) next.splice(p.removed, 1);
    while (next.length < conditions.length) next.push(nextKey.current++);
    next.length = conditions.length;
    keys.current = { of: conditions, keys: next };
  }

  // Focus moves once the change it was asked for is drawn; a change the holder let go by moves nothing, then or later.
  const drawn = useRef<Condition[] | null>(null);
  useEffect(() => {
    const prev = drawn.current;
    drawn.current = conditions;
    const p = pending.current;
    if (!p || prev === conditions) return;
    pending.current = null;
    if (!taken(p, prev)) return;
    if (p.focus === 'add') add.current?.focus();
    else list.current?.children[p.focus]?.querySelector<HTMLSelectElement>('select[data-first]')?.focus();
  });

  // What the line beside Add condition last said, numbered so the same words pressed again are said again.
  const [said, setSaid] = useState({ text: '', n: 0 });

  const change = (next: Condition[]) => onChange({ match: filter.match, conditions: next });

  function addCondition() {
    if (held || full) return;
    const condition = newCondition(table, tables, offer, without);
    if (!condition) {
      setSaid((last) => ({ text: NO_FILTER_FIELDS, n: last.n + 1 }));
      return;
    }
    pending.current = { from: conditions, length: conditions.length + 1, removed: null, focus: conditions.length };
    change([...conditions, condition]);
  }

  function remove(n: number) {
    if (held) return;
    const left = conditions.length - 1;
    pending.current = { from: conditions, length: left, removed: n, focus: left === 0 ? 'add' : Math.min(n, left - 1) };
    change(conditions.filter((_, i) => i !== n));
  }

  // Only the first line that picks a person says while the app's people are read and why they could not be.
  const personLine = conditions.findIndex((c) => !takesNoValue(c.op) && fields.find((f) => f.field.id === c.fieldId)?.kind === 'user');
  const whole = problems.filter;
  const wholeId = `${id}-problem`;
  const addHintId = `${id}-add-hint`;
  const limitText = full ? FILTER_MESSAGES.tooMany : said.text;

  return (
    // A person condition picks from the people of the table's app.
    <AppScope.Provider value={table.appId}>
      <fieldset className="design-part filter-builder" aria-describedby={whole ? wholeId : undefined}>
        <legend>{legend}</legend>
        {whole ? <p id={wholeId} className="field-error">{whole}</p> : null}
        <div className="field">
          <label htmlFor={`${id}-match`}>Records must match</label>
          <select id={`${id}-match`} value={filter.match} {...hold}
            onChange={(e) => { if (!held) onChange({ match: e.target.value === 'any' ? 'any' : 'all', conditions }); }}>
            <option value="all">all of the conditions</option>
            <option value="any">any of the conditions</option>
          </select>
        </div>
        {conditions.length === 0 ? <p className="hint">{emptyHint}</p> : (
          <ol ref={list} className="design-lines">
            {conditions.map((condition, n) => (
              <li key={keys.current.keys[n]}>
                <ConditionLine n={n} condition={condition} table={table} tables={tables} fields={fields} problem={problems[`filter.${n}`]}
                  quietPeople={n !== personLine} without={without} held={held} onChange={(next) => change(conditions.map((c, i) => (i === n ? next : c)))} onRemove={() => remove(n)} />
              </li>
            ))}
          </ol>
        )}
        <div className="filter-add">
          <button ref={add} type="button" {...hold} disabled={full} aria-disabled={!full && (held || none) ? true : undefined}
            aria-describedby={none ? addHintId : undefined} onClick={addCondition}>Add condition</button>
          {none ? <p id={addHintId} className="hint">{NO_FILTER_FIELDS}</p> : null}
          {/* Says why Add condition does nothing; there, empty, before it has anything to say. */}
          <p role="status" className={none ? 'sr-only' : 'hint'}>{limitText ? <span key={full ? 'full' : said.n}>{limitText}</span> : null}</p>
        </div>
      </fieldset>
    </AppScope.Provider>
  );
}

interface ConditionLineProps {
  n: number;
  condition: Condition;
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  fields: { field: FieldDef; kind: ValueKind }[];
  problem: string | undefined;
  /** A person picked on this line says nothing about reading the app's people (another line says it). */
  quietPeople: boolean;
  without: readonly FilterOp[] | undefined;
  held: boolean;
  onChange(condition: Condition): void;
  onRemove(): void;
}

/** One condition: a group named by its place, holding its field, its condition, the value that needs and Remove. */
function ConditionLine({ n, condition, table, tables, fields, problem, quietPeople, without, held, onChange, onRemove }: ConditionLineProps) {
  const id = useId();
  const hold = holdProps(held);
  const own = fields.find((f) => f.field.id === condition.fieldId);
  const kind = own?.kind ?? null;
  const field = own?.field ?? table.fields.find((f) => f.id === condition.fieldId);
  const ops = kind ? opsOf(kind, without) : [];
  const opFits = ops.includes(condition.op);
  const ref = (kind === 'link' || kind === 'user') && !takesNoValue(condition.op) ? linkRef(condition.value) : null;
  // A record that no longer exists, or a person no longer in the app: the note the builder shows under the value.
  const goneNote = ref !== null && ref.label === null ? (kind === 'user' ? PERSON_MESSAGES.gone : FILTER_MESSAGES.recordGone) : null;
  // The server's word for what is gone is that note, said once.
  const message = goneNote !== null && problem === goneNote ? undefined : problem;
  const messageId = `${id}-problem`;
  const goneId = `${id}-gone`;
  // A condition the holder leaves out is what its message is about.
  const place = message ? (without?.includes(condition.op) && !opFits ? 'op' : problemPlace(message)) : null;
  const describe = (at: 'field' | 'op' | 'value') => (place === at ? { 'aria-describedby': messageId, 'aria-invalid': true as const } : {});
  const groupDescription = [goneNote ? goneId : null, message ? messageId : null].filter(Boolean).join(' ');
  const take = (next: Partial<Condition>) => { if (!held) onChange({ ...condition, ...next }); };

  function chooseField(fieldId: string) {
    const next = fields.find((f) => f.field.id === fieldId);
    if (!next || held) return;
    const op = opsOf(next.kind, without)[0];
    if (!op) return;
    onChange({ fieldId, op, value: startValue(next.kind, op) });
  }

  function chooseOp(op: FilterOp) {
    if (!ops.includes(op)) return;
    take({ op, value: carried(kind, condition.op, op, condition.value) });
  }

  return (
    <fieldset className="design-line" aria-describedby={groupDescription || undefined}>
      <legend>{`Condition ${n + 1}`}</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-field`}>Field</label>
          <select id={`${id}-field`} data-first="" value={own ? condition.fieldId : ''} {...hold} {...describe('field')}
            onChange={(e) => chooseField(e.target.value)}>
            {own ? null : <option value="">{field?.name ?? FIELD_GONE_NAME}</option>}
            {fields.map((f) => <option key={f.field.id} value={f.field.id}>{f.field.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-op`}>Condition</label>
          <select id={`${id}-op`} value={opFits ? condition.op : ''} {...hold} {...describe('op')}
            onChange={(e) => chooseOp(e.target.value as FilterOp)}>
            {opFits ? null : <option value="">{`${Object.hasOwn(OP_NAMES, condition.op) ? OP_NAMES[condition.op] : condition.op} (no longer fits)`}</option>}
            {ops.map((op) => <option key={op} value={op}>{OP_NAMES[op]}</option>)}
          </select>
        </div>
        {kind && field && !takesNoValue(condition.op) ? (
          <ValueInput id={id} kind={kind} op={condition.op} field={field} value={condition.value} held={held} describe={describe('value')}
            problem={place === 'value' ? message : undefined} quietPeople={quietPeople} gone={goneNote ? { id: goneId, note: goneNote } : null} onValue={(value) => take({ value })} />
        ) : null}
        <div className="line-remove">
          <button type="button" aria-label={`Remove condition ${n + 1}`} {...hold} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
        {message ? <p id={messageId} className="field-error">{message}</p> : null}
      </div>
    </fieldset>
  );
}

interface ValueInputProps {
  id: string;
  kind: ValueKind;
  op: FilterOp;
  field: FieldDef;
  value: ConditionValue;
  held: boolean;
  /** Ties the condition's problem to the input when the problem is about its value. */
  describe: { 'aria-describedby'?: string; 'aria-invalid'?: true };
  /** The condition's problem, when it is about its value. */
  problem?: string | undefined;
  quietPeople: boolean;
  /** The note that the saved record or person is gone, and the id to give it, when it is. */
  gone: { id: string; note: string } | null;
  onValue(value: ConditionValue): void;
}

/** The input for a condition's value, by the field's kind and the condition's shape of value. */
function ValueInput({ id, kind, op, field, value, held, describe, problem, quietPeople, gone, onValue }: ValueInputProps) {
  const hold = holdProps(held);
  const valueId = `${id}-value`;
  switch (kind) {
    case 'text':
      return (
        <div className="field">
          <label htmlFor={valueId}>Text</label>
          <input id={valueId} type="text" value={text(value)} readOnly={held} {...describe} onChange={(e) => { if (!held) onValue(e.target.value); }} />
        </div>
      );
    case 'number':
      return (
        <div className="field">
          <label htmlFor={valueId}>Number</label>
          {/* Kept as the decimal text typed, without the spaces around it, so the number compared is exactly the one typed. */}
          <input id={valueId} type="text" inputMode="decimal" autoComplete="off" value={text(value)} readOnly={held} {...describe}
            onChange={(e) => { if (!held) onValue(e.target.value.trim()); }} />
        </div>
      );
    case 'date':
      return <DateInput id={id} value={value} held={held} describe={describe} onValue={onValue} />;
    case 'choice': {
      const options = field.options ?? [];
      if (op === 'anyOf') {
        // Each choice once, though a saved value may hold one twice.
        const picked = Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string'))] : [];
        const shown = [...new Set([...options, ...picked])];
        const toggle = (choice: string, on: boolean) => {
          if (held) return;
          onValue(on ? shown.filter((c) => c === choice || picked.includes(c)) : picked.filter((c) => c !== choice));
        };
        return (
          <fieldset className="field filter-choices" aria-describedby={describe['aria-describedby']}>
            <legend className="field-caption">Choices</legend>
            {shown.map((choice) => (
              <label key={choice} className="check">
                <input type="checkbox" checked={picked.includes(choice)} {...holdTick(held)} onChange={(e) => toggle(choice, e.target.checked)} />
                {options.includes(choice) ? choice : `${choice} (no longer a choice)`}
              </label>
            ))}
          </fieldset>
        );
      }
      const chosen = text(value);
      return (
        <div className="field">
          <label htmlFor={valueId}>Choice</label>
          <select id={valueId} value={chosen} {...hold} {...describe} onChange={(e) => { if (!held) onValue(e.target.value); }}>
            <option value="" />
            {chosen !== '' && !options.includes(chosen) ? <option value={chosen}>{`${chosen} (no longer a choice)`}</option> : null}
            {options.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
          </select>
        </div>
      );
    }
    case 'link': {
      const ref = linkRef(value);
      // A record that no longer exists is not shown as one: the search is open to choose another, with a note why.
      const shown: LinkValue | null = ref && ref.label !== null ? { id: ref.id, label: ref.label } : null;
      return (
        <div className="field">
          <span className="field-caption">Record</span>
          <LinkPicker field={field} value={shown} label="Record" readOnly={held} onCommit={(next) => { if (!held) onValue(next); }} />
          {gone ? <p id={gone.id} className="field-error">{gone.note}</p> : null}
        </div>
      );
    }
    case 'user': {
      const ref = linkRef(value);
      // A person no longer in the app is not shown as chosen: the list is open to choose another, with a note why.
      const shown: LinkValue | null = ref && ref.label !== null ? { id: ref.id, label: ref.label } : null;
      return (
        <div className="field">
          <label htmlFor={`${id}-value`}>Person</label>
          <PersonPicker id={`${id}-value`} label="Person" noNone value={shown} readOnly={held} describedBy={describe['aria-describedby']}
            error={problem} quiet={quietPeople} onCommit={(next) => { if (!held) onValue(next); }} />
          {gone ? <p id={gone.id} className="field-error">{gone.note}</p> : null}
        </div>
      );
    }
    default:
      return null;
  }
}

/** A day, or a named period with its number of days for the last or next N days. */
function DateInput({ id, value, held, describe, onValue }: { id: string; value: ConditionValue; held: boolean;
  describe: ValueInputProps['describe']; onValue(value: ConditionValue): void }) {
  const hold = holdProps(held);
  const v: Obj = isObject(value) ? value : {};
  const period = typeof v.period === 'string' && (PERIODS as readonly string[]).includes(v.period) ? v.period as PeriodName : null;
  const days = typeof v.days === 'number' ? String(v.days) : '';

  function choose(next: string) {
    if (held) return;
    if (next === 'date') return onValue({ date: '' });
    const p = next as PeriodName;
    if (!takesDays(p)) return onValue({ period: p });
    // From one N days to the other the number stays; otherwise it starts at 7.
    onValue({ period: p, days: period && takesDays(period) && typeof v.days === 'number' ? v.days : DEFAULT_DAYS });
  }

  function typedDays(typed: string) {
    if (held || !period) return;
    const digits = typed.replace(/\D/g, '');
    onValue(digits === '' ? { period } : { period, days: Number(digits) });
  }

  return (
    <div className="field filter-date">
      <label htmlFor={`${id}-period`}>Date or period</label>
      <select id={`${id}-period`} value={period ?? 'date'} {...hold} {...(period && !takesDays(period) ? describe : {})}
        onChange={(e) => choose(e.target.value)}>
        <option value="date">A date</option>
        {PERIODS.map((p) => <option key={p} value={p}>{PERIOD_NAMES[p]}</option>)}
      </select>
      {period === null ? (
        <>
          <label htmlFor={`${id}-value`}>Date</label>
          <input id={`${id}-value`} type="date" value={text(v.date)} readOnly={held} {...describe}
            onChange={(e) => { if (!held) onValue({ date: e.target.value }); }} />
        </>
      ) : takesDays(period) ? (
        <>
          <label htmlFor={`${id}-value`}>Number of days</label>
          <input id={`${id}-value`} type="text" inputMode="numeric" autoComplete="off" value={days} readOnly={held} {...describe}
            onChange={(e) => typedDays(e.target.value)} />
        </>
      ) : null}
    </div>
  );
}
