import type { ExportFormat } from '@tabulary/shared';
import type { ReportFilters } from '@tabulary/shared/report-filters';
import { problemPlace } from '@tabulary/shared/reports';
import { useFileDownload } from '../files/useFileDownload';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { exportReport, placesOf } from './api';

export { EXPORT_PREPARING, EXPORT_STARTED } from '../files/useFileDownload';

const FILES: readonly { format: ExportFormat; label: string }[] = [
  { format: 'csv', label: 'CSV file' },
  { format: 'xlsx', label: 'Excel file (.xlsx)' },
];

/**
 * The report page's Export: a button for each kind of file, a status line that says what is happening, and the last
 * failure's alert. A file is handed to the browser only once every byte of it has arrived.
 */
export function ReportExport({ reportId, filters }: { reportId: string; filters?: ReportFilters }) {
  const { out, said, failure, start } = useFileDownload((signal, format: ExportFormat) => exportReport(reportId, format, signal, filters));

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
