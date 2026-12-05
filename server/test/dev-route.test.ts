import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

afterEach(() => {
  vi.unstubAllEnvs();
});

test('the dev email route answers the last email sent to an address', async () => {
  const h = await makeHarness();
  await h.mailer.send({ to: 'a@example.com', subject: 'First', text: 'one' });
  await h.mailer.send({ to: 'b@example.com', subject: 'Other', text: 'other' });
  await h.mailer.send({ to: 'a@example.com', subject: 'Second', text: 'two' });
  const res = await h.app.inject({ method: 'GET', url: '/api/dev/last-email?to=a%40example.com' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ to: 'a@example.com', subject: 'Second', text: 'two' });
});

test('the dev email route is 404 when there is no email for the address', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/dev/last-email?to=nobody%40example.com' });
  expect(res.statusCode).toBe(404);
  const missing = await h.app.inject({ method: 'GET', url: '/api/dev/last-email' });
  expect(missing.statusCode).toBe(404);
});

test('the dev email route is absent in production', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const h = await makeHarness();
  await h.mailer.send({ to: 'a@example.com', subject: 'Hello', text: 'secret link' });
  const res = await h.app.inject({ method: 'GET', url: '/api/dev/last-email?to=a%40example.com' });
  expect(res.statusCode).toBe(404);
  expect(res.body).not.toContain('secret link');
});
