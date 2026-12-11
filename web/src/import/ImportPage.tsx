import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { buildPath } from '../apps/buildPath';
import { IMPORT_MESSAGES, linesText, type ImportView } from '@tabulary/shared/import';
import { ApiFailure } from '../api/client';
import { Page } from '../ui';
import { ARRIVED, ReadFailure, useArrived, useFocusOnce, useReadAgain } from '../reading';
import { clearDraft } from './draft';
import { fetchImport, importCheckPage, importDonePage, importKey, runKey } from './api';
import { ImportFields } from './ImportFields';
import { ImportMatch } from './ImportMatch';
import { runUnsureState, subscribeRunUnsure } from './kept';
import { unreadOver, useDataNow, useSaid, type Unread } from './reading';

export const LOADING_IMPORT = 'Loading the import...';

/** The way back from an import: to its table, or to its app for a new table. */
export const backFrom = (view: ImportView): { to: string; label: string } => (view.target.kind === 'table'
  ? { to: `/tables/${encodeURIComponent(view.target.tableId)}`, label: `Back to ${view.target.tableName}` }
  : { to: buildPath(view.appId), label: 'Back to Build' });

/** A read of the import the server refused in its own words (`forbidden`: the uploader's role may no longer add, say). */
export const refusedRead = (err: unknown): err is ApiFailure => err instanceof ApiFailure && err.code === 'forbidden';

/**
 * An import its uploader may no longer work on: the server's words, and the way back (to its table when it was read
 * before), with no Try again, since reading it again is refused the same way until someone changes the person's role.
 */
export function ImportRefused({ error, view, focusHeading = false }: { error: ApiFailure; view: ImportView | undefined; focusHeading?: boolean }) {
  const back = view ? backFrom(view) : { to: '/apps', label: 'Back to your apps' };
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  return (
    <Page title="Import" headingRef={heading}>
      <p role="alert" className="form-alert">{error.message}</p>
      <Link className="button" to={back.to}>{back.label}</Link>
    </Page>
  );
}

/**
 * An import that is not there is no longer kept: older than a day, discarded, or pushed out by newer ones. Its heading
 * takes focus when it replaces a page that was drawn (`focusHeading`).
 */
export function ImportGone({ focusHeading }: { focusHeading: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  return (
    <Page title="Import" headingRef={heading}>
      <p>{IMPORT_MESSAGES.gone}</p>
      <Link className="button" to="/apps">Back to your apps</Link>
    </Page>
  );
}

/** One import (`/imports/:importId`): read, then its heading, its file's name and lines, and the step its target calls for. */
export function ImportPage() {
  const { importId = '' } = useParams();
  return <ImportRead key={importId} importId={importId} />;
}

function ImportRead({ importId }: { importId: string }) {
  const query = useQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId) });
  const read = useReadAgain(query);
  const said = useSaid();
  const arrived = useArrived();
  // This page saw the import's run out (sent from its check page): when it ends, the result's heading takes focus.
  const queryClient = useQueryClient();
  const runOut = useIsMutating({ mutationKey: runKey(importId) }) > 0;
  const runDoubt = useSyncExternalStore(subscribeRunUnsure, () => runUnsureState(queryClient, importId));
  const sawRun = useRef(false);
  if (runOut || runDoubt !== undefined) sawRun.current = true;

  // The import as it now is: a page that read the file again is drawn with that answer at once.
  const view = useDataNow<ImportView>(importKey(importId));
  // A page that was drawn and is replaced by what a read found moves focus to the heading of the page that replaces it;
  // reached by its address, it does not.
  const drawn = useRef(false);
  const gone = query.error instanceof ApiFailure && query.error.code === 'not_found';
  const shown = view !== undefined && view.state !== 'imported' && view.state !== 'importing' && !refusedRead(query.error) && !gone;
  useEffect(() => { if (shown) drawn.current = true; });
  const replaced = drawn.current;
  // An import imported, or no longer kept, has no match in the making: what the tab kept of it goes.
  const over = view?.state === 'imported' || (query.error instanceof ApiFailure && query.error.code === 'not_found');
  useEffect(() => { if (over) clearDraft(importId); }, [over, importId]);
  if (view?.state === 'imported') return <Navigate to={importDonePage(importId)} replace state={sawRun.current || replaced ? ARRIVED : undefined} />;
  // A run is out: the check page says so and follows it.
  if (view?.state === 'importing') return <Navigate to={importCheckPage(importId)} replace state={replaced ? ARRIVED : undefined} />;
  if (refusedRead(query.error)) return <ImportRefused error={query.error} view={view} focusHeading={replaced} />;
  // One read before and still remembered is not drawn over an import no longer kept.
  if (gone) return <ImportGone focusHeading={replaced} />;
  // A read that failed over an import read before is said over what is still drawn, by the part that can read it again.
  if (view) return <ImportShell view={view} focusHeading={arrived || read.retried} said={said} unread={unreadOver(query)} />;
  if (read.failure) return <ReadFailure title="Import" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_IMPORT}</p>;
}

/**
 * The part every step of an import shares: the way back, the heading, the file's name and lines, and what the check page
 * said when it sent the person back here (`said`); then, for a table, matching the file's columns to its fields, and for
 * a new table the fields its columns become. `unread` is a read of the import that failed over the view drawn.
 */
function ImportShell({ view, focusHeading, said, unread }: { view: ImportView; focusHeading: boolean; said: string | null; unread: Unread | null }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  const { target } = view;
  const back = backFrom(view);
  return (
    <section className="page import-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <h1 ref={heading} tabIndex={-1}>{target.kind === 'table' ? 'Match columns' : 'New table from a file'}</h1>
      <p className="import-file">{`${view.source.fileName}, ${linesText(view.source.lines)}`}</p>
      {said ? <p role="alert" className="form-alert import-alert">{said}</p> : null}
      {target.kind === 'table' ? <ImportMatch view={view} unread={unread} /> : <ImportFields view={view} unread={unread} />}
    </section>
  );
}
