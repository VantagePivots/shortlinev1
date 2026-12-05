import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { CellValue, FieldDef, RecordDto, TableDef } from '@shortline/shared';
import { CellEditor } from './CellEditor';
import { FieldMenu } from './FieldMenu';
import { maySendAgain, offersReload, saveFailure, type SaveFailure } from './saveFailure';
import { useRecords, type Sort } from './useRecords';
import { displayText, isCalculated, recordNameField, toWire } from './values';

type CellErrors = Record<string, Record<string, string>>; // record id -> field id -> message
/**
 * A save that failed for a reason that is not a field message. Each failure is a new object so the cell notices a repeat.
 * `seq` is the commit it was for: only a failure of the cell's latest commit may be retried.
 */
interface Failure { message: string; kind: 'retry' | 'conflict' | 'refused'; stuck: boolean; seq: number }
/**
 * The last value committed from a cell that no save has confirmed yet. `seq` rises with every commit from that cell,
 * so a save that returns for an older commit cannot clear or replace it.
 */
interface Unsaved { seq: number; value: CellValue }
/** A cell's failure as the save rules see it. */
const asSaveFailure = (f: Failure): SaveFailure => (f.kind === 'refused' ? { kind: 'refused', message: f.message, stuck: f.stuck } : { kind: f.kind, message: f.message });
const NOT_SAVED = 'Not saved';
const cellKey = (recordId: string, fieldId: string) => `${recordId}:${fieldId}`;

const PHONE = '(max-width: 639px)';

/** True while the screen is under 640 px wide; follows rotation and window changes. */
function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(PHONE);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return phone;
}

/**
 * Text that wraps only at its spaces: each word is kept whole on its line (a ticket like T-100 does not break at its
 * hyphen), unless the word alone is wider than the space it has, which then wraps anywhere rather than widening it.
 */
function WrapAtSpaces({ text }: { text: string }) {
  return (
    <span className="words">
      {text.split(/(\s+)/).map((part, i) => (i % 2 === 1 ? part : part === '' ? null : <span key={i} className="word">{part}</span>))}
    </span>
  );
}

export function RecordGrid({ table }: { table: TableDef }) {
  const fields = [...table.fields].sort((a, b) => a.position - b.position);
  const phone = usePhone();
  // On a phone the pinned first cell is the record's link, so it shows the field the record is named by.
  const nameField = phone ? recordNameField(table) : null;
  const columns = nameField ? [nameField, ...fields.filter((f) => f.id !== nameField.id)] : fields;
  const navigate = useNavigate();
  const [sort, setSort] = useState<Sort>({ fieldId: 'id', dir: 'asc' });
  // A field that was just deleted can't be sorted by any more.
  const activeSort: Sort = sort.fieldId === 'id' || fields.some((f) => f.id === sort.fieldId) ? sort : { fieldId: 'id', dir: 'asc' };
  const list = useRecords(table.id, activeSort);

  const [errors, setErrors] = useState<CellErrors>({});
  // Cells whose last save failed, newest last. They stay marked, and the alert stays, until each is saved or the grid reloads.
  const [failed, setFailed] = useState<Record<string, Failure>>({});
  // Records that met a version conflict: none of their cells takes input or sends anything until Reload.
  const [locked, setLocked] = useState<ReadonlySet<string>>(new Set());
  const lockedRef = useRef(locked);
  // Bumped on Reload so every cell starts again from what the server holds.
  const [generation, setGeneration] = useState(0);
  // Edits to one record go one after another, each with the version the one before returned.
  const queues = useRef(new Map<string, Promise<unknown>>());
  const versions = useRef(new Map<string, number>());
  const [unsaved, setUnsaved] = useState<Record<string, Unsaved>>({});
  const commits = useRef(new Map<string, number>());
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  // What each cell is told about its failure, one object per failure so the cell sees a repeat as new.
  const shownFailures = useRef(new WeakMap<Failure, { retry: boolean }>());

  function sortBy(field: FieldDef) {
    setSort(activeSort.fieldId === field.id ? { fieldId: field.id, dir: activeSort.dir === 'asc' ? 'desc' : 'asc' } : { fieldId: field.id, dir: 'asc' });
  }

  function setCellError(recordId: string, fieldId: string, message: string | undefined) {
    setErrors((all) => {
      const mine = { ...all[recordId] };
      if (message === undefined) delete mine[fieldId];
      else mine[fieldId] = message;
      return { ...all, [recordId]: mine };
    });
  }

  function setCellFailure(recordId: string, fieldId: string, failure: Failure | undefined) {
    setFailed((all) => {
      const { [cellKey(recordId, fieldId)]: _old, ...rest } = all;
      return failure ? { ...rest, [cellKey(recordId, fieldId)]: failure } : rest;
    });
  }

  function lock(recordId: string) {
    lockedRef.current = new Set(lockedRef.current).add(recordId);
    setLocked(lockedRef.current);
  }

  /**
   * Commits a value from a cell and sends it after the record's earlier saves. `again` is set when the value is the cell's
   * unsaved value sent once more; only then does a refusal count towards the same refusal twice in a row.
   */
  function save(record: RecordDto, field: FieldDef, value: CellValue, again = false) {
    // After a conflict nothing is sent for this record; Reload comes first.
    if (lockedRef.current.has(record.id)) return;
    const key = cellKey(record.id, field.id);
    const seq = (commits.current.get(key) ?? 0) + 1;
    commits.current.set(key, seq);
    setUnsaved((all) => ({ ...all, [key]: { seq, value } }));
    const run = async () => {
      // A conflict met by an earlier save of this record stops this one; its value stays on screen, marked, until Reload.
      if (lockedRef.current.has(record.id)) return;
      const version = Math.max(versions.current.get(record.id) ?? 0, record.version);
      try {
        const saved = await list.update(record.id, version, { [field.id]: toWire(value) });
        versions.current.set(record.id, saved.version);
        // Only the save for the cell's latest commit confirms it.
        setUnsaved((all) => {
          if (all[key]?.seq !== seq) return all;
          const { [key]: _done, ...rest } = all;
          return rest;
        });
        setCellError(record.id, field.id, undefined);
        setCellFailure(record.id, field.id, undefined);
      } catch (err) {
        const current = failedRef.current[key];
        const failure = saveFailure(err, [field.id], again && current ? asSaveFailure(current) : null);
        if (failure.kind === 'fields') {
          setCellError(record.id, field.id, failure.fields[field.id]);
          setCellFailure(record.id, field.id, undefined);
          return;
        }
        if (failure.kind === 'conflict') lock(record.id);
        setCellFailure(record.id, field.id, { message: failure.message, kind: failure.kind, stuck: failure.kind === 'refused' && failure.stuck, seq });
      }
    };
    const previous = queues.current.get(record.id) ?? Promise.resolve();
    const next = previous.then(run);
    queues.current.set(record.id, next);
    void next.finally(() => {
      if (queues.current.get(record.id) === next) queues.current.delete(record.id);
    });
  }

  /**
   * Sends the cell's unsaved value again, once its latest commit has failed in a way that may be sent again.
   * Does nothing while that commit is still on its way, so leaving the cell and pressing Try saving again send it once.
   */
  function retry(record: RecordDto, field: FieldDef) {
    const key = cellKey(record.id, field.id);
    const failure = failedRef.current[key];
    const pending = unsavedRef.current[key];
    if (!failure || !maySendAgain(asSaveFailure(failure)) || lockedRef.current.has(record.id) || !pending || failure.seq !== commits.current.get(key)) return;
    save(record, field, pending.value, true);
  }

  function shownFailure(failure: Failure): { retry: boolean } {
    let shown = shownFailures.current.get(failure);
    if (!shown) {
      shown = { retry: maySendAgain(asSaveFailure(failure)) };
      shownFailures.current.set(failure, shown);
    }
    return shown;
  }

  const recordPath = (record: RecordDto) => `/tables/${table.id}/records/${record.id}`;

  /** On a phone a tap anywhere in a row opens its record; links and buttons keep their own meaning. */
  function openFromRow(e: MouseEvent<HTMLTableRowElement>, record: RecordDto) {
    if (e.defaultPrevented) return;
    if (e.target instanceof Element && e.target.closest('a, button')) return;
    navigate(recordPath(record));
  }

  async function reload() {
    setFailed({});
    lockedRef.current = new Set();
    setLocked(lockedRef.current);
    setErrors({});
    setUnsaved({});
    versions.current.clear();
    await list.reload();
    setGeneration((g) => g + 1);
  }

  const loadFailure = list.error && list.records.length === 0 ? list.error.message : null;
  const failures = Object.values(failed);
  const latest = failures.at(-1);
  const alert = latest
    ? { message: latest.message, reload: failures.some((f) => offersReload(asSaveFailure(f))) }
    : loadFailure ? { message: loadFailure, reload: true } : null;
  const loadMoreFailure = list.error && list.records.length > 0 ? list.error.message : null;

  if (fields.length === 0) return <p className="hint">This table has no fields yet. Use Add field to make the first one.</p>;

  return (
    <div className="grid-wrap">
      {alert ? (
        <div role="alert" className="form-alert grid-alert">
          <span>{alert.message}</span>
          {alert.reload ? <button type="button" onClick={() => void reload()}>Reload</button> : null}
        </div>
      ) : null}
      {loadMoreFailure ? <p role="alert" className="form-alert">{loadMoreFailure}</p> : null}

      <div className="grid-scroll">
        <table className="grid">
          <thead>
            <tr>
              {phone ? null : <th scope="col" className="open-col"><span className="sr-only">Open</span></th>}
              {columns.map((field, i) => {
                const active = activeSort.fieldId === field.id;
                return (
                  <th key={field.id} scope="col" className={i === 0 ? 'pin' : undefined} aria-sort={active ? (activeSort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                    <div className="head">
                      <button type="button" className="sort" aria-label={`Sort by ${field.name}`} onClick={() => sortBy(field)}>
                        <span className="head-name">{field.name}</span>
                        {active ? <span aria-hidden="true">{activeSort.dir === 'asc' ? ' ▲' : ' ▼'}</span> : null}
                      </button>
                      <FieldMenu field={field} table={table} />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody key={generation}>
            {list.records.map((record, index) => (
              <tr key={record.id} className={phone ? 'tappable' : undefined} onClick={phone ? (e) => openFromRow(e, record) : undefined}>
                {phone ? null : <td className="open-col"><Link to={recordPath(record)}>Open</Link></td>}
                {columns.map((field, i) => {
                  const key = cellKey(record.id, field.id);
                  // What was last committed in the cell until a save confirms it, then what the server holds.
                  const pending = unsaved[key];
                  const value = pending ? pending.value : record.values[field.id] ?? null;
                  if (phone && i === 0) {
                    // The record's one real link, in the pinned cell. Nothing positioned spans the row.
                    return (
                      <td key={field.id} className="pin">
                        <Link className="record-link" to={recordPath(record)} aria-label={`Open record ${index + 1}`}>
                          <WrapAtSpaces text={displayText(value, field) || 'Open'} />
                        </Link>
                      </td>
                    );
                  }
                  if (phone) return <td key={field.id}>{displayText(value, field)}</td>;
                  if (isCalculated(field)) return <td key={field.id} className={i === 0 ? 'pin calc' : 'calc'}>{displayText(value, field)}</td>;
                  const failure = failed[key];
                  const isLocked = locked.has(record.id);
                  // In a locked record every value no save confirmed stays marked, whether its own save failed or never went.
                  const marked = failure !== undefined || (isLocked && pending !== undefined);
                  return (
                    <td key={field.id} className={i === 0 ? 'pin' : undefined}>
                      <CellEditor
                        field={field}
                        value={value}
                        error={errors[record.id]?.[field.id] ?? (marked ? NOT_SAVED : undefined)}
                        failure={failure && !isLocked ? shownFailure(failure) : undefined}
                        locked={isLocked}
                        label={`${field.name} for record ${index + 1}`}
                        onCommit={(v) => save(record, field, v)}
                        onRetry={() => retry(record, field)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {list.isPending && !list.error ? <p role="status">Loading records...</p> : null}
      {!list.isPending && !list.error && list.records.length === 0 ? <p className="hint">No records yet. Use New record to add the first one.</p> : null}
      {list.hasMore ? (
        <button type="button" className="load-more" disabled={list.isLoadingMore} onClick={list.loadMore}>Load more</button>
      ) : null}
    </div>
  );
}
