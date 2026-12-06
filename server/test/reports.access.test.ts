import type { Action } from '../src/access/authorize.js';
import {
  createReport, deleteReport, listAppReports, listReports, previewReport, readReport, reorderReports, runReport, updateReport,
} from '../src/reports/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list } from './reporting.js';

// Every decision `authorize` is asked for is recorded; `refuse` makes it refuse one action.
const access = vi.hoisted(() => ({ asked: [] as [string, string | null][], refuse: null as string | null }));
vi.mock('../src/access/authorize.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/access/authorize.js')>();
  return {
    ...real,
    authorize: async (...args: Parameters<typeof real.authorize>) => {
      const [, action, tableId] = args;
      access.asked.push([action, tableId]);
      const decision = await real.authorize(...args);
      return action === access.refuse ? { ...decision, allowed: false } : decision;
    },
  };
});

const makeHarness = trackHarnesses();

afterEach(() => {
  access.asked = [];
  access.refuse = null;
});

test('each report call asks for the decision it needs on its own table, and an id not found is answered before any is asked', async () => {
  const w = await buildWorkshop(makeHarness);
  const input = { name: 'Titles', ...list({ columns: [w.f.title] }) };
  const { name: _name, ...body } = input;
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, input);
  const t = w.workOrders.id;
  const calls: [string, Action, string | null, () => Promise<unknown>][] = [
    ['list', 'view', t, () => listReports(w.h.pool, w.ctx, t)],
    ['app list', 'view', null, () => listAppReports(w.h.pool, w.ctx)],
    ['read', 'view', t, () => readReport(w.h.pool, w.store, w.ctx, made.id)],
    ['run', 'view', t, () => runReport(w.h.pool, w.store, w.ctx, made.id, 1)],
    ['reorder', 'design', t, () => reorderReports(w.h.pool, w.ctx, t, { ids: [made.id] })],
    ['create', 'design', t, () => createReport(w.h.pool, w.store, w.ctx, t, { ...input, name: 'Another' })],
    ['update', 'design', t, () => updateReport(w.h.pool, w.store, w.ctx, made.id, { ...input, version: 1 })],
    ['preview', 'design', t, () => previewReport(w.h.pool, w.store, w.ctx, t, body, 1)],
    ['delete', 'design', t, () => deleteReport(w.h.pool, w.ctx, made.id)],
  ];
  // Refused: the call answers forbidden, having asked for that decision first.
  for (const [what, action, tableId, call] of calls) {
    access.asked = [];
    access.refuse = action;
    await expect(call(), what).rejects.toMatchObject({ code: 'forbidden' });
    expect(access.asked, what).toEqual([[action, tableId]]);
  }
  // Allowed: the first decision the call asks for is the one it needs; the record store asks for its own after it.
  access.refuse = null;
  for (const [what, action, tableId, call] of calls) {
    access.asked = [];
    await call();
    expect(access.asked[0], what).toEqual([action, tableId]);
  }
  // An id that names nothing is not found before any decision is asked.
  const nobody = crypto.randomUUID();
  for (const call of [
    () => listReports(w.h.pool, w.ctx, nobody), () => readReport(w.h.pool, w.store, w.ctx, nobody), () => runReport(w.h.pool, w.store, w.ctx, nobody, 1),
    () => createReport(w.h.pool, w.store, w.ctx, nobody, input), () => updateReport(w.h.pool, w.store, w.ctx, nobody, { ...input, version: 1 }),
    () => reorderReports(w.h.pool, w.ctx, nobody, { ids: [] }), () => previewReport(w.h.pool, w.store, w.ctx, nobody, body, 1),
    () => deleteReport(w.h.pool, w.ctx, nobody), () => readReport(w.h.pool, w.store, w.ctx, 'not-a-uuid'),
  ]) {
    access.asked = [];
    access.refuse = 'view';
    await expect(call()).rejects.toMatchObject({ code: 'not_found' });
    expect(access.asked).toEqual([]);
  }
});
