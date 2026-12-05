import { screen } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { FieldDef } from '@shortline/shared';
import { FieldMenu } from './FieldMenu';
import { field } from './fixtures';
import { mockApi, owner, renderApp } from '../test-utils';

const kind: FieldDef = { id: 'f_kind', tableId: 't1', name: 'Kind', type: 'choice', required: false, position: 0, options: ['Red', 'Gold'], config: null };
const name: FieldDef = { id: 'f_name', tableId: 't1', name: 'Name', type: 'text', required: false, position: 1, options: null, config: null };

const patchBodies = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => JSON.parse(String(c[1]?.body)));

test('Edit choices opens the current list and Save sends the new one', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': { body: { ...kind, options: ['Red', 'Gold', 'Green'] } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} appId="app1" />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Edit choices' }));
  const box = screen.getByLabelText('Choices (one per line)');
  expect(box).toHaveValue('Red\nGold');
  await user.type(box, '\nGreen\n ');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument());
  expect(patchBodies()).toEqual([{ options: ['Red', 'Gold', 'Green'] }]);
});

test('a server message about the choices shows under the box', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'PATCH /api/fields/f_kind': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { options: "Choices can't repeat" } } } },
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} appId="app1" />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Edit choices' }));
  const box = screen.getByLabelText('Choices (one per line)');
  await user.type(box, '\nred');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText("Choices can't repeat")).toBeInTheDocument();
  expect(box).toHaveAccessibleDescription("Choices can't repeat");
  expect(box).toHaveValue('Red\nGold\nred');
});

test('fields that are not choice lists have no Edit choices', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={name} appId="app1" />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Name' }));
  expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit choices' })).not.toBeInTheDocument();
});

test('Required is offered for a link but not for a lookup or a rollup', async () => {
  const link = field('f_link', 't2', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' });
  const lookup = field('f_look', 't2', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'f_link', targetFieldId: 'f_serial' });
  const rollup = field('f_roll', 't1', 'Orders', 'rollup', { kind: 'rollup', childTableId: 't2', linkFieldId: 'f_link', fn: 'count', targetFieldId: null });
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  for (const [f, offered] of [[link, true], [lookup, false], [rollup, false]] as const) {
    const { unmount } = renderApp(<FieldMenu field={f} appId="app1" />);
    await user.click(await screen.findByRole('button', { name: `Field options for ${f.name}` }));
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Required' }) !== null).toBe(offered);
    unmount();
  }
});

test("renaming, requiring and deleting a field refresh the app's tables", async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_name': { body: name }, 'DELETE /api/fields/f_name': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const tablesRefreshed = () => invalidated.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === '["tables","app1"]').length;
  const user = userEvent.setup();
  renderApp(<FieldMenu field={name} appId="app1" />, '/', client);
  const menu = await screen.findByRole('button', { name: 'Field options for Name' });

  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  await user.clear(screen.getByLabelText('Field name'));
  await user.type(screen.getByLabelText('Field name'), 'Title');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(1));

  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Required' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(2));

  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(3));
});
