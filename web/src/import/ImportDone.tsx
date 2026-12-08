import { useRef } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { addedText, IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { Page } from '../ui';
import { ReadFailure, useArrived, useFocusOnce, useReadAgain } from '../reading';
import { fetchImport, importCheckPage, importKey, importPage, importStartPage } from './api';
import { ProblemsDownload } from './ImportCheck';
import { ImportRefused, LOADING_IMPORT, refusedRead } from './ImportPage';

/** `12 lines had problems and were not added. Download them, fix them in the file and import it again.` */
export const notAddedText = (lines: number): string => (lines === 1
  ? '1 line had a problem and was not added. Download it, fix it in the file and import it again.'
  : `${lines.toLocaleString('en-US')} lines had problems and were not added. Download them, fix them in the file and import it again.`);

/** Under `notAddedText`: until when the problem file can be had, the day and time as the server gives them. */
export const problemsKeptUntilText = (until: string): string => `The lines with problems can be downloaded until ${until}.`;

/**
 * A finished import's view, with until when its problem file is kept: text ready to show, in the account's time zone,
 * or null when there is none. Optional until every server that answers carries it.
 */
type DoneView = ImportView & { problemsKeptUntil?: string | null };

/** The result of an import (`/imports/:importId/done`): how many records were added, and where to go next. */
export function ImportDone() {
  const { importId = '' } = useParams();
  return <DoneRead key={importId} importId={importId} />;
}

function DoneRead({ importId }: { importId: string }) {
  const query = useQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId) });
  const read = useReadAgain(query);
  const arrived = useArrived();
  // An import answered as imported with no result is a failed read; reached from the check, its heading takes focus.
  const unreadHeading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(unreadHeading, arrived);
  const view = query.data;
  if (refusedRead(query.error)) return <ImportRefused error={query.error} view={view} />;
  if (view && view.state !== 'imported') return <Navigate to={view.state === 'importing' ? importCheckPage(importId) : importPage(importId)} replace />;
  if (view?.result) return <DoneShell view={view} result={view.result} focusHeading={arrived || read.retried} />;
  if (view && !query.isError) {
    // Imported with no result: the answer is not what an import answers, so it is a failed read, offered again.
    const failure = { error: new ApiFailure('invalid', UNEXPECTED), at: query.dataUpdatedAt, held: query.isFetching };
    return <ReadFailure title="Import" failure={failure} headingRef={unreadHeading} onRetry={() => { if (!query.isFetching) void query.refetch(); }} />;
  }
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') {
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

function DoneShell({ view, result, focusHeading }: {
  view: ImportView; result: NonNullable<ImportView['result']>; focusHeading: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  const problemLines = view.check?.problemLines ?? 0;
  const keptUntil = (view as DoneView).problemsKeptUntil;
  return (
    <section className="page import-done">
      <h1 ref={heading} tabIndex={-1}>Import finished</h1>
      <p>{addedText(result)}</p>
      <p><Link className="button primary" to={`/tables/${encodeURIComponent(result.tableId)}`}>{`Open ${result.tableName}`}</Link></p>
      {problemLines > 0 ? (
        <>
          <p>{notAddedText(problemLines)}</p>
          {typeof keptUntil === 'string' ? <p>{problemsKeptUntilText(keptUntil)}</p> : null}
          <ProblemsDownload importId={view.id} />
        </>
      ) : null}
      <p><Link className="button" to={importStartPage({ tableId: result.tableId })}>Import another file</Link></p>
    </section>
  );
}
