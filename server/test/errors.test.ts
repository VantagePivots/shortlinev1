import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

const unreadable = { error: { code: 'invalid', message: 'That request could not be read' } };

test('malformed JSON answers 400 in the ApiError shape', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({
    method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '{"email": ',
  });
  expect(res.statusCode).toBe(400);
  expect(res.json()).toEqual(unreadable);
});

test('an empty JSON body, an unsupported content type and a __proto__ key are client errors, not 500', async () => {
  const h = await makeHarness();
  const empty = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '' });
  expect(empty.statusCode).toBe(400);
  expect(empty.json()).toEqual(unreadable);

  const xml = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/xml' }, payload: '<a/>' });
  expect(xml.statusCode).toBe(415);
  expect(xml.json()).toEqual(unreadable);

  const proto = await h.app.inject({
    method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' },
    payload: '{"__proto__": {"x": 1}, "email": "a@example.com", "password": "whatever 123"}',
  });
  expect(proto.statusCode).toBe(400);
  expect(proto.json()).toEqual(unreadable);
});

test('a body over 1 MiB answers 413 with its own message', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({
    method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(1024 * 1024 + 10) }),
  });
  expect(res.statusCode).toBe(413);
  expect(res.json()).toEqual({ error: { code: 'invalid', message: 'That request is too large' } });
});

test('an unknown route answers 404 in the ApiError shape', async () => {
  const h = await makeHarness();
  for (const [method, url] of [['GET', '/api/nope'], ['POST', '/api/apps/x/y/z'], ['GET', '/']] as const) {
    const res = await h.app.inject({ method, url });
    expect(res.statusCode, url).toBe(404);
    expect(res.json(), url).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  }
});

test('an unexpected error answers 500 without its detail', async () => {
  const h = await makeHarness();
  h.app.get('/api/explode', async () => { throw new Error('secret detail'); });
  const res = await h.app.inject({ method: 'GET', url: '/api/explode' });
  expect(res.statusCode).toBe(500);
  expect(res.json()).toEqual({ error: { code: 'invalid', message: 'Something went wrong' } });
  expect(res.body).not.toContain('secret detail');
});

test('a server-side error carrying a 5xx statusCode still answers a plain 500', async () => {
  const h = await makeHarness();
  h.app.get('/api/explode', async () => { throw Object.assign(new Error('secret detail'), { statusCode: 503 }); });
  const res = await h.app.inject({ method: 'GET', url: '/api/explode' });
  expect(res.statusCode).toBe(500);
  expect(res.body).not.toContain('secret detail');
});
