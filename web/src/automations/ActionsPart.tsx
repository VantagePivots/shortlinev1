import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AutomationAction, TableDef } from '@shortline/shared';
import { AUTOMATION_LIMITS, AUTOMATION_MESSAGES, automationPlace } from '@shortline/shared/automations';
import { LinesPart } from '../reports/ReportDesigner';
import { holdProps } from '../tables/hold';
import { MoveButtons } from '../ui';
import { EmailEditor, emailControl, emailDrawn, type RecipientMemory } from './EmailActionEditor';
import { actionControl as recordControl, drawnByEditor, RecordEditor, type FocusLater, type FocusTarget, type Memory } from './RecordActionEditor';

export { FIELDS_WAIT, goneRecords, NO_MORE_FIELDS, openedAction, REQUIRED_HINT, TABLE_GONE_HINT, TABLE_GONE_NAME, unfilledValues } from './RecordActionEditor';

/**
 * The control a message about a place inside an action is about, in the action's line (`line`, keyed `key`): the email's
 * recipients, subject or message, or what a record action writes. Null when the line draws no such control.
 */
export function actionControl(line: Element | null, key: number, place: readonly string[]): HTMLElement | null {
  return emailControl(line, key, place) ?? recordControl(line, key, place);
}

/** What the page says under `By field`, `From field` or an address's `Field` while nothing is chosen there. */
export const CHOOSE_FIELD = 'Choose a field.';

/** The check's words for a field that does not fit: about a choice made, not about one still to make. */
const WRONG_FIELD: readonly string[] = [AUTOMATION_MESSAGES.step, AUTOMATION_MESSAGES.sourceField, AUTOMATION_MESSAGES.toField, AUTOMATION_MESSAGES.toPerson];

/**
 * The lines whose `By field`, `From field` or address field has nothing chosen yet, by place, marked in the page's own
 * words where the check (`problems`) would give its words for a field that does not fit. Any other word of the check
 * there (a run with no record, say) stands.
 */
export function unchosenFields(actions: readonly AutomationAction[], problems: Readonly<Record<string, string>>): Record<string, string> {
  const marks: Record<string, string> = {};
  const mark = (place: string) => { if (WRONG_FIELD.includes(problems[place] ?? '')) marks[place] = CHOOSE_FIELD; };
  actions.forEach((action, n) => {
    if (action.kind === 'email') {
      if (Array.isArray(action.to)) action.to.forEach((to, k) => { if (to.kind !== 'address' && to.fieldId === '') mark(`actions.${n}.to.${k}`); });
      return;
    }
    if (!Array.isArray(action.values)) return;
    action.values.forEach(({ source }, m) => {
      if ((source.from === 'field' || source.from === 'increase' || source.from === 'decrease') && source.fieldId === '') mark(`actions.${n}.values.${m}`);
    });
  });
  return marks;
}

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

/**
 * A new action of a kind, with nothing chosen yet (the server gives it its id): an email with one address line, nothing
 * typed; a change of a record is of this record.
 */
export function newAction(kind: ActionKind): Keyed<AutomationAction> {
  switch (kind) {
    case 'email': return keyed<AutomationAction>({ id: '', kind, to: [{ kind: 'address', address: '' }], subject: '', body: '' });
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

const lineSelector = (key: number) => `[data-line="actions-${key}"]`;
const doesOf = (key: number) => `${lineSelector(key)} select[data-does]`;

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
  const recipients = useRef<RecipientMemory>(new Map());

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
            {action.kind === 'email' ? (
              <EmailEditor n={n} action={action} table={table} tables={tables} problems={problems} held={held} hasRecord={hasRecord}
                memory={recipients.current} focusLater={focusLater} onChange={(next) => changeAction(n, next)} />
            ) : (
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
  const drawn = (key: string) => (action.kind === 'email' ? emailDrawn(action, place, key) : drawnByEditor(action, place, key));
  const inside = Object.entries(problems).filter(([key]) => key.startsWith(`${place}.`) && !drawn(key));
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

