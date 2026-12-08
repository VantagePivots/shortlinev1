/**
 * The choices a person is making on an import's match page, kept in the tab's sessionStorage so that a reload, or a phone
 * that drops a tab left in the background, brings them back. Only what the person chose is kept (which field a column goes
 * to, a new table's names and kinds, skipped columns), never anything of the file. It is kept under the import's id with
 * the source it was made for (`sourceKey`: the version, sheet, first-line choice, separator and columns' names), so a new
 * reading of the file starts afresh by the rule the page already follows. Where the browser refuses the storage, or has
 * none, nothing is kept and the page is as it would be without it.
 */

const keyOf = (importId: string) => `shortline.importChoices.${importId}`;

interface Stored { source: string; choices: unknown }

/** The choices kept for the import, if they were made for `source`; undefined otherwise. */
export function readDraft(importId: string, source: string): unknown {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(keyOf(importId));
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    const stored = JSON.parse(raw) as Partial<Stored> | null;
    return stored !== null && typeof stored === 'object' && stored.source === source ? stored.choices : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the choices made for `source`, in place of any kept before. */
export function writeDraft(importId: string, source: string, choices: unknown): void {
  try {
    window.sessionStorage.setItem(keyOf(importId), JSON.stringify({ source, choices } satisfies Stored));
  } catch {
    // Not kept: the page holds them as it always has.
  }
}

/** Forgets the choices kept for the import. */
export function clearDraft(importId: string): void {
  try {
    window.sessionStorage.removeItem(keyOf(importId));
  } catch {
    // Nothing was kept.
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A column's place among `columns` of a file: a whole number in range. */
export const isColumn = (v: unknown, columns: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < columns;
