import { useEffect, useRef } from 'react';
import type { TickState } from './selection';
import { namesWithNumbers } from './values';

const nothing = () => undefined;

/**
 * A row's tick box, named for assistive technology by the record: `Select Hydraulic leak`. The label round it is the
 * whole tap square (48 px on a phone), so a tap beside the box ticks it. `onToggle` is told whether Shift was held.
 */
export function RowTick({ name, checked, onToggle }: { name: string; checked: boolean; onToggle(range: boolean): void }) {
  return (
    <label className="tick-hit">
      <input type="checkbox" className="tick" aria-label={`Select ${name}`} checked={checked} onChange={nothing} onClick={(e) => onToggle(e.shiftKey)} />
    </label>
  );
}

/** The header's tick box: it ticks or unticks every row now shown, and shows the mixed state while only some are ticked. */
export function HeadTick({ state, onToggle, name = 'Select all records shown' }: { state: TickState; onToggle(): void; name?: string }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <label className="tick-hit">
      <input ref={box} type="checkbox" className="tick" aria-label={name} checked={state === 'all'} onChange={nothing} onClick={onToggle} />
    </label>
  );
}

/** What each record is called in the names of its tick box: its name (with its number when another has the same), or `Record 12` when it has none. */
export const tickNames = (records: readonly { id: string; label: string }[]): Map<string, string> =>
  namesWithNumbers(records.map((r) => ({ id: r.id, label: r.label || `Record ${r.id}` })));
