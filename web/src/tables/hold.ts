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

/**
 * As `holdProps`, for a tick box. Its click is not cancelled: a cancelled click on a tick box leaves it showing the other
 * state while the page still holds the first. The click and a Space press reach the box's change handler, which must take
 * nothing while `held`; the box then shows again what the page holds. Other keys but Tab do nothing. Empty when `held` is
 * false.
 */
export function holdTick(held: boolean) {
  return held ? {
    'aria-disabled': true as const,
    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => { if (e.key !== 'Tab' && e.key !== ' ') e.preventDefault(); },
  } : {};
}
