import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddFieldDialog } from './AddFieldDialog';
import { mockApi, owner, renderApp } from '../test-utils';

const saved = { id: 'f9', tableId: 't1', name: 'Colour', type: 'choice', required: false, position: 2, options: ['Red', 'Green'] };

function open(onClose = vi.fn()) {
  renderApp(<AddFieldDialog tableId="t1" onClose={onClose} />);
  return onClose;
}

function postedBody(): unknown {
  const call = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  return JSON.parse(String(call?.[1]?.body));
}

test('choice list needs at least one option before Save enables', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  open();
  const user = userEvent.setup();
  expect(screen.getByRole('dialog', { name: 'Add field' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument();

  await user.type(screen.getByLabelText('Field name'), 'Colour');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Choice list');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();

  await user.type(screen.getByLabelText('Choices (one per line)'), '  \n');
  expect(save).toBeDisabled();
  await user.type(screen.getByLabelText('Choices (one per line)'), 'Red');
  expect(save).toBeEnabled();
});

test('the kinds are the five named ones and Required is hidden for a checkbox', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  open();
  const user = userEvent.setup();
  const kind = screen.getByLabelText('Kind');
  expect(Array.from((kind as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list']);
  expect(screen.getByLabelText('Required')).toBeInTheDocument();
  await user.selectOptions(kind, 'Checkbox');
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
});

test('saving a choice field sends the trimmed options and closes', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'POST /api/tables/t1/fields': { status: 201, body: saved } });
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Colour');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Choice list');
  await user.type(screen.getByLabelText('Choices (one per line)'), ' Red {Enter}Green{Enter}{Enter}');
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(postedBody()).toEqual({ name: 'Colour', type: 'choice', required: true, options: ['Red', 'Green'] });
});

test('a taken field name shows the message under the name box and keeps the dialog open', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'POST /api/tables/t1/fields': { status: 409, body: { error: { code: 'conflict', message: 'A field named "Year" already exists' } } },
  });
  const onClose = open();
  const user = userEvent.setup();
  const name = screen.getByLabelText('Field name');
  await user.type(name, 'Year');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('A field named "Year" already exists');
  expect(name).toHaveAccessibleDescription('A field named "Year" already exists');
  expect(onClose).not.toHaveBeenCalled();
});

test('Cancel closes without saving', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const onClose = open();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalled();
  expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
});
