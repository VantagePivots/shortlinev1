import { createPool } from '../src/db.js';

const URL = process.env.TEST_DATABASE_URL ?? 'postgres://shortline:shortline@localhost:5432/shortline';

test('an error emitted on the pool is passed to the handler and does not throw', async () => {
  const seen: Error[] = [];
  const pool = createPool(URL, (err) => seen.push(err));
  try {
    const err = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', err)).not.toThrow();
    expect(seen).toEqual([err]);
  } finally {
    await pool.end();
  }
});

test('without a handler a pool error is written as one console line', async () => {
  const lines: unknown[][] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { lines.push(args); });
  const pool = createPool(URL);
  try {
    expect(() => pool.emit('error', new Error('connection reset'))).not.toThrow();
    expect(lines).toEqual([['Database connection error: connection reset']]);
  } finally {
    spy.mockRestore();
    await pool.end();
  }
});

test('a failing query still rejects its own promise', async () => {
  const pool = createPool(URL, () => undefined);
  try {
    await expect(pool.query('select * from no_such_table_here')).rejects.toMatchObject({ code: '42P01' });
  } finally {
    await pool.end();
  }
});
