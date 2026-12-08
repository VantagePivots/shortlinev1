import { checkImport, runImport, setImportSource } from './api';

/** Each of these reads a whole file on the server, so each waits longer than the thirty seconds a request usually does. */
const calls: [string, () => Promise<unknown>][] = [
  ['the check', () => checkImport('imp1', { match: [], sourceVersion: 1 } as never)],
  ['the run', () => runImport('imp1', { ready: 1, sourceVersion: 1 } as never)],
  ['reading the file again', () => setImportSource('imp1', { format: 'csv' } as never)],
];

test.each(calls)('%s waits past thirty seconds for its answer and gives up after five minutes', async (_name, send) => {
  vi.useFakeTimers();
  try {
    fetchMock.mockResponse(() => new Promise(() => {}));
    const out = send().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(299_999);
    let settled = false;
    void out.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await out).toMatchObject({ status: 0 });
  } finally {
    vi.useRealTimers();
  }
});
