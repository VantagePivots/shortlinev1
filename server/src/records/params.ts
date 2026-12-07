import type { SqlFragment } from '../access/authorize.js';

/** Collects bound parameters and hands out their `$n` positions. */
export class Params {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
  /** Turns a fragment's `?` placeholders into the next `$n` positions. */
  fragment(f: SqlFragment): string {
    let i = 0;
    const sql = f.sql.replace(/\?/g, () => {
      if (i >= f.params.length) throw new Error('record filter has more placeholders than params');
      return this.add(f.params[i++]);
    });
    if (i !== f.params.length) throw new Error('record filter has fewer placeholders than params');
    return `(${sql})`;
  }
}

/** Collects values as `Params` does and hands out `?` for each: what a `SqlFragment` is made with. */
export class Marks extends Params {
  override add(v: unknown): string {
    this.values.push(v);
    return '?';
  }
}
