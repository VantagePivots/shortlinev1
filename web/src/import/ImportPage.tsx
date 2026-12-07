import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { IMPORT_MESSAGES, linesText } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { Page } from '../ui';
import { arrivedWith, fetchImport, importDonePage, importKey, type ImportViewWithSeparator } from './api';
import { ImportMatch } from './ImportMatch';
import { ImportSource } from './ImportSource';

export const LOADING_IMPORT = 'Loading the import...';

/**
 * A read the page cannot be drawn without. `failure` is what to show while it has failed (a session that ended shows
 * nothing: the sign-in dialog is over the page, and the read goes again once it closes). `readAgain` reads it again;
 * while that read is out, the failure it asks about stays on screen with its button held, as a read with no data would
 * otherwise go back to loading. `retried` says the page was reached by Try again, so its heading takes focus once drawn.
 */
export function useReadAgain(query: UseQueryResult<unknown>) {
  const [asked, setAsked] = useState<{ error: unknown; at: number } | null>(null);
  const held = asked !== null && query.isFetching;
  const shown = held ? asked : query.isError && !isSessionEnded(query.error) ? { error: query.error, at: query.errorUpdatedAt } : null;
  return {
    retried: asked !== null,
    failure: shown ? { ...shown, held } : null,
    readAgain() {
      if (held || !query.isError) return;
      setAsked({ error: query.error, at: query.errorUpdatedAt });
      void query.refetch();
    },
  };
}

/**
 * A failed read's words in an alert keyed by when it failed, so a failure again is said again, and `Try again`, held while
 * the read is out. The button stays the same element through a second failure, so focus stays on it.
 */
export function ReadFailure({ title, failure, onRetry }: { title: string; failure: { error: unknown; at: number; held: boolean }; onRetry(): void }) {
  return (
    <Page title={title}>
      <p key={failure.at} role="alert" className="form-alert">{failureMessage(failure.error)}</p>
      <button type="button" {...holdProps(failure.held)} onClick={() => { if (!failure.held) onRetry(); }}>Try again</button>
    </Page>
  );
}

/** Puts focus on `heading` once, when the page is drawn, if `focus`. */
export function useFocusOnce(heading: RefObject<HTMLElement | null>, focus: boolean) {
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, []);
}

/** One import (`/imports/:importId`): read, then its heading, its file's name and lines, and the step its target calls for. */
export function ImportPage() {
  const { importId = '' } = useParams();
  return <ImportRead key={importId} importId={importId} />;
}

/**
 * Whether the page was reached from the step before (with `ARRIVED`), as it was when first drawn: its heading takes focus
 * once. The marker is dropped from the address's state, so Back or a reload is an ordinary arrival.
 */
export function useArrived(): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  const [arrived] = useState(() => arrivedWith(location.state));
  useEffect(() => {
    if (arrivedWith(location.state)) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);
  return arrived;
}

function ImportRead({ importId }: { importId: string }) {
  const query = useQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId) });
  const read = useReadAgain(query);
  const arrived = useArrived();

  const view = query.data;
  if (view?.state === 'imported') return <Navigate to={importDonePage(importId)} replace />;
  if (view) return <ImportShell view={view} focusHeading={arrived || read.retried} />;
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') {
    // An import that is not there is no longer kept: older than a day, discarded, or pushed out by newer ones.
    return (
      <Page title="Import">
        <p>{IMPORT_MESSAGES.gone}</p>
        <Link className="button" to="/">Back to your apps</Link>
      </Page>
    );
  }
  if (read.failure) return <ReadFailure title="Import" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_IMPORT}</p>;
}

/**
 * The part every step of an import shares: the way back, the heading, and the file's name and lines; then, for a table,
 * matching the file's columns to its fields, and for a new table how the file is read.
 */
function ImportShell({ view, focusHeading }: { view: ImportViewWithSeparator; focusHeading: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  const { target } = view;
  const back = target.kind === 'table'
    ? { to: `/tables/${encodeURIComponent(target.tableId)}`, label: `Back to ${target.tableName}` }
    : { to: `/apps/${encodeURIComponent(view.appId)}`, label: 'Back to the app' };
  return (
    <section className="page import-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <h1 ref={heading} tabIndex={-1}>{target.kind === 'table' ? 'Match columns' : 'New table from a file'}</h1>
      <p className="import-file">{`${view.source.fileName}, ${linesText(view.source.lines)}`}</p>
      {target.kind === 'table' ? <ImportMatch view={view} /> : <ImportSource view={view} held={false} onRead={() => undefined} />}
    </section>
  );
}
