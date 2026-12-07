import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AutomationAction, CellValue, FieldDef, FieldSetting, LinkRef, LinkValue, TableDef, ValueSource } from '@shortline/shared';
import { AUTOMATION_LIMITS, AUTOMATION_MESSAGES, automationPlace, settableFields, sourceFits } from '@shortline/shared/automations';
import { FIELD_GONE_NAME, FILTER_MESSAGES, fieldValueKind } from '@shortline/shared/filter';
import { LinesPart } from '../reports/ReportDesigner';
import { CellEditor } from '../tables/CellEditor';
import { holdProps } from '../tables/hold';
import { LinkPicker } from '../tables/LinkPicker';
import { MoveButtons } from '../ui';

/** A line of the designer's list of actions, with a key that stays with it while lines before it are removed or moved. */
export type Keyed<T> = T & { key: number };
type ActionKind = AutomationAction['kind'];

let lastKey = 0;
export const keyed = <T extends object>(item: T): Keyed<T> => ({ ...item, key: (lastKey += 1) });
export const unkeyed = <T extends object>({ key: _key, ...item }: Keyed<T>): T => item as unknown as T;

const KIND_NAMES: Record<ActionKind, string> = { email: 'Send an email', add: 'Add a record', update: 'Change a record' };
const KINDS: readonly ActionKind[] = ['email', 'add', 'update'];
const isKind = (v: string): v is ActionKind => (KINDS as readonly string[]).includes(v);
const sentence = (text: string) => (text.endsWith('.') ? text : `${text}.`);

/** A new action of a kind, with nothing chosen yet (the server gives it its id); a change of a record is of this record. */
export function newAction(kind: ActionKind): Keyed<AutomationAction> {
  switch (kind) {
    case 'email': return keyed<AutomationAction>({ id: '', kind, to: [], subject: '', body: '' });
    case 'add': return keyed<AutomationAction>({ id: '', kind, tableId: '', values: [] });
    default: return keyed<AutomationAction>({ id: '', kind: 'update', linkFieldId: null, values: [] });
  }
}

export interface ActionsPartProps {
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  actions: Keyed<AutomationAction>[];
  /** Every problem of the automation by place; this part shows `actions`, `actions.<n>` and what is inside each action. */
  problems: Record<string, string>;
  held: boolean;
  /** False for a schedule that runs with no record: an editor then offers only what needs no record. */
  hasRecord: boolean;
  onChange(actions: Keyed<AutomationAction>[]): void;
}


/** Where focus goes once a change of the list is drawn: a control of a line, else another, else Add action. */
type FocusTarget = { selector: string; fallback?: string };
type FocusLater = (target: FocusTarget) => void;

const lineSelector = (key: number) => `[data-line="actions-${key}"]`;
const doesOf = (key: number) => `${lineSelector(key)} select[data-does]`;

// ---------------------------------------------------------------------------------------------------------------
// What an action that changes or adds a record sets

type RecordAction = Extract<AutomationAction, { kind: 'add' | 'update' }>;
type From = ValueSource['from'];

/** Under `Table` of an action that adds a record, when the table chosen requires fields. */
export const REQUIRED_HINT = (names: string[]): string => `This table requires: ${names.join(', ')}.`;
/** Beside `Add field` while the action has no table to set fields in. */
export const FIELDS_WAIT = {
  add: 'Choose a table, then the fields to set in it.',
  update: 'Choose the record to change, then the fields to set in it.',
} as const;
/** Beside `Add field` once every field of the table that can be given a value has a line. */
export const NO_MORE_FIELDS = 'No other field of this table can be set.';
/** In `Table`, for the table an action names that is no longer one of the app's. */
export const TABLE_GONE_NAME = 'A table no longer in this app';

const FROMS: readonly From[] = ['fixed', 'field', 'today', 'increase', 'decrease'];
const FROM_NAMES: Record<From, string> = {
  fixed: 'A typed value', field: 'A field of this record', today: 'Today', increase: 'Increased by', decrease: 'Decreased by',
};
const isFrom = (v: string): v is From => (FROMS as readonly string[]).includes(v);
const byPosition = (fields: readonly FieldDef[]) => [...fields].sort((a, b) => a.position - b.position);
const M = AUTOMATION_MESSAGES;
/** The messages of a setting that are about where its value comes from, shown under `Set to`. */
const ABOUT_SOURCE: readonly string[] = [M.source, M.today, M.step, M.stepOnAdd];

/**
 * What the lines keep while the page is open, so choosing another table, record, field or way to set it and coming back
 * brings back what was there. Only what is chosen is saved.
 */
interface Memory {
  /** An action's settings for each table or record to change it has been given, by `<kind> <choice>`. */
  targets: Map<number, Map<string, FieldSetting[]>>;
  /** A setting's value for each field and each `Set to` it has had, by `<field id> <from>`. */
  sources: Map<number, Map<string, ValueSource>>;
}

const settingKeys = new WeakMap<FieldSetting, number>();
let lastSettingKey = 0;
/** A setting's line key: it stays with the setting as it is changed and as lines before it are removed. */
function settingKey(setting: FieldSetting): number {
  let key = settingKeys.get(setting);
  if (key === undefined) {
    key = (lastSettingKey += 1);
    settingKeys.set(setting, key);
  }
  return key;
}
const carryKey = (from: FieldSetting, to: FieldSetting): FieldSetting => {
  settingKeys.set(to, settingKey(from));
  return to;
};

const valuesPart = (actionKey: number) => `actions-${actionKey}-values`;
const fieldSelectOf = (settingKeyOf: number) => `[data-setting="${settingKeyOf}"] select[data-control="field"]`;
const focusable = (el: Element | null | undefined): HTMLElement | null =>
  !el ? null : el.matches('input, select, button, textarea') ? (el as HTMLElement) : el.querySelector<HTMLElement>('input, select, button, textarea');

/** The table whose record an action writes: the table chosen, this record's own, or the one its link field points to. */
function targetOf(action: RecordAction, table: TableDef, tables: ReadonlyMap<string, TableDef>): TableDef | undefined {
  if (action.kind === 'add') return action.tableId === '' ? undefined : tables.get(action.tableId);
  if (action.linkFieldId === null) return table;
  const link = table.fields.find((f) => f.id === action.linkFieldId);
  return link?.type === 'link' && link.config?.kind === 'link' ? tables.get(link.config.targetTableId) : undefined;
}

/** The ways a field can be set, in the order `Set to` lists them. */
function waysFor(field: FieldDef | undefined, adding: boolean, hasRecord: boolean): From[] {
  const ways: From[] = ['fixed'];
  if (hasRecord) ways.push('field');
  if (field?.type === 'date') ways.push('today');
  if (field?.type === 'number' && !adding && hasRecord) ways.push('increase', 'decrease');
  return ways;
}

/**
 * The control a message about a place inside an action is about, in the action's line (`line`, keyed `key`): its `Table`
 * or `Record` for `tableId` or `linkFieldId`, its fields to set for `values`, and for `values.<m>` the control of that
 * setting its message is drawn under. Null when the line draws no such control.
 */
export function actionControl(line: Element | null, key: number, place: readonly string[]): HTMLElement | null {
  if (!line) return null;
  const [what, m, ...more] = place;
  if (more.length > 0) return null;
  if (m === undefined && (what === 'tableId' || what === 'linkFieldId')) return line.querySelector<HTMLElement>(`select[data-option="${what}"]`);
  if (what !== 'values') return null;
  const part = line.querySelector<HTMLElement>(`[data-place="${valuesPart(key)}"]`);
  if (m === undefined || !part) return part;
  if (!/^\d+$/.test(m)) return null;
  const setting = part.querySelector(`:scope > ol > li:nth-child(${Number(m) + 1}) > fieldset`);
  const at = setting?.getAttribute('data-message-at');
  return focusable(at ? setting?.querySelector(`[data-control="${at}"]`) : null) ?? focusable(setting?.querySelector('[data-control="field"]'));
}

/** Whether a message about a place inside an action is drawn at a control of the action's editor. */
function drawnByEditor(action: AutomationAction, place: string, key: string): boolean {
  if (action.kind === 'email') return false;
  const rest = key.slice(place.length + 1).split('.');
  if (rest.length === 1) return rest[0] === 'values' || rest[0] === (action.kind === 'add' ? 'tableId' : 'linkFieldId');
  return rest.length === 2 && rest[0] === 'values' && /^\d+$/.test(rest[1]!) && Number(rest[1]) < action.values.length;
}

/**
 * The automation's actions, run in order: up to five, each a line with what it does, its place in the order and Remove.
 * Add puts focus on the new line's `Does`; Remove on the next line's, else the one before, else Add action; a move is said
 * and focus stays on the pressed button, or its opposite at an end.
 */
export function ActionsPart({ table, tables, actions, problems, held, hasRecord, onChange }: ActionsPartProps): ReactNode {
  const full = actions.length >= AUTOMATION_LIMITS.maxActions;
  const [moved, setMoved] = useState({ text: '', n: 0 });
  const [focusTo, setFocusTo] = useState<{ target: FocusTarget; n: number } | null>(null);
  // Each line's last action of each kind it has been, so changing `Does` and back brings back what was chosen.
  const drafts = useRef(new Map<number, Partial<Record<ActionKind, Keyed<AutomationAction>>>>());
  const memory = useRef<Memory>({ targets: new Map(), sources: new Map() });

  useEffect(() => {
    if (!focusTo) return;
    const { selector, fallback } = focusTo.target;
    const usable = (el: HTMLElement | null) => (el && !(el as HTMLButtonElement).disabled ? el : null);
    (usable(document.querySelector<HTMLElement>(selector)) ?? (fallback ? document.querySelector<HTMLElement>(fallback) : null))?.focus();
  }, [focusTo]);

  const focusLater: FocusLater = (target) => setFocusTo((last) => ({ target, n: (last?.n ?? 0) + 1 }));

  function add() {
    if (held || full) return;
    const action = newAction('update');
    onChange([...actions, action]);
    focusLater({ selector: doesOf(action.key) });
  }

  function remove(n: number) {
    if (held) return;
    const neighbour = actions[n + 1] ?? actions[n - 1];
    onChange(actions.filter((_, i) => i !== n));
    focusLater({ selector: neighbour ? doesOf(neighbour.key) : '[data-add="actions"]', fallback: '[data-place="actions"]' });
  }

  function move(n: number, dir: 'up' | 'down') {
    const to = dir === 'up' ? n - 1 : n + 1;
    if (held || to < 0 || to >= actions.length) return;
    const order = actions.slice();
    [order[n], order[to]] = [order[to]!, order[n]!];
    onChange(order);
    setMoved((last) => ({ text: `Action ${n + 1} moved to position ${to + 1} of ${order.length}`, n: last.n + 1 }));
    const line = lineSelector(actions[n]!.key);
    focusLater({ selector: `${line} button[data-move="${dir}"]`, fallback: `${line} button[data-move="${dir === 'up' ? 'down' : 'up'}"]` });
  }

  function changeKind(n: number, kind: ActionKind) {
    const current = actions[n];
    if (held || !current || current.kind === kind) return;
    const kept = { ...drafts.current.get(current.key), [current.kind]: current };
    drafts.current.set(current.key, kept);
    const next = { ...(kept[kind] ?? newAction(kind)), id: current.id, key: current.key };
    onChange(actions.map((a, i) => (i === n ? next : a)));
  }

  /** What an action's editor changed: the line keeps its id and its key. */
  function changeAction(n: number, next: AutomationAction) {
    const current = actions[n];
    if (held || !current) return;
    onChange(actions.map((a, i) => (i === n ? { ...next, id: current.id, key: current.key } : a)));
  }

  return (
    <LinesPart legend="Actions" part="actions" problem={problems.actions} addLabel="Add action" held={held} full={full}
      fullText={AUTOMATION_MESSAGES.actionsTooMany} none={false} noneText="" onAdd={add}
      intro={<p role="status" className="sr-only">{moved.text ? <span key={moved.n}>{moved.text}</span> : null}</p>}>
      {actions.map((action, n) => (
        <li key={action.key} data-line={`actions-${action.key}`}>
          <ActionLine n={n} action={action} count={actions.length} problems={problems} held={held}
            onKind={(kind) => changeKind(n, kind)} onMove={(dir) => move(n, dir)} onRemove={() => remove(n)}>
            {action.kind === 'email' ? null : (
              <RecordEditor n={n} action={action} table={table} tables={tables} problems={problems} held={held} hasRecord={hasRecord}
                memory={memory.current} focusLater={focusLater} onChange={(next) => changeAction(n, next)} />
            )}
          </ActionLine>
        </li>
      ))}
    </LinesPart>
  );
}

interface ActionLineProps {
  n: number;
  action: Keyed<AutomationAction>;
  count: number;
  problems: Record<string, string>;
  held: boolean;
  onKind(kind: ActionKind): void;
  onMove(dir: 'up' | 'down'): void;
  onRemove(): void;
  /** The editor of what the action does. */
  children: ReactNode;
}

/**
 * One action: a group named by its place, with its place in the order, what it does, its message, its editor and Remove.
 * What is inside the action that its editor does not draw a control for is said here by place.
 */
function ActionLine({ n, action, count, problems, held, onKind, onMove, onRemove, children }: ActionLineProps) {
  const id = useId();
  const hold = holdProps(held);
  const place = `actions.${n}`;
  const message = problems[place];
  const messageId = `${id}-problem`;
  const inside = Object.entries(problems).filter(([key]) => key.startsWith(`${place}.`) && !drawnByEditor(action, place, key));
  return (
    <fieldset className="design-line action-line" aria-describedby={message ? messageId : undefined}>
      <legend>{`Action ${n + 1}`}</legend>
      <MoveButtons first={n === 0} last={n === count - 1} held={held} onMove={onMove} />
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-does`}>Does</label>
          <select id={`${id}-does`} data-does="" value={action.kind} {...hold}
            aria-describedby={message ? messageId : undefined} aria-invalid={message ? true : undefined}
            onChange={(e) => { if (!held && isKind(e.target.value)) onKind(e.target.value); }}>
            {KINDS.map((kind) => <option key={kind} value={kind}>{KIND_NAMES[kind]}</option>)}
          </select>
        </div>
        {message ? <p id={messageId} className="field-error">{message}</p> : null}
        {children}
        {inside.map(([key, text]) => <p key={key} className="field-error">{sentence(`${automationPlace(key)}: ${text}`)}</p>)}
        <div className="line-remove">
          <button type="button" aria-label={`Remove action ${n + 1}`} {...hold} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
      </div>
    </fieldset>
  );
}

interface RecordEditorProps {
  n: number;
  action: Keyed<RecordAction>;
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  problems: Record<string, string>;
  held: boolean;
  hasRecord: boolean;
  memory: Memory;
  focusLater: FocusLater;
  onChange(action: RecordAction): void;
}

/**
 * Change a record: `Record`, this record or the one a link field points to; add a record: `Table`, with the fields it
 * requires under it. Then the fields to set. Another table or record brings back the settings last made for it, or none.
 */
function RecordEditor({ n, action, table, tables, problems, held, hasRecord, memory, focusLater, onChange }: RecordEditorProps) {
  const id = useId();
  const place = `actions.${n}`;
  const target = targetOf(action, table, tables);
  const hold = holdProps(held);

  /** The settings made for the choice left are kept, and those last made for the choice now made come back. */
  function retarget(next: RecordAction, left: string, chosen: string) {
    if (held || left === chosen) return;
    const kept = memory.targets.get(action.key) ?? new Map<string, FieldSetting[]>();
    memory.targets.set(action.key, kept);
    kept.set(`${action.kind} ${left}`, action.values);
    onChange({ ...next, values: kept.get(`${action.kind} ${chosen}`) ?? [] });
  }

  let choice: ReactNode;
  if (action.kind === 'add') {
    const problem = problems[`${place}.tableId`];
    const required = target ? byPosition(target.fields).filter((f) => f.required && f.type !== 'checkbox').map((f) => f.name) : [];
    const listed = action.tableId === '' || tables.has(action.tableId);
    const describedBy = [problem ? `${id}-problem` : null, required.length > 0 ? `${id}-required` : null].filter(Boolean).join(' ');
    choice = (
      <div className="field">
        <label htmlFor={`${id}-table`}>Table</label>
        <select id={`${id}-table`} data-option="tableId" value={action.tableId} {...hold}
          aria-describedby={describedBy || undefined} aria-invalid={problem ? true : undefined}
          onChange={(e) => { const chosen = e.target.value; retarget({ ...action, tableId: chosen }, action.tableId, chosen); }}>
          <option value="" />
          {listed ? null : <option value={action.tableId}>{TABLE_GONE_NAME}</option>}
          {[...tables.values()].map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {problem ? <p id={`${id}-problem`} className="field-error">{problem}</p> : null}
        {required.length > 0 ? <p id={`${id}-required`} className="hint">{REQUIRED_HINT(required)}</p> : null}
      </div>
    );
  } else {
    const problem = problems[`${place}.linkFieldId`];
    // A link field whose table is not one of the app's cannot be followed, so it is not offered.
    const links = byPosition(table.fields).filter((f) => f.type === 'link' && f.config?.kind === 'link' && tables.has(f.config.targetTableId));
    const chosen = action.linkFieldId ?? '';
    const listed = chosen === '' || links.some((f) => f.id === chosen);
    const stored = table.fields.find((f) => f.id === chosen);
    choice = (
      <div className="field">
        <label htmlFor={`${id}-record`}>Record</label>
        <select id={`${id}-record`} data-option="linkFieldId" value={chosen} {...hold}
          aria-describedby={problem ? `${id}-problem` : undefined} aria-invalid={problem ? true : undefined}
          onChange={(e) => { const next = e.target.value; retarget({ ...action, linkFieldId: next === '' ? null : next }, chosen, next); }}>
          <option value="">This record</option>
          {listed ? null : <option value={chosen}>{stored ? `The record in ${stored.name}` : FIELD_GONE_NAME}</option>}
          {links.map((f) => <option key={f.id} value={f.id}>{`The record in ${f.name}`}</option>)}
        </select>
        {problem ? <p id={`${id}-problem`} className="field-error">{problem}</p> : null}
      </div>
    );
  }

  return (
    <>
      {choice}
      <Settings n={n} action={action} target={target} table={table} tables={tables} problems={problems} held={held} hasRecord={hasRecord}
        memory={memory} focusLater={focusLater} onValues={(values) => { if (!held) onChange({ ...action, values }); }} />
    </>
  );
}

interface SettingsProps {
  n: number;
  action: Keyed<RecordAction>;
  /** The table of the record written, when the action names one there is. */
  target: TableDef | undefined;
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  problems: Record<string, string>;
  held: boolean;
  hasRecord: boolean;
  memory: Memory;
  focusLater: FocusLater;
  onValues(values: FieldSetting[]): void;
}

/**
 * `Fields to set`: the list's message, a line for each field set, and `Add field`, which adds a line on the first field not
 * yet set and puts focus on its `Field`. Remove puts focus on the next line's `Field`, else the one before, else Add field.
 */
function Settings({ n, action, target, table, tables, problems, held, hasRecord, memory, focusLater, onValues }: SettingsProps) {
  const part = valuesPart(action.key);
  const { values } = action;
  const settable = target ? settableFields(target) : [];
  const taken = new Set(values.map((v) => v.fieldId));
  const free = settable.filter((f) => !taken.has(f.id));
  const full = values.length >= AUTOMATION_LIMITS.maxSettings;

  function add() {
    const field = free[0];
    if (held || full || !field) return;
    const setting: FieldSetting = { fieldId: field.id, source: { from: 'fixed', value: null } };
    onValues([...values, setting]);
    focusLater({ selector: fieldSelectOf(settingKey(setting)) });
  }

  function remove(m: number) {
    if (held) return;
    const neighbour = values[m + 1] ?? values[m - 1];
    onValues(values.filter((_, i) => i !== m));
    focusLater({ selector: neighbour ? fieldSelectOf(settingKey(neighbour)) : `[data-add="${part}"]`, fallback: `[data-place="${part}"]` });
  }

  function change(m: number, next: FieldSetting) {
    const current = values[m];
    if (held || !current) return;
    onValues(values.map((v, i) => (i === m ? carryKey(current, next) : v)));
  }

  return (
    <LinesPart legend="Fields to set" part={part} problem={problems[`actions.${n}.values`]} addLabel="Add field" held={held} full={full}
      fullText={AUTOMATION_MESSAGES.valuesTooMany} none={!full && free.length === 0} noneText={target ? NO_MORE_FIELDS : FIELDS_WAIT[action.kind]} onAdd={add}>
      {values.map((setting, m) => (
        <li key={settingKey(setting)} data-setting={settingKey(setting)}>
          <SettingLine m={m} setting={setting} target={target} table={table} tables={tables} adding={action.kind === 'add'}
            hasRecord={hasRecord} taken={taken} problem={problems[`actions.${n}.values.${m}`]} held={held} memory={memory}
            onChange={(next) => change(m, next)} onRemove={() => remove(m)} />
        </li>
      ))}
    </LinesPart>
  );
}

interface SettingLineProps {
  m: number;
  setting: FieldSetting;
  target: TableDef | undefined;
  /** The automation's table, whose record a value is taken from. */
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  adding: boolean;
  hasRecord: boolean;
  /** The fields the action's lines set. */
  taken: ReadonlySet<string>;
  problem: string | undefined;
  held: boolean;
  memory: Memory;
  onChange(next: FieldSetting): void;
  onRemove(): void;
}

/**
 * One field set: `Field`, `Set to` and the value's own control, with the line's message under the control it is about,
 * and Remove. A choice the action holds that is no longer offered is listed by its name, so it is seen and can be changed.
 */
function SettingLine({ m, setting, target, table, tables, adding, hasRecord, taken, problem, held, memory, onChange, onRemove }: SettingLineProps) {
  const id = useId();
  const key = settingKey(setting);
  const hold = holdProps(held);
  const { source } = setting;
  const scope = { fields: table.fields, tables };
  const settable = target ? settableFields(target) : [];
  const field = settable.find((f) => f.id === setting.fieldId);
  const choices = settable.filter((f) => f.id === setting.fieldId || !taken.has(f.id));
  const ways = waysFor(field, adding, hasRecord);
  const fitting = (to: FieldDef) => byPosition(table.fields).filter((f) => fieldValueKind(f, scope) !== null && sourceFits(f, to, scope));
  const numbers = byPosition(table.fields).filter((f) => fieldValueKind(f, scope) === 'number');

  // Where the line's message is drawn: under `Field`, under `Set to`, or under the value's own control.
  const valueDrawn = source.from === 'fixed' ? field !== undefined : source.from !== 'today';
  const at = !problem ? null : problem === M.valueField ? 'field' : ABOUT_SOURCE.includes(problem) || !valueDrawn ? 'from' : 'value';
  const messageId = `${id}-problem`;
  const message = problem ? <p id={messageId} className="field-error">{problem}</p> : null;
  const describe = (where: 'field' | 'from' | 'value') =>
    (at === where ? { 'aria-describedby': messageId, 'aria-invalid': true as const } : {});

  /** A way of setting a field with nothing chosen yet: nothing typed, or the first field of this record that fits. */
  function fresh(from: From, to: FieldDef | undefined): ValueSource {
    if (from === 'fixed') return { from, value: null };
    if (from === 'today') return { from };
    if (from === 'field') return { from, fieldId: (to ? fitting(to)[0]?.id : undefined) ?? '' };
    return { from, fieldId: numbers[0]?.id ?? '' };
  }
  const remember = () => {
    const kept = memory.sources.get(key) ?? new Map<string, ValueSource>();
    memory.sources.set(key, kept);
    kept.set(`${setting.fieldId} ${source.from}`, source);
  };
  const recall = (fieldId: string, from: From) => memory.sources.get(key)?.get(`${fieldId} ${from}`);

  function chooseField(fieldId: string) {
    const next = settable.find((f) => f.id === fieldId);
    if (held || !next || fieldId === setting.fieldId) return;
    remember();
    const from = waysFor(next, adding, hasRecord).includes(source.from) ? source.from : 'fixed';
    onChange({ fieldId, source: recall(fieldId, from) ?? fresh(from, next) });
  }

  function chooseFrom(from: From) {
    if (held || from === source.from) return;
    remember();
    // From an increase to a decrease (or back) the field it is by stays.
    const step = (from === 'increase' || from === 'decrease') && (source.from === 'increase' || source.from === 'decrease')
      ? { from, fieldId: source.fieldId } : null;
    onChange({ fieldId: setting.fieldId, source: recall(setting.fieldId, from) ?? step ?? fresh(from, field) });
  }

  const take = (next: ValueSource) => { if (!held) onChange({ fieldId: setting.fieldId, source: next }); };

  let value: ReactNode = null;
  if (source.from === 'fixed' && field) {
    value = <FixedValue key={field.id} id={`${id}-value`} field={field} value={source.value} error={at === 'value' ? problem : undefined}
      held={held} onValue={(v) => take({ from: 'fixed', value: v })} />;
  } else if (source.from === 'field' || source.from === 'increase' || source.from === 'decrease') {
    const from = source.from;
    const offered = from === 'field' ? (field ? fitting(field) : []) : numbers;
    const listed = source.fieldId === '' || offered.some((f) => f.id === source.fieldId);
    const stored = table.fields.find((f) => f.id === source.fieldId);
    value = (
      <div className="field" data-control="value">
        <label htmlFor={`${id}-value`}>{from === 'field' ? 'From field' : 'By field'}</label>
        <select id={`${id}-value`} value={source.fieldId} {...hold} {...describe('value')}
          onChange={(e) => { const fieldId = e.target.value; if (offered.some((f) => f.id === fieldId)) take({ from, fieldId }); }}>
          {source.fieldId === '' ? <option value="" /> : null}
          {listed ? null : <option value={source.fieldId}>{stored?.name ?? FIELD_GONE_NAME}</option>}
          {offered.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        {at === 'value' ? message : null}
      </div>
    );
  }

  return (
    <fieldset className="design-line setting-line" data-message-at={at ?? undefined}>
      <legend>{`Field ${m + 1}`}</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-field`}>Field</label>
          <select id={`${id}-field`} data-control="field" value={setting.fieldId} {...hold} {...describe('field')}
            onChange={(e) => chooseField(e.target.value)}>
            {field ? null : <option value={setting.fieldId}>{target?.fields.find((f) => f.id === setting.fieldId)?.name ?? FIELD_GONE_NAME}</option>}
            {choices.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          {at === 'field' ? message : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-from`}>Set to</label>
          <select id={`${id}-from`} data-control="from" value={source.from} {...hold} {...describe('from')}
            onChange={(e) => { const from = e.target.value; if (isFrom(from) && ways.includes(from)) chooseFrom(from); }}>
            {FROMS.filter((f) => ways.includes(f) || f === source.from).map((f) => <option key={f} value={f}>{FROM_NAMES[f]}</option>)}
          </select>
          {at === 'from' ? message : null}
        </div>
        {value}
        <div className="line-remove">
          <button type="button" aria-label={`Remove field ${m + 1}`} {...hold} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
      </div>
    </fieldset>
  );
}

const isLinkRef = (v: unknown): v is LinkRef => typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string';

/**
 * A typed value, entered with the editor a person uses for the field on a record and given in the record's own value
 * shape: a number as the decimal text it is stored as, a link as the record chosen, yes or no for a tick box.
 */
function FixedValue({ id, field, value, error, held, onValue }: {
  id: string; field: FieldDef; value: unknown; error: string | undefined; held: boolean; onValue(value: string | boolean | LinkRef | null): void;
}) {
  const take = (next: string | boolean | LinkRef | null) => { if (!held) onValue(next); };
  const errorId = `${id}-problem`;
  if (field.type === 'link') {
    const ref = isLinkRef(value) ? value : null;
    // A record that no longer exists is not shown as one; the note says why nothing is.
    const shown: LinkValue | null = ref && ref.label !== null ? { id: ref.id, label: ref.label } : null;
    return (
      <div className="field" data-control="value">
        <span className="field-caption">Value</span>
        <LinkPicker field={field} value={shown} label="Value" readOnly={held} error={error ?? (ref && ref.label === null ? FILTER_MESSAGES.recordGone : undefined)}
          onCommit={(next) => take(next)} />
      </div>
    );
  }
  if (field.type === 'checkbox') {
    const shown = value === true ? 'yes' : value === false ? 'no' : '';
    return (
      <div className="field" data-control="value">
        <label htmlFor={id}>Value</label>
        <select id={id} value={shown} {...holdProps(held)} aria-describedby={error ? errorId : undefined} aria-invalid={error ? true : undefined}
          onChange={(e) => take(e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null)}>
          <option value="" />
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
        {error ? <p id={errorId} className="field-error">{error}</p> : null}
      </div>
    );
  }
  const asText = (next: CellValue): string | null => (typeof next === 'string' ? next : typeof next === 'number' ? String(next) : null);
  return (
    <div className="field" data-control="value">
      <label htmlFor={id}>Value</label>
      {/* A number stays the decimal text it is typed as, so no digit is rounded away. */}
      <CellEditor live exactNumber id={id} field={field} value={typeof value === 'string' ? value : null} error={error} readOnly={held}
        onCommit={(next) => take(asText(next))} />
    </div>
  );
}
