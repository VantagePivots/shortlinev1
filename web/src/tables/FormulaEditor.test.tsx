import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TableDef } from '@shortline/shared';
import { FormulaEditor } from './FormulaEditor';
import { field, formula, machines, orders } from './fixtures';
import { typeText } from '../test-utils';

function Harness({ table = orders, fieldId = null, initial = '' }: { table?: TableDef; fieldId?: string | null; initial?: string }) {
  const [value, setValue] = useState(initial);
  return <FormulaEditor table={table} tables={[table, machines]} fieldId={fieldId} value={value} onChange={setValue} />;
}

test('the line under the box shows the result kind or the problem as the person types', async () => {
  render(<Harness />);
  const user = userEvent.setup();
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours] * [Rate]');
  expect(box).toHaveAccessibleDescription('Result: number');
  await user.clear(box);
  await typeText(user, box, '[Hrs]');
  expect(box).toHaveAccessibleDescription('There is no field named "Hrs" (at character 1)');
  expect(box).toHaveAttribute('aria-invalid', 'true');
  await user.clear(box);
  await typeText(user, box, '[Notes] * 2');
  expect(box).toHaveAccessibleDescription('"Notes" is text, so it can\'t be multiplied (at character 1)');
  await user.clear(box);
  await typeText(user, box, '[Machine name] = "JD"');
  expect(box).toHaveAccessibleDescription('Result: yes/no');
});

test('a leading =, a number from its point and spaces of any kind are read as a person means them', async () => {
  render(<Harness />);
  const user = userEvent.setup();
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '=[Hours] * .5');
  expect(box).toHaveAccessibleDescription('Result: number');
  expect(box).not.toHaveAttribute('aria-invalid');
  await user.clear(box);
  await typeText(user, box, '[Notes] <> \u201cx\u201d');
  expect(box).toHaveAccessibleDescription('Result: yes/no');
});

test('the box counts as empty exactly when the server would say nothing was typed', () => {
  const { rerender } = render(<FormulaEditor table={orders} tables={[orders, machines]} fieldId={null} value={'\u00a0\u2003\ufeff'}
    onChange={() => undefined} />);
  const box = screen.getByLabelText('Formula');
  expect(box).toHaveAccessibleDescription('');
  expect(box).not.toHaveAttribute('aria-invalid');
  // A line separator is not a space between parts, though trimming text would drop it.
  rerender(<FormulaEditor table={orders} tables={[orders, machines]} fieldId={null} value={'\u2028'} onChange={() => undefined} />);
  expect(box).toHaveAccessibleDescription('"\u2028" can\'t be used in a formula (at character 1)');
  expect(box).toHaveAttribute('aria-invalid', 'true');
});

test('the line is polite, empty for an empty box, and gives way to a server message', () => {
  const { rerender } = render(<FormulaEditor table={orders} tables={[orders, machines]} fieldId={null} value="" onChange={() => undefined} />);
  const box = screen.getByLabelText('Formula');
  expect(box).toHaveAccessibleDescription('');
  expect(box).not.toHaveAttribute('aria-invalid');
  const line = document.getElementById(box.getAttribute('aria-describedby')!)!;
  expect(line).toHaveAttribute('aria-live', 'polite');
  rerender(<FormulaEditor table={orders} tables={[orders, machines]} fieldId={null} value="[Hours]" onChange={() => undefined}
    serverError="Other fields depend on this formula" />);
  expect(box).toHaveAccessibleDescription('Other fields depend on this formula');
  expect(box).toHaveAttribute('aria-invalid', 'true');
});

test('tapping a field puts it in at the cursor', async () => {
  render(<Harness />);
  const user = userEvent.setup();
  const box = screen.getByLabelText<HTMLTextAreaElement>('Formula');
  const fields = screen.getByRole('group', { name: 'Fields' });
  expect(within(fields).getAllByRole('button').map((b) => b.textContent))
    .toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Total', 'Machine name', 'Job']);
  await typeText(user, box, '[Hours] * ');
  await user.click(within(fields).getByRole('button', { name: 'Rate' }));
  expect(box).toHaveValue('[Hours] * [Rate]');
  expect(box).toHaveFocus();
  expect(box.selectionStart).toBe('[Hours] * [Rate]'.length);
  box.setSelectionRange(0, 0);
  await user.click(within(fields).getByRole('button', { name: 'Parts cost' }));
  expect(box).toHaveValue('[Parts cost][Hours] * [Rate]');
  expect(box.selectionStart).toBe('[Parts cost]'.length);
});

test('a tap replaces the selected text', async () => {
  render(<Harness initial="1 + 2" />);
  const box = screen.getByLabelText<HTMLTextAreaElement>('Formula');
  box.setSelectionRange(4, 5);
  await userEvent.setup().click(within(screen.getByRole('group', { name: 'Fields' })).getByRole('button', { name: 'Hours' }));
  expect(box).toHaveValue('1 + [Hours]');
});

test('a field being changed is not offered to itself, and a name with ] is written with ]]', async () => {
  const sized = { ...orders, fields: [...orders.fields, field('f_size', 't5', 'Size [in]', 'number', null, 9)] };
  render(<Harness table={sized} fieldId="f_total" />);
  const fields = screen.getByRole('group', { name: 'Fields' });
  expect(within(fields).queryByRole('button', { name: 'Total' })).not.toBeInTheDocument();
  await userEvent.setup().click(within(fields).getByRole('button', { name: 'Size [in]' }));
  expect(screen.getByLabelText('Formula')).toHaveValue('[Size [in]]]');
});

test('a formula being changed is not offered the fields built on it, directly or through other formulas', () => {
  // Job uses Machine name and Notes; Twice uses Total; Again uses Twice. Changing Total offers neither Twice nor Again.
  const twice = formula('f_twice', 't5', 'Twice', { k: 'op', op: '*', a: { k: 'field', id: 'f_total' }, b: { k: 'num', v: '2' } },
    'number', '[Total] * 2', 20);
  const again = formula('f_again', 't5', 'Again', { k: 'op', op: '+', a: { k: 'field', id: 'f_twice' }, b: { k: 'num', v: '1' } },
    'number', '[Twice] + 1', 21);
  const built = { ...orders, fields: [...orders.fields, twice, again] };
  const names = () => within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button').map((b) => b.textContent);
  const { unmount } = render(<Harness table={built} fieldId="f_total" />);
  expect(names()).toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Machine name', 'Job']);
  unmount();
  render(<Harness table={built} fieldId="f_job" />);
  expect(names()).toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Total', 'Machine name', 'Twice', 'Again']);
});

test('the functions are listed, one line each', () => {
  render(<Harness />);
  expect(screen.getByText('Functions')).toBeInTheDocument();
  expect(screen.getByText('round(number, places)').closest('li')).toHaveTextContent(
    'round(number, places) Rounds to that many decimal places, or to a whole number when places is left out');
  expect(screen.getAllByRole('listitem', { hidden: true })).toHaveLength(20);   // inside a closed <details>, so hidden: true
});

test('a problem after an emoji is placed by characters as a person counts them', () => {
  render(<FormulaEditor table={orders} tables={[orders, machines]} fieldId={null} value={'"🚜🚜" & [Hrs]'} onChange={() => undefined} />);
  expect(screen.getByLabelText('Formula')).toHaveAccessibleDescription('There is no field named "Hrs" (at character 8)');
});
