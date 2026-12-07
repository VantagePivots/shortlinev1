import type { TableDef } from '@shortline/shared';
import { designsApp, FULL_RIGHTS, mayDesign, mayWrite, rightsOf } from './access';
import { seeAs } from './roles/seeAs';

test('a table read without rights means every right; an app without a role means a designer', () => {
  const table: TableDef = { id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] };
  expect(FULL_RIGHTS).toEqual({ design: true, add: true, change: true, delete: true, export: true, readOnly: [] });
  expect(rightsOf(table)).toEqual(FULL_RIGHTS);
  const crew = { design: false, add: false, change: true, delete: false, export: true, readOnly: ['f_year'] };
  expect(rightsOf({ ...table, access: crew })).toEqual(crew);
  expect([mayDesign(undefined), mayDesign({ id: 'a', name: 'Shop' }), mayDesign({ id: 'a', name: 'Shop', role: 'owner' }), mayDesign({ id: 'a', name: 'Shop', role: 'admin' }),
    mayDesign({ id: 'a', name: 'Shop', role: 'member' })]).toEqual([true, true, true, true, false]);
});

test('an app is designed only once the apps list has come and says so', () => {
  const apps = [{ id: 'a', name: 'Shop', role: 'member' as const }, { id: 'b', name: 'Barn', role: 'admin' as const }, { id: 'c', name: 'Old' }];
  expect([designsApp(undefined, 'b'), designsApp(apps, 'a'), designsApp(apps, 'b'), designsApp(apps, 'c')]).toEqual([false, false, true, true]);
  // An app the list does not hold (a list read before the reader had a place in it) is not one they design.
  expect(designsApp(apps, 'gone')).toBe(false);
});

test('nobody designs the app the tab is seeing as a role; other apps are designed as ever', () => {
  const apps = [{ id: 'a', name: 'Shop', role: 'owner' as const }, { id: 'b', name: 'Barn', role: 'admin' as const }];
  try {
    seeAs.start({ appId: 'a', appName: 'Shop', roleId: 'r1', roleName: 'Shop crew', userId: null, userName: null, people: [], by: 'u1' });
    expect([mayDesign(apps[0]), designsApp(apps, 'a'), designsApp(apps, 'b')]).toEqual([false, false, true]);
  } finally {
    seeAs.stop();
  }
  expect(designsApp(apps, 'a')).toBe(true);
});

test('a field may be changed only with the right to change and when the role does not make it read-only', () => {
  const crew = { design: false, add: false, change: true, delete: false, export: true, readOnly: ['f_year'] };
  expect([mayWrite(crew, 'f_name'), mayWrite(crew, 'f_year'), mayWrite({ ...crew, change: false }, 'f_name'), mayWrite(FULL_RIGHTS, 'f_year')])
    .toEqual([true, false, false, true]);
});
