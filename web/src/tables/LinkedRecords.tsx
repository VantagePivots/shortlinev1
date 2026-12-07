import { useId } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { FieldDef, TableDef } from '@shortline/shared';
import { rightsOf } from '../access';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { fetchAppTables, tablesKey, useLinkedRecords } from './useRecords';
import { namesWithNumbers } from './values';

interface Source { child: TableDef; field: FieldDef; heading: string }

/** One source per link field, in another table of the app, that points at this table. */
function sourcesFor(table: TableDef, tables: TableDef[]): Source[] {
  const found: Source[] = [];
  for (const child of tables) {
    if (child.id === table.id) continue;
    const fields = [...child.fields]
      .sort((a, b) => a.position - b.position)
      .filter((f) => f.config?.kind === 'link' && f.config.targetTableId === table.id);
    for (const field of fields) {
      found.push({ child, field, heading: fields.length > 1 ? `${child.name} (${field.name})` : child.name });
    }
  }
  return found;
}

function Section({ source, recordId }: { source: Source; recordId: string }) {
  const { child, field, heading } = source;
  const navigate = useNavigate();
  const titleId = useId();
  const list = useLinkedRecords(child.id, field.id, recordId);
  const names = namesWithNumbers(list.records);
  const newRecord = `/tables/${child.id}/records/new?${new URLSearchParams({ link: field.id, to: recordId }).toString()}`;
  // Adding a linked record is offered only where the reader's role may add to that table and set its link to this record:
  // a link field the role makes read-only is left off a new record, which would then be saved unlinked.
  const rights = rightsOf(child);
  const mayAdd = rights.add && !rights.readOnly.includes(field.id);

  return (
    <section className="linked-section" aria-labelledby={titleId}>
      <h2 id={titleId}>{heading}</h2>
      {list.isPending && !list.error ? <p role="status">Loading records...</p> : null}
      {list.error ? (
        <div role="alert" className="form-alert grid-alert">
          <span>{list.error instanceof ApiFailure ? list.error.message : UNEXPECTED}</span>
          <button type="button" onClick={list.retry}>Try again</button>
        </div>
      ) : null}
      {list.records.length > 0 ? (
        <ul className="linked-list">
          {list.records.map((r) => (
            <li key={r.id}><Link className="record-link" to={`/tables/${child.id}/records/${r.id}`}>{names.get(r.id) ?? r.label}</Link></li>
          ))}
        </ul>
      ) : null}
      {!list.isPending && !list.error && list.records.length === 0 ? <p className="hint">No linked records yet.</p> : null}
      {list.hasMore || mayAdd ? (
        <div className="actions">
          {list.hasMore ? <button type="button" disabled={list.isLoadingMore} onClick={list.loadMore}>Load more</button> : null}
          {mayAdd ? <button type="button" onClick={() => navigate(newRecord)}>{`Add ${child.name} record`}</button> : null}
        </div>
      ) : null}
    </section>
  );
}

/** The records in other tables that link to this one, one list per link field, each with a way to add another where the reader may. */
export function LinkedRecords({ table, recordId }: { table: TableDef; recordId: string }) {
  const tables = useQuery({ queryKey: tablesKey(table.appId), queryFn: () => fetchAppTables(table.appId) });
  const sources = tables.data ? sourcesFor(table, tables.data) : [];

  return (
    <div className="linked-records">
      {tables.error ? (
        <div role="alert" className="form-alert grid-alert">
          <span>{tables.error instanceof ApiFailure ? tables.error.message : UNEXPECTED}</span>
          <button type="button" onClick={() => void tables.refetch()}>Try again</button>
        </div>
      ) : null}
      {sources.map((s) => <Section key={s.field.id} source={s} recordId={recordId} />)}
    </div>
  );
}
