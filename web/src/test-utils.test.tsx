import { mockApiGated, mockApiHolding } from './test-utils';

const routes = { 'GET /api/held': { body: { n: 1 } }, 'GET /api/free': { body: { n: 2 } } };
const get = (path: string) => fetch(path).then((res) => res.json() as Promise<unknown>);
/** A request whose answer is noted when it comes, so a test can see it has not come yet. */
function watched(path: string) {
  const state = { answered: false };
  const answer = get(path).then((body) => { state.answered = true; return body; });
  return { state, answer };
}
/**
 * A request to a route that is not held, answered: requests sent before it go through the mock the same way, so by the
 * time it is answered each of them has reached its gate.
 */
const passThrough = () => get('/api/free');

const helpers = [
  ['mockApiHolding', () => mockApiHolding(routes, 'GET /api/held')],
  ['mockApiGated', () => mockApiGated(routes, ['GET /api/held'])('GET /api/held')],
] as const;

describe.each(helpers)('%s', (_, gateOf) => {
  test('a release before the request arrives lets it through when it does', async () => {
    const gate = gateOf();
    gate.release();
    expect(await get('/api/held')).toEqual({ n: 1 });
  });

  test('a release after the request arrives answers it', async () => {
    const gate = gateOf();
    const held = watched('/api/held');
    expect(await passThrough()).toEqual({ n: 2 });
    expect(held.state.answered).toBe(false);
    gate.release();
    expect(await held.answer).toEqual({ n: 1 });
  });

  test('a release kept for an early call is used once: the next request is held again', async () => {
    const gate = gateOf();
    gate.release();
    expect(await get('/api/held')).toEqual({ n: 1 });
    const again = watched('/api/held');
    expect(await passThrough()).toEqual({ n: 2 });
    expect(again.state.answered).toBe(false);
    gate.release();
    expect(await again.answer).toEqual({ n: 1 });
  });

  test('one release answers every request waiting', async () => {
    const gate = gateOf();
    const first = watched('/api/held');
    const second = watched('/api/held');
    expect(await passThrough()).toEqual({ n: 2 });
    expect([first.state.answered, second.state.answered]).toEqual([false, false]);
    gate.release();
    expect(await Promise.all([first.answer, second.answer])).toEqual([{ n: 1 }, { n: 1 }]);
  });
});
