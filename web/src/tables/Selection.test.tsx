import { act, fireEvent, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RecordDto, TableDef, TableRights } from '@tabulary/shared';
import { BULK_LIMIT, BULK_MESSAGES, SELECTION_FULL } from '@tabulary/shared/bulk';
import { RecordGrid } from './RecordGrid';
import { useSelection } from './selection';
import { mockApi, owner, renderApp } from '../test-utils';
import { record, table, YEAR_ID } from './fixtures';

const rights = (r: Partial<TableRights>): TableDef => ({ ...table, access: { design: false, add: true, change: true, delete: true, export: true, readOnly: [], ...r } });
const rows = (n: number): RecordDto[] => Array.from({ length: n }, (_, i) => record(i + 1));
const list = (items: RecordDto[]) => ({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items, nextCursor: null } } });
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');
const box = (name: string) => screen.findByRole('checkbox', { name });

describe('the selection', () => {
  const shown = ['a', 'b', 'c', 'd', 'e'];

  test('ticks, unticks, and keeps what was ticked as the rows shown change', () => {
    const { result } = renderHook(() => useSelection());
    act(() => result.current.toggle('b', shown));
    act(() => result.current.toggle('d', shown));
    expect([...result.current.ids]).toEqual(['b', 'd']);
    expect(result.current.stateOf(shown)).toBe('some');
    // Rows sorted or paged away stay ticked, and are sent after those shown.
    expect(result.current.ordered(['d', 'x', 'b'])).toEqual(['d', 'b']);
    expect(result.current.ordered(['x', 'd'])).toEqual(['d', 'b']);
    act(() => result.current.toggle('b', shown));
    expect([...result.current.ids]).toEqual(['d']);
  });

  test('the header ticks every row shown, then unticks them', () => {
    const { result } = renderHook(() => useSelection());
    act(() => result.current.toggleAll(shown));
    expect(result.current.count).toBe(5);
    expect(result.current.stateOf(shown)).toBe('all');
    act(() => result.current.toggleAll(shown));
    expect(result.current.count).toBe(0);
    expect(result.current.stateOf(shown)).toBe('none');
  });

  test('shift ticks the run from the last row ticked, in either direction', () => {
    const { result } = renderHook(() => useSelection());
    act(() => result.current.toggle('b', shown));
    act(() => result.current.toggle('d', shown, true));
    expect([...result.current.ids].sort()).toEqual(['b', 'c', 'd']);
    act(() => result.current.toggle('a', shown, true));
    expect([...result.current.ids].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  test('the 501st record is refused with a line that says so, and the line goes with the next change', () => {
    const many = Array.from({ length: BULK_LIMIT + 1 }, (_, i) => `r${i}`);
    const { result } = renderHook(() => useSelection());
    act(() => result.current.toggleAll(many));
    expect(result.current.count).toBe(BULK_LIMIT);
    expect(result.current.full).toBe(SELECTION_FULL);
    act(() => result.current.toggle('r500', many));
    expect(result.current.has('r500')).toBe(false);
    act(() => result.current.toggle('r0', many));
    expect(result.current.count).toBe(BULK_LIMIT - 1);
    expect(result.current.full).toBeNull();
    act(() => result.current.clear());
    expect(result.current.count).toBe(0);
  });
});

describe('ticking rows of a grid', () => {
  test('each row has a box named for its record and the bar counts what is ticked', async () => {
    mockApi(list(rows(3)));
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 2'));
    expect(screen.getByRole('checkbox', { name: 'Select Tractor 2' })).toBeChecked();
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 3' }));
    expect(screen.getByText('2 selected')).toHaveAttribute('role', 'status');
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Tractor 2' })).not.toBeChecked();
  });

  test('the header box ticks every row shown, and is mixed while only some are ticked', async () => {
    mockApi(list(rows(3)));
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await box('Select Tractor 1');
    const head = screen.getByRole('checkbox', { name: 'Select all records shown' }) as HTMLInputElement;
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 1' }));
    expect(head.indeterminate).toBe(true);
    expect(head).not.toBeChecked();
    await user.click(head);
    expect(head.indeterminate).toBe(false);
    expect(head).toBeChecked();
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    await user.click(head);
    expect(screen.queryByText('3 selected')).not.toBeInTheDocument();
  });

  test('shift-click ticks every row between', async () => {
    mockApi(list(rows(5)));
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 2'));
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 4' }));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Tractor 3' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Tractor 5' })).not.toBeChecked();
  });

  test('the 501st record is refused with a plain line', async () => {
    mockApi(list(rows(BULK_LIMIT + 1)));
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await box('Select Tractor 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select all records shown' }));
    expect(screen.getByText(`${BULK_LIMIT} selected`)).toBeInTheDocument();
    expect(screen.getByText(SELECTION_FULL)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: `Select Tractor ${BULK_LIMIT + 1}` })).not.toBeChecked();
  });

  test('a reader who can do nothing with many records is shown no tick boxes', async () => {
    mockApi(list(rows(2)));
    renderApp(<RecordGrid table={rights({ change: false, delete: false, export: false })} />);
    await screen.findByText('Tractor 1');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});

describe('the bar by role', () => {
  async function ticked(t: TableDef) {
    mockApi(list(rows(2)));
    renderApp(<RecordGrid table={t} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 1'));
    return user;
  }
  const names = () => within(screen.getByRole('group', { name: 'What to do with the selected records' })).getAllByRole('button').map((b) => b.textContent);

  test('an owner is offered every action', async () => {
    await ticked(table);
    expect(names()).toEqual(['Change a field', 'Export CSV', 'Export Excel', 'Print', 'Delete']);
  });

  test('a reader who may only read and export sees no change and no delete', async () => {
    await ticked(rights({ change: false, delete: false }));
    expect(names()).toEqual(['Export CSV', 'Export Excel', 'Print']);
  });

  test('a reader who may change and delete but not export sees neither export nor print', async () => {
    await ticked(rights({ export: false }));
    expect(names()).toEqual(['Change a field', 'Delete']);
  });

  test('a reader whose every writable field is read-only is not offered a change', async () => {
    await ticked(rights({ readOnly: ['f_name', YEAR_ID] }));
    expect(names()).toEqual(['Export CSV', 'Export Excel', 'Print', 'Delete']);
  });
});

describe('deleting the ticked records', () => {
  test('the dialog says how many, one request deletes them, and the selection is gone with a result line', async () => {
    mockApi({ ...list(rows(3)), 'POST /api/tables/t1/records/delete': { body: { deleted: 2 } } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 1'));
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 3' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText("Delete 2 records? This can't be undone.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete 2 records' }));
    expect(await screen.findByText('Deleted 2 records.')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ ids: ['r1', 'r3'] });
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  });

  test('a refusal is shown in the dialog in the server\'s words and nothing is unticked', async () => {
    const why = '2 of the ticked records are linked from other records, so none of them was deleted.';
    mockApi({ ...list(rows(3)), 'POST /api/tables/t1/records/delete': { status: 409, body: { error: { code: 'conflict', message: why } } } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await box('Select Tractor 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select all records shown' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(await screen.findByRole('button', { name: 'Delete 3 records' }));
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(screen.getByText('3 selected')).toBeInTheDocument();
  });
});

describe('changing one field on the ticked records', () => {
  test('the picker offers writable fields, the value goes in one request, and the selection is gone', async () => {
    mockApi({ ...list(rows(3)), 'POST /api/tables/t1/records/change': { body: { changed: 2 } } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 1'));
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 2' }));
    await user.click(screen.getByRole('button', { name: 'Change a field' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change a field' });
    const picker = within(dialog).getByRole('combobox', { name: 'Field to change' });
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a field', 'Name', 'Year']);
    await user.selectOptions(picker, 'Year');
    const input = within(dialog).getByLabelText('New value for Year');
    await user.type(input, '1999');
    await user.click(within(dialog).getByRole('button', { name: 'Change 2 records' }));
    expect(await screen.findByText('Changed Year on 2 records.')).toBeInTheDocument();
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ ids: ['r1', 'r2'], fieldId: YEAR_ID, value: '1999' });
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  });

  test('a field can be emptied, and a choice is asked for first', async () => {
    mockApi({ ...list(rows(2)), 'POST /api/tables/t1/records/change': { body: { changed: 2 } } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await box('Select Tractor 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select all records shown' }));
    await user.click(screen.getByRole('button', { name: 'Change a field' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change a field' });
    await user.click(within(dialog).getByRole('button', { name: 'Change 2 records' }));
    expect(await within(dialog).findByText(BULK_MESSAGES.noField)).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Field to change' }), 'Year');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Set Year to empty' }));
    await user.click(within(dialog).getByRole('button', { name: 'Change 2 records' }));
    await screen.findByText('Changed Year on 2 records.');
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ ids: ['r1', 'r2'], fieldId: YEAR_ID, value: null });
  });

  test('a refusal names the record and leaves the dialog open', async () => {
    const why = 'Nothing was changed. Tractor 2: Enter a number';
    mockApi({ ...list(rows(2)), 'POST /api/tables/t1/records/change': { status: 422, body: { error: { code: 'invalid', message: why } } } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await box('Select Tractor 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select all records shown' }));
    await user.click(screen.getByRole('button', { name: 'Change a field' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change a field' });
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Field to change' }), 'Year');
    await user.type(within(dialog).getByLabelText('New value for Year'), '5');
    await user.click(within(dialog).getByRole('button', { name: 'Change 2 records' }));
    expect(await within(dialog).findByText(why)).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  test('a calculated field, an automatic number and files are not offered', async () => {
    const t: TableDef = { ...table, fields: [...table.fields,
      { id: 'f_calc', tableId: 't1', name: 'Calc', type: 'formula', required: false, position: 2, options: null, config: { expression: 'Year', ast: { kind: 'field', id: YEAR_ID }, resultType: 'number' } as never },
      { id: 'f_auto', tableId: 't1', name: 'Ref', type: 'autonumber', required: false, position: 3, options: null, config: null },
      { id: 'f_files', tableId: 't1', name: 'Docs', type: 'attachment', required: false, position: 4, options: null, config: null }] };
    mockApi(list(rows(2)));
    renderApp(<RecordGrid table={t} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 1'));
    await user.click(screen.getByRole('button', { name: 'Change a field' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Change a field' })).getByRole('combobox', { name: 'Field to change' });
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a field', 'Name', 'Year']);
  });
});

describe('exporting and printing the ticked records', () => {
  test('export asks for a file of the ticked ids only', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    mockApi({ ...list(rows(3)), 'POST /api/tables/t1/records/export': { body: {} } });
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 1'));
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 3' }));
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(String(posts()[0]![0])).toContain('/api/tables/t1/records/export?format=csv');
    expect(JSON.parse(String(posts()[0]![1]?.body))).toEqual({ ids: ['r1', 'r3'], columns: ['f_name', YEAR_ID] });
  });
});

describe('on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('the list has a box at the left of each row, and a tap on it does not open the record', async () => {
    mockApi(list(rows(2)));
    renderApp(<RecordGrid table={table} />);
    const user = userEvent.setup();
    await user.click(await box('Select Tractor 2'));
    expect(screen.getByRole('checkbox', { name: 'Select Tractor 2' })).toBeChecked();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(document.querySelector('.selection-bar')).toHaveClass('on');
  });

  test('shift does not make a range', async () => {
    mockApi(list(rows(4)));
    renderApp(<RecordGrid table={table} />);
    await box('Select Tractor 1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Tractor 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Tractor 4' }), { shiftKey: true });
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });
});
