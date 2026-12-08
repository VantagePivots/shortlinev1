import { useId, type ReactNode } from 'react';
import type { AutomationTrigger, FieldDef, TableDef, TriggerKind } from '@shortline/shared';
import { TRIGGER_KINDS, TRIGGER_NAMES, WEEKDAY_NAMES, triggerText, watchableFields } from '@shortline/shared/automations';
import { FIELD_GONE_NAME, fieldValueKind } from '@shortline/shared/filter';
import { holdProps, holdTick } from '../tables/hold';

/** Under `Only when one of these changes`. */
export const ANY_CHANGE = 'None ticked: any change sets it off.';
/** Under `Time of day`, where no read has named the account's time zone (a new automation). */
export const ZONE_HINT = "Times are in the account's time zone.";
/** Under `Time of day`, naming the account's time zone as the automation's read gives it (`America/Los_Angeles`). */
export const zoneHint = (zone: string): string => `Times are in the account's time zone, ${zone.replaceAll('_', ' ')}.`;
/** Under `Day of the month` while it holds 29, 30 or 31. */
export const SHORT_MONTH = "In a shorter month it runs on the month's last day.";

/** The time of day a date or a schedule starts at. */
const START_AT = '06:00';

/** What the designer holds of a trigger: every kind's options at once, so changing the kind and back loses nothing. */
export interface TriggerDraft {
  kind: TriggerKind;
  fieldIds: string[];
  date: { fieldId: string; when: 'on' | 'before' | 'after'; days: string; at: string };
  schedule: { every: 'day' | 'week' | 'month'; days: number[]; day: string; at: string; each: boolean };
}

/** The table's fields that hold a date, in position order. */
function dateFields(table: TableDef, tables: ReadonlyMap<string, TableDef>): FieldDef[] {
  const scope = { fields: table.fields, tables };
  return [...table.fields].sort((a, b) => a.position - b.position).filter((f) => fieldValueKind(f, scope) === 'date');
}

/** The table's first field that holds a date, or '' when it has none. */
const firstDateField = (table: TableDef, tables: ReadonlyMap<string, TableDef>): string => dateFields(table, tables)[0]?.id ?? '';

/**
 * The trigger as it stands for another table, for a new automation whose table is changed. The fields ticked to watch
 * are the old table's, so none is kept. A date field the person chose is kept, so it is marked rather than changed; one
 * only ever given by default (`dateChosen` false) is no choice of theirs: it becomes the new table's first date field, or
 * none. Every other option is the same for any table.
 */
export function draftForTable(draft: TriggerDraft, dateChosen: boolean, table: TableDef, tables: ReadonlyMap<string, TableDef>): TriggerDraft {
  const watched = { ...draft, fieldIds: [] };
  return dateChosen ? watched : { ...watched, date: { ...draft.date, fieldId: firstDateField(table, tables) } };
}

/**
 * A stored trigger as the designer holds it, or a new automation's (`A record is added`). The options of the kinds it is
 * not start as a new trigger of that kind would: a date on the table's first date field, on the day, at 06:00; a schedule
 * every day at 06:00, for each record.
 */
export function draftOf(trigger: AutomationTrigger | null, table: TableDef, tables: ReadonlyMap<string, TableDef>): TriggerDraft {
  const draft: TriggerDraft = {
    kind: trigger?.kind ?? 'added',
    fieldIds: [],
    date: { fieldId: firstDateField(table, tables), when: 'on', days: '', at: START_AT },
    schedule: { every: 'day', days: [], day: '', at: START_AT, each: true },
  };
  if (trigger?.kind === 'changed') draft.fieldIds = [...trigger.fieldIds];
  if (trigger?.kind === 'date') {
    const when = trigger.days < 0 ? 'before' : trigger.days > 0 ? 'after' : 'on';
    draft.date = { fieldId: trigger.fieldId, when, days: when === 'on' ? '' : String(Math.abs(trigger.days)), at: trigger.at };
  }
  if (trigger?.kind === 'schedule') {
    const { repeat, at, each } = trigger;
    draft.schedule = { ...draft.schedule, every: repeat.every, at, each,
      days: repeat.every === 'week' ? [...repeat.days] : [], day: repeat.every === 'month' ? String(repeat.day) : '' };
  }
  return draft;
}

/** Typed digits as a whole number; anything else is NaN, which the check refuses. */
const whole = (text: string): number => (/^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** The trigger the draft stands for: the chosen kind with its own options. */
export function triggerOf(draft: TriggerDraft): AutomationTrigger {
  switch (draft.kind) {
    case 'changed': return { kind: 'changed', fieldIds: draft.fieldIds };
    case 'date': {
      const { fieldId, when, days, at } = draft.date;
      return { kind: 'date', fieldId, days: when === 'on' ? 0 : when === 'before' ? -whole(days) : whole(days), at };
    }
    case 'schedule': {
      const { every, days, day, at, each } = draft.schedule;
      const repeat = every === 'week' ? { every, days } : every === 'month' ? { every, day: whole(day) } : { every };
      return { kind: 'schedule', repeat, at, each };
    }
    default: return { kind: draft.kind };
  }
}

const isKind = (v: string): v is TriggerKind => (TRIGGER_KINDS as readonly string[]).includes(v);

/** The ids of the messages that describe a control, or nothing. */
const describedBy = (...ids: (string | false | undefined)[]): string | undefined => ids.filter(Boolean).join(' ') || undefined;

export interface TriggerPartProps {
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  draft: TriggerDraft;
  /** Every problem of the automation by place; this part shows `trigger` and `trigger.<option>`. */
  problems: Record<string, string>;
  held: boolean;
  /** The account's time zone, when a read has given it. */
  timeZone?: string;
  onChange(draft: TriggerDraft): void;
}

/** One option of the chosen kind: its label, its control, and its message under it. */
interface OptionProps { id: string; label: string; message: string | undefined; hint?: string; children(describe: { 'aria-describedby'?: string; 'aria-invalid'?: true }): ReactNode }

function Option({ id, label, message, hint, children }: OptionProps) {
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ 'aria-describedby': describedBy(hint !== undefined && hintId, message !== undefined && problemId), ...(message ? { 'aria-invalid': true as const } : {}) })}
      {hint !== undefined ? <p id={hintId} className="hint">{hint}</p> : null}
      {message ? <p id={problemId} className="field-error">{message}</p> : null}
    </div>
  );
}

/**
 * What sets the automation off: `Runs when`, the trigger in words, and the chosen kind's options, each message at the
 * control it is about. Changing the kind keeps every kind's options, so changing it back restores them. The words are
 * the shared `triggerText`, shown only while no option has a problem.
 */
export function TriggerPart({ table, tables, draft, problems, held, timeZone, onChange }: TriggerPartProps): ReactNode {
  const id = useId();
  const zone = timeZone ? zoneHint(timeZone) : ZONE_HINT;
  const kindProblem = problems.trigger;
  const kindProblemId = `${id}-problem`;
  const optionProblems = Object.entries(problems).filter(([key]) => key.startsWith('trigger.'));
  // Each place a control of the chosen kind shows; the problems of any other option are said under the words.
  const drawn = new Set<string>();
  const problemAt = (option: string): string | undefined => {
    drawn.add(`trigger.${option}`);
    return problems[`trigger.${option}`];
  };
  const set = (next: Partial<TriggerDraft>) => { if (!held) onChange({ ...draft, ...next }); };
  const setDate = (next: Partial<TriggerDraft['date']>) => set({ date: { ...draft.date, ...next } });
  const setSchedule = (next: Partial<TriggerDraft['schedule']>) => set({ schedule: { ...draft.schedule, ...next } });
  const nameOf = (fieldId: string) => table.fields.find((f) => f.id === fieldId)?.name ?? FIELD_GONE_NAME;

  let options: ReactNode = null;
  if (draft.kind === 'changed') {
    const watchable = watchableFields(table);
    // A field chosen that is no longer one of them is listed, ticked, so it is seen and can be taken off.
    const others = draft.fieldIds.filter((fieldId) => !watchable.some((f) => f.id === fieldId));
    const boxes = [...watchable.map((f) => ({ id: f.id, name: f.name })), ...others.map((fieldId) => ({ id: fieldId, name: nameOf(fieldId) }))];
    const message = problemAt('fieldIds');
    const toggle = (fieldId: string, on: boolean) =>
      set({ fieldIds: on ? [...draft.fieldIds, fieldId] : draft.fieldIds.filter((f) => f !== fieldId) });
    options = (
      <fieldset aria-describedby={describedBy(`${id}-any`, message !== undefined && `${id}-fields-problem`)}>
        <legend className="field-caption">Only when one of these changes</legend>
        <div className="trigger-checks trigger-fields">
          {boxes.map((box, n) => (
            <label key={box.id} className="check">
              <input type="checkbox" checked={draft.fieldIds.includes(box.id)} data-option={n === 0 ? 'fieldIds' : undefined} {...holdTick(held)}
                onChange={(e) => toggle(box.id, e.target.checked)} />
              {box.name}
            </label>
          ))}
        </div>
        <p id={`${id}-any`} className="hint">{ANY_CHANGE}</p>
        {message ? <p id={`${id}-fields-problem`} className="field-error">{message}</p> : null}
      </fieldset>
    );
  }
  if (draft.kind === 'date') {
    const { fieldId, when, days, at } = draft.date;
    const dates = dateFields(table, tables);
    const listed = fieldId === '' || dates.some((f) => f.id === fieldId);
    options = (
      <>
        <Option id={`${id}-date`} label="Date field" message={problemAt('fieldId')}>
          {(describe) => (
            <select id={`${id}-date`} value={fieldId} data-option="fieldId" {...holdProps(held)} {...describe}
              onChange={(e) => setDate({ fieldId: e.target.value })}>
              {fieldId === '' ? <option value="" /> : null}
              {/* A field chosen that no longer holds a date, or is gone, is listed by its name so it is seen. */}
              {listed ? null : <option value={fieldId}>{nameOf(fieldId)}</option>}
              {dates.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
        </Option>
        <Option id={`${id}-when`} label="When" message={undefined}>
          {(describe) => (
            <select id={`${id}-when`} value={when} {...holdProps(held)} {...describe}
              onChange={(e) => { const v = e.target.value; if (v === 'on' || v === 'before' || v === 'after') setDate({ when: v }); }}>
              <option value="on">On the day</option>
              <option value="before">Days before</option>
              <option value="after">Days after</option>
            </select>
          )}
        </Option>
        {when === 'on' ? null : (
          <Option id={`${id}-days`} label="Days" message={problemAt('days')}>
            {(describe) => (
              <input id={`${id}-days`} type="text" inputMode="numeric" autoComplete="off" value={days} data-option="days" readOnly={held} {...describe}
                onChange={(e) => setDate({ days: e.target.value })} />
            )}
          </Option>
        )}
        <Option id={`${id}-date-at`} label="Time of day" hint={zone} message={problemAt('at')}>
          {(describe) => (
            <input id={`${id}-date-at`} type="time" value={at} data-option="at" readOnly={held} {...describe}
              onChange={(e) => setDate({ at: e.target.value })} />
          )}
        </Option>
      </>
    );
  }
  if (draft.kind === 'schedule') {
    const { every, days, day, at, each } = draft.schedule;
    const repeatProblem = problemAt('repeat');
    const toggleDay = (n: number, on: boolean) =>
      setSchedule({ days: on ? [...days.filter((d) => d !== n), n].sort((a, b) => a - b) : days.filter((d) => d !== n) });
    options = (
      <>
        <Option id={`${id}-repeats`} label="Repeats" message={every === 'day' ? repeatProblem : undefined}>
          {(describe) => (
            <select id={`${id}-repeats`} value={every} data-option={every === 'day' ? 'repeat' : undefined} {...holdProps(held)} {...describe}
              onChange={(e) => { const v = e.target.value; if (v === 'day' || v === 'week' || v === 'month') setSchedule({ every: v }); }}>
              <option value="day">Every day</option>
              <option value="week">On days of the week</option>
              <option value="month">On a day of the month</option>
            </select>
          )}
        </Option>
        {every === 'week' ? (
          <fieldset aria-describedby={repeatProblem ? `${id}-days-problem` : undefined}>
            <legend className="field-caption">Days of the week</legend>
            <div className="trigger-checks trigger-weekdays">
              {WEEKDAY_NAMES.map((name, n) => (
                <label key={name} className="check">
                  <input type="checkbox" checked={days.includes(n)} data-option={n === 0 ? 'repeat' : undefined} {...holdTick(held)}
                    onChange={(e) => toggleDay(n, e.target.checked)} />
                  {name}
                </label>
              ))}
            </div>
            {repeatProblem ? <p id={`${id}-days-problem`} className="field-error">{repeatProblem}</p> : null}
          </fieldset>
        ) : null}
        {every === 'month' ? (
          <Option id={`${id}-day`} label="Day of the month" message={repeatProblem}
            hint={[29, 30, 31].includes(whole(day)) ? SHORT_MONTH : undefined}>
            {(describe) => (
              <input id={`${id}-day`} type="text" inputMode="numeric" autoComplete="off" value={day} data-option="repeat" readOnly={held} {...describe}
                onChange={(e) => setSchedule({ day: e.target.value })} />
            )}
          </Option>
        ) : null}
        <Option id={`${id}-schedule-at`} label="Time of day" hint={zone} message={problemAt('at')}>
          {(describe) => (
            <input id={`${id}-schedule-at`} type="time" value={at} data-option="at" readOnly={held} {...describe}
              onChange={(e) => setSchedule({ at: e.target.value })} />
          )}
        </Option>
        <Option id={`${id}-each`} label="Run for" message={problemAt('each')}>
          {(describe) => (
            <select id={`${id}-each`} value={each ? 'each' : 'once'} data-option="each" {...holdProps(held)} {...describe}
              onChange={(e) => setSchedule({ each: e.target.value === 'each' })}>
              <option value="each">Each record that meets the conditions</option>
              <option value="once">Once, with no record</option>
            </select>
          )}
        </Option>
      </>
    );
  }

  // A trigger with a problem is not put in words: they would name what is not there, or a number that is not one.
  const fits = kindProblem === undefined && optionProblems.length === 0;
  // The problems of options not drawn are said under the words and describe `Runs when`, where focus goes for them.
  const undrawn = optionProblems.filter(([key]) => !drawn.has(key)).map(([key, message], n) => ({ key, message, id: `${id}-other-${n}` }));
  const kindDescribed = describedBy(kindProblem !== undefined && kindProblemId, ...undrawn.map((p) => p.id));
  return (
    <fieldset className="design-part" data-place="trigger" tabIndex={-1}>
      <legend>Trigger</legend>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Runs when</label>
        <select id={`${id}-kind`} value={draft.kind} {...holdProps(held)}
          aria-describedby={kindDescribed} aria-invalid={kindDescribed ? true : undefined}
          onChange={(e) => { if (isKind(e.target.value)) set({ kind: e.target.value }); }}>
          {TRIGGER_KINDS.map((kind) => <option key={kind} value={kind}>{TRIGGER_NAMES[kind]}</option>)}
        </select>
        {kindProblem ? <p id={kindProblemId} className="field-error">{kindProblem}</p> : null}
      </div>
      {fits ? <p className="hint">{triggerText(triggerOf(draft), table)}</p> : null}
      {undrawn.map((p) => <p key={p.key} id={p.id} className="field-error">{p.message}</p>)}
      {options}
    </fieldset>
  );
}
