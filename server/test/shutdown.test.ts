import { EventEmitter } from 'node:events';
import { HARD_STOP_MS, stopOnSignals } from '../src/shutdown.js';

/** A promise the test resolves when it chooses. */
function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release: () => release() };
}

/** The parts of a server, each held until the test lets it finish, and what was done to them in order. */
function parts() {
  const done: string[] = [];
  const sweep = gate();
  const requests = gate();
  const exited = gate();
  const logged: string[] = [];
  return {
    done, sweep, requests, exited, logged,
    parts: {
      sweeper: { stop: async () => { done.push('sweeper stopping'); await sweep.held; done.push('sweeper stopped'); } },
      server: { close: async () => { done.push('server closing'); await requests.held; done.push('server closed'); } },
      pool: { end: async () => { done.push('pool ended'); } },
      log: { info: (m: string) => { logged.push(m); }, error: (m: string) => { logged.push(m); } },
      exit: (code: number) => { done.push(`exit ${code}`); exited.release(); },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('a stop signal stops the sweeper and the server together, and ends the pool only once both are done', async () => {
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, p.parts);
  signals.emit('SIGTERM', 'SIGTERM');
  await Promise.resolve();
  expect(p.done).toEqual(['sweeper stopping', 'server closing']);
  p.requests.release();
  await vi.waitFor(() => expect(p.done).toContain('server closed'));
  expect(p.done).not.toContain('pool ended');
  p.sweep.release();
  await p.exited.held;
  expect(p.done).toEqual(['sweeper stopping', 'server closing', 'server closed', 'sweeper stopped', 'pool ended', 'exit 0']);
  expect(p.logged).toEqual(['SIGTERM received, stopping']);
});

test('a second signal ends the process at once', async () => {
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, p.parts);
  signals.emit('SIGINT', 'SIGINT');
  signals.emit('SIGINT', 'SIGINT');
  await p.exited.held;
  expect(p.done).toEqual(['sweeper stopping', 'server closing', 'exit 1']);
  expect(p.logged).toEqual(['SIGINT received, stopping', 'SIGINT received again, stopping at once']);
});

test('a stop that is still waiting at the hard stop ends the process, saying what it waited for', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, p.parts);
  signals.emit('SIGTERM', 'SIGTERM');
  vi.advanceTimersByTime(HARD_STOP_MS - 1);
  expect(p.done).not.toContain('exit 1');
  vi.advanceTimersByTime(1);
  expect(p.done.at(-1)).toBe('exit 1');
  expect(p.logged.at(-1)).toBe('Stopped after 25 s still waiting for the file sweep and open requests');
  // What it names is what is still going: here only the sweep, once the requests are done.
  const q = parts();
  const again = new EventEmitter();
  stopOnSignals(again, q.parts);
  again.emit('SIGTERM', 'SIGTERM');
  q.requests.release();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(q.done).toContain('server closed');
  vi.advanceTimersByTime(HARD_STOP_MS);
  expect(q.logged.at(-1)).toBe('Stopped after 25 s still waiting for the file sweep');
  p.sweep.release();
  p.requests.release();
  q.sweep.release();
});

test('the hard stop never keeps the process up, and a stop that finishes clears it', async () => {
  const timeouts = vi.spyOn(globalThis, 'setTimeout');
  const clears = vi.spyOn(globalThis, 'clearTimeout');
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, p.parts);
  signals.emit('SIGTERM', 'SIGTERM');
  const timer = timeouts.mock.results.find((r, i) => timeouts.mock.calls[i]![1] === HARD_STOP_MS)!.value as NodeJS.Timeout;
  expect(timer.hasRef()).toBe(false);
  p.sweep.release();
  p.requests.release();
  await p.exited.held;
  expect(clears).toHaveBeenCalledWith(timer);
  expect(p.done.at(-1)).toBe('exit 0');
});

test('a server that fails to close still waits for the sweep, the pool is still ended, and the process ends with 1', async () => {
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, {
    ...p.parts,
    server: { close: async () => { p.done.push('server closing'); throw new Error('an onClose hook failed'); } },
    pool: { end: async () => { p.done.push('pool ended'); } },
  });
  signals.emit('SIGTERM', 'SIGTERM');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  // The close has failed; the sweep's batch is still going, and nothing goes on without it.
  expect(p.done).toEqual(['sweeper stopping', 'server closing']);
  p.sweep.release();
  await p.exited.held;
  expect(p.done).toEqual(['sweeper stopping', 'server closing', 'sweeper stopped', 'pool ended', 'exit 1']);
  expect(p.logged).toEqual(['SIGTERM received, stopping', 'Stopping the server failed: an onClose hook failed']);
});

test('a pool that fails to end says so, clears the hard stop and ends the process with 1', async () => {
  const clears = vi.spyOn(globalThis, 'clearTimeout');
  const timeouts = vi.spyOn(globalThis, 'setTimeout');
  const signals = new EventEmitter();
  const p = parts();
  stopOnSignals(signals, { ...p.parts, pool: { end: async () => { throw new Error('the pool is already closed'); } } });
  signals.emit('SIGTERM', 'SIGTERM');
  const timer = timeouts.mock.results.find((r, i) => timeouts.mock.calls[i]![1] === HARD_STOP_MS)!.value as NodeJS.Timeout;
  p.sweep.release();
  p.requests.release();
  await p.exited.held;
  expect(p.done.at(-1)).toBe('exit 1');
  expect(p.logged.at(-1)).toBe('Stopping the database pool failed: the pool is already closed');
  expect(clears).toHaveBeenCalledWith(timer);
});

test('other work of the process is stopped with the sweeper and the server, and the pool is ended only once it has stopped', async () => {
  const signals = new EventEmitter();
  const p = parts();
  const work = gate();
  stopOnSignals(signals, { ...p.parts, others: [{ what: 'the automations', stop: async () => { p.done.push('automations stopping'); await work.held; p.done.push('automations stopped'); } }] });
  signals.emit('SIGTERM', 'SIGTERM');
  await Promise.resolve();
  expect(p.done).toEqual(['sweeper stopping', 'server closing', 'automations stopping']);
  p.requests.release();
  p.sweep.release();
  await vi.waitFor(() => expect(p.done).toContain('sweeper stopped'));
  expect(p.done).not.toContain('pool ended');
  work.release();
  await p.exited.held;
  expect(p.done.slice(-3)).toEqual(['automations stopped', 'pool ended', 'exit 0']);
});

test('the hard stop names other work of the process still going, after the sweep and the requests', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const signals = new EventEmitter();
  const p = parts();
  const work = gate();
  stopOnSignals(signals, { ...p.parts, others: [{ what: 'the automations', stop: () => work.held }] });
  signals.emit('SIGTERM', 'SIGTERM');
  vi.advanceTimersByTime(HARD_STOP_MS);
  expect(p.logged.at(-1)).toBe('Stopped after 25 s still waiting for the file sweep, open requests and the automations');
  p.sweep.release();
  p.requests.release();
  work.release();
});
