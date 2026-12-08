import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FieldDef } from '@shortline/shared';
import { CellEditor } from './CellEditor';

const base = { tableId: 't1', required: false, position: 0, options: null, config: null };
const numberField: FieldDef = { ...base, id: 'f_year', name: 'Year', type: 'number' };
const textField: FieldDef = { ...base, id: 'f_name', name: 'Name', type: 'text' };
const dateField: FieldDef = { ...base, id: 'f_due', name: 'Due', type: 'date' };
const checkField: FieldDef = { ...base, id: 'f_done', name: 'Done', type: 'checkbox' };
const choiceField: FieldDef = { ...base, id: 'f_kind', name: 'Kind', type: 'choice', options: ['Red', 'Green'] };

test('number cells use the decimal keypad and commit the number as its decimal text', async () => {
  const onCommit = vi.fn();
  render(<CellEditor field={numberField} value={null} error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  expect(input).toHaveAttribute('inputmode', 'decimal');
  await userEvent.type(input, '2019{Enter}');
  expect(onCommit).toHaveBeenCalledWith('2019');
});

test('number cells commit null for an empty box and the raw text when it is not a number', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(<CellEditor field={numberField} value={5} error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  await user.clear(input);
  await user.keyboard('{Enter}');
  expect(onCommit).toHaveBeenLastCalledWith(null);

  rerender(<CellEditor field={numberField} value={null} error={undefined} onCommit={onCommit} />);
  await user.type(input, 'abc{Enter}');
  expect(onCommit).toHaveBeenLastCalledWith('abc');
});

test('a cell saves on blur only when the value changed, and not twice for Enter then blur', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  render(<CellEditor field={textField} value="Tractor" error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  await user.click(input);
  await user.tab();
  expect(onCommit).not.toHaveBeenCalled();

  await user.click(input);
  await user.type(input, ' 2{Enter}');
  await user.tab();
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit).toHaveBeenCalledWith('Tractor 2');
});

test('Escape puts back the last saved value without saving', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  render(<CellEditor field={textField} value="Tractor" error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  await user.type(input, ' extra{Escape}');
  expect(input).toHaveValue('Tractor');
  await user.tab();
  expect(onCommit).not.toHaveBeenCalled();
});

test('an error shows under the cell, is linked to it, and the typed text stays', async () => {
  render(<CellEditor field={numberField} value={null} error="Enter a number" onCommit={vi.fn()} label="Year for record 1" />);
  const input = screen.getByLabelText('Year for record 1');
  expect(input).toHaveAccessibleDescription('Enter a number');
  expect(input).toHaveAttribute('aria-invalid', 'true');
});

test('a required editor marks its input aria-required, and an editor that is not required does not', () => {
  const { unmount } = render(<CellEditor live required field={numberField} value={null} error={undefined} onCommit={vi.fn()} />);
  expect(screen.getByLabelText('Year')).toHaveAttribute('aria-required', 'true');
  unmount();
  const chosen = render(<CellEditor live required field={choiceField} value={null} error={undefined} onCommit={vi.fn()} />);
  expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveAttribute('aria-required', 'true');
  chosen.unmount();
  render(<CellEditor live field={textField} value={null} error={undefined} onCommit={vi.fn()} />);
  expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-required');
});

test('a read-only editor keeps focus and takes no typing', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(<CellEditor live field={textField} value="T-1" error={undefined} onCommit={onCommit} />);
  const input = screen.getByLabelText('Name');
  await user.click(input);
  rerender(<CellEditor live readOnly field={textField} value="T-1" error={undefined} onCommit={onCommit} />);
  expect(input).toHaveAttribute('readonly');
  expect(input).toHaveFocus();
  await user.type(input, 'x');
  expect(input).toHaveValue('T-1');
  expect(onCommit).not.toHaveBeenCalled();
  rerender(<CellEditor live field={textField} value="T-1" error={undefined} onCommit={onCommit} />);
  expect(input).not.toHaveAttribute('readonly');
  await user.type(input, 'x');
  expect(onCommit).toHaveBeenLastCalledWith('T-1x');
});

test('a change that reaches a read-only editor (a date picker, a paste) is not shown and not committed', () => {
  const onCommit = vi.fn();
  const { unmount } = render(<CellEditor live readOnly field={dateField} value="2026-12-01" error={undefined} onCommit={onCommit} />);
  const day = screen.getByLabelText('Due');
  fireEvent.change(day, { target: { value: '2027-03-04' } });
  expect(day).toHaveValue('2026-12-01');
  unmount();
  render(<CellEditor live readOnly field={textField} value="T-1" error={undefined} onCommit={onCommit} />);
  const name = screen.getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'pasted' } });
  expect(name).toHaveValue('T-1');
  expect(onCommit).not.toHaveBeenCalled();
});

test('a read-only choice list says it is unavailable, keeps focus and keeps its value', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(<CellEditor live field={choiceField} value="Red" error={undefined} onCommit={onCommit} />);
  const select = screen.getByRole('combobox', { name: 'Kind' });
  expect(select).not.toHaveAttribute('aria-disabled');
  await user.click(select);
  rerender(<CellEditor live readOnly field={choiceField} value="Red" error={undefined} onCommit={onCommit} />);
  expect(select).toHaveAttribute('aria-disabled', 'true');
  expect(select).toBeEnabled();
  expect(select).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  await user.selectOptions(select, 'Green');
  fireEvent.change(select, { target: { value: 'Green' } });
  expect(select).toHaveValue('Red');
  expect(select).toHaveFocus();
  expect(onCommit).not.toHaveBeenCalled();
});

test('date, checkbox and choice cells use their own controls', async () => {
  const onCommit = vi.fn();
  const user = userEvent.setup();
  const { unmount } = render(<CellEditor field={dateField} value="2026-12-01" error={undefined} onCommit={onCommit} label="Due" />);
  expect(screen.getByLabelText('Due')).toHaveAttribute('type', 'date');
  expect(screen.getByLabelText('Due')).toHaveValue('2026-12-01');
  unmount();

  const checked = render(<CellEditor field={checkField} value={false} error={undefined} onCommit={onCommit} />);
  await user.click(screen.getByRole('checkbox', { name: 'Done' }));
  expect(onCommit).toHaveBeenLastCalledWith(true);
  checked.unmount();
  // A tap beside the box, on its full-size target, ticks it too; the target adds nothing to the box's name.
  const target = render(<CellEditor field={checkField} value={false} error={undefined} onCommit={onCommit} />);
  const hit = screen.getByRole('checkbox', { name: 'Done' }).closest('label.cell-check-hit')!;
  expect(hit).not.toBeNull();
  onCommit.mockClear();
  await user.click(hit);
  expect(onCommit).toHaveBeenLastCalledWith(true);
  target.unmount();

  render(<CellEditor field={choiceField} value={null} error={undefined} onCommit={onCommit} />);
  const select = screen.getByRole('combobox', { name: 'Kind' });
  expect(Array.from((select as HTMLSelectElement).options).map((o) => o.text)).toEqual(['', 'Red', 'Green']);
  await user.selectOptions(select, 'Green');
  expect(onCommit).toHaveBeenLastCalledWith('Green');
  await user.selectOptions(select, '');
  expect(onCommit).toHaveBeenLastCalledWith(null);
});

test('a number box commits the decimal text a number field stores, by text alone: every digit kept, never rounded', () => {
  const onCommit = vi.fn();
  render(<CellEditor live field={numberField} value={null} error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  const typed = (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    return onCommit.mock.lastCall?.[0];
  };
  // Plain decimals, tidied by their text only.
  expect([typed('12345678901.123456'), typed(' 30000 '), typed('-1.5'), typed('30000.'), typed('+5'), typed('.5'), typed('-.25'), typed('')])
    .toEqual(['12345678901.123456', '30000', '-1.5', '30000', '5', '0.5', '-0.25', null]);
  // Anything else goes as typed, for the server to refuse: never the number a browser would make of it.
  expect([typed('1e3'), typed('0x10'), typed('Infinity'), typed('1,000'), typed('123456789012.1234567891'), typed('1234567890123456'), typed('abc'), typed('.'), typed('-')])
    .toEqual(['1e3', '0x10', 'Infinity', '1,000', '123456789012.1234567891', '1234567890123456', 'abc', '.', '-']);
  // The same in a grid cell, which commits as it is left.
  onCommit.mockClear();
  render(<CellEditor field={{ ...numberField, id: 'f_other', name: 'Other' }} value={null} error={undefined} onCommit={onCommit} />);
  const cell = screen.getByRole('textbox', { name: 'Other' });
  fireEvent.change(cell, { target: { value: '12345678901.123456' } });
  fireEvent.blur(cell);
  expect(onCommit).toHaveBeenLastCalledWith('12345678901.123456');
});

test('a number cell left as it was sends nothing, though the server sent its value as a number', () => {
  const onCommit = vi.fn();
  render(<CellEditor field={numberField} value={2020.5} error={undefined} onCommit={onCommit} />);
  const cell = screen.getByRole('textbox');
  expect(cell).toHaveValue('2020.5');
  fireEvent.focus(cell);
  fireEvent.blur(cell);
  fireEvent.keyDown(cell, { key: 'Enter' });
  expect(onCommit).not.toHaveBeenCalled();
});
