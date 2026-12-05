import { trackHarnesses } from './harness.js';
import { AppError } from '../src/errors.js';

const makeHarness = trackHarnesses();

test('health check reaches the database', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
});
test('unknown AppError codes map to their status', async () => {
  const h = await makeHarness();
  h.app.get('/boom', async () => { throw new AppError('conflict', 'Taken'); });
  const res = await h.app.inject({ method: 'GET', url: '/boom' });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ error: { code: 'conflict', message: 'Taken' } });
});

test('busy answers 503 so a client knows trying again may work', async () => {
  const h = await makeHarness();
  h.app.get('/busy', async () => { throw new AppError('busy', 'Someone else is changing this app. Try again.'); });
  const res = await h.app.inject({ method: 'GET', url: '/busy' });
  expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
});
