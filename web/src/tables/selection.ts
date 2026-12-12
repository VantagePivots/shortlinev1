import { useRef, useState } from 'react';
import { BULK_LIMIT, SELECTION_FULL } from '@tabulary/shared/bulk';

/** The state a header tick box shows for the rows now shown. */
export type TickState = 'none' | 'some' | 'all';

export interface Selection {
  /** The ticked records' ids, in the order they were ticked. */
  readonly ids: ReadonlySet<string>;
  readonly count: number;
  /** Said once a 501st record was refused; gone with the next change. */
  readonly full: string | null;
  has(id: string): boolean;
  /** Ticks or unticks one row of `shown` (ids in the order the rows are drawn); with `range`, every row between the last one ticked and this one. */
  toggle(id: string, shown: readonly string[], range?: boolean): void;
  /** Ticks every row of `shown`, or, when all of them are ticked already, unticks them. */
  toggleAll(shown: readonly string[]): void;
  /** How many of `shown` are ticked, as the header box shows it. */
  stateOf(shown: readonly string[]): TickState;
  /** The ticked ids as a request sends them: those shown in the order shown, then those not shown in the order they were ticked. */
  ordered(shown: readonly string[]): string[];
  clear(): void;
}

/**
 * The records ticked on a page: a set of ids kept in the page, never in the address or on the server. It lives as long
 * as the component that holds it, so it survives sorting and paging and is gone when the page is left. At most
 * `BULK_LIMIT` records can be ticked; one more is refused and `full` says so.
 */
export function useSelection(): Selection {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const [full, setFull] = useState<string | null>(null);
  // The row ticked last, where a range begins. Kept as the page changes; a range needs it to be shown.
  const anchor = useRef<string | null>(null);
  // What the set holds now, so a second change in the same turn starts from the first.
  const held = useRef(ids);

  function put(next: Set<string>, refused: boolean) {
    held.current = next;
    setIds(next);
    setFull(refused ? SELECTION_FULL : null);
  }

  /** Ticks each of `more` that is not ticked, until the set holds `BULK_LIMIT`; whether any was refused. */
  function add(next: Set<string>, more: readonly string[]): boolean {
    let refused = false;
    for (const id of more) {
      if (next.has(id)) continue;
      if (next.size >= BULK_LIMIT) refused = true;
      else next.add(id);
    }
    return refused;
  }

  return {
    ids,
    count: ids.size,
    full,
    has: (id) => ids.has(id),
    toggle(id, shown, range = false) {
      const next = new Set(held.current);
      if (next.has(id)) {
        next.delete(id);
        anchor.current = id;
        put(next, false);
        return;
      }
      const from = range && anchor.current !== null ? shown.indexOf(anchor.current) : -1;
      const to = shown.indexOf(id);
      const run = from >= 0 && to >= 0 ? shown.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
      // The row clicked is the one that counts first when the run is more than fits.
      const refused = add(next, range && run.length > 1 ? [id, ...run.filter((r) => r !== id)] : [id]);
      anchor.current = id;
      put(next, refused);
    },
    toggleAll(shown) {
      const next = new Set(held.current);
      if (shown.length > 0 && shown.every((id) => next.has(id))) {
        for (const id of shown) next.delete(id);
        put(next, false);
        return;
      }
      const refused = add(next, shown);
      put(next, refused);
    },
    stateOf(shown) {
      const ticked = shown.filter((id) => ids.has(id)).length;
      return ticked === 0 ? 'none' : ticked === shown.length ? 'all' : 'some';
    },
    ordered(shown) {
      const here = shown.filter((id) => ids.has(id));
      const inShown = new Set(here);
      return [...here, ...[...ids].filter((id) => !inShown.has(id))];
    },
    clear() {
      anchor.current = null;
      if (held.current.size === 0 && full === null) return;
      put(new Set(), false);
    },
  };
}
