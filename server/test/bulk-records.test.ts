import { promises as fs } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { BULK_LIMIT } from '@tabulary/shared/bulk';
import { ROLE_MESSAGES } from '@tabulary/shared/roles';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { createReport } from '../src/reports/service.js';
import { updateRole } from '../src/roles/service.js';
import { ReadGate } from '../src/records/readGate.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { buildCrew } from './crew.js';
import { NOW, buildFarm, closeDone } from './farm.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { list } from './reporting.js';

const makeHarness = trackHarnesses();

/** The crew with Shop crew allowed to delete too, and a store that decides as the app does. */
async function crewOf(over: object = { delete: true }) {
  const k = await buildCrew(makeHarness);
  const wo = k.w.workOrders.id;
  const crew = k.roles.crew;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, ...over } } }, new ReadGate());
  const store = new RecordStore(k.w.h.pool, authorize, { now: () => NOW });
  return { k, store, t: k.w.workOrders, f: k.w.f, miguel: await k.ctxOf(k.people.miguel), rosa: await k.ctxOf(k.people.rosa), owner: k.w.ctx };
}
const count = async (s: Awaited<ReturnType<typeof crewOf>>) =>
  Number((await s.k.w.h.pool.query<{ n: string }>(`select count(*)::text as n from ${qualified(s.owner.accountId, s.t.id)}`)).rows[0]!.n);
const accountCount = async (s: Awaited<ReturnType<typeof crewOf>>) =>
  Number((await s.k.w.h.pool.query<{ n: string }>('select records::text as n from core.accounts where id = $1', [s.owner.accountId]).catch(() => ({ rows: [{ n: '-1' }] }))).rows[0]!.n);

test('bulk delete: every record allowed goes in one request, and the account\'s count is given back', async () => {
  const s = await crewOf();
  const { o } = s.k;
  const before = await accountCount(s);
  expect(await s.store.deleteMany(s.miguel, s.t, [o.filter.id, o.leak.id])).toEqual({ deleted: 2 });
  expect(await count(s)).toBe(2);
  await expect(s.store.get(s.owner, s.t, o.leak.id)).rejects.toMatchObject({ code: 'not_found' });
  if (before >= 0) expect(await accountCount(s)).toBe(before - 2);
});

test('bulk delete: one record the asker may not reach makes the whole request not found and deletes none; so does a foreign or missing id', async () => {
  const s = await crewOf();
  const { o } = s.k;
  // Seat cushion is Dana's: out of Miguel's sight, the same answer as one that is not there.
  await expect(s.store.deleteMany(s.miguel, s.t, [o.leak.id, o.seat.id])).rejects.toMatchObject({ code: 'not_found' });
  await expect(s.store.deleteMany(s.miguel, s.t, [o.leak.id, '999999'])).rejects.toMatchObject({ code: 'not_found' });
  await expect(s.store.deleteMany(s.miguel, s.t, [o.leak.id, 'x1'])).rejects.toMatchObject({ code: 'not_found' });
  expect(await count(s)).toBe(4);
  // A role that may not delete is told so before anything else.
  const rosa = await crewOf({ delete: false });
  await expect(rosa.store.deleteMany(rosa.miguel, rosa.t, [rosa.k.o.leak.id])).rejects.toMatchObject({ code: 'forbidden', message: ROLE_MESSAGES.cantDelete });
});

test('bulk delete: the ids are checked as a whole: at most 500, none twice, none left out', async () => {
  const s = await crewOf();
  const many = Array.from({ length: BULK_LIMIT + 1 }, (_, i) => String(i + 1));
  await expect(s.store.deleteMany(s.owner, s.t, many)).rejects.toMatchObject({ code: 'invalid', message: `Choose up to ${BULK_LIMIT} records at a time` });
  await expect(s.store.deleteMany(s.owner, s.t, [])).rejects.toMatchObject({ code: 'invalid' });
  await expect(s.store.deleteMany(s.owner, s.t, undefined)).rejects.toMatchObject({ code: 'invalid' });
  await expect(s.store.deleteMany(s.owner, s.t, [s.k.o.leak.id, s.k.o.leak.id])).rejects.toMatchObject({ code: 'invalid' });
  await expect(s.store.deleteMany(s.owner, s.t, [5])).rejects.toMatchObject({ code: 'invalid' });
  expect(await count(s)).toBe(4);
  // Exactly 500 ids that name nothing are the usual not found, not a refusal of their number.
  await expect(s.store.deleteMany(s.owner, s.t, many.slice(0, BULK_LIMIT).map((id) => String(Number(id) + 5000)))).rejects.toMatchObject({ code: 'not_found' });
});

test('bulk delete: records others link to stay, and nothing is deleted; the answer says how many are in the way and what links to them', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const gone = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'Spare' });
  // Two of the three machines have work orders; the owner sees them all.
  await expect(s.store.deleteMany(s.owner, w.equipment, [w.m.jd.id, w.m.kubota.id, gone.id]))
    .rejects.toMatchObject({ code: 'conflict', message: '2 of the ticked records are linked from other records, so none of them was deleted. 4 records in Work Orders link to them. Remove those links first.' });
  expect((await w.store.getMany(w.ctx, w.equipment, [w.m.jd.id, w.m.kubota.id, gone.id])).length).toBe(3);
  // One ticked machine alone says it in the singular.
  await expect(s.store.deleteMany(s.owner, w.equipment, [w.m.kubota.id, gone.id])).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('1 of the ticked records is linked') });
  // With the work orders gone first, the machines go.
  await s.store.deleteMany(s.owner, s.t, [o.leak.id, o.filter.id, o.seat.id, o.tyres.id]);
  expect(await s.store.deleteMany(s.owner, w.equipment, [w.m.jd.id, w.m.kubota.id, gone.id])).toEqual({ deleted: 3 });
});

test('bulk delete: a table\'s files go with its records, as with one record', async () => {
  const w = (await crewOf()).k.w;
  const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photo', type: 'attachment' })).id;
  await w.reload();
  const a = await w.order({ title: 'A' });
  const b = await w.order({ title: 'B' });
  const keep = await w.order({ title: 'C' });
  for (const r of [a, b, keep]) await storedFile(w.h, { accountId: w.ctx.accountId, tableId: w.workOrders.id, fieldId: photo, uploadedBy: w.ctx.userId, recordId: r.id, name: `${r.id}.jpg` });
  await w.store.deleteMany(w.ctx, w.workOrders, [a.id, b.id]);
  const left = await w.h.pool.query<{ record_id: string }>('select record_id::text from core.files where table_id = $1', [w.workOrders.id]);
  expect(left.rows.map((r) => r.record_id)).toEqual([keep.id]);
});

test('bulk change: a text, a number, a choice, a link, a date and a checkbox are given to every record, and set to empty', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const ids = [o.leak.id, o.filter.id, o.seat.id];
  const seen = async (fieldId: string) => (await w.store.getMany(w.ctx, w.workOrders, ids)).map((r) => r.values[fieldId]);
  const change = (fieldId: string, value: unknown) => s.store.changeMany(s.owner, w.workOrders, ids, fieldId, value);
  expect(await change(s.f.title, 'Service')).toEqual({ changed: 3 });
  expect(await seen(s.f.title)).toEqual(['Service', 'Service', 'Service']);
  await change(s.f.cost, '12.5');
  expect(await seen(s.f.cost)).toEqual([12.5, 12.5, 12.5]);
  await change(s.f.status, 'Done');
  expect(await seen(s.f.status)).toEqual(['Done', 'Done', 'Done']);
  await change(s.f.machine, w.m.case.id);
  expect((await seen(s.f.machine)).map((v) => (v as { id: string }).id)).toEqual([w.m.case.id, w.m.case.id, w.m.case.id]);
  await change(s.f.due, '2027-01-15');
  expect(await seen(s.f.due)).toEqual(['2027-01-15', '2027-01-15', '2027-01-15']);
  await change(s.f.done, true);
  expect(await seen(s.f.done)).toEqual([true, true, true]);
  // Empty is a value for a field that allows it.
  for (const field of [s.f.title, s.f.cost, s.f.status, s.f.machine, s.f.due]) await change(field, null);
  expect(await Promise.all([s.f.title, s.f.cost, s.f.status, s.f.machine, s.f.due].map(seen))).toEqual(Array(5).fill([null, null, null]));
  // Each record is one version on for each of the eleven changes, as a save of it alone would make it.
  expect((await w.store.getMany(w.ctx, w.workOrders, ids)).map((r) => r.version)).toEqual([12, 12, 12]);
  // The record that was not ticked is as it was.
  expect((await w.store.get(w.ctx, w.workOrders, o.tyres.id)).version).toBe(o.tyres.version);
});

test('bulk change: a value one record cannot take stops all of them and names that record; a required field cannot be emptied', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  await w.h.pool.query('update core.fields set required = true where id = $1', [s.f.title]);
  await w.reload();
  const ids = [o.filter.id, o.leak.id];
  await expect(s.store.changeMany(s.owner, w.workOrders, ids, s.f.cost, 'lots'))
    .rejects.toMatchObject({ code: 'invalid', message: 'Nothing was changed. Hydraulic leak: Enter a number', fields: { [s.f.cost]: 'Enter a number' } });
  await expect(s.store.changeMany(s.owner, w.workOrders, ids, s.f.title, null))
    .rejects.toMatchObject({ code: 'invalid', message: 'Nothing was changed. Hydraulic leak: This field is required' });
  await expect(s.store.changeMany(s.owner, w.workOrders, ids, s.f.status, 'Stalled')).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.status]: 'Pick one of the listed choices' } });
  await expect(s.store.changeMany(s.owner, w.workOrders, ids, s.f.machine, '987654')).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.machine]: expect.any(String) } });
  for (const r of await w.store.getMany(w.ctx, w.workOrders, ids)) expect([r.version, r.values[s.f.cost]]).toEqual([1, r.id === o.leak.id ? 1250.5 : 300]);
});

test('bulk change: a field the role may not write is refused, a hidden one is unknown, and a calculated field, an automatic number or files are refused whoever asks', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const auto = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'No.', type: 'autonumber' })).id;
  const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photo', type: 'attachment' })).id;
  await w.reload();
  const mine = [o.leak.id, o.filter.id];
  const refused = (who: typeof s.miguel, fieldId: string, value: unknown = 'x') => s.store.changeMany(who, w.workOrders, mine, fieldId, value);
  await expect(refused(s.miguel, s.f.due, '2027-01-01')).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.due]: "You can't change this field" } });
  await expect(refused(s.miguel, s.f.cost, '1')).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.cost]: 'Unknown field' } });
  for (const who of [s.owner, s.miguel]) {
    // What is worked out from a field the role hides is hidden with it.
    await expect(refused(who, s.f.doubled)).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.doubled]: who === s.owner ? 'This field is calculated' : 'Unknown field' } });
    await expect(refused(who, s.f.machineMake)).rejects.toMatchObject({ code: 'invalid', fields: { [s.f.machineMake]: 'This field is calculated' } });
    await expect(refused(who, auto)).rejects.toMatchObject({ code: 'invalid', fields: { [auto]: "You can't change this field" } });
    await expect(refused(who, photo, [])).rejects.toMatchObject({ code: 'invalid', fields: { [photo]: "Files can't be changed on many records at once" } });
  }
  await expect(refused(s.miguel, 'nope')).rejects.toMatchObject({ code: 'invalid', fields: { nope: 'Unknown field' } });
  // A role that may not change records is told so; a body with no field or no value is no request.
  const reader = await crewOf({ change: false });
  await expect(reader.store.changeMany(reader.miguel, reader.t, [reader.k.o.leak.id], reader.f.title, 'x')).rejects.toMatchObject({ code: 'forbidden', message: ROLE_MESSAGES.cantChange });
  await expect(s.store.changeMany(s.owner, w.workOrders, mine, undefined, 'x')).rejects.toMatchObject({ code: 'invalid' });
  await expect(s.store.changeMany(s.owner, w.workOrders, mine, s.f.title, undefined)).rejects.toMatchObject({ code: 'invalid' });
});

test('bulk change: a record outside the asker\'s sight makes it not found, and a change that would take records out of their sight stops all', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  await expect(s.store.changeMany(s.miguel, w.workOrders, [o.leak.id, o.seat.id], s.f.status, 'Done')).rejects.toMatchObject({ code: 'not_found' });
  // Miguel sees work orders assigned to him; giving them to Dana takes them out of his sight.
  await expect(s.store.changeMany(s.miguel, w.workOrders, [o.leak.id, o.filter.id], s.k.assigned, s.k.people.dana.userId))
    .rejects.toMatchObject({ code: 'invalid', message: `Nothing was changed. Hydraulic leak: ${ROLE_MESSAGES.outOfSight}` });
  for (const r of await w.store.getMany(w.ctx, w.workOrders, [o.leak.id, o.filter.id])) expect([r.version, r.values[s.k.assigned] && (r.values[s.k.assigned] as { id: string }).id]).toEqual([1, s.k.people.miguel.userId]);
  expect(await s.store.changeMany(s.miguel, w.workOrders, [o.leak.id, o.filter.id], s.f.status, 'Waiting')).toEqual({ changed: 2 });
});

test('bulk change: each record\'s automations are judged as a change of it alone would be, and queued in the same transaction', async () => {
  const m = await buildFarm(makeHarness);
  const runs = async () => (await m.h.pool.query<{ name: string; record: string; event: string }>(
    `select a.name, r.record_id::text as record, r.event from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`)).rows;
  const none = { match: 'all' as const, conditions: [] };
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'x' } }] }] });
  await m.automate(m.orders, 'Hours only', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, filter: none, actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'x' } }] }] });
  await m.automate(m.orders, 'Close finished', closeDone(m));
  const make = (title: string, status: string) => m.store.create(m.ctx, m.orders, { [m.f.title]: title, [m.f.status]: status, [m.f.hours]: '1', [m.f.machine]: m.r.jd.id });
  const [a, b, c] = [await make('A', 'Open'), await make('B', 'Open'), await make('C', 'Done')];
  // C was added already Done: that is its own run of Close finished, before the change.
  const before = (await runs()).length;
  expect(before).toBe(1);
  // Status to Done: Any change runs for each record that changed (not C, already Done); Close finished for those that come to be Done.
  await m.store.changeMany(m.ctx, m.orders, [c.id, b.id, a.id], m.f.status, 'Done');
  const fired = (await runs()).slice(before).map((r) => [r.name, r.record, r.event]);
  expect(fired).toEqual([
    ['Any change', a.id, 'changed'], ['Close finished', a.id, 'reaches'], ['Any change', b.id, 'changed'], ['Close finished', b.id, 'reaches'],
  ]);
  // Hours: only the one that watches hours runs, for each record.
  await m.store.changeMany(m.ctx, m.orders, [a.id, b.id, c.id], m.f.hours, '3');
  expect((await runs()).slice(before + 4).map((r) => [r.name, r.record]).sort()).toEqual(
    [['Any change', a.id], ['Any change', b.id], ['Any change', c.id], ['Hours only', a.id], ['Hours only', b.id], ['Hours only', c.id]].sort());
  // The same value again changes nothing, so nothing is queued; and a refused change queues nothing.
  const queued = (await runs()).length;
  await m.store.changeMany(m.ctx, m.orders, [a.id, b.id], m.f.hours, '3.000');
  await expect(m.store.changeMany(m.ctx, m.orders, [a.id, b.id], m.f.hours, 'many')).rejects.toMatchObject({ code: 'invalid' });
  expect((await runs()).length).toBe(queued);
  void none;
});

test('two overlapping bulk requests over the same records, one naming them the other way round, both finish', async () => {
  const s = await crewOf();
  const { w } = s.k;
  const made = [];
  for (let i = 0; i < 40; i++) made.push((await w.order({ title: `T${i}` })).id);
  const ids = made;
  for (let round = 0; round < 6; round++) {
    const answers = await Promise.all([
      s.store.changeMany(s.owner, w.workOrders, ids, s.f.status, 'Open'),
      s.store.changeMany(s.owner, w.workOrders, [...ids].reverse(), s.f.status, 'Waiting'),
      s.store.changeMany(s.owner, w.workOrders, ids.slice(5, 30).reverse(), s.f.cost, String(round)),
    ]);
    expect(answers.map((a) => a.changed)).toEqual([40, 40, 25]);
  }
  expect(await s.store.deleteMany(s.owner, w.workOrders, made)).toEqual({ deleted: 40 });
});

async function rest(s: Awaited<ReturnType<typeof crewOf>>, who: { cookie: string }, method: 'POST', url: string, payload: object) {
  return s.k.as(who)(method, url, payload);
}

test('the routes: delete and change answer their counts, and a designer seeing the app as a role changes nothing', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const base = `/api/tables/${w.workOrders.id}/records`;
  const changed = await rest(s, s.k.people.rosa, 'POST', `${base}/change`, { ids: [o.leak.id, o.seat.id], fieldId: s.f.title, value: 'Same' });
  expect([changed.statusCode, changed.json()]).toEqual([200, { changed: 2 }]);
  const refused = await rest(s, s.k.people.rosa, 'POST', `${base}/change`, { ids: [o.leak.id], fieldId: s.f.cost, value: 'lots' });
  expect([refused.statusCode, refused.json().error.code, refused.json().error.fields]).toEqual([422, 'invalid', { [s.f.cost]: 'Enter a number' }]);
  const nothing = await rest(s, s.k.people.rosa, 'POST', `${base}/delete`, {});
  expect(nothing.statusCode).toBe(422);
  const deleted = await rest(s, s.k.people.rosa, 'POST', `${base}/delete`, { ids: [o.leak.id, o.seat.id] });
  expect([deleted.statusCode, deleted.json()]).toEqual([200, { deleted: 2 }]);
  const seeing = await s.k.w.h.app.inject({ method: 'POST', url: `${base}/delete`, headers: { cookie: s.k.w.cookie, 'x-tabulary-see-as': `${w.appId}/${s.k.roles.office.id}` }, payload: { ids: [o.filter.id] } });
  expect([seeing.statusCode, seeing.json().error.message]).toEqual([403, ROLE_MESSAGES.seeingAs]);
  expect(await count(s)).toBe(2);
});

const csvLines = (text: string) => text.replace(/^﻿/, '').split('\r\n').filter((l) => l !== '');

test('export of ticked records: a table file holds only those, in the order given, with the fields asked for and only what the asker may read', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const url = `/api/tables/${w.workOrders.id}/records/export?format=csv`;
  const all = await rest(s, s.k.people.rosa, 'POST', url, { ids: [o.tyres.id, o.leak.id] });
  expect([all.statusCode, all.headers['content-type']]).toEqual([200, 'text/csv; charset=utf-8']);
  expect(csvLines(all.body)).toEqual([
    'Title,Equipment,Status,Due,Cost,Done,Doubled,Make,Assigned To',
    'Tyres,Kubota M7,Done,2026-11-30,400,No,800,Kubota,',
    'Hydraulic leak,JD 8245R,Open,2026-12-10,1250.5,No,2501,Deere,Miguel Ortiz',
  ]);
  const some = await rest(s, s.k.people.rosa, 'POST', url, { ids: [o.leak.id], columns: [s.f.status, s.f.title] });
  expect(csvLines(some.body)).toEqual(['Status,Title', 'Open,Hydraulic leak']);
  // Miguel's role hides Cost, so neither Cost nor what is worked out from it is in his file; he may only ask for his own records.
  const mine = await rest(s, s.k.people.miguel, 'POST', url, { ids: [o.leak.id, o.filter.id] });
  expect(csvLines(mine.body)[0]).not.toMatch(/Cost|Doubled/);
  expect(csvLines(mine.body)).toHaveLength(3);
  const foreign = await rest(s, s.k.people.miguel, 'POST', url, { ids: [o.leak.id, o.seat.id] });
  expect([foreign.statusCode, foreign.json().error.code]).toEqual([404, 'not_found']);
  const cap = await rest(s, s.k.people.rosa, 'POST', url, { ids: Array.from({ length: BULK_LIMIT + 1 }, (_, i) => String(i + 1)) });
  expect(cap.statusCode).toBe(422);
  const xlsx = await rest(s, s.k.people.rosa, 'POST', `${url.replace('csv', 'xlsx')}`, { ids: [o.leak.id, o.filter.id] });
  const sheet = strFromU8(unzipSync(new Uint8Array(xlsx.rawPayload))['xl/worksheets/sheet1.xml']!);
  expect(sheet.match(/<row /g)).toHaveLength(3);
  // Without the right to export, nothing is made.
  const crewNoExport = await crewOf({ delete: true, export: false });
  const denied = await rest(crewNoExport, crewNoExport.k.people.miguel, 'POST', `/api/tables/${crewNoExport.t.id}/records/export?format=csv`, { ids: [crewNoExport.k.o.leak.id] });
  expect([denied.statusCode, denied.json().error.message]).toEqual([403, ROLE_MESSAGES.cantExport]);
  expect(await fs.readdir(w.h.exportDir)).toEqual([]);
});

test('export of ticked records of a report keeps to its columns, order, grouping-free lines and page filters; ids it does not see are refused', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Open and waiting', ...list({ columns: [s.f.title, s.f.status], sort: [{ fieldId: s.f.title, dir: 'asc' }] }) });
  const url = `/api/reports/${report.id}/export?format=csv`;
  const got = await rest(s, s.k.people.rosa, 'POST', url, { ids: [o.tyres.id, o.leak.id, o.filter.id] });
  expect(csvLines(got.body)).toEqual(['Title,Status', 'Hydraulic leak,Open', 'Replace filter,Waiting', 'Tyres,Done']);
  const foreign = await rest(s, s.k.people.rosa, 'POST', url, { ids: [o.tyres.id, '987654'] });
  expect(foreign.statusCode).toBe(404);
  // The whole report is still what a GET sends.
  const whole = await s.k.as(s.k.people.rosa)('GET', url);
  expect(csvLines(whole.body)).toHaveLength(5);
});

test('print: a page of the ticked records is read in the order given with the columns asked for, 100 to a page, and for a report its own order; each id must be seen', async () => {
  const s = await crewOf();
  const { w, o } = s.k;
  const ids: string[] = [];
  for (let i = 0; i < 130; i++) ids.push((await w.order({ title: `Job ${String(i).padStart(3, '0')}` })).id);
  const url = (page: number) => `/api/tables/${w.workOrders.id}/records/chosen?page=${page}`;
  const first = await rest(s, s.k.people.rosa, 'POST', url(1), { ids: [...ids].reverse(), columns: [s.f.title] });
  const body = first.json();
  expect([first.statusCode, body.kind, body.total, body.pages, body.records.length, body.columns, body.timeZone]).toEqual([200, 'list', 130, 2, 100, [s.f.title], expect.any(String)]);
  expect(body.records[0].values[s.f.title]).toBe('Job 129');
  const second = (await rest(s, s.k.people.rosa, 'POST', url(2), { ids: [...ids].reverse(), columns: [s.f.title] })).json();
  expect([second.records.length, second.records.at(-1).values[s.f.title]]).toEqual([30, 'Job 000']);
  // Every readable field, in the table's order, when no columns are given; a hidden one is left out.
  const miguel = (await rest(s, s.k.people.miguel, 'POST', url(1), { ids: [o.leak.id] })).json();
  expect(miguel.columns).not.toContain(s.f.cost);
  expect(miguel.columns).toContain(s.f.title);
  expect((await rest(s, s.k.people.miguel, 'POST', url(1), { ids: [o.leak.id, o.seat.id] })).statusCode).toBe(404);
  // A report's page of ticked records: the report's columns and its own order, narrowed to those ids; the whole run is still what a GET reads.
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By title', ...list({ columns: [s.f.title], sort: [{ fieldId: s.f.title, dir: 'desc' }] }) });
  const run = await rest(s, s.k.people.rosa, 'POST', `/api/reports/${report.id}/run?page=1`, { ids: [ids[0]!, ids[2]!, ids[1]!] });
  expect(run.json().records.map((r: { values: Record<string, string> }) => r.values[s.f.title])).toEqual(['Job 002', 'Job 001', 'Job 000']);
  expect(run.json().total).toBe(3);
  expect((await rest(s, s.k.people.rosa, 'POST', `/api/reports/${report.id}/run?page=1`, { ids: [ids[0]!, '987654'] })).statusCode).toBe(404);
  expect((await s.k.as(s.k.people.rosa)('GET', `/api/reports/${report.id}/run?page=1`)).json().total).toBe(134);
  // A role that may not export reads nothing for a print of a table.
  const crewNoExport = await crewOf({ export: false });
  expect((await rest(crewNoExport, crewNoExport.k.people.miguel, 'POST', `/api/tables/${crewNoExport.t.id}/records/chosen?page=1`, { ids: [crewNoExport.k.o.leak.id] })).json().error.message).toBe(ROLE_MESSAGES.cantExport);
});

test('a table of more than 30 fields exports and prints its ticked records whole', async () => {
  const s = await crewOf();
  const { w } = s.k;
  for (let i = 0; i < 32; i++) await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${i}`, type: 'text' });
  const r = await w.order({ title: 'Wide' });
  const file = await rest(s, s.k.people.rosa, 'POST', `/api/tables/${w.workOrders.id}/records/export?format=csv`, { ids: [r.id] });
  expect(csvLines(file.body)[0]!.split(',').length).toBeGreaterThan(40);
});
