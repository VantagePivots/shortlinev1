import type { QueryClient } from '@tanstack/react-query';
import type { ImportCheckInput, ImportRunInput, ImportSource, ImportSourceInput, ImportView } from '@shortline/shared/import';
import { api, download } from '../api/client';

// The separator a CSV file was read with, as an import is answered (null for a workbook), and the one asked for when the
// file is read again. Typed here, in this one place, until the shared import types carry it.
export type CsvSeparator = ',' | ';' | '\t';
export type ImportViewWithSeparator = ImportView & { source: ImportSource & { separator: CsvSeparator | null }; sourceVersion?: number };
export type ImportSourceInputWithSeparator = ImportSourceInput & { separator?: CsvSeparator };
// `sourceVersion` changes whenever the file is read again with another sheet, first-line choice or separator. A check
// sends the one its match or fields were made for, and is answered 409 `conflict` (`SOURCE_CHANGED`) when the import's
// differs. Typed here, as the separator is, until the shared import types carry it.
export type ImportCheckInputWithVersion = ImportCheckInput & { sourceVersion?: number };
/** An import sends the version of the check it was shown, and is refused as a check is when the import's differs. */
export type ImportRunInputWithVersion = ImportRunInput & { sourceVersion?: number };
/** The server's words for a check made for a source the file is no longer read as. */
export const SOURCE_CHANGED = 'The file was read again since this page was opened. Look over the matches and press Check again.';
/** Said when a read of the file again went unanswered and the import could not be read since: Check waits for it. */
export const SOURCE_UNSURE = 'The file may have been read again. Read the import again before you check.';
/** Said before the failure when an import read earlier is still drawn beneath it. */
export const IMPORT_UNREAD = "The import couldn't be read again, so what is shown may be out of date.";

/** The separator a CSV file was read with; null for a workbook, and for an answer that leaves it out. */
export const separatorOf = (view: ImportViewWithSeparator): CsvSeparator | null =>
  (view.source.format === 'csv' ? view.source.separator ?? null : null);
/** What a check sends of the source its match or fields were made for: its version, when the import gives one. */
export const versionOf = (version: number | undefined) => (version === undefined ? {} : { sourceVersion: version });

/** Where a file is imported: into a table, or into a new table of an app. */
export type ImportPlace = { tableId: string } | { appId: string };

const seg = encodeURIComponent;
const importPath = (importId: string) => `/api/imports/${seg(importId)}`;

export const importKey = (importId: string) => ['import', importId] as const;
/** Where a file is uploaded for its place. */
export const importUploadPath = (place: ImportPlace): string =>
  ('tableId' in place ? `/api/tables/${seg(place.tableId)}/imports` : `/api/apps/${seg(place.appId)}/imports`);
export const fetchImport = (importId: string) => api<ImportViewWithSeparator>('GET', importPath(importId));
export const setImportSource = (importId: string, input: ImportSourceInputWithSeparator) =>
  api<ImportViewWithSeparator>('PUT', `${importPath(importId)}/source`, input);
export const checkImport = (importId: string, input: ImportCheckInputWithVersion) => api<ImportViewWithSeparator>('POST', `${importPath(importId)}/check`, input);
export const runImport = (importId: string, input: ImportRunInputWithVersion) => api<ImportViewWithSeparator>('POST', `${importPath(importId)}/run`, input);
/**
 * Reads the import afresh into the cache, with a request of its own, and gives it; null when it could not be read, or
 * when `held` (`sameCache`) says the cache is no longer the one the caller's request went out from: then nothing is read.
 */
export async function readImportAgain(queryClient: QueryClient, importId: string, held?: () => boolean): Promise<ImportViewWithSeparator | null> {
  try {
    if (held && !held()) return null;
    // A read already out may have been sent before the file was read again: its answer is not taken for this one.
    await queryClient.cancelQueries({ queryKey: importKey(importId) });
    if (held && !held()) return null;
    return await queryClient.fetchQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId), staleTime: 0 });
  } catch {
    return null;
  }
}
export const discardImport = (importId: string) => api<void>('DELETE', importPath(importId));
export const downloadProblems = (importId: string, signal?: AbortSignal) => download(`${importPath(importId)}/problems`, signal);

/** The pages: choosing a file for a table or for a new table of an app; an import's own three. */
export const importStartPage = (place: ImportPlace): string =>
  ('tableId' in place ? `/tables/${seg(place.tableId)}/import` : `/apps/${seg(place.appId)}/import`);
export const importPage = (importId: string) => `/imports/${encodeURIComponent(importId)}`;
export const importCheckPage = (importId: string) => `${importPage(importId)}/check`;
export const importDonePage = (importId: string) => `${importPage(importId)}/done`;

/** Said while the server reads a file: after an upload, and when the file is read again. */
export const READING_FILE = 'Reading the file...';
/** Said when the answer to Import was lost, or a running import could not be read again, and the import could not be read since. */
export const IMPORT_UNSURE = "Shortline couldn't be reached to find out whether the records were added. Press Try again to find out.";
/** Said before why an import did not go through, once it is known that nothing was added. */
export const NOTHING_ADDED = 'No record was added.';
/** Said while an import's run is out, or the server says it is running. */
export const IMPORTING = 'Importing...';
/** The mutation key of an import's run: every page of the import sees a run out, whichever page sent it. */
export const runKey = (importId: string) => ['import-run', importId] as const;

/** As `ARRIVED`, carrying words the page reached says over what it shows (the server's, when a step sent the person back). */
export const arrivedSaying = (said: string): { readonly arrived: true; readonly said: string } => ({ arrived: true, said });
/** The words a page was reached with, if any. */
export const saidWith = (state: unknown): string | null =>
  (typeof state === 'object' && state !== null && typeof (state as { said?: unknown }).said === 'string' ? (state as { said: string }).said : null);
