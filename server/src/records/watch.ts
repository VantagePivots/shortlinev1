// What the record store asks of automations when a record is written. The store imports only this file.
import type { PoolClient } from '../db.js';

export type WriteEvent = 'added' | 'changed' | 'reaches';

/** An automation a record write may set off: its name, its trigger's kind, the fields a `changed` trigger watches (none: any), and its conditions as stored. */
export interface Watched { id: string; name: string; kind: WriteEvent; fieldIds: string[]; filter: unknown }

/** A run to queue. `judged` false: the automation's conditions did not fit its table, so it was not judged and its run will say so. */
export interface Fired { automationId: string; recordId: string; event: WriteEvent; judged: boolean; depth: number; causeRunId: string | null }

/** The run and the action that make a write: what the write is noted under, how deep its runs are, and the record its run is for. */
export interface WriteCause { runId: string; actionId: string; automationId: string; depth: number; forRecord: { tableId: string; recordId: string } | null }

export interface WriteWatcher {
  /** The automations of the table that are on and that a record write can set off, in the app's order. Asked before the write's transaction. */
  forTable(tableId: string): Promise<Watched[]>;
  /** Inside the write's transaction, once the record is written: queues a run for each of `fired` whose automation is still there and on. Answers how many it queued. */
  enqueue(c: PoolClient, appId: string, fired: Fired[]): Promise<number>;
  /** After a write's transaction committed with runs queued. */
  queued(): void;
  /** The record an earlier delivery of the same action wrote, or null. Asked before the write. */
  applied(cause: WriteCause): Promise<{ tableId: string; recordId: string } | null>;
  /** Inside the write's transaction, as its last statement: notes that the action of `cause` wrote this record. A unique violation means another delivery got there first. */
  noteEffect(c: PoolClient, cause: WriteCause, wrote: { tableId: string; recordId: string }): Promise<void>;
}
