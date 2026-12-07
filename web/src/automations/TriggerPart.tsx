import { useId, type ReactNode } from 'react';
import type { AutomationTrigger, TableDef, TriggerKind } from '@shortline/shared';
import { TRIGGER_KINDS, TRIGGER_NAMES, triggerText } from '@shortline/shared/automations';
import { fieldValueKind } from '@shortline/shared/filter';
import { holdProps } from '../tables/hold';

/** Under `Only when one of these changes`. */
export const ANY_CHANGE = 'None ticked: any change sets it off.';
/** Under `Time of day`. */
export const ZONE_HINT = "Times are in the account's time zone.";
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

/** The table's first field that holds a date, in position order, or '' when it has none. */
function firstDateField(table: TableDef, tables: ReadonlyMap<string, TableDef>): string {
  const scope = { fields: table.fields, tables };
  return [...table.fields].sort((a, b) => a.position - b.position).find((f) => fieldValueKind(f, scope) === 'date')?.id ?? '';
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

export interface TriggerPartProps {
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  draft: TriggerDraft;
  /** Every problem of the automation by place; this part shows `trigger` and `trigger.<option>`. */
  problems: Record<string, string>;
  held: boolean;
  onChange(draft: TriggerDraft): void;
}

/**
 * What sets the automation off: `Runs when`, the trigger in words, and the problems of the chosen kind's options. Changing
 * the kind keeps every kind's options, so changing it back restores them.
 */
export function TriggerPart({ table, draft, problems, held, onChange }: TriggerPartProps): ReactNode {
  const id = useId();
  const kindProblem = problems.trigger;
  const kindProblemId = `${id}-problem`;
  // The options' own problems, each said here until the option it is about is drawn with its control.
  const optionProblems = Object.entries(problems).filter(([key]) => key.startsWith('trigger.'));
  return (
    <fieldset className="design-part" data-place="trigger" tabIndex={-1}>
      <legend>Trigger</legend>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Runs when</label>
        <select id={`${id}-kind`} value={draft.kind} {...holdProps(held)}
          aria-describedby={kindProblem ? kindProblemId : undefined} aria-invalid={kindProblem ? true : undefined}
          onChange={(e) => { if (!held && isKind(e.target.value)) onChange({ ...draft, kind: e.target.value }); }}>
          {TRIGGER_KINDS.map((kind) => <option key={kind} value={kind}>{TRIGGER_NAMES[kind]}</option>)}
        </select>
        {kindProblem ? <p id={kindProblemId} className="field-error">{kindProblem}</p> : null}
      </div>
      <p className="hint">{triggerText(triggerOf(draft), table)}</p>
      {optionProblems.map(([key, message]) => <p key={key} className="field-error">{message}</p>)}
    </fieldset>
  );
}
