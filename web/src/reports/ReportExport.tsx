import { useEffect, useRef, useState } from 'react';
import type { ExportFormat } from '@shortline/shared';
import { problemPlace } from '@shortline/shared/reports';
import { saveDownload } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { exportReport, placesOf } from './api';

export const EXPORT_PREPARING = 'Preparing the file...';
export const EXPORT_STARTED = 'The download has started.';

const FILES: readonly { format: ExportFormat; label: string }[] = [
  { format: 'csv', label: 'CSV file' },
  { format: 'xlsx', label: 'Excel file (.xlsx)' },
];

/**
 * The report page's Export: a button for each kind of file, a status line that says what is happening, and the last
 * failure's alert. A file is handed to the browser only once every byte of it has arrived.
 */
export function ReportExport({ reportId }: { reportId: string }) {
  // True while a file is being fetched: both buttons are held (they keep focus) and a press sends nothing.
  const [out, setOut] = useState(false);
  const outNow = useRef(false);
  // Each message and each failure is a new element (keyed by a count), so the same words are announced again.
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  const [failure, setFailure] = useState<{ error: unknown; n: number } | null>(null);
  const count = useRef(0);
  // The address of the last file handed over, given up when the next one is handed over and when the page is left.
  const address = useRef<string | null>(null);
  // Stops the file being fetched when the page is left, so the rest of it is not pulled down only to be thrown away.
  const leaving = useRef<AbortController | null>(null);

  useEffect(() => {
    const left = new AbortController();
    leaving.current = left;
    return () => {
      left.abort();
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = null;
    };
  }, []);

  async function start(format: ExportFormat) {
    const left = leaving.current;
    // Set at once, so a second press in the same moment (before the buttons are drawn held) sends nothing either.
    if (outNow.current || !left || left.signal.aborted) return;
    outNow.current = true;
    setOut(true);
    setFailure(null);
    setSaid({ text: EXPORT_PREPARING, n: ++count.current });
    try {
      const file = await exportReport(reportId, format, left.signal);
      if (left.signal.aborted) return;
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = saveDownload(file);
      setSaid({ text: EXPORT_STARTED, n: ++count.current });
    } catch (error) {
      // Left while it was fetched: the page is gone, so nothing is said and nothing is set.
      if (left.signal.aborted) return;
      setSaid(null);
      // A session that ended opens the sign-in dialog over the page; once signed in the person presses again.
      if (!isSessionEnded(error)) setFailure({ error, n: ++count.current });
    } finally {
      outNow.current = false;
      if (!left.signal.aborted) setOut(false);
    }
  }

  const places = failure ? placesOf(failure.error) : null;
  return (
    <>
      <div role="group" aria-label="Export" className="report-export">
        <span className="report-export-label" aria-hidden="true">Export</span>
        {FILES.map(({ format, label }) => (
          <button key={format} type="button" onClick={() => void start(format)} {...holdProps(out)}>{label}</button>
        ))}
      </div>
      <p role="status" className="export-status">{said ? <span key={said.n}>{said.text}</span> : null}</p>
      {failure ? (
        <div key={failure.n} role="alert" className="form-alert report-problems">
          <p>{failureMessage(failure.error)}</p>
          {places ? <ul>{places.map(([place, message]) => <li key={place}>{`${problemPlace(place)}: ${message}`}</li>)}</ul> : null}
        </div>
      ) : null}
    </>
  );
}
