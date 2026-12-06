import type { KeyboardEvent } from 'react';

/**
 * Props that keep a list or tick box from changing while it keeps focus (a form while its save is out): it says it is
 * unavailable (`aria-disabled`, which unlike `disabled` keeps focus), a press does not change it, and only Tab moves on.
 * Empty when `held` is false.
 */
export function holdProps(held: boolean) {
  return held ? {
    'aria-disabled': true as const,
    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
    onClick: (e: { preventDefault(): void }) => e.preventDefault(),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => { if (e.key !== 'Tab') e.preventDefault(); },
  } : {};
}
