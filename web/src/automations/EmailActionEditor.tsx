import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AutomationAction, FieldDef, MailTo, TableDef } from '@shortline/shared';
import { AUTOMATION_LIMITS, AUTOMATION_MESSAGES, mayNameInTemplate, namedInTemplate, printTemplate } from '@shortline/shared/automations';
import { FIELD_GONE_NAME, fieldValueKind } from '@shortline/shared/filter';
import { LinesPart } from '../reports/ReportDesigner';
import { holdProps } from '../tables/hold';
import type { Keyed } from './ActionsPart';
import type { FocusLater } from './RecordActionEditor';

// The editor of the action that sends an email: who it goes to, its subject and its message, with fields of the record
// named in braces.

/** Under `Message`. */
export const PLACEHOLDER_HINT = "A field's name in braces, like {Title}, is replaced by its value on the record.";
/** Under `Message`, when the table has a field whose name cannot be written in braces and read back. */
export const TEMPLATE_NAME_HINT = "A field whose name contains {, } or a line break can't be used here.";
/** The status line beside `Insert`, when it is pressed with no field chosen. */
export const CHOOSE_FIELD_TO_INSERT = 'Choose a field to insert.';
/** The first option of `Field to insert`. */
const CHOOSE_A_FIELD = 'Choose a field';

export type EmailAction = Extract<AutomationAction, { kind: 'email' }>;
type ToKind = MailTo['kind'];
type Box = 'subject' | 'body';

const BOX_NAMES: Record<Box, string> = { subject: 'Subject', body: 'Message' };
const TO_KINDS: readonly ToKind[] = ['address', 'field', 'person'];
const TO_NAMES: Record<ToKind, string> = { address: 'An address', field: 'An address held in a field', person: 'The person in a field' };
const isToKind = (v: string): v is ToKind => (TO_KINDS as readonly string[]).includes(v);
const byPosition = (fields: readonly FieldDef[]) => [...fields].sort((a, b) => a.position - b.position);

/**
 * What each recipient line has been sent to while the page is open, by its line key and kind, so sending it to a field
 * and back to an address brings back the address typed. Only the kind chosen is saved.
 */
export type RecipientMemory = Map<number, Map<ToKind, MailTo>>;

const recipientKeys = new WeakMap<MailTo, number>();
let lastRecipientKey = 0;
/** A recipient's line key: it stays with the recipient as it is changed and as lines before it are removed. */
function recipientKey(to: MailTo): number {
  let key = recipientKeys.get(to);
  if (key === undefined) {
    key = (lastRecipientKey += 1);
    recipientKeys.set(to, key);
  }
  return key;
}
const carryKey = (from: MailTo, to: MailTo): MailTo => {
  recipientKeys.set(to, recipientKey(from));
  return to;
};

const toPart = (actionKey: number) => `actions-${actionKey}-to`;
const lineOf = (key: number) => `[data-recipient="${key}"]`;
const recipientsOf = (action: EmailAction): MailTo[] => (Array.isArray(action.to) ? action.to : []);

/**
 * The control a message about a place inside an email action is about, in the action's line (`line`, keyed `key`): its
 * `To` for `to`, for `to.<m>` the control of that recipient its message is drawn under, its `Subject` or its `Message`.
 * Null for any other place.
 */
export function emailControl(line: Element | null, key: number, place: readonly string[]): HTMLElement | null {
  if (!line) return null;
  const [what, m, ...more] = place;
  if (more.length > 0) return null;
  if ((what === 'subject' || what === 'body') && m === undefined) return line.querySelector<HTMLElement>(`[data-email="${what}"]`);
  if (what !== 'to') return null;
  const part = line.querySelector<HTMLElement>(`[data-place="${toPart(key)}"]`);
  if (m === undefined || !part) return part;
  if (!/^\d+$/.test(m)) return null;
  const recipient = part.querySelector(`:scope > ol > li:nth-child(${Number(m) + 1}) > fieldset`);
  return recipient?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? recipient?.querySelector<HTMLElement>('select, input') ?? null;
}

/** Whether a message about a place inside an email action is drawn at a control of its editor. */
export function emailDrawn(action: EmailAction, place: string, key: string): boolean {
  const rest = key.slice(place.length + 1).split('.');
  if (rest.length === 1) return rest[0] === 'to' || rest[0] === 'subject' || rest[0] === 'body';
  return rest.length === 2 && rest[0] === 'to' && /^\d+$/.test(rest[1]!) && Number(rest[1]) < recipientsOf(action).length;
}

interface EmailEditorProps {
  n: number;
  action: Keyed<EmailAction>;
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  problems: Record<string, string>;
  held: boolean;
  /** False for a schedule that runs with no record: only typed addresses are offered, and no field to insert. */
  hasRecord: boolean;
  memory: RecipientMemory;
  focusLater: FocusLater;
  onChange(action: EmailAction): void;
}

/**
 * `To`, a line for each recipient with `Add address`; `Subject` and `Message`, then `Field to insert` and `Insert`, which
 * puts the field chosen, its name in braces, at the caret of the box that last had focus (the message when neither has).
 * What is typed is kept and sent as typed: the check (`checkAutomation`) says what does not fit.
 */
export function EmailEditor({ n, action, table, tables, problems, held, hasRecord, memory, focusLater, onChange }: EmailEditorProps) {
  const id = useId();
  const place = `actions.${n}`;
  const part = toPart(action.key);
  const to = recipientsOf(action);
  const full = to.length >= AUTOMATION_LIMITS.maxRecipients;
  const scope = { fields: table.fields, tables };
  const fields = byPosition(table.fields);
  const textFields = fields.filter((f) => fieldValueKind(f, scope) === 'text');
  const personFields = fields.filter((f) => f.type === 'user');
  const insertable = fields.filter((f) => mayNameInTemplate(f, scope));
  const unnameable = table.fields.some((f) => !namedInTemplate(f.name));
  const boxes = { subject: useRef<HTMLInputElement>(null), body: useRef<HTMLTextAreaElement>(null) };
  // Whether a box has had focus while the editor is drawn: one that has not takes a field at its end.
  const focused = useRef<Record<Box, boolean>>({ subject: false, body: false });
  // The box that last had focus, which `Insert` puts the field in.
  const [into, setInto] = useState<Box>('body');
  const [chosen, setChosen] = useState('');
  // `Insert` pressed with no field chosen: said in its status line, afresh each time.
  const [unchosen, setUnchosen] = useState(0);
  const [caret, setCaret] = useState<{ box: Box; at: number; n: number } | null>(null);

  useEffect(() => {
    if (!caret) return;
    const box = boxes[caret.box].current;
    box?.focus();
    box?.setSelectionRange(caret.at, caret.at);
  }, [caret]);

  function add() {
    if (held || full) return;
    const recipient: MailTo = { kind: 'address', address: '' };
    onChange({ ...action, to: [...to, recipient] });
    focusLater({ selector: `${lineOf(recipientKey(recipient))} input[data-control="address"]` });
  }

  function remove(m: number) {
    if (held) return;
    const neighbour = to[m + 1] ?? to[m - 1];
    onChange({ ...action, to: to.filter((_, i) => i !== m) });
    focusLater({ selector: neighbour ? `${lineOf(recipientKey(neighbour))} select[data-control="kind"]` : `[data-add="${part}"]`, fallback: `[data-place="${part}"]` });
  }

  function change(m: number, next: MailTo) {
    const current = to[m];
    if (held || !current) return;
    onChange({ ...action, to: to.map((r, i) => (i === m ? carryKey(current, next) : r)) });
  }

  /**
   * Puts the chosen field's name in braces, as the shared template prints it, at the caret of the box that last had focus,
   * in place of the text chosen there; a box that has not had focus takes it at its end. The list goes back to its first option.
   */
  function insert() {
    if (held) return;
    const field = insertable.find((f) => f.id === chosen);
    if (!field) {
      setUnchosen((n) => n + 1);
      return;
    }
    const box = into;
    const text = action[box];
    const el = focused.current[box] ? boxes[box].current : null;
    const inText = (n: number | null | undefined): n is number => typeof n === 'number' && n <= text.length;
    const end = inText(el?.selectionEnd) ? el.selectionEnd : text.length;
    const start = inText(el?.selectionStart) && el.selectionStart <= end ? el.selectionStart : end;
    const named = printTemplate([{ f: field.id }], table.fields);
    onChange({ ...action, [box]: `${text.slice(0, start)}${named}${text.slice(end)}` });
    setChosen('');
    setUnchosen(0);
    setCaret((last) => ({ box, at: start + named.length, n: (last?.n ?? 0) + 1 }));
  }

  const hold = holdProps(held);
  // How names in braces work, said by both boxes after any problem of their own.
  const hints = [`${id}-placeholder-hint`, unnameable ? `${id}-name-hint` : null].filter(Boolean).join(' ');
  const boxProps = (box: Box) => {
    const problem = problems[`${place}.${box}`];
    return {
      id: `${id}-${box}`, 'data-email': box, value: action[box], readOnly: held,
      'aria-describedby': problem ? `${id}-${box}-problem ${hints}` : hints, 'aria-invalid': problem ? true : undefined,
      onFocus: () => { focused.current[box] = true; setInto(box); },
    };
  };
  const problemOf = (box: Box) => {
    const problem = problems[`${place}.${box}`];
    return problem ? <p id={`${id}-${box}-problem`} className="field-error">{problem}</p> : null;
  };
  // Held while a save is out, and until a field is chosen; pressed then, it says to choose one.
  const insertHold = holdProps(held || chosen === '');
  const inserter = hasRecord ? (
    <div className="template-insert">
      <div className="field">
        <label htmlFor={`${id}-insert`}>Field to insert</label>
        <select id={`${id}-insert`} value={chosen} {...hold}
          onChange={(e) => { const fieldId = e.target.value; if (!held) { setChosen(fieldId); setUnchosen(0); } }}>
          <option value="">{CHOOSE_A_FIELD}</option>
          {insertable.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </div>
      <button type="button" aria-label={`Insert into ${BOX_NAMES[into]}`} {...insertHold} onClick={insert}
        onKeyDown={(e) => {
          insertHold.onKeyDown?.(e);
          if (!held && chosen === '' && (e.key === 'Enter' || e.key === ' ')) insert();
        }}>Insert</button>
      <p role="status" className="hint">{unchosen > 0 ? <span key={unchosen}>{CHOOSE_FIELD_TO_INSERT}</span> : null}</p>
    </div>
  ) : null;

  return (
    <>
      <LinesPart legend="To" part={part} problem={problems[`${place}.to`]} addLabel="Add address" held={held} full={full}
        fullText={AUTOMATION_MESSAGES.toTooMany} none={false} noneText="" onAdd={add}>
        {to.map((recipient, m) => (
          <li key={recipientKey(recipient)} data-recipient={recipientKey(recipient)}>
            <RecipientLine m={m} recipient={recipient} lineKey={recipientKey(recipient)} table={table} textFields={textFields} personFields={personFields}
              hasRecord={hasRecord} problem={problems[`${place}.to.${m}`]} held={held} memory={memory}
              onChange={(next) => change(m, next)} onRemove={() => remove(m)} />
          </li>
        ))}
      </LinesPart>
      <div className="field">
        <label htmlFor={`${id}-subject`}>Subject</label>
        <input type="text" ref={boxes.subject} autoComplete="off" {...boxProps('subject')}
          onChange={(e) => { const subject = e.target.value; if (!held) onChange({ ...action, subject }); }} />
        {problemOf('subject')}
      </div>
      <div className="field">
        <label htmlFor={`${id}-body`}>Message</label>
        <textarea rows={6} ref={boxes.body} {...boxProps('body')}
          onChange={(e) => { const text = e.target.value; if (!held) onChange({ ...action, body: text }); }} />
        {problemOf('body')}
        <p id={`${id}-placeholder-hint`} className="hint">{PLACEHOLDER_HINT}</p>
        {unnameable ? <p id={`${id}-name-hint`} className="hint">{TEMPLATE_NAME_HINT}</p> : null}
      </div>
      {inserter}
    </>
  );
}

interface RecipientLineProps {
  m: number;
  recipient: MailTo;
  lineKey: number;
  table: TableDef;
  /** The fields of the table whose value is text: an address held in a field is in one of these. */
  textFields: readonly FieldDef[];
  /** The table's person fields. */
  personFields: readonly FieldDef[];
  hasRecord: boolean;
  problem: string | undefined;
  held: boolean;
  memory: RecipientMemory;
  onChange(next: MailTo): void;
  onRemove(): void;
}

/**
 * One recipient: `Send to`, then the address typed or the field that holds it, with the line's message under the control
 * it is about (under `Send to` when the kind needs a record there is none of), and Remove. A kind or field the line holds
 * that is no longer offered is listed, so it is seen and can be changed.
 */
function RecipientLine({ m, recipient, lineKey, table, textFields, personFields, hasRecord, problem, held, memory, onChange, onRemove }: RecipientLineProps) {
  const id = useId();
  const hold = holdProps(held);
  const kinds: ToKind[] = ['address'];
  if (hasRecord) kinds.push('field');
  if (hasRecord && personFields.length > 0) kinds.push('person');
  const at = !problem ? null : problem === AUTOMATION_MESSAGES.noRecord ? 'kind' : 'value';
  const messageId = `${id}-problem`;
  const message = problem ? <p id={messageId} className="field-error">{problem}</p> : null;
  const describe = (where: 'kind' | 'value') => (at === where ? { 'aria-describedby': messageId, 'aria-invalid': true as const } : {});

  function fresh(kind: ToKind): MailTo {
    if (kind === 'address') return { kind, address: '' };
    // Nothing is chosen for the designer: the check marks the line until a field is.
    return { kind, fieldId: '' };
  }

  function chooseKind(kind: ToKind) {
    if (held || kind === recipient.kind) return;
    const kept = memory.get(lineKey) ?? new Map<ToKind, MailTo>();
    memory.set(lineKey, kept);
    kept.set(recipient.kind, recipient);
    onChange(kept.get(kind) ?? fresh(kind));
  }

  let value: ReactNode;
  if (recipient.kind === 'address') {
    value = (
      <div className="field">
        <label htmlFor={`${id}-value`}>Address</label>
        <input id={`${id}-value`} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" data-control="address"
          value={recipient.address} readOnly={held} {...describe('value')}
          onChange={(e) => { const address = e.target.value; if (!held) onChange({ kind: 'address', address }); }} />
        {at === 'value' ? message : null}
      </div>
    );
  } else {
    const { kind, fieldId } = recipient;
    const offered = kind === 'field' ? textFields : personFields;
    const listed = fieldId === '' || offered.some((f) => f.id === fieldId);
    value = (
      <div className="field">
        <label htmlFor={`${id}-value`}>Field</label>
        <select id={`${id}-value`} data-control="field" value={fieldId} {...hold} {...describe('value')}
          onChange={(e) => { const next = e.target.value; if (!held && offered.some((f) => f.id === next)) onChange({ kind, fieldId: next }); }}>
          {fieldId === '' ? <option value="" /> : null}
          {listed ? null : <option value={fieldId}>{table.fields.find((f) => f.id === fieldId)?.name ?? FIELD_GONE_NAME}</option>}
          {offered.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        {at === 'value' ? message : null}
      </div>
    );
  }

  return (
    <fieldset className="design-line recipient-line">
      <legend>{`Address ${m + 1}`}</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-kind`}>Send to</label>
          <select id={`${id}-kind`} data-control="kind" value={recipient.kind} {...hold} {...describe('kind')}
            onChange={(e) => { const kind = e.target.value; if (isToKind(kind) && kinds.includes(kind)) chooseKind(kind); }}>
            {TO_KINDS.filter((k) => kinds.includes(k) || k === recipient.kind).map((k) => <option key={k} value={k}>{TO_NAMES[k]}</option>)}
          </select>
          {at === 'kind' ? message : null}
        </div>
        {value}
        <div className="line-remove">
          <button type="button" aria-label={`Remove address ${m + 1}`} {...hold} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
      </div>
    </fieldset>
  );
}
