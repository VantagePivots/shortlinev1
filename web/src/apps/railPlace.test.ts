import { railPlace } from './railPlace';

test.each([
  ['/apps/a1', { via: 'app', id: 'a1' }, { kind: 'app', id: 'a1' }],
  ['/apps/a1/build', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/home', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/import', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/automations/new', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/automations/runs', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/roles', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/roles/new', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/apps/a1/people', { via: 'app', id: 'a1' }, { kind: 'build' }],
  ['/tables/t1', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/records/new', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/records/9', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/forms/new', { via: 'table', id: 't1' }, { kind: 'build' }],
  ['/tables/t1/reports/new', { via: 'table', id: 't1' }, { kind: 'build' }],
  ['/tables/t1/import', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/forms/f1', { via: 'form', id: 'f1' }, { kind: 'form', id: 'f1' }],
  ['/forms/f1/records/r1', { via: 'form', id: 'f1' }, { kind: 'form', id: 'f1' }],
  ['/forms/f1/edit', { via: 'form', id: 'f1' }, { kind: 'build' }],
  ['/reports/rp1', { via: 'report', id: 'rp1' }, { kind: 'report', id: 'rp1' }],
  ['/reports/rp1/edit', { via: 'report', id: 'rp1' }, { kind: 'build' }],
  ['/imports/i1', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/imports/i1/check', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/imports/i1/done', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/automations/au1/edit', { via: 'automation', id: 'au1' }, { kind: 'build' }],
  ['/roles/ro1/edit', { via: 'role', id: 'ro1' }, { kind: 'build' }],
  ['/apps/a%201', { via: 'app', id: 'a 1' }, { kind: 'app', id: 'a 1' }],
])('%s is the page of an app', (path, via, current) => {
  expect(railPlace(path)).toEqual({ via, current });
});

test('a table opened to change its fields is a page of Build; the query means nothing elsewhere', () => {
  expect(railPlace('/tables/t1', '?fields=1')).toEqual({ via: { via: 'table', id: 't1' }, current: { kind: 'build' } });
  expect(railPlace('/tables/t1', '?fields=0')?.current).toEqual({ kind: 'table', id: 't1' });
  expect(railPlace('/tables/t1', '')?.current).toEqual({ kind: 'table', id: 't1' });
  expect(railPlace('/tables/t1/records/9', '?fields=1')?.current).toEqual({ kind: 'table', id: 't1' });
  expect(railPlace('/forms/f1', '?fields=1')?.current).toEqual({ kind: 'form', id: 'f1' });
});

test.each(['/', '/apps', '/apps/new', '/account', '/signin', '/signup', '/verify', '/forgot', '/reset', '/accept-invite', '/reports/rp1/print', '/nowhere'])(
  '%s has no rail', (path) => {
    expect(railPlace(path)).toBeNull();
  });
