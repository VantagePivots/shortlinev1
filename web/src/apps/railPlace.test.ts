import { railPlace } from './railPlace';

test.each([
  ['/apps/a1', { via: 'app', id: 'a1' }, { kind: 'app', id: 'a1' }],
  ['/apps/a1/home', { via: 'app', id: 'a1' }, { kind: 'none' }],
  ['/apps/a1/import', { via: 'app', id: 'a1' }, { kind: 'none' }],
  ['/apps/a1/automations/new', { via: 'app', id: 'a1' }, { kind: 'none' }],
  ['/apps/a1/automations/runs', { via: 'app', id: 'a1' }, { kind: 'runs' }],
  ['/apps/a1/roles', { via: 'app', id: 'a1' }, { kind: 'roles' }],
  ['/apps/a1/roles/new', { via: 'app', id: 'a1' }, { kind: 'roles' }],
  ['/apps/a1/people', { via: 'app', id: 'a1' }, { kind: 'people' }],
  ['/tables/t1', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/records/new', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/records/9', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/forms/new', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/reports/new', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/tables/t1/import', { via: 'table', id: 't1' }, { kind: 'table', id: 't1' }],
  ['/forms/f1', { via: 'form', id: 'f1' }, { kind: 'form', id: 'f1' }],
  ['/forms/f1/records/r1', { via: 'form', id: 'f1' }, { kind: 'form', id: 'f1' }],
  ['/forms/f1/edit', { via: 'form', id: 'f1' }, { kind: 'form', id: 'f1' }],
  ['/reports/rp1', { via: 'report', id: 'rp1' }, { kind: 'report', id: 'rp1' }],
  ['/reports/rp1/edit', { via: 'report', id: 'rp1' }, { kind: 'report', id: 'rp1' }],
  ['/imports/i1', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/imports/i1/check', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/imports/i1/done', { via: 'import', id: 'i1' }, { kind: 'none' }],
  ['/automations/au1/edit', { via: 'automation', id: 'au1' }, { kind: 'automation', id: 'au1' }],
  ['/roles/ro1/edit', { via: 'role', id: 'ro1' }, { kind: 'roles' }],
  ['/apps/a%201', { via: 'app', id: 'a 1' }, { kind: 'app', id: 'a 1' }],
])('%s is the page of an app', (path, via, current) => {
  expect(railPlace(path)).toEqual({ via, current });
});

test.each(['/', '/apps', '/apps/new', '/account', '/signin', '/signup', '/verify', '/forgot', '/reset', '/accept-invite', '/reports/rp1/print', '/nowhere'])(
  '%s has no rail', (path) => {
    expect(railPlace(path)).toBeNull();
  });
