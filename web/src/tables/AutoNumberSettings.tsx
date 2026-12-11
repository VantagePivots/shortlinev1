import { AUTONUMBER_DEFAULTS, AUTONUMBER_LIMITS, AUTONUMBER_MESSAGES, autoNumberExample, checkAutoNumberSettings, type AutoNumberProblems } from '@tabulary/shared/autonumber';
import type { AutoNumberConfig } from '@tabulary/shared';
import { TextField } from '../ui';

/** What the three boxes hold as typed. */
export interface AutoNumberDraft { prefix: string; digits: string; next: string }

export const startingDraft = (from?: Pick<AutoNumberConfig, 'prefix' | 'digits' | 'next'>): AutoNumberDraft => {
  const c = from ?? AUTONUMBER_DEFAULTS;
  return { prefix: c.prefix, digits: String(c.digits), next: String(c.next) };
};

/**
 * The settings a draft stands for, or the problem under each box. `lowest` is the least next number a field that has
 * given numbers may be set to (one past the last given); a draft below it is told why.
 */
export function checkDraft(draft: AutoNumberDraft, lowest: number = AUTONUMBER_LIMITS.minNext):
  { ok: true; settings: Pick<AutoNumberConfig, 'prefix' | 'digits' | 'next'> } | { ok: false; problems: AutoNumberProblems } {
  const checked = checkAutoNumberSettings({ prefix: draft.prefix, digits: draft.digits.trim(), next: draft.next.trim() });
  if (!checked.ok) return checked;
  if (checked.settings.next < lowest) return { ok: false, problems: { next: AUTONUMBER_MESSAGES.nextBelow(lowest - 1) } };
  return checked;
}

interface Props {
  value: AutoNumberDraft;
  onChange(next: AutoNumberDraft): void;
  /** Messages the server sent, shown in place of the check's own for the same box. */
  serverErrors?: AutoNumberProblems;
  lowest?: number;
  autoFocus?: boolean;
}

/** The prefix, the least digits and the next number of an Automatic number, with a line showing the next number as it will be given. */
export function AutoNumberSettings({ value, onChange, serverErrors = {}, lowest, autoFocus }: Props) {
  const checked = checkDraft(value, lowest);
  const problems: AutoNumberProblems = { ...(checked.ok ? {} : checked.problems), ...serverErrors };
  const set = (key: keyof AutoNumberDraft) => (text: string) => onChange({ ...value, [key]: text });
  return (
    <div className="autonumber-settings">
      <TextField label="Start of the number" value={value.prefix} onChange={(e) => set('prefix')(e.target.value)} error={problems.prefix}
        autoComplete="off" autoCapitalize="off" spellCheck={false} {...(autoFocus ? { autoFocus: true } : {})} />
      <TextField label="Least digits" value={value.digits} onChange={(e) => set('digits')(e.target.value)} error={problems.digits}
        inputMode="numeric" autoComplete="off" />
      <TextField label="Next number" value={value.next} onChange={(e) => set('next')(e.target.value)} error={problems.next}
        inputMode="numeric" autoComplete="off" />
      <p className="hint" aria-live="polite">
        {checked.ok ? `The next record gets ${autoNumberExample(checked.settings)}` : ' '}
      </p>
    </div>
  );
}
