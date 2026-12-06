// The files of records: read with the records, attached, kept and removed by a record save, removed with a record. Every
// statement binds the account id and the table id. Removing a row is all that removes a file: core.files' trigger
// queues its bytes for the sweep.
import type { AttachmentValue } from '@shortline/shared';
import { FILE_UNAVAILABLE } from '@shortline/shared/files';
import type { PoolClient } from '../db.js';
import { isUuid } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';

/** One row of core.files, as the decision that a person may read it needs it. */
export interface FileRow {
  id: string; fieldId: string; recordId: string | null; uploadedBy: string | null;
  name: string; contentType: string; size: number; sha256: string; hasThumb: boolean;
}

interface ValueRow { id: string; field_id: string; record_id: string; name: string; content_type: string; size_bytes: string; has_thumb: boolean }

/**
 * The files these records hold in these fields, by record id and then field id, each list in the order the files were
 * attached (then by id). One statement whatever the number of records and fields; none when either list is empty.
 */
export async function filesOfRecords(
  q: Queryable, accountId: string, tableId: string, fieldIds: readonly string[], recordIds: readonly string[],
): Promise<Map<string, Map<string, AttachmentValue[]>>> {
  const out = new Map<string, Map<string, AttachmentValue[]>>();
  if (fieldIds.length === 0 || recordIds.length === 0) return out;
  const { rows } = await q.query<ValueRow>(
    `select id, field_id, record_id::text as record_id, name, content_type, size_bytes::text as size_bytes, has_thumb
     from core.files
     where account_id = $1 and table_id = $2 and field_id = any($3::uuid[]) and record_id = any($4::bigint[])
     order by attached_at, id`,
    [accountId, tableId, fieldIds, recordIds],
  );
  for (const r of rows) {
    let byField = out.get(r.record_id);
    if (!byField) out.set(r.record_id, (byField = new Map()));
    let list = byField.get(r.field_id);
    if (!list) byField.set(r.field_id, (list = []));
    list.push({ id: r.id, name: r.name, size: Number(r.size_bytes), contentType: r.content_type, hasThumb: r.has_thumb });
  }
  return out;
}

/**
 * Makes each sent attachment field of a record hold exactly the files wanted for it, in three statements whatever the
 * number of fields and files: reads the files the record holds in those fields; attaches every wanted file it does not
 * hold yet, but only one that is pending, uploaded by this person, and of this account, table and field; then, when
 * every wanted file is held, removes the record's files in those fields that are no longer wanted. A file is attached at
 * the transaction's time plus its place in the field's list in microseconds, so the files read back in the order listed,
 * after those the record kept.
 *
 * Gives each field with a wanted file that could not be attached FILE_UNAVAILABLE, having removed nothing; the caller
 * rolls the transaction back. The record's row is written before this runs and stays locked by the caller's transaction,
 * so two saves of one record never change its files at once.
 */
export async function setRecordFiles(
  c: PoolClient, who: { accountId: string; userId: string }, tableId: string, recordId: string,
  wanted: Readonly<Record<string, string[]>>,
): Promise<Record<string, string>> {
  const fieldIds = Object.keys(wanted);
  if (fieldIds.length === 0) return {};
  const held = await c.query<{ id: string; field_id: string }>(
    `select id, field_id from core.files
     where account_id = $1 and table_id = $2 and record_id = $3::bigint and field_id = any($4::uuid[])`,
    [who.accountId, tableId, recordId, fieldIds],
  );
  const holds = new Set(held.rows.map((r) => `${r.field_id}/${r.id}`));

  const attach = { ids: [] as string[], fields: [] as string[], places: [] as number[] };
  for (const fieldId of fieldIds) {
    wanted[fieldId]!.forEach((id, place) => {
      if (holds.has(`${fieldId}/${id}`)) return;
      attach.ids.push(id);
      attach.fields.push(fieldId);
      attach.places.push(place);
    });
  }
  if (attach.ids.length > 0) {
    const attached = await c.query<{ id: string; field_id: string }>(
      `update core.files f set record_id = $3::bigint, attached_at = now() + w.place * interval '1 microsecond'
       from unnest($5::uuid[], $6::uuid[], $7::int[]) as w(id, field_id, place)
       where f.id = w.id and f.field_id = w.field_id
         and f.account_id = $1 and f.table_id = $2 and f.record_id is null and f.uploaded_by = $4
       returning f.id, f.field_id`,
      [who.accountId, tableId, recordId, who.userId, attach.ids, attach.fields, attach.places],
    );
    const done = new Set(attached.rows.map((r) => `${r.field_id}/${r.id}`));
    const problems: Record<string, string> = {};
    attach.ids.forEach((id, i) => {
      const fieldId = attach.fields[i]!;
      if (!done.has(`${fieldId}/${id}`)) problems[fieldId] = FILE_UNAVAILABLE;
    });
    if (Object.keys(problems).length > 0) return problems;
  }

  const keep = { ids: [] as string[], fields: [] as string[] };
  for (const fieldId of fieldIds) {
    for (const id of wanted[fieldId]!) {
      keep.ids.push(id);
      keep.fields.push(fieldId);
    }
  }
  if (held.rows.some((r) => !wanted[r.field_id]!.includes(r.id))) {
    await c.query(
      `delete from core.files f
       where f.account_id = $1 and f.table_id = $2 and f.record_id = $3::bigint and f.field_id = any($4::uuid[])
         and not exists (select 1 from unnest($5::uuid[], $6::uuid[]) as k(id, field_id) where k.id = f.id and k.field_id = f.field_id)`,
      [who.accountId, tableId, recordId, fieldIds, keep.ids, keep.fields],
    );
  }
  return {};
}

/** Removes every file of a record, in the caller's transaction; their bytes go on the removal queue. */
export async function deleteRecordFiles(c: PoolClient, accountId: string, tableId: string, recordId: string): Promise<void> {
  await c.query('delete from core.files where account_id = $1 and table_id = $2 and record_id = $3::bigint', [accountId, tableId, recordId]);
}

interface FileRecordRow {
  id: string; field_id: string; record_id: string | null; uploaded_by: string | null;
  name: string; content_type: string; size_bytes: string; sha256: string; has_thumb: boolean;
}

/** A file of this account's table, or null; null without a statement for an id that is not one. */
export async function findFile(q: Queryable, accountId: string, tableId: string, fileId: string): Promise<FileRow | null> {
  if (!isUuid(fileId)) return null;
  const { rows } = await q.query<FileRecordRow>(
    `select id, field_id, record_id::text as record_id, uploaded_by, name, content_type, size_bytes::text as size_bytes, sha256, has_thumb
     from core.files where id = $1 and account_id = $2 and table_id = $3`,
    [fileId, accountId, tableId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id, fieldId: r.field_id, recordId: r.record_id, uploadedBy: r.uploaded_by,
    name: r.name, contentType: r.content_type, size: Number(r.size_bytes), sha256: r.sha256, hasThumb: r.has_thumb,
  };
}
