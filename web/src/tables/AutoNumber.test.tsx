import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FieldDef, TableDef } from '@tabulary/shared';
import { AUTONUMBER_MESSAGES } from '@tabulary/shared/autonumber';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { AddFieldDialog } from './AddFieldDialog';
import { FieldMenu } from './FieldMenu';
import { RecordGrid } from './RecordGrid';
import { NAME_ID, field, record } from './fixtures';

const NO_ID = 'f_po';
const poField: FieldDef = field(NO_ID, 't1', 'PO no.', 'autonumber', { kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1003 }, 1);
const orders: TableDef = {
  id: 't1', appId: 'app1', name: 'Orders', labelFieldId: null,
  fields: [field(NAME_ID, 't1', 'Name', 'text', null, 0), poField],
};
const saved = { id: 'f9', tableId: 't1', name: 'PO no.', type: 'autonumber', required: false, position: 2, options: null, config: { kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1001 } };

const calls = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method);
const body = (method: string) => JSON.parse(String(calls(method)[0]?.[1]?.body));

describe('the field designer', () => {
  async function chooseKind() {
    mockApi({ 'GET /api/me': { body: owner }, 'POST /api/tables/t1/fields': { status: 201, body: saved } });
    const onClose = vi.fn();
    renderApp(<AddFieldDialog tableId="t1" appId="app1" onClose={onClose} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Field name'), 'PO no.');
    await user.selectOptions(screen.getByLabelText('Kind'), 'Automatic number');
    return { user, onClose };
  }

  test('offers the start, the least digits and the next number, and shows the next record\'s number as it is typed', async () => {
    const { user } = await chooseKind();
    expect(screen.getByLabelText('Start of the number')).toHaveValue('');
    expect(screen.getByLabelText('Least digits')).toHaveValue('4');
    expect(screen.getByLabelText('Next number')).toHaveValue('1');
    expect(screen.getByText('The next record gets 0001')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Start of the number'), 'PO-');
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '1001');
    expect(screen.getByText('The next record gets PO-1001')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Least digits'));
    await user.type(screen.getByLabelText('Least digits'), '6');
    expect(screen.getByText('The next record gets PO-001001')).toBeInTheDocument();
    // A number that needs more digits than asked for is shown whole.
    await user.clear(screen.getByLabelText('Least digits'));
    await user.type(screen.getByLabelText('Least digits'), '2');
    expect(screen.getByText('The next record gets PO-1001')).toBeInTheDocument();
    // It is never required.
    expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
  });

  test('says what is wrong with each setting, shows no example and holds Save until all are right', async () => {
    const { user } = await chooseKind();
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeEnabled();
    await user.type(screen.getByLabelText('Start of the number'), 'PO:');
    expect(screen.getByLabelText('Start of the number')).toHaveAccessibleDescription(AUTONUMBER_MESSAGES.prefixChars);
    expect(save).toBeDisabled();
    await user.clear(screen.getByLabelText('Start of the number'));
    await user.type(screen.getByLabelText('Start of the number'), 'A'.repeat(13));
    expect(screen.getByText(AUTONUMBER_MESSAGES.prefixLength)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Start of the number'));
    await user.clear(screen.getByLabelText('Least digits'));
    await user.type(screen.getByLabelText('Least digits'), '11');
    expect(screen.getByText(AUTONUMBER_MESSAGES.digits)).toBeInTheDocument();
    expect(screen.queryByText(/The next record gets/)).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('Least digits'));
    await user.type(screen.getByLabelText('Least digits'), '4');
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '0');
    expect(screen.getByText(AUTONUMBER_MESSAGES.next)).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '12');
    expect(save).toBeEnabled();
  });

  test('saves an Automatic number with its settings', async () => {
    const { user, onClose } = await chooseKind();
    await user.type(screen.getByLabelText('Start of the number'), 'PO-');
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '1001');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body('POST')).toEqual({ name: 'PO no.', type: 'autonumber', config: { kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1001 } });
  });

  test('a message of the server stays under its box until that box changes', async () => {
    mockApi({
      'GET /api/me': { body: owner },
      'POST /api/tables/t1/fields': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { next: 'This table has 5 records to number, so the next number can be at most 9,999,999,995' } } } },
    });
    renderApp(<AddFieldDialog tableId="t1" appId="app1" onClose={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Field name'), 'PO no.');
    await user.selectOptions(screen.getByLabelText('Kind'), 'Automatic number');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/This table has 5 records to number/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Next number'), '0');
    expect(screen.queryByText(/This table has 5 records to number/)).not.toBeInTheDocument();
  });
});

describe('the field menu', () => {
  async function openNumbering() {
    mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_po': { body: poField } });
    renderApp(<FieldMenu field={poField} table={orders} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Field options for PO no.' }));
    expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit numbering' }));
    return user;
  }

  test('Edit numbering starts from the field\'s settings and only a higher next number can be saved', async () => {
    const user = await openNumbering();
    expect(screen.getByLabelText('Start of the number')).toHaveValue('PO-');
    expect(screen.getByLabelText('Next number')).toHaveValue('1003');
    expect(screen.getByText('The next record gets PO-1003')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '1002');
    expect(screen.getByText(AUTONUMBER_MESSAGES.nextBelow(1002))).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.clear(screen.getByLabelText('Next number'));
    await user.type(screen.getByLabelText('Next number'), '2000');
    await user.clear(screen.getByLabelText('Start of the number'));
    await user.type(screen.getByLabelText('Start of the number'), 'WO-');
    expect(screen.getByText('The next record gets WO-2000')).toBeInTheDocument();
    await user.click(save);
    await vi.waitFor(() => expect(screen.queryByLabelText('Next number')).not.toBeInTheDocument());
    expect(body('PATCH')).toEqual({ config: { prefix: 'WO-', digits: 4, next: 2000 } });
  });
});

describe('records', () => {
  const base = { 'GET /api/me': { body: owner }, 'GET /api/tables/t1': { body: orders } };

  test('a new record\'s form shows the field\'s label with Given when saved, takes no number, and sends none', async () => {
    mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7, { [NAME_ID]: 'Baler', [NO_ID]: 'PO-1003' }) } });
    renderApp(<App />, '/tables/t1/records/new');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), 'Baler');
    expect(screen.getByText('PO no.')).toBeInTheDocument();
    const shown = screen.getByLabelText('PO no.');
    expect(shown.tagName).toBe('OUTPUT');
    expect(shown).toHaveTextContent('Given when saved');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(body('POST')).toEqual({ values: { [NAME_ID]: 'Baler' } });
  });

  test('a saved record shows its number as text that cannot be changed, and saving sends only what was typed', async () => {
    mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: record(1, { [NAME_ID]: 'Tractor', [NO_ID]: 'PO-1002' }) },
      'PATCH /api/tables/t1/records/r1': { body: record(1, { [NAME_ID]: 'Tractor 2', [NO_ID]: 'PO-1002' }) } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const shown = await screen.findByLabelText('PO no.');
    expect(shown.tagName).toBe('OUTPUT');
    expect(shown).toHaveTextContent('PO-1002');
    await user.type(screen.getByLabelText('Name'), ' 2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
    expect(body('PATCH')).toEqual({ version: 1, values: { [NAME_ID]: 'Tractor 2' } });
  });

  test('the grid shows the number as a read-only cell', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [
      record(1, { [NAME_ID]: 'A', [NO_ID]: 'PO-1001' }), record(2, { [NAME_ID]: 'B', [NO_ID]: 'PO-1002' })], nextCursor: null } } });
    renderApp(<RecordGrid table={orders} />);
    expect(await screen.findByRole('cell', { name: 'PO-1001' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'PO-1002' })).toBeInTheDocument();
    expect(screen.queryByLabelText('PO no. for record 1')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name for record 1')).toBeInTheDocument();
  });
});
