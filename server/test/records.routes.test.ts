import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();

interface Setup {
  h: Harness;
  cookie: string;
  tableId: string;
  f: { title: string; year: string; date: string; done: string; kind: string };
}

async function setup(): Promise<Setup> {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const headers = { cookie: owner.cookie };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers, payload: { name: 'Shop' } });
  const appId = made.json().id as string;
  const t = await h.app.inject({ method: 'POST', url: `/api/apps/${appId}/tables`, headers, payload: { name: 'Books' } });
  const tableId = t.json().id as string;
  const add = async (name: string, type: string, extra: object = {}): Promise<string> => {
    const r = await h.app.inject({ method: 'POST', url: `/api/tables/${tableId}/fields`, headers, payload: { name, type, ...extra } });
    if (r.statusCode !== 201) throw new Error(`add field failed: ${r.body}`);
    return r.json().id as string;
  };
  const f = {
    title: await add('Title', 'text'),
    year: await add('Year', 'number'),
    date: await add('Published', 'date'),
    done: await add('Read', 'checkbox'),
    kind: await add('Kind', 'choice', { options: ['Novel', 'Manual'] }),
  };
  return { h, cookie: owner.cookie, tableId, f };
}

describe('record routes', () => {
  test('full record lifecycle over HTTP', async () => {
    const { h, cookie, tableId, f } = await setup();
    const headers = { cookie };
    const base = `/api/tables/${tableId}/records`;

    const table = await h.app.inject({ method: 'GET', url: `/api/tables/${tableId}`, headers });
    expect(table.statusCode).toBe(200);
    expect(table.json().fields).toHaveLength(5);

    const created = await h.app.inject({
      method: 'POST', url: base, headers,
      payload: { values: { [f.title]: 'Dune', [f.year]: 1965, [f.date]: '1965-08-01', [f.done]: true, [f.kind]: 'Novel' } },
    });
    expect(created.statusCode).toBe(201);
    const rec = created.json();
    expect(rec.version).toBe(1);
    expect(rec.values[f.title]).toBe('Dune');

    const list = await h.app.inject({ method: 'GET', url: `${base}?limit=10&sort=${f.title}&dir=asc`, headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().nextCursor).toBeNull();

    const one = await h.app.inject({ method: 'GET', url: `${base}/${rec.id}`, headers });
    expect(one.statusCode).toBe(200);
    expect(one.json().id).toBe(rec.id);

    const patched = await h.app.inject({
      method: 'PATCH', url: `${base}/${rec.id}`, headers, payload: { version: 1, values: { [f.title]: 'Dune Messiah' } },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().version).toBe(2);
    expect(patched.json().values[f.title]).toBe('Dune Messiah');

    const del = await h.app.inject({ method: 'DELETE', url: `${base}/${rec.id}`, headers });
    expect(del.statusCode).toBe(204);
    const after = await h.app.inject({ method: 'GET', url: base, headers });
    expect(after.json().items).toHaveLength(0);
  });

  test('a bad value answers 422 with the field message', async () => {
    const { h, cookie, tableId, f } = await setup();
    const res = await h.app.inject({
      method: 'POST', url: `/api/tables/${tableId}/records`, headers: { cookie }, payload: { values: { [f.year]: 'abc' } },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({
      error: { code: 'invalid', message: 'Some fields need attention', fields: { [f.year]: 'Enter a number' } },
    });
  });

  test('bad query strings and bodies answer 422', async () => {
    const { h, cookie, tableId } = await setup();
    const headers = { cookie };
    const base = `/api/tables/${tableId}/records`;
    for (const q of ['limit=abc', 'limit=0']) {
      const r = await h.app.inject({ method: 'GET', url: `${base}?${q}`, headers });
      expect(r.statusCode).toBe(422);
      expect(r.json().error.code).toBe('invalid');
    }
    const dir = await h.app.inject({ method: 'GET', url: `${base}?dir=up`, headers });
    expect(dir.statusCode).toBe(422);
    expect(dir.json().error).toEqual({ code: 'invalid', message: 'Sort direction must be asc or desc' });
    for (const payload of [{}, { values: [] }, { values: 'x' }]) {
      const r = await h.app.inject({ method: 'POST', url: base, headers, payload });
      expect(r.statusCode).toBe(422);
      expect(r.json().error).toEqual({ code: 'invalid', message: 'Some fields need attention' });
    }
    const p = await h.app.inject({ method: 'PATCH', url: `${base}/1`, headers, payload: { values: {} } });
    expect(p.statusCode).toBe(422);
    expect(p.json().error.message).toBe('Some fields need attention');
  });

  test('a stale version answers 409', async () => {
    const { h, cookie, tableId, f } = await setup();
    const headers = { cookie };
    const base = `/api/tables/${tableId}/records`;
    const rec = (await h.app.inject({ method: 'POST', url: base, headers, payload: { values: { [f.title]: 'A' } } })).json();
    const first = await h.app.inject({ method: 'PATCH', url: `${base}/${rec.id}`, headers, payload: { version: 1, values: { [f.title]: 'B' } } });
    expect(first.statusCode).toBe(200);
    const stale = await h.app.inject({ method: 'PATCH', url: `${base}/${rec.id}`, headers, payload: { version: 1, values: { [f.title]: 'C' } } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('conflict');
  });

  test('another account gets 404 for the table and for its records', async () => {
    const { h, cookie, tableId, f } = await setup();
    const base = `/api/tables/${tableId}/records`;
    const rec = (await h.app.inject({ method: 'POST', url: base, headers: { cookie }, payload: { values: { [f.title]: 'A' } } })).json();
    const other = await h.signUpVerified();
    const headers = { cookie: other.cookie };
    const calls = [
      { method: 'GET', url: `/api/tables/${tableId}` },
      { method: 'GET', url: base },
      { method: 'POST', url: base, payload: { values: { [f.title]: 'X' } } },
      { method: 'GET', url: `${base}/${rec.id}` },
      { method: 'PATCH', url: `${base}/${rec.id}`, payload: { version: 1, values: { [f.title]: 'X' } } },
      { method: 'DELETE', url: `${base}/${rec.id}` },
    ] as const;
    for (const c of calls) {
      const r = await h.app.inject({ ...c, headers });
      expect([c.method, c.url, r.statusCode]).toEqual([c.method, c.url, 404]);
      expect(r.json().error.code).toBe('not_found');
    }
    const still = await h.app.inject({ method: 'GET', url: `${base}/${rec.id}`, headers: { cookie } });
    expect(still.statusCode).toBe(200);
    expect(still.json().values[f.title]).toBe('A');
  });

  test('no session answers 401 on every record route', async () => {
    const { h, tableId } = await setup();
    const base = `/api/tables/${tableId}/records`;
    const calls = [
      { method: 'GET', url: `/api/tables/${tableId}` },
      { method: 'GET', url: base },
      { method: 'POST', url: base, payload: { values: {} } },
      { method: 'GET', url: `${base}/1` },
      { method: 'PATCH', url: `${base}/1`, payload: { version: 1, values: {} } },
      { method: 'DELETE', url: `${base}/1` },
    ] as const;
    for (const c of calls) {
      const r = await h.app.inject(c);
      expect([c.method, c.url, r.statusCode]).toEqual([c.method, c.url, 401]);
    }
  });

  test('a same-account member who is not an app admin is told the table does not exist', async () => {
    const { h, cookie, tableId, f } = await setup();
    const base = `/api/tables/${tableId}/records`;
    const rec = (await h.app.inject({ method: 'POST', url: base, headers: { cookie }, payload: { values: { [f.title]: 'A' } } })).json();
    const member = await h.invitedMember(cookie, 'member@example.com');
    const headers = { cookie: member.cookie };
    const calls = [
      { method: 'GET', url: `/api/tables/${tableId}` },
      { method: 'GET', url: base },
      { method: 'POST', url: base, payload: { values: { [f.title]: 'X' } } },
      { method: 'GET', url: `${base}/${rec.id}` },
      { method: 'PATCH', url: `${base}/${rec.id}`, payload: { version: 1, values: { [f.title]: 'X' } } },
      { method: 'DELETE', url: `${base}/${rec.id}` },
    ] as const;
    for (const c of calls) {
      const r = await h.app.inject({ ...c, headers });
      expect([c.method, c.url, r.statusCode]).toEqual([c.method, c.url, 404]);
      expect(r.json().error.code).toBe('not_found');
    }
  });
});
