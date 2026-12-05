import { api, onUnauthenticated } from './client';

test('api throws ApiFailure with the server message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } }), { status: 409 });
  await expect(api('POST', '/api/apps', { name: 'Shop' })).rejects.toMatchObject({ code: 'conflict', message: 'An app named "Shop" already exists' });
});

test('api reports a lost connection in plain words', async () => {
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: "Can't reach Shortline. Check your connection and try again." });
});

test('a 401 is unauthenticated with its status; a lost connection has status 0', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in to continue' } }), { status: 401 });
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ status: 0 });
});

test('a 401 outside /api/auth/ tells the listeners; a failed sign-in does not', async () => {
  const heard = vi.fn();
  const stop = onUnauthenticated(heard);
  const answer401 = () => fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'x' } }), { status: 401 });
  answer401();
  await api('POST', '/api/auth/login', {}).catch(() => undefined);
  expect(heard).not.toHaveBeenCalled();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
});
