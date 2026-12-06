import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AttachmentValue, CellValue } from '@shortline/shared';
import { FILE_KIND_REFUSED, FILE_LIMITS, FILE_TOO_LARGE, mayBeAttached, TOO_MANY_FILES } from '@shortline/shared/files';
import { failureMessage, mayGoThroughAgain } from '../tables/saveFailure';
import { filesOf } from '../tables/values';
import { uploadPath } from './api';
import { prepareUpload, type Prepared } from './prepare';
import { sendFile, UploadCancelled } from './transport';

/** What a page that saves says while an upload of the page is running. */
export const WAIT_FOR_UPLOADS = 'Wait for the uploads to finish';
export const notUploaded = (message: string): string => `Not uploaded. ${message}`;

/**
 * The update that adds a finished upload to its field's files as they are when it is applied, so two finishing together
 * both land and a file removed meanwhile stays removed. `laterIds` are the field's files already handed on that were
 * picked after this one, in pick order: the file goes in front of the first of them still listed, else at the end, so
 * files picked together keep the order they were picked in whichever finishes first.
 */
export const withUploadedFile = (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) =>
  (values: Record<string, CellValue>): Record<string, CellValue> => {
    const list = filesOf(values[fieldId]);
    const at = laterIds.map((id) => list.findIndex((f) => f.id === id)).find((i) => i >= 0);
    return { ...values, [fieldId]: at === undefined ? [...list, file] : [...list.slice(0, at), file, ...list.slice(at)] };
  };

export interface UploadItem {
  key: string;
  fieldId: string;
  /** The name of the file as it was picked. */
  name: string;
  size: number;
  state: 'waiting' | 'sending' | 'failed';
  /** Bytes sent, of how many, while sending. */
  sent: number;
  total: number;
  /** Why it failed, and whether sending it again may work, once failed. */
  message: string | null;
  canRetry: boolean;
}

export interface Uploads {
  /** Every upload not yet finished, in the order added. */
  items: readonly UploadItem[];
  /** Any upload is waiting or sending. */
  running: boolean;
  /** Uploads these files to the field; `room` is how many more files the field may take. */
  add(fieldId: string, files: readonly File[], room: number): void;
  /** Stops a waiting or sending upload and drops it. */
  cancel(key: string): void;
  /** A failed upload that may be retried goes back to waiting, if the field has room for it (`room` as for `add`). */
  retry(key: string, room: number): void;
  /** Drops a failed upload. */
  remove(key: string): void;
  /** Drops every upload, stopping those in flight. */
  clear(): void;
  /** The ids of the files handed on to the page for this field, since the page opened or since `clear`. */
  delivered(fieldId: string): readonly string[];
}

/** One upload as the hook keeps it: what is shown, the file picked, what is sent once prepared, and its request while out. */
interface Entry {
  item: UploadItem;
  /** When it was picked, among every file picked on the page: rising, and kept through Try again. */
  pick: number;
  picked: File;
  /** Prepared once, on its first turn, and kept for Try again. */
  prepared: Prepared | null;
  /** The current attempt: set while waiting for its turn to finish, null otherwise. Aborting it stops the attempt. */
  attempt: AbortController | null;
}

/**
 * A page's uploads: each file picked is prepared and sent in its turn, at most `FILE_LIMITS.uploadsPerPage` at once, and
 * handed to `onUploaded` (always the latest the page gave) when it finishes, with the ids of the field's files already
 * handed on that were picked after it, in pick order (for `withUploadedFile`). Leaving the page stops every upload in
 * flight, and nothing is handed on after that or after `clear`.
 */
export function useUploads(
  tableId: string, onUploaded: (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => void,
): Uploads {
  const [items, setItems] = useState<readonly UploadItem[]>([]);
  const tableIdRef = useRef(tableId);
  const onUploadedRef = useRef(onUploaded);
  useLayoutEffect(() => {
    tableIdRef.current = tableId;
    onUploadedRef.current = onUploaded;
  });

  // The hook's own record of every upload, changed at once by every action and every answer, so two that arrive together
  // both see the other; `items` is drawn from it.
  const actions = useRef<(Omit<Uploads, 'items' | 'running'> & { enter(): void; leave(): void }) | null>(null);
  if (actions.current === null) {
    let entries: Entry[] = [];
    let alive = true;
    let lastKey = 0;
    // Per field, the files handed on and when each was picked, so a file finishing late goes in front of later picks.
    let delivered = new Map<string, { id: string; pick: number }[]>();
    // Pictures are prepared one at a time, whatever the number of uploads, as preparing one holds it decoded in memory.
    let preparing: Promise<unknown> = Promise.resolve();

    const publish = () => {
      if (alive) setItems(entries.map((e) => e.item));
    };
    const find = (key: string) => entries.find((e) => e.item.key === key);
    const drop = (entry: Entry) => {
      entries = entries.filter((e) => e !== entry);
    };
    const failed = (entry: Entry, message: string, canRetry: boolean) => {
      entry.attempt = null;
      entry.item = { ...entry.item, state: 'failed', sent: 0, total: 0, message, canRetry };
      // What can never be sent again lets go of its prepared file (a shrunk photo and its thumbnail) at once.
      if (!canRetry) entry.prepared = null;
    };

    /** Starts waiting uploads, in the order added, while there is a free slot. */
    const pump = () => {
      for (;;) {
        if (entries.filter((e) => e.item.state === 'sending').length >= FILE_LIMITS.uploadsPerPage) return;
        const next = entries.find((e) => e.item.state === 'waiting');
        if (!next) return;
        const attempt = new AbortController();
        next.attempt = attempt;
        next.item = { ...next.item, state: 'sending', sent: 0, total: 0, message: null, canRetry: false };
        void send(next, attempt);
      }
    };

    /** True while this attempt is still the entry's, the entry is still held and the page has not left. */
    const current = (entry: Entry, attempt: AbortController) => alive && entry.attempt === attempt && !attempt.signal.aborted && entries.includes(entry);

    const send = async (entry: Entry, attempt: AbortController) => {
      try {
        if (!entry.prepared) {
          const turn = preparing.then(() => (current(entry, attempt) ? prepareUpload(entry.picked) : null));
          preparing = turn.catch(() => undefined);
          const prepared = await turn;
          if (!prepared || !current(entry, attempt)) return;
          entry.prepared = prepared;
        }
        const { file, thumb } = entry.prepared;
        if (file.size > FILE_LIMITS.maxFileBytes) {
          failed(entry, FILE_TOO_LARGE, false);
          return;
        }
        const value = await sendFile(uploadPath(tableIdRef.current, entry.item.fieldId), file, thumb, {
          signal: attempt.signal,
          onProgress(sent, total) {
            if (!current(entry, attempt)) return;
            entry.item = { ...entry.item, sent: Math.min(sent, total), total };
            publish();
          },
        });
        if (!current(entry, attempt)) return;
        drop(entry);
        publish();
        const { fieldId } = entry.item;
        const handed = delivered.get(fieldId) ?? [];
        const laterIds = handed.filter((d) => d.pick > entry.pick).sort((a, b) => a.pick - b.pick).map((d) => d.id);
        delivered.set(fieldId, [...handed, { id: value.id, pick: entry.pick }]);
        onUploadedRef.current(fieldId, value, laterIds);
      } catch (err) {
        if (err instanceof UploadCancelled || !current(entry, attempt)) return;
        failed(entry, failureMessage(err), mayGoThroughAgain(err));
      } finally {
        // A slot is free whichever way the attempt ended (finished, failed, cancelled), unless the page has left.
        if (entry.attempt === attempt) entry.attempt = null;
        if (alive) {
          pump();
          publish();
        }
      }
    };

    actions.current = {
      add(fieldId, files, room) {
        let left = room;
        for (const file of files) {
          const pick = ++lastKey;
          const item: UploadItem = {
            key: `upload-${pick}`, fieldId, name: file.name, size: file.size, state: 'waiting', sent: 0, total: 0, message: null, canRetry: false,
          };
          const entry: Entry = { item, pick, picked: file, prepared: null, attempt: null };
          if (left <= 0) failed(entry, TOO_MANY_FILES, false);
          else if (!mayBeAttached(file.name)) failed(entry, FILE_KIND_REFUSED, false);
          else left -= 1;
          entries = [...entries, entry];
        }
        pump();
        publish();
      },
      cancel(key) {
        const entry = find(key);
        if (!entry || entry.item.state === 'failed') return;
        drop(entry);
        entry.attempt?.abort();
        pump();
        publish();
      },
      retry(key, room) {
        const entry = find(key);
        if (!entry || entry.item.state !== 'failed' || !entry.item.canRetry) return;
        // Files that finished while this one waited may have filled the field.
        if (room <= 0) failed(entry, TOO_MANY_FILES, false);
        else entry.item = { ...entry.item, state: 'waiting', message: null, canRetry: false };
        pump();
        publish();
      },
      remove(key) {
        const entry = find(key);
        if (!entry || entry.item.state !== 'failed') return;
        drop(entry);
        publish();
      },
      clear() {
        const stopped = entries;
        entries = [];
        delivered = new Map();
        for (const entry of stopped) entry.attempt?.abort();
        publish();
      },
      delivered(fieldId) {
        return (delivered.get(fieldId) ?? []).map((d) => d.id);
      },
      enter() {
        alive = true;
      },
      leave() {
        alive = false;
        const stopped = entries;
        entries = [];
        delivered = new Map();
        for (const entry of stopped) entry.attempt?.abort();
      },
    };
  }

  // Leaving the page stops every upload in flight. Strict mode's trial unmount and mount meet nothing in flight yet, and
  // the mount makes the hook live again.
  useEffect(() => {
    actions.current?.enter();
    return () => actions.current?.leave();
  }, []);

  const { add, cancel, retry, remove, clear, delivered } = actions.current;
  return { items, running: items.some((i) => i.state !== 'failed'), add, cancel, retry, remove, clear, delivered };
}
