import { AppError } from '../src/errors.js';
import { createForm, deleteForm, formsLacking, readForm, updateForm } from '../src/forms/service.js';
import { addField, deleteField, deleteTable, getTable, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry } from './hauling.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;

test('making a field required is refused while a form lacks it, naming the forms', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s, 'Load entry'));
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s, 'Quick load'));
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s, 'With notes'), fields: [...loadEntry(s).fields, entry(f.notes)] });
  await expect(updateField(s.h.pool, s.ctx, f.notes, { required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: Load entry, Quick load' } });
  expect((await getTable(s.h.pool, s.loads.id))!.fields.find((x) => x.id === f.notes)!.required).toBe(false);
  await updateField(s.h.pool, s.ctx, f.gross, { required: true });
  await updateField(s.h.pool, s.ctx, f.gross, { required: false });
});

test('a field hidden on a form with a default counts as on the form', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s), fields: [...loadEntry(s).fields, entry(f.notes, { hidden: true, default: 'Dry' })] });
  expect((await updateField(s.h.pool, s.ctx, f.notes, { required: true })).required).toBe(true);
});

test('adding a required field is refused while the table has forms; adding one that is not required is not', async () => {
  const s = await buildHauling(makeHarness);
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s));
  await expect(addField(s.h.pool, s.ctx, s.loads.id, { name: 'Moisture', type: 'number', required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: Load entry' } });
  expect((await getTable(s.h.pool, s.loads.id))!.fields.map((x) => x.name)).not.toContain('Moisture');
  await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Moisture', type: 'number' });
  await addField(s.h.pool, s.ctx, s.units.id, { name: 'Acres', type: 'number', required: true });
});

test('deleting a field takes it off every form, and deleting a table deletes its forms', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s), fields: [...loadEntry(s).fields, entry(f.notes)] });
  await deleteField(s.h.pool, s.ctx, f.notes);
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form.fields.map((e) => e.fieldId)).toEqual(loadEntry(s).fields.map((e) => e.fieldId));
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect((await s.h.pool.query('select count(*)::int as n from core.forms')).rows[0].n).toBe(0);
  expect((await s.h.pool.query('select count(*)::int as n from core.form_fields')).rows[0].n).toBe(0);
});

test('a patch that keeps a required field required still goes through while a form lacks it', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  await updateField(s.h.pool, s.ctx, f.notes, { required: true });
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s), fields: [...loadEntry(s).fields, entry(f.notes, { required: true })] });
  // The form is made to lack the required field directly: the form service itself refuses to save one that does.
  await s.h.pool.query('delete from core.form_fields where form_id = $1 and field_id = $2', [form.id, f.notes]);
  expect(await formsLacking(s.h.pool, s.loads.id, f.notes)).toEqual([form.name]);
  const renamed = await updateField(s.h.pool, s.ctx, f.notes, { name: 'Remarks', required: true });
  expect(renamed).toMatchObject({ name: 'Remarks', required: true });
  await expect(updateField(s.h.pool, s.ctx, f.gross, { required: true })).resolves.toMatchObject({ required: true });
});

test('a calculated field is refused as required with or without forms, by its own message', async () => {
  const s = await buildHauling(makeHarness);
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s));
  await expect(addField(s.h.pool, s.ctx, s.loads.id, { name: 'Calc', type: 'formula', required: true, config: { text: '1' } })).rejects.toMatchObject({
    code: 'invalid', fields: { required: "A calculated field can't be required" } });
});

/** Every rejection is an AppError with one of these codes; a Postgres error fails the test. */
function expectOnly(results: PromiseSettledResult<unknown>[], codes: string[]): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
      expect(codes).toContain((r.reason as AppError).code);
    }
  }
}

test(`making a field required racing taking it off a form ${ROUNDS} times never leaves a form without a required field`, async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const withNotes = [...loadEntry(s).fields, entry(f.notes)];
  for (let i = 0; i < ROUNDS; i++) {
    const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: `Race ${i}`, fields: withNotes });
    const results = await Promise.allSettled([
      updateField(s.h.pool, s.ctx, f.notes, { required: true }),
      updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: loadEntry(s).fields }),
    ]);
    expectOnly(results, ['invalid']);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const required = (await getTable(s.h.pool, s.loads.id))!.fields.find((x) => x.id === f.notes)!.required;
    if (required) expect(await formsLacking(s.h.pool, s.loads.id, f.notes)).toEqual([]);
    await updateField(s.h.pool, s.ctx, f.notes, { required: false });
    await deleteForm(s.h.pool, s.ctx, form.id);
  }
});
