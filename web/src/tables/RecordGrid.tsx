import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { CellValue, FieldDef, RecordDto, TableDef } from '@tabulary/shared';
import { RECORD_CHANGED } from '@tabulary/shared/forms';
import { changesInBulk } from '@tabulary/shared/bulk';
import { mayWrite, rightsOf } from '../access';
import { AttachmentCell } from '../files/AttachmentCell';
import { AppScope } from '../people/api';
import { PeopleNotice } from '../people/PersonPicker';
import { usePhone } from '../usePhone';
import { CellEditor } from './CellEditor';
import { FieldMenu } from './FieldMenu';
import { SelectionBar } from './SelectionBar';
import { HeadTick, RowTick, tickNames } from './Ticks';
import { useSelection } from './selection';
import { sameAsSent, sendAgainIfUntouched } from './afterChange';
import { listNames, maySendAgain, saveFailure, type SaveFailure } from './saveFailure';
import { fetchRecord, useRecords, type Sort } from './useRecords';
import { displayText, filesOf, isCalculated, recordNameField, toWire } from './values';

type CellErrors = Record<string, Record<string, string>>; // record id -> field id -> message
/**
 * A save that failed for a reason that is not a field message. Each failure is a new object so the cell notices a repeat.
 * `seq` is the commit it was for: only a failure of the cell's latest commit may be retried. `n` counts the grid's
 * failures, so the newest is the highest.
 */
type Failure = Exclude<SaveFailure, { kind: 'fields' } | { kind: 'formChanged' }> & { seq: number; n: number };
/**
 * The last value committed from a cell that no save has confirmed yet. `seq` rises with every commit from that cell,
 * so a save that returns for an older commit cannot clear or replace it.
 */
interface Unsaved { seq: number; value: CellValue }
const NOT_SAVED = 'Not saved';
const cellKey = (recordId: string, fieldId: string) => `${recordId}:${fieldId}`;
const recordOf = (key: string) => key.slice(0, key.indexOf(':'));
/** Drops the given cells from a map keyed by cell. */
function without<T>(all: Record<string, T>, keys: ReadonlySet<string>): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([key]) => !keys.has(key)));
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

/** Under an empty list: how to add the first record for someone who may, and only what is there for someone who may not. */
export const NO_RECORDS = 'No records yet. Use New record to add the first one.';
/** For a person who may add but not design: others' records may be out of their sight, so this is not called the first. */
export const NO_RECORDS_ADD = 'No records yet. Use New record to add one.';
export const NO_RECORDS_SEEN = 'No records.';
/** For a person whose role has a record rule on the table: records may be there that are out of their sight. */
export const NO_RECORDS_RULED = 'No records you can see.';
export const NO_FIELDS = 'This table has no fields yet. Use Add field to make the first one.';
export const NO_FIELDS_SEEN = 'This table has no fields yet.';

export function RecordGrid({ table, editing = false }: { table: TableDef; /** The table's page is open to change its fields: each column has its design menu. */ editing?: boolean }) {
  const fields = [...table.fields].sort((a, b) => a.position - b.position);
  const rights = rightsOf(table);
  const phone = usePhone();
  // On a phone the pinned first cell is the record's link, so it shows the field the record is named by.
  const nameField = phone ? recordNameField(table) : null;
  const columns = nameField ? [nameField, ...fields.filter((f) => f.id !== nameField.id)] : fields;
  const navigate = useNavigate();
  const [sort, setSort] = useState<Sort>({ fieldId: 'id', dir: 'asc' });
  // A field that was just deleted can't be sorted by any more.
  const activeSort: Sort = sort.fieldId === 'id' || fields.some((f) => f.id === sort.fieldId) ? sort : { fieldId: 'id', dir: 'asc' };
  const list = useRecords(table.id, activeSort);
  // The records ticked, kept while the page stays open; sorting and paging leave them as they are.
  const selection = useSelection();

  const [errors, setErrors] = useState<CellErrors>({});
  // Cells whose last save failed, newest last. They stay marked, and the alert stays, until each is saved or the grid reloads.
  const [failed, setFailed] = useState<Record<string, Failure>>({});
  // Records that met a version conflict: none of their cells takes input or sends anything until Reload.
  const [locked, setLocked] = useState<ReadonlySet<string>>(new Set());
  const lockedRef = useRef(locked);
  // Bumped on a full Reload so every cell starts again from what the server holds.
  const [generation, setGeneration] = useState(0);
  const generationRef = useRef(generation);
  // Bumped for the cells a scoped Reload replaced, so just those start again from what the server holds.
  const [resets, setResets] = useState<Record<string, number>>({});
  const resetsRef = useRef(resets);
  const wrap = useRef<HTMLDivElement>(null);
  // How many saves of each cell are out (sent or waiting their turn, not yet answered) since the cell last started again.
  const [out, setOut] = useState<Record<string, number>>({});
  const outRef = useRef(out);
  // Set when a refresh no longer held a record that had typed values, which were then dropped with it.
  const [goneNotice, setGoneNotice] = useState(false);
  // Edits to one record go one after another, each with the version the one before returned.
  const queues = useRef(new Map<string, Promise<unknown>>());
  const versions = useRef(new Map<string, number>());
  // The newest copy of each record a save from the grid returned: what the page had read before the next edit of it.
  const lastSaved = useRef(new Map<string, RecordDto>());
  const [unsaved, setUnsaved] = useState<Record<string, Unsaved>>({});
  const commits = useRef(new Map<string, number>());
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  // What each cell showed when the person began changing it (typing in it, or choosing or committing a value), or, once a
  // save of theirs from it came back while more of theirs was still to go, what that save left in it. Kept while the cell
  // holds something of theirs no save has confirmed; nothing from it is sent over a value other than this.
  const seen = useRef(new Map<string, CellValue>());
  // Cells whose box holds typing not yet committed.
  const typing = useRef(new Set<string>());
  // The words of the refusal a record's save was sent again past, and the version the grid's own saves have carried the
  // record to since: a later send found to be over a change the person has not seen is refused with these words while the
  // grid's copy is that version, and with the standing words once anything else has changed the record.
  const movedBy = useRef(new Map<string, { words: string; version: number }>());
  // The records as last drawn, by id.
  const drawn = useRef(new Map<string, RecordDto>());
  const failureCount = useRef(0);
  // The newest failure the retry alert has told.
  const retryShown = useRef(0);
  // What each cell is told about its failure, one object per failure (and per whether a save is out) so the cell sees a
  // repeat as new.
  const shownFailures = useRef(new WeakMap<Failure, Map<boolean, { retry: boolean; saving: boolean }>>());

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

  /** Sets or clears a cell's failure; a failure set is counted as the grid's newest. */
  function setCellFailure(recordId: string, fieldId: string, failure: Omit<Failure, 'n'> | undefined) {
    const counted = failure ? ({ ...failure, n: (failureCount.current += 1) } as Failure) : undefined;
    setFailed((all) => {
      const { [cellKey(recordId, fieldId)]: _old, ...rest } = all;
      return counted ? { ...rest, [cellKey(recordId, fieldId)]: counted } : rest;
    });
  }

  /** Changes the unsaved values at once, so what follows in the same turn sees the change. */
  function changeUnsaved(change: (all: Record<string, Unsaved>) => Record<string, Unsaved>) {
    unsavedRef.current = change(unsavedRef.current);
    setUnsaved(unsavedRef.current);
  }

  /** The newest copy of a record the grid holds: as drawn, as a save from it returned, or as given. */
  function newestOf(record: RecordDto): RecordDto {
    return [drawn.current.get(record.id), lastSaved.current.get(record.id)]
      .reduce<RecordDto>((best, r) => (r && r.version > best.version ? r : best), record);
  }

  /** The person begins changing a cell: what it shows now is what they saw, unless they have been changing it already. */
  function began(record: RecordDto, field: FieldDef) {
    const key = cellKey(record.id, field.id);
    if (!seen.current.has(key)) seen.current.set(key, unsavedRef.current[key]?.value ?? record.values[field.id] ?? null);
  }

  /** Forgets what a cell showed once it holds nothing of the person's: no typing, no unsaved value, no save out. */
  function settle(key: string) {
    if (!typing.current.has(key) && !unsavedRef.current[key] && !isOut(key)) seen.current.delete(key);
  }

  function typingIn(record: RecordDto, field: FieldDef, now: boolean) {
    const key = cellKey(record.id, field.id);
    if (now) {
      began(record, field);
      typing.current.add(key);
    } else {
      typing.current.delete(key);
      settle(key);
    }
  }

  /** The fields of a record the person has changed and no save has confirmed: unsaved, out, or being typed in. */
  function touchedFields(recordId: string): string[] {
    const keys = new Set([...Object.keys(unsavedRef.current), ...Object.keys(outRef.current), ...typing.current]);
    return fields.map((f) => f.id).filter((fieldId) => keys.has(cellKey(recordId, fieldId)));
  }

  /**
   * Which start of the cell a save belongs to: it changes when the cell is replaced by a Reload. An answer to a save from an
   * earlier start changes nothing in the cell.
   */
  function startOf(key: string) {
    return `${generationRef.current}:${resetsRef.current[key] ?? 0}`;
  }

  function countOut(key: string, change: 1 | -1) {
    const next = { ...outRef.current, [key]: (outRef.current[key] ?? 0) + change };
    if (next[key] === 0) delete next[key];
    outRef.current = next;
    setOut(next);
  }

  const isOut = (key: string) => (outRef.current[key] ?? 0) > 0;

  function lock(recordId: string) {
    lockedRef.current = new Set(lockedRef.current).add(recordId);
    setLocked(lockedRef.current);
  }

  /**
   * Commits a value from a cell and sends it after the record's earlier saves. `again` is set when the value is the cell's
   * unsaved value sent once more; only then does a refusal count towards the same refusal twice in a row.
   */
  function save(record: RecordDto, field: FieldDef, value: CellValue, again = false) {
    const key = cellKey(record.id, field.id);
    began(record, field);
    typing.current.delete(key);
    const seq = (commits.current.get(key) ?? 0) + 1;
    commits.current.set(key, seq);
    changeUnsaved((all) => ({ ...all, [key]: { seq, value } }));
    // After a conflict nothing is sent for this record until Reload. A cell being typed in when the record locked hands
    // over its text here, so it stays on screen and marked with the record's other unsaved values.
    if (lockedRef.current.has(record.id)) return;
    const start = startOf(key);
    const current = () => startOf(key) === start;
    countOut(key, 1);
    const run = async () => {
      // A Reload that replaced the cell while this save waited its turn replaced its value too; it is not sent.
      if (!current()) return;
      // A conflict met by an earlier save of this record stops this one; its value stays on screen, marked, until Reload.
      if (lockedRef.current.has(record.id)) {
        countOut(key, -1);
        return;
      }
      const version = Math.max(versions.current.get(record.id) ?? 0, record.version);
      const read = newestOf(record);
      // What the cell showed before the person changed it; a value the grid has since learned of in its place is one they
      // have not seen, so nothing is sent over it.
      const before = (fieldId: string) => (seen.current.has(cellKey(record.id, fieldId)) ? seen.current.get(cellKey(record.id, fieldId)) ?? null : read.values[fieldId] ?? null);
      if (!sameAsSent(before(field.id), read.values[field.id] ?? null)) {
        countOut(key, -1);
        lock(record.id);
        const moved = movedBy.current.get(record.id);
        setCellFailure(record.id, field.id, { kind: 'conflict', message: moved?.version === read.version ? moved.words : RECORD_CHANGED, seq });
        return;
      }
      let sentAt = version;
      const send = (at: number) => {
        sentAt = at;
        return list.update(record.id, at, { [field.id]: toWire(value) });
      };
      try {
        // Refused because the record changed since it was read (an automation's change after the last save, say): sent
        // once more under the new version when every field of the line the person has changed still holds what the grid
        // showed before they changed it.
        const saved = await send(version).catch((refusal: unknown) => {
          const changed = [...new Set([field.id, ...touchedFields(record.id)])];
          const shown = Object.fromEntries(changed.map((fieldId) => [fieldId, before(fieldId)]));
          return sendAgainIfUntouched(refusal, version, shown, changed, () => fetchRecord(table.id, record.id), async (at) => {
            const again = await send(at);
            if (refusal instanceof Error) movedBy.current.set(record.id, { words: refusal.message, version: again.version });
            return again;
          });
        });
        const moved = movedBy.current.get(record.id);
        if (moved && moved.version === sentAt) moved.version = saved.version;
        // The server saved it, so its version counts for the record's next save even when the cell was replaced since.
        versions.current.set(record.id, Math.max(versions.current.get(record.id) ?? 0, saved.version));
        if (saved.version > (lastSaved.current.get(record.id)?.version ?? 0)) lastSaved.current.set(record.id, saved);
        if (!current()) return;
        countOut(key, -1);
        setGoneNotice(false);
        // Only the save for the cell's latest commit confirms it.
        changeUnsaved((all) => {
          if (all[key]?.seq !== seq) return all;
          const { [key]: _done, ...rest } = all;
          return rest;
        });
        // The person's own value is what the cell now holds as saved; with more of theirs still to go, it is what they saw.
        if (seen.current.has(key)) seen.current.set(key, saved.values[field.id] ?? null);
        settle(key);
        setCellError(record.id, field.id, undefined);
        setCellFailure(record.id, field.id, undefined);
      } catch (err) {
        // The cell was replaced by a Reload after this save was sent: what it typed is gone, and so is its answer.
        if (!current()) return;
        countOut(key, -1);
        const previous = failedRef.current[key];
        const failure = saveFailure(err, [field.id], again && previous ? previous : null);
        if (failure.kind === 'fields') {
          setCellError(record.id, field.id, failure.fields[field.id]);
          setCellFailure(record.id, field.id, undefined);
          return;
        }
        if (failure.kind === 'conflict') lock(record.id);
        setCellFailure(record.id, field.id, { ...failure, seq });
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
   * Does nothing while a save of the cell is still on its way, so leaving the cell and pressing Try saving again send it once.
   */
  function retry(record: RecordDto, field: FieldDef) {
    const key = cellKey(record.id, field.id);
    const failure = failedRef.current[key];
    const pending = unsavedRef.current[key];
    if (!failure || !maySendAgain(failure) || lockedRef.current.has(record.id) || !pending || failure.seq !== commits.current.get(key) || isOut(key)) return;
    save(record, field, pending.value, true);
  }

  /**
   * Escape in a cell: drops its unsaved value, its message and its failure, so it shows the saved value and follows changes
   * made elsewhere again. In a locked record, or while a save of the cell is out, the value stays: only the box is put back.
   * Returns whether the value was dropped.
   */
  function discard(record: RecordDto, field: FieldDef): boolean {
    const key = cellKey(record.id, field.id);
    if (lockedRef.current.has(record.id) || isOut(key)) return false;
    changeUnsaved((all) => without(all, new Set([key])));
    settle(key);
    setCellError(record.id, field.id, undefined);
    setCellFailure(record.id, field.id, undefined);
    return true;
  }

  function shownFailure(failure: Failure, saving: boolean): { retry: boolean; saving: boolean } {
    let both = shownFailures.current.get(failure);
    if (!both) {
      both = new Map();
      shownFailures.current.set(failure, both);
    }
    let shown = both.get(saving);
    if (!shown) {
      shown = { retry: maySendAgain(failure), saving };
      both.set(saving, shown);
    }
    return shown;
  }

  const recordPath = (record: RecordDto) => `/tables/${table.id}/records/${record.id}`;

  /** On a phone a tap anywhere in a row opens its record; links and buttons keep their own meaning. */
  function openFromRow(e: MouseEvent<HTMLTableRowElement>, record: RecordDto) {
    if (e.defaultPrevented) return;
    if (e.target instanceof Element && e.target.closest('a, button, input, label')) return;
    navigate(recordPath(record));
  }

  /**
   * Fetches the records again and replaces only the given cells, and every cell of the given records, with what the server
   * holds. Every other cell keeps its unsaved value, its mark and its failure.
   */
  async function reloadOnly(cells: ReadonlySet<string>, reloaded: ReadonlySet<string>) {
    let listed: Set<string>;
    try {
      listed = await list.refresh();
    } catch {
      return; // the failed fetch is shown above the grid; nothing is replaced
    }
    // A record the fresh list no longer holds is gone from this view: its typed values, failures and alerts go with it.
    const tracked = [...Object.keys(unsavedRef.current), ...Object.keys(failedRef.current)].map(recordOf);
    const gone = new Set([...tracked, ...lockedRef.current].filter((id) => !listed.has(id)));
    setGoneNotice(Object.keys(unsavedRef.current).some((key) => gone.has(recordOf(key))));
    const records = new Set([...reloaded, ...gone]);
    const keys = new Set(cells);
    for (const id of records) for (const field of fields) keys.add(cellKey(id, field.id));
    for (const key of Object.keys(unsavedRef.current)) if (records.has(recordOf(key))) keys.add(key);
    for (const key of Object.keys(failedRef.current)) if (records.has(recordOf(key))) keys.add(key);
    changeUnsaved((all) => without(all, keys));
    for (const key of keys) {
      seen.current.delete(key);
      typing.current.delete(key);
    }
    for (const id of records) movedBy.current.delete(id);
    setFailed((all) => without(all, keys));
    setErrors((all) => Object.fromEntries(Object.entries(all).map(([id, mine]) => [id, Object.fromEntries(Object.entries(mine).filter(([fieldId]) => !keys.has(cellKey(id, fieldId))))])));
    for (const id of records) {
      versions.current.delete(id);
      lastSaved.current.delete(id);
    }
    lockedRef.current = new Set([...lockedRef.current].filter((id) => !records.has(id)));
    setLocked(lockedRef.current);
    // The replaced cells start again: answers to saves sent before now change nothing in them, and none of theirs is out.
    const nextResets = { ...resetsRef.current };
    for (const key of keys) nextResets[key] = (nextResets[key] ?? 0) + 1;
    resetsRef.current = nextResets;
    setResets(nextResets);
    outRef.current = without(outRef.current, keys);
    setOut(outRef.current);
  }

  /** Starts the whole grid again from the first page, when nothing could be loaded. */
  async function reload() {
    setGoneNotice(false);
    setFailed({});
    lockedRef.current = new Set();
    setLocked(lockedRef.current);
    setErrors({});
    changeUnsaved(() => ({}));
    seen.current.clear();
    typing.current.clear();
    movedBy.current.clear();
    versions.current.clear();
    lastSaved.current.clear();
    // Every cell starts again: answers to saves sent before now change nothing, and none is out.
    generationRef.current += 1;
    outRef.current = {};
    setOut({});
    await list.reload();
    setGeneration(generationRef.current);
  }

  drawn.current = new Map(list.records.map((r) => [r.id, r]));
  const loadFailure = list.error && list.records.length === 0 ? list.error.message : null;
  // A record's name in a message: what it is named by, or its place in the list. Alerts only name records on screen.
  const onScreen = new Set(list.records.map((r) => r.id));
  const nameOf = (recordId: string) => {
    const index = list.records.findIndex((r) => r.id === recordId);
    return list.records[index]?.label || `Record ${index + 1}`;
  };
  const fieldName = (key: string) => fields.find((f) => cellKey(recordOf(key), f.id) === key)?.name ?? '';
  const lockedIds = list.records.map((r) => r.id).filter((id) => locked.has(id));
  // Who changed each locked record, in the server's words when they say more than that someone else did (an automation).
  const conflictWords = (recordId: string) => {
    const words = Object.entries(failed).find(([key, f]) => recordOf(key) === recordId && f.kind === 'conflict')?.[1].message;
    return words === undefined || words === RECORD_CHANGED ? null : words;
  };
  const byOthers = lockedIds.filter((id) => conflictWords(id) === null);
  const told = [...new Set(lockedIds.map(conflictWords).filter((w): w is string => w !== null))];
  const lockedAlert = lockedIds.length > 0
    ? [
      ...(byOthers.length > 0 ? [`${listNames(byOthers.map(nameOf))} ${byOthers.length > 1 ? 'were' : 'was'} changed by someone else.`] : []),
      ...told.map((words) => `${listNames(lockedIds.filter((id) => conflictWords(id) === words).map(nameOf))}: ${words}`),
      `Reload shows the saved values; what you typed in ${lockedIds.length > 1 ? 'those records' : 'that record'} will be replaced.`,
    ].join(' ')
    : null;
  // Failures outside locked records: one refused the same way twice offers to replace just its cell, the rest are retried.
  const outside = Object.entries(failed).filter(([key]) => onScreen.has(recordOf(key)) && !locked.has(recordOf(key)));
  const stuckKeys = outside.filter(([, f]) => f.kind === 'refused' && f.stuck).map(([key]) => key);
  const stuckLatest = outside.filter(([, f]) => f.kind === 'refused' && f.stuck).at(-1)?.[1];
  const stuckAlert = stuckLatest
    ? `${stuckLatest.message} Reload shows the saved ${stuckKeys.length > 1 ? 'values' : 'value'} of ${listNames(stuckKeys.map((key) => `${fieldName(key)} in ${nameOf(recordOf(key))}`))}; what you typed there will be replaced.`
    : null;
  const retrying = outside.filter(([, f]) => !(f.kind === 'refused' && f.stuck)).map(([, f]) => f);
  const retryLatest = retrying.at(-1);
  // Keyed on the newest failure it has told, so the same words for another cell, or for the same cell again, are a fresh
  // alert, and an older failure left once a newer one is saved is not said again.
  retryShown.current = Math.max(retryShown.current, ...retrying.map((f) => f.n));
  const retryKey = String(retryShown.current);
  const loadMoreFailure = list.error && list.records.length > 0 ? list.error.message : null;

  // Ticking is offered where there is something to do with the ticked records.
  const ticking = rights.delete || rights.export || (rights.change && fields.some((f) => changesInBulk(f) && mayWrite(rights, f.id)));
  const shown = list.records.map((r) => r.id);
  const names = tickNames(list.records);

  // Person cells pick from the app's people; the grid, not each cell, says while they are read and why they could not be.
  const picksPeople = !phone && fields.some((f) => f.type === 'user' && mayWrite(rights, f.id));

  if (fields.length === 0) return <p className="hint">{rights.design && editing ? NO_FIELDS : NO_FIELDS_SEEN}</p>;

  return (
    // A person field's cells pick from the people of the table's app.
    <AppScope.Provider value={table.appId}>
      <div ref={wrap} className="grid-wrap">
        {lockedAlert ? (
          <div role="alert" className="form-alert grid-alert">
            <span>{lockedAlert}</span>
            <button type="button" onClick={() => void reloadOnly(new Set(), new Set(lockedIds))}>Reload</button>
          </div>
        ) : null}
        {stuckAlert ? (
          <div role="alert" className="form-alert grid-alert">
            <span>{stuckAlert}</span>
            <button type="button" onClick={() => void reloadOnly(new Set(stuckKeys), new Set())}>Reload</button>
          </div>
        ) : null}
        {retryLatest ? <div key={retryKey} role="alert" className="form-alert grid-alert"><span>{retryLatest.message}</span></div> : null}
        {goneNotice ? (
          <div role="status" className="hint grid-alert">
            <span>A record you were changing is no longer in this list.</span>
            <button type="button" onClick={() => setGoneNotice(false)}>Dismiss</button>
          </div>
        ) : null}
        {loadFailure ? (
          <div role="alert" className="form-alert grid-alert">
            <span>{loadFailure}</span>
            <button type="button" onClick={() => void reload()}>Reload</button>
          </div>
        ) : null}
        {loadMoreFailure ? <p role="alert" className="form-alert">{loadMoreFailure}</p> : null}
        {/* Once the people come after Try again, focus goes to the first person cell. */}
        {picksPeople ? (
          <PeopleNotice appId={table.appId} className="grid-people"
            onRead={() => wrap.current?.querySelector<HTMLSelectElement>('.person-picker select')?.focus()} />
        ) : null}

        {ticking ? <SelectionBar table={table} selection={selection} shown={shown} columns={columns.map((f) => f.id)} /> : null}

        <div className="grid-scroll">
          <table className="grid">
            <thead>
              <tr>
                {ticking ? <th scope="col" className="select-col"><HeadTick state={selection.stateOf(shown)} onToggle={() => selection.toggleAll(shown)} /></th> : null}
                {phone ? null : <th scope="col" className="open-col"><span className="sr-only">Open</span></th>}
                {columns.map((field, i) => {
                  const active = activeSort.fieldId === field.id;
                  return (
                    <th key={field.id} scope="col" className={i === 0 ? 'pin' : undefined} aria-sort={active ? (activeSort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      <div className="head">
                        {/* Records are not sorted by their files. */}
                        {field.type === 'attachment' ? <span className="head-name head-plain">{field.name}</span> : (
                          <button type="button" className="sort" aria-label={`Sort by ${field.name}`} onClick={() => sortBy(field)}>
                            <span className="head-name">{field.name}</span>
                            {active ? <span aria-hidden="true">{activeSort.dir === 'asc' ? ' ▲' : ' ▼'}</span> : null}
                          </button>
                        )}
                        {rights.design && editing ? <FieldMenu field={field} table={table} /> : null}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody key={generation}>
              {list.records.map((record, index) => (
                <tr key={record.id} className={phone ? 'tappable' : undefined} onClick={phone ? (e) => openFromRow(e, record) : undefined}>
                  {ticking ? (
                    <td className="select-col">
                      <RowTick name={names.get(record.id) ?? record.id} checked={selection.has(record.id)} onToggle={(range) => selection.toggle(record.id, shown, range && !phone)} />
                    </td>
                  ) : null}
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
                    if (field.type === 'attachment') {
                      // Shown, never changed here: on a desktop the files are a link to the record, on a phone the row is.
                      return (
                        <td key={field.id} className={i === 0 ? 'pin files' : 'files'}>
                          <AttachmentCell files={filesOf(value)} to={phone ? null : recordPath(record)} label={`${field.name} for record ${index + 1}`} />
                        </td>
                      );
                    }
                    if (phone) return <td key={field.id}>{displayText(value, field)}</td>;
                    // A field the reader may not change is its value as text, as a calculated field's is.
                    if (isCalculated(field) || !mayWrite(rights, field.id)) return <td key={field.id} className={i === 0 ? 'pin calc' : 'calc'}>{displayText(value, field)}</td>;
                    const failure = failed[key];
                    const isLocked = locked.has(record.id);
                    // In a locked record every value no save confirmed stays marked, whether its own save failed or never went.
                    const marked = failure !== undefined || (isLocked && pending !== undefined);
                    return (
                      <td key={field.id} className={i === 0 ? 'pin' : undefined}>
                        <CellEditor
                          key={resets[key] ?? 0}
                          field={field}
                          value={value}
                          error={errors[record.id]?.[field.id] ?? (marked ? NOT_SAVED : undefined)}
                          failure={failure && !isLocked ? shownFailure(failure, (out[key] ?? 0) > 0) : undefined}
                          locked={isLocked}
                          label={`${field.name} for record ${index + 1}`}
                          onCommit={(v) => save(record, field, v)}
                          onRetry={() => retry(record, field)}
                          onDiscard={() => discard(record, field)}
                          onTyping={(now) => typingIn(record, field, now)}
                          quiet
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
        {!list.isPending && !list.error && list.records.length === 0 ? <p className="hint">{rights.ruled ? NO_RECORDS_RULED : !rights.add ? NO_RECORDS_SEEN : rights.design ? NO_RECORDS : NO_RECORDS_ADD}</p> : null}
        {list.hasMore ? (
          <button type="button" className="load-more" disabled={list.isLoadingMore} onClick={list.loadMore}>Load more</button>
        ) : null}
      </div>
    </AppScope.Provider>
  );
}
