import type { AttachmentValue, FormDef } from '@shortline/shared';
import { todayIn } from '@shortline/shared/forms';
import { createForm, readForm } from '../src/forms/service.js';
import { createThroughForm, formValues, updateThroughForm } from '../src/forms/records.js';
import { RecordStore } from '../src/records/store.js';
import { authorize } from '../src/access/authorize.js';
import { addField, deleteField } from '../src/schema/service.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const loadCount = async (s: Hauling) => (await s.store.list(s.ctx, s.loads, {})).items.length;

async function withLoadEntry() {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s));
  const typed = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-100', [s.f.gross]: 80000, [s.f.tare]: 30000 };
  return { s, form, typed };
}

test('a hidden today default is the account\'s date at the moment of saving', async () => {
  const { s, form, typed } = await withLoadEntry();
  await s.h.pool.query(`update core.accounts set time_zone = 'Pacific/Kiritimati' where id = $1`, [s.ctx.accountId]);
  const zoneToday = async () => (await s.h.pool.query(`select core.formula_today('Pacific/Kiritimati')::text as d`)).rows[0].d as string;
  const before = await zoneToday();
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  const after = await zoneToday();
  expect([before, after]).toContain(saved.values[s.f.date]);
  expect(saved.values).toMatchObject({ [s.f.ticket]: 'T-100', [s.f.gross]: 80000, [s.f.tare]: 30000, [s.f.net]: 50000, [s.f.notes]: null,
    [s.f.unit]: { id: s.r.north.id, label: 'North 40' } });
});

test('values are taken only for the form\'s inputs', async () => {
  const { s, form, typed } = await withLoadEntry();
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [s.f.notes]: 'Wet', [s.f.date]: '2026-01-01', [s.f.net]: 1,
    'no-such-field': 'x' }), {
    [s.f.notes]: 'This field is not on this form', [s.f.date]: 'This field is not on this form',
    [s.f.net]: 'This field is not on this form', 'no-such-field': 'This field is not on this form' });
  expect(await loadCount(s)).toBe(0);
});

test('the form\'s own requirements are checked with the store\'s messages, all in one answer', async () => {
  const { s, form, typed } = await withLoadEntry();
  const { [s.f.gross]: _gross, [s.f.unit]: _unit, ...rest } = typed;
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...rest, [s.f.tare]: 'heavy' }), {
    [s.f.gross]: 'This field is required', [s.f.unit]: 'This field is required', [s.f.tare]: 'Enter a number' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [s.f.gross]: '  ' }), { [s.f.gross]: 'This field is required' });
  expect(await loadCount(s)).toBe(0);
});

test('a shown default is not applied by the server when the entry leaves the field empty', async () => {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'Notes', fields: [entry(s.f.unit), entry(s.f.truck),
    entry(s.f.notes, { default: 'Dry' }), entry(s.f.ticket, { hidden: true, default: 'T-0' })] });
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  expect([saved.values[s.f.notes], saved.values[s.f.ticket]]).toEqual([null, 'T-0']);
});

test('a hidden field whose default record is gone becomes an input', async () => {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'South', fields: [entry(s.f.unit, { hidden: true, default: s.r.south.id }),
    entry(s.f.truck), entry(s.f.ticket)] });
  const hidden = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.truck]: s.r.truck1.id });
  expect(hidden.values[s.f.unit]).toEqual({ id: s.r.south.id, label: 'South 80' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id }),
    { [s.f.unit]: 'This field is not on this form' });
  await s.store.delete(s.ctx, s.loads, hidden.id);
  await s.store.delete(s.ctx, s.units, s.r.south.id);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.truck]: s.r.truck1.id }), { [s.f.unit]: 'This field is required' });
  const asked = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  expect(asked.values[s.f.unit]).toEqual({ id: s.r.north.id, label: 'North 40' });
});

test('a change through a form sends only its inputs, checks what is sent, and keeps the version check', async () => {
  const { s, form, typed } = await withLoadEntry();
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [s.f.gross]: 81000 });
  expect([changed.version, changed.values[s.f.gross], changed.values[s.f.date]]).toEqual([2, 81000, saved.values[s.f.date]]);
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 2, { [s.f.gross]: null }), { [s.f.gross]: 'This field is required' });
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 2, { [s.f.date]: '2026-01-01' }), { [s.f.date]: 'This field is not on this form' });
  await expect(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 1, { [s.f.tare]: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
});

test('records through a form over HTTP; the default form and other accounts are not found', async () => {
  const { s, form, typed } = await withLoadEntry();
  const call = (cookie: string, method: 'POST' | 'PATCH', url: string, payload: object) => s.h.app.inject({ method, url, headers: { cookie }, payload });
  const created = await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { values: typed });
  expect([created.statusCode, created.json().values[s.f.ticket]]).toEqual([201, 'T-100']);
  const changed = await call(s.cookie, 'PATCH', `/api/forms/${form.id}/records/${created.json().id}`, { version: 1, values: { [s.f.tare]: 29000 } });
  expect([changed.statusCode, changed.json().values[s.f.net]]).toEqual([200, 51000]);
  const notOn = await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { values: { ...typed, [s.f.notes]: 'x' } });
  expect([notOn.statusCode, notOn.json().error.fields]).toEqual([422, { [s.f.notes]: 'This field is not on this form' }]);
  expect((await call(s.cookie, 'POST', '/api/forms/default/records', { values: typed })).statusCode).toBe(404);
  const stranger = (await s.h.signUpVerified()).cookie;
  expect((await call(stranger, 'POST', `/api/forms/${form.id}/records`, { values: typed })).statusCode).toBe(404);
  expect((await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { nothing: true })).json().error)
    .toEqual({ code: 'invalid', message: 'Some fields need attention' });
});

// ---- formValues, then saves through a form at their edges: changes, deletions, the routes' checks, dates and attachments ----

/** The Load entry form as `readForm` gives it, with the table. */
async function readLoadEntry() {
  const { s, form, typed } = await withLoadEntry();
  const read = await readForm(s.h.pool, s.store, s.ctx, form.id);
  return { s, typed, ...read };
}

describe('formValues', () => {
  test('a key sent as undefined is ignored; one not on the form is refused and never checked further', async () => {
    const { s, form, table, typed } = await readLoadEntry();
    const out = formValues(form, table, { ...typed, [s.f.notes]: undefined, [s.f.date]: undefined }, 'create', '2026-03-04');
    expect(out).toEqual({ ok: true, values: { ...typed, [s.f.date]: '2026-03-04' } });
    // An unknown id and a calculated field read as not on the form, never as 'Unknown field' or 'This field is calculated'.
    expect(formValues(form, table, { ...typed, nope: 'x', [s.f.net]: 'x', [s.f.notes]: 12 }, 'create', '2026-03-04'))
      .toEqual({ ok: false, fields: { nope: 'This field is not on this form', [s.f.net]: 'This field is not on this form',
        [s.f.notes]: 'This field is not on this form' } });
  });

  test('a key named __proto__ is refused as any other key not on the form', async () => {
    const { form, table, typed } = await readLoadEntry();
    const input = JSON.parse(`{"__proto__": {"x": 1}}`) as Record<string, unknown>;
    const out = formValues(form, table, { ...typed, ...input }, 'create', '2026-03-04');
    expect(out.ok).toBe(false);
    expect(Object.hasOwn(!out.ok ? out.fields : {}, '__proto__')).toBe(true);
  });

  test('on create a form-required input is missing when absent, null, empty or blank', async () => {
    const { s, form, table, typed } = await readLoadEntry();
    const { [s.f.gross]: _g, ...without } = typed;
    for (const input of [without, { ...typed, [s.f.gross]: null }, { ...typed, [s.f.gross]: '' }, { ...typed, [s.f.gross]: '   ' }]) {
      expect(formValues(form, table, input, 'create', '2026-03-04')).toEqual({ ok: false, fields: { [s.f.gross]: 'This field is required' } });
    }
  });

  test('on update only what is sent is checked, and a form-required input sent empty is refused', async () => {
    const { s, form, table } = await readLoadEntry();
    expect(formValues(form, table, { [s.f.tare]: 1 }, 'update', null)).toEqual({ ok: true, values: { [s.f.tare]: 1 } });
    for (const blank of [null, '', '  ']) {
      expect(formValues(form, table, { [s.f.gross]: blank }, 'update', null), String(blank))
        .toEqual({ ok: false, fields: { [s.f.gross]: 'This field is required' } });
    }
  });

  test('on update no hidden default is added', async () => {
    const { s, form, table } = await readLoadEntry();
    expect(formValues(form, table, { [s.f.gross]: 5 }, 'update', '2026-03-04')).toEqual({ ok: true, values: { [s.f.gross]: 5 } });
  });

  test('hidden defaults on create: a link as its record id, text and checkbox as stored', async () => {
    const { s, table } = await readLoadEntry();
    const form: FormDef = { id: 'x', tableId: table.id, name: 'X', fields: [
      { fieldId: s.f.unit, hidden: true, required: false, keep: false, default: { id: s.r.south.id, label: 'South 80' } },
      { fieldId: s.f.truck, hidden: false, required: false, keep: false, default: { id: s.r.truck2.id, label: 'Truck 2' } },
      { fieldId: s.f.notes, hidden: true, required: false, keep: false, default: 'Dry' },
      { fieldId: s.f.gross, hidden: true, required: false, keep: false, default: '100' },
    ] };
    expect(formValues(form, table, { [s.f.truck]: s.r.truck1.id }, 'create', null)).toEqual({ ok: true, values: {
      [s.f.truck]: s.r.truck1.id, [s.f.unit]: s.r.south.id, [s.f.notes]: 'Dry', [s.f.gross]: '100' } });
  });
});

test('the form\'s added requirement holds on create, on an update with a blank, and on an update that clears', async () => {
  const { s, form, typed } = await withLoadEntry();
  const { [s.f.gross]: _g, ...without } = typed;
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, without), { [s.f.gross]: 'This field is required' });
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  for (const blank of ['  ', '', null]) {
    await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 1, { [s.f.gross]: blank }), { [s.f.gross]: 'This field is required' });
  }
  // The table itself does not require Gross: the ordinary record route clears it.
  const cleared = await s.store.update(s.ctx, s.loads, saved.id, 1, { [s.f.gross]: null });
  expect(cleared.values[s.f.gross]).toBeNull();
});

test('a change through a form never overwrites a hidden field', async () => {
  const { s, form, typed } = await withLoadEntry();
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  const moved = await s.h.app.inject({ method: 'PATCH', url: `/api/tables/${s.loads.id}/records/${saved.id}`, headers: { cookie: s.cookie },
    payload: { version: 1, values: { [s.f.date]: '2001-02-03' } } });
  expect(moved.statusCode).toBe(200);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 2, { [s.f.ticket]: 'T-101' });
  expect([changed.values[s.f.ticket], changed.values[s.f.date]]).toEqual(['T-101', '2001-02-03']);
});

test('a field deleted after the form is read is a plain refusal; the next try reads the form without it', async () => {
  const { s, form, typed } = await withLoadEntry();
  const racing = new RecordStore(s.h.pool, authorize);
  const create = racing.create.bind(racing);
  let deleted = false;
  racing.create = async (...args) => {
    if (!deleted) {
      deleted = true;
      await deleteField(s.h.pool, s.ctx, s.f.ticket);
    }
    return create(...args);
  };
  await expect(createThroughForm(s.h.pool, racing, s.ctx, form.id, typed))
    .rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  await s.reload();
  expect(await loadCount(s)).toBe(0);
  await refused(createThroughForm(s.h.pool, racing, s.ctx, form.id, typed), { [s.f.ticket]: 'This field is not on this form' });
  const { [s.f.ticket]: _t, ...rest } = typed;
  const saved = await createThroughForm(s.h.pool, racing, s.ctx, form.id, rest);
  expect(Object.hasOwn(saved.values, s.f.ticket)).toBe(false);
});

test('a deleted form answers not found', async () => {
  const { s, form, typed } = await withLoadEntry();
  await s.h.app.inject({ method: 'DELETE', url: `/api/forms/${form.id}`, headers: { cookie: s.cookie } });
  await expect(createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed)).rejects.toMatchObject({ code: 'not_found' });
});

test('the form record routes check the body and version as the record routes do', async () => {
  const { s, form, typed } = await withLoadEntry();
  const call = (method: 'POST' | 'PATCH', url: string, payload: object) =>
    s.h.app.inject({ method, url, headers: { cookie: s.cookie }, payload });
  const created = (await call('POST', `/api/forms/${form.id}/records`, { values: typed })).json();
  const plainRoute = `/api/tables/${s.loads.id}/records`;
  const formRoute = `/api/forms/${form.id}/records`;
  const pairs: [string, object][] = [
    [`/${created.id}`, { values: { [s.f.tare]: 1 } }],
    [`/${created.id}`, { version: '1', values: { [s.f.tare]: 1 } }],
    [`/${created.id}`, { version: 1 }],
    ['/not-a-record', { version: 1, values: { [s.f.tare]: 1 } }],
    ['/0', { version: 1, values: { [s.f.tare]: 1 } }],
  ];
  for (const [path, payload] of pairs) {
    const plain = await call('PATCH', plainRoute + path, payload);
    const viaForm = await call('PATCH', formRoute + path, payload);
    expect([viaForm.statusCode, viaForm.json()], `${path} ${JSON.stringify(payload)}`).toEqual([plain.statusCode, plain.json()]);
    expect(plain.statusCode).toBeGreaterThanOrEqual(400);
  }
  expect((await call('PATCH', `/api/forms/default/records/${created.id}`, { version: 1, values: {} })).statusCode).toBe(404);
});

test('the shared todayIn agrees with core.formula_today at the same instant', async () => {
  const h = await makeHarness();
  for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland', 'Europe/Paris', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const { rows: [row] } = await h.pool.query<{ ms: string; d: string }>(
      `select floor(extract(epoch from now()) * 1000)::bigint::text as ms, core.formula_today($1)::text as d`, [zone]);
    expect(todayIn(zone, new Date(Number(row!.ms))), zone).toBe(row!.d);
  }
});

test('a form that requires an attachment field refuses no files and an empty list, on a new entry and on a change', async () => {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id,
    { name: 'With photos', fields: [entry(s.f.unit), entry(s.f.truck), entry(photos, { required: true })] });
  const typed = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  const required = { [photos]: 'This field is required' };
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed), required);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [photos]: [] }), required);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [photos]: null }), required);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [photos]: 'x' }), { [photos]: 'Give the files as a list' });
  expect(await loadCount(s)).toBe(0);
  const file = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId });
  const made = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [photos]: [file] });
  expect((made.values[photos] as { id: string }[]).map((f) => f.id)).toEqual([file]);
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, made.id, 1, { [photos]: [] }), required);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, made.id, 1, { [s.f.unit]: s.r.south.id });
  expect([changed.version, (changed.values[photos] as { id: string }[]).map((f) => f.id)]).toEqual([2, [file]]);
});

test('a form takes files for an attachment field among its inputs, requires one when it says so, and refuses a field it does not hold', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'Load entry', fields: [...loadEntry(s).fields, entry(ticket, { required: true })] });
  const typed = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.gross]: 80000 };
  const pending = (fieldId: string) => storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId });
  const ids = (value: unknown) => (value as AttachmentValue[]).map((f) => f.id);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed), { [ticket]: 'This field is required' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [] }), { [ticket]: 'This field is required' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [await pending(ticket)], [photos]: [await pending(photos)] }),
    { [photos]: 'This field is not on this form' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: ['00000000-0000-4000-8000-000000000000'] }),
    { [ticket]: 'That file is no longer available. Add it again.' });
  expect(await loadCount(s)).toBe(0);
  const file = await pending(ticket);
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [file] });
  expect([ids(saved.values[ticket]), saved.values[s.f.net]]).toEqual([[file], null]);
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [ticket]: [] }), { [ticket]: 'This field is required' });
  const second = await pending(ticket);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [ticket]: [second] });
  expect([changed.version, ids(changed.values[ticket])]).toEqual([2, [second]]);
});
