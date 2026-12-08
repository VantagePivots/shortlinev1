/**
 * The choices a person is making on an import's match page, kept in the tab's sessionStorage so that a reload, or a phone
 * that drops a tab left in the background, brings them back. Only what the person chose is kept (which field a column goes
 * to, a new table's names and kinds she changed, skipped columns), never anything of the file: no column's name, cell,
 * line or file name. It is kept under the import's id with who chose it and the reading of the file it was made for
 * (`draftSource`: the source's version, sheet, first-line choice and separator), so a new reading of the file starts
 * afresh by the rule the page already follows. What is kept in any other form (an earlier one held the columns' names)
 * is removed when it is met. Where the browser refuses the storage, or has none, nothing is kept and the page is as it
 * would be without it. Everything kept goes at sign-out and when another person signs in on the tab.
 */

const PREFIX = 'shortline.importChoices.';
const keyOf = (importId: string) => `${PREFIX}${importId}`;
/** The form of what is kept; anything else found under a key is removed, not read. */
const FORM = 2;

interface Stored { form: typeof FORM; by: string; source: string; choices: unknown }

const isStored = (v: unknown): v is Stored =>
  isRecord(v) && v.form === FORM && typeof v.by === 'string' && typeof v.source === 'string' && 'choices' in v;

function remove(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Nothing can be kept, so nothing is.
  }
}

/** Every key a draft is kept under in the tab. */
function draftKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key !== null && key.startsWith(PREFIX)) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

/** The choices `by` kept for the import, if they were made for `source`; undefined otherwise. */
export function readDraft(importId: string, by: string, source: string): unknown {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(keyOf(importId));
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    stored = null;
  }
  if (!isStored(stored) || stored.by !== by) {
    remove(keyOf(importId));
    return undefined;
  }
  return stored.source === source ? stored.choices : undefined;
}

/** Keeps the choices `by` made for `source`, in place of any kept before; when that fails, what was kept before goes. */
export function writeDraft(importId: string, by: string, source: string, choices: unknown): void {
  try {
    window.sessionStorage.setItem(keyOf(importId), JSON.stringify({ form: FORM, by, source, choices } satisfies Stored));
  } catch {
    // Not kept: the page holds them as it always has, and older choices must not come back in their place.
    remove(keyOf(importId));
  }
}

/** Forgets the choices kept for the import. */
export function clearDraft(importId: string): void {
  remove(keyOf(importId));
}

/** Forgets every import's choices kept in the tab: at sign-out. */
export function forgetDrafts(): void {
  for (const key of draftKeys()) remove(key);
}

/** Who is signed in on the tab now: choices kept are kept only for the person who made them. */
export function draftsSignedIn(userId: string): void {
  for (const key of draftKeys()) {
    let stored: unknown = null;
    try {
      stored = JSON.parse(window.sessionStorage.getItem(key) ?? 'null');
    } catch {
      // Not whole: removed below.
    }
    if (!isStored(stored) || stored.by !== userId) remove(key);
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A column's place among `columns` of a file: a whole number in range. */
export const isColumn = (v: unknown, columns: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < columns;
