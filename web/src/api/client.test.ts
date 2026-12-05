import { api } from './client';

test('api throws ApiFailure with the server message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } }), { status: 409 });
  await expect(api('POST', '/api/apps', { name: 'Shop' })).rejects.toMatchObject({ code: 'conflict', message: 'An app named "Shop" already exists' });
});

test('api reports a lost connection in plain words', async () => {
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: "Can't reach Shortline. Check your connection and try again." });
});
