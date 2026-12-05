import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CellValue, FieldDef, RecordDto, TableDef } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { CellEditor } from './CellEditor';
import { FieldMenu } from './FieldMenu';
import { useRecords, type Sort } from './useRecords';

type CellErrors = Record<string, Record<string, string>>; // record id -> field id -> message
interface Notice { message: string; reload: boolean }

export function RecordGrid({ table }: { table: TableDef }) {
  const fields = [...table.fields].sort((a, b) => a.position - b.position);
  const [sort, setSort] = useState<Sort>({ fieldId: 'id', dir: 'asc' });
  // A field that was just deleted can't be sorted by any more.
  const activeSort: Sort = sort.fieldId === 'id' || fields.some((f) => f.id === sort.fieldId) ? sort : { fieldId: 'id', dir: 'asc' };
  const list = useRecords(table.id, activeSort);

  const [errors, setErrors] = useState<CellErrors>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  // Bumped on Reload so every cell starts again from what the server holds.
  const [generation, setGeneration] = useState(0);
  // Edits to one record go one after another, each with the version the one before returned.
  const queues = useRef(new Map<string, Promise<unknown>>());
  const versions = useRef(new Map<string, number>());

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

  function save(record: RecordDto, field: FieldDef, value: CellValue) {
    const run = async () => {
      const version = Math.max(versions.current.get(record.id) ?? 0, record.version);
      try {
        const saved = await list.update(record.id, version, { [field.id]: value });
        versions.current.set(record.id, saved.version);
        setCellError(record.id, field.id, undefined);
        setNotice(null);
      } catch (err) {
        if (!(err instanceof ApiFailure)) {
          setNotice({ message: 'Something went wrong. Try again.', reload: false });
          return;
        }
        if (err.code === 'conflict') {
          setNotice({ message: err.message, reload: true });
          return;
        }
        const own = err.fields?.[field.id];
        if (own !== undefined) {
          setCellError(record.id, field.id, own);
          setNotice(null);
        } else {
          setNotice({ message: err.message, reload: false });
        }
      }
    };
    const previous = queues.current.get(record.id) ?? Promise.resolve();
    const next = previous.then(run);
    queues.current.set(record.id, next);
    void next.finally(() => {
      if (queues.current.get(record.id) === next) queues.current.delete(record.id);
    });
  }

  async function reload() {
    setNotice(null);
    setErrors({});
    versions.current.clear();
    await list.reload();
    setGeneration((g) => g + 1);
  }

  const loadFailure = list.error && list.records.length === 0 ? list.error.message : null;
  const alert = notice ?? (loadFailure ? { message: loadFailure, reload: true } : null);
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
              <th scope="col" className="open-col"><span className="sr-only">Open</span></th>
              {fields.map((field, i) => {
                const active = activeSort.fieldId === field.id;
                return (
                  <th key={field.id} scope="col" className={i === 0 ? 'pin' : undefined} aria-sort={active ? (activeSort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                    <div className="head">
                      <button type="button" className="sort" aria-label={`Sort by ${field.name}`} onClick={() => sortBy(field)}>
                        <span className="head-name">{field.name}</span>
                        {active ? <span aria-hidden="true">{activeSort.dir === 'asc' ? ' ▲' : ' ▼'}</span> : null}
                      </button>
                      <FieldMenu field={field} />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody key={generation}>
            {list.records.map((record, index) => (
              <tr key={record.id}>
                <td className="open-col"><Link to={`/tables/${table.id}/records/${record.id}`}>Open</Link></td>
                {fields.map((field, i) => (
                  <td key={field.id} className={i === 0 ? 'pin' : undefined}>
                    <CellEditor
                      field={field}
                      value={record.values[field.id] ?? null}
                      error={errors[record.id]?.[field.id]}
                      label={`${field.name} for record ${index + 1}`}
                      onCommit={(value) => save(record, field, value)}
                    />
                  </td>
                ))}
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
