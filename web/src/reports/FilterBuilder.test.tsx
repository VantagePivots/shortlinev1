import { useRef, useState } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Condition, Filter, TableDef } from '@shortline/shared';
import { filterProblems } from '@shortline/shared/filter';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { field, formula, machine, people } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { FilterBuilder, NO_FILTER_FIELDS, filterFields, newCondition } from './FilterBuilder';
import { appTables, workOrders } from './fixtures';

const tables = new Map(appTables.map((t) => [t.id, t]));
let latest: Filter = { match: 'all', conditions: [] };

/** The builder as the designer holds it: the filter in state, its problems by the shared check. */
function Holder({ start, held = false, table = workOrders }: { start: Filter; held?: boolean; table?: TableDef }) {
  const [filter, setFilter] = useState(start);
  latest = filter;
  return <FilterBuilder table={table} tables={tables} filter={filter} problems={filterProblems(filter, { fields: table.fields, tables }, 'save')} held={held} onChange={setFilter} />;
}

const cond = (n: number) => screen.getByRole('group', { name: `Condition ${n}` });
const optionsOf = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const c = (fieldId: string, op: Condition['op'], value: Condition['value'] = null): Condition => ({ fieldId, op, value });

beforeEach(() => mockApi({ 'GET /api/me': { body: owner },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R'), machine('2', 'Kubota M7')], nextCursor: null } } }));

test('a new condition starts on the first field with its first condition, and says what its value needs until it has one', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [] }} />);
  const user = userEvent.setup();
  expect(await screen.findByText('No conditions: every record is in the report.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  expect(within(cond(1)).getByLabelText('Field')).toHaveValue('f_title');
  expect(optionsOf(within(cond(1)).getByLabelText('Field'))).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Photos']);
  expect(optionsOf(within(cond(1)).getByLabelText('Condition'))).toEqual(['is', 'is not', 'contains', 'does not contain', 'starts with', 'is empty', 'is not empty']);
  expect(cond(1)).toHaveAccessibleDescription('Enter the text to look for');
  await user.type(within(cond(1)).getByLabelText('Text'), 'leak');
  expect(cond(1)).not.toHaveAccessibleDescription('Enter the text to look for');
  expect(latest).toEqual({ match: 'all', conditions: [c('f_title', 'is', 'leak')] });
  await user.selectOptions(screen.getByLabelText('Records must match'), 'any of the conditions');
  expect(latest.match).toBe('any');
});

test('each kind of field offers its own conditions and the value input it needs', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_title', 'is', '')] }} />);
  const user = userEvent.setup();
  const field = () => within(cond(1)).getByLabelText('Field');
  const op = () => within(cond(1)).getByLabelText('Condition');
  await user.selectOptions(await screen.findByLabelText('Field'), 'Cost');
  expect(optionsOf(op())).toEqual(['=', '≠', '>', '≥', '<', '≤', 'is empty', 'is not empty']);
  expect(within(cond(1)).getByLabelText('Number')).toHaveAttribute('inputmode', 'decimal');
  await user.type(within(cond(1)).getByLabelText('Number'), ' 12.5 ');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'eq', '12.5'));
  await user.selectOptions(field(), 'Status');
  expect(optionsOf(op())).toEqual(['is', 'is not', 'is any of', 'is empty', 'is not empty']);
  expect(optionsOf(within(cond(1)).getByLabelText('Choice'))).toEqual(['', 'Open', 'Waiting', 'Done']);
  await user.selectOptions(op(), 'is any of');
  const choices = within(cond(1)).getByRole('group', { name: 'Choices' });
  await user.click(within(choices).getByLabelText('Open'));
  await user.click(within(choices).getByLabelText('Waiting'));
  expect(latest.conditions[0]).toEqual(c('f_status', 'anyOf', ['Open', 'Waiting']));
  await user.selectOptions(field(), 'Due');
  expect(optionsOf(op())).toEqual(['is', 'is before', 'is after', 'is on or before', 'is on or after', 'is empty', 'is not empty']);
  expect(optionsOf(within(cond(1)).getByLabelText('Date or period'))).toEqual(['A date', 'today', 'yesterday', 'tomorrow', 'this week', 'last week',
    'this month', 'last month', 'this year', 'last year', 'the last N days', 'the next N days']);
  expect(latest.conditions[0]).toEqual(c('f_due', 'is', { period: 'today' }));
  await user.selectOptions(within(cond(1)).getByLabelText('Date or period'), 'the last N days');
  expect(within(cond(1)).getByLabelText('Number of days')).toHaveValue('7');
  await user.clear(within(cond(1)).getByLabelText('Number of days'));
  await user.type(within(cond(1)).getByLabelText('Number of days'), '400');
  expect(cond(1)).toHaveAccessibleDescription('Enter a number of days from 1 to 366');
  await user.selectOptions(within(cond(1)).getByLabelText('Date or period'), 'A date');
  fireEvent.change(within(cond(1)).getByLabelText('Date'), { target: { value: '2026-12-01' } });   // jsdom's date input takes a whole value
  await user.selectOptions(op(), 'is on or before');
  expect(latest.conditions[0]).toEqual(c('f_due', 'onOrBefore', { date: '2026-12-01' }));
  await user.selectOptions(field(), 'Done');
  expect(optionsOf(op())).toEqual(['is checked', 'is not checked']);
  expect(within(cond(1)).queryByRole('textbox')).not.toBeInTheDocument();
  await user.selectOptions(field(), 'Photos');
  expect(optionsOf(op())).toEqual(['is empty', 'is not empty']);
  await user.selectOptions(field(), 'Equipment');
  await user.selectOptions(op(), 'is not');
  await user.click(within(cond(1)).getByRole('searchbox', { name: 'Search for Record' }));
  await user.click(await screen.findByRole('button', { name: 'Kubota M7' }));
  expect(latest.conditions[0]).toEqual(c('f_machine', 'isNot', { id: '2', label: 'Kubota M7' }));
});

test('a record that no longer exists, a choice no longer on the field, and a condition that no longer fits are each shown so', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_machine', 'is', { id: '9', label: null }), c('f_status', 'is', 'Parts'), c('f_done', 'gt', '1')] }} />);
  expect(await within(cond(1)).findByText('That record no longer exists')).toBeInTheDocument();
  expect(within(cond(2)).getByLabelText('Choice')).toHaveValue('Parts');
  expect(within(within(cond(2)).getByLabelText('Choice')).getByRole('option', { name: 'Parts (no longer a choice)' })).toBeInTheDocument();
  expect(cond(2)).toHaveAccessibleDescription("That choice is no longer one of this field's choices");
  expect(within(cond(3)).getByLabelText('Condition')).toHaveValue('');
  expect(within(within(cond(3)).getByLabelText('Condition')).getByRole('option', { name: '> (no longer fits)' })).toBeInTheDocument();
  expect(cond(3)).toHaveAccessibleDescription('Choose a condition that fits this field');
});

test('Remove leaves focus on the next condition, else the one before, else Add condition', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_title', 'is', 'b'), c('f_title', 'is', 'c')] }} />);
  const user = userEvent.setup();
  expect(screen.getByRole('list')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));
  await vi.waitFor(() => expect(within(cond(2)).getByLabelText('Field')).toHaveFocus());
  expect(within(cond(2)).getByLabelText('Text')).toHaveValue('c');
  await user.click(screen.getByRole('button', { name: 'Remove condition 2' }));
  await vi.waitFor(() => expect(within(cond(1)).getByLabelText('Field')).toHaveFocus());
  await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add condition' })).toHaveFocus());
  expect(latest.conditions).toEqual([]);
});

test('a filter holds up to 20 conditions', async () => {
  const nineteen = Array.from({ length: 19 }, () => c('f_done', 'checked'));
  renderApp(<Holder start={{ match: 'all', conditions: nineteen }} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add condition' }));
  expect(screen.getByRole('button', { name: 'Add condition' })).toBeDisabled();
  expect(screen.getByText('A filter can have up to 20 conditions')).toBeInTheDocument();
  expect(latest.conditions).toHaveLength(20);
});

test('while a save is out every control keeps focus and takes no change', async () => {
  renderApp(<Holder held start={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_status', 'is', 'Open')] }} />);
  const user = userEvent.setup();
  const text = await within(cond(1)).findByLabelText('Text');
  expect(text).toHaveAttribute('readonly');
  await user.type(text, 'x');
  for (const el of [within(cond(1)).getByLabelText('Field'), within(cond(2)).getByLabelText('Choice'), screen.getByLabelText('Records must match'),
    within(cond(1)).getByRole('button', { name: 'Remove condition 1' }), screen.getByRole('button', { name: 'Add condition' })]) {
    expect(el).toHaveAttribute('aria-disabled', 'true');
  }
  for (const button of [screen.getByRole('button', { name: 'Remove condition 1' }), screen.getByRole('button', { name: 'Add condition' })]) {
    act(() => button.focus());
    await user.click(button);
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button).toHaveFocus();
  }
  expect(latest).toEqual({ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_status', 'is', 'Open')] });
});

test('after Add condition focus is on the new condition, the 20th included, as the button turns off', async () => {
  const eighteen = Array.from({ length: 18 }, () => c('f_done', 'checked'));
  renderApp(<Holder start={{ match: 'all', conditions: eighteen }} />);
  const user = userEvent.setup();
  const add = await screen.findByRole('button', { name: 'Add condition' });
  // The line that says why Add condition is off is there, empty, before it has anything to say.
  const limit = screen.getByRole('status');
  expect(limit).toBeEmptyDOMElement();
  await user.click(add);
  await vi.waitFor(() => expect(within(cond(19)).getByLabelText('Field')).toHaveFocus());
  await user.click(add);
  await vi.waitFor(() => expect(within(cond(20)).getByLabelText('Field')).toHaveFocus());
  expect(add).toBeDisabled();
  expect(limit).toHaveTextContent('A filter can have up to 20 conditions');
});

test('a table with no field records can be filtered by says so when Add condition is pressed', async () => {
  const lost = { ...workOrders, fields: [field('f_gone', 't20', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'f_missing', targetFieldId: 'f_name' }, 0)] };
  let changed = 0;
  renderApp(<FilterBuilder table={lost} tables={tables} filter={{ match: 'all', conditions: [] }} problems={{}} held={false} onChange={() => { changed += 1; }} />);
  const user = userEvent.setup();
  expect(filterFields(lost, tables)).toEqual([]);
  expect(newCondition(lost, tables)).toBeNull();
  const add = await screen.findByRole('button', { name: 'Add condition' });
  expect(add).toHaveAttribute('aria-disabled', 'true');
  expect(add).toHaveAccessibleDescription(NO_FILTER_FIELDS);
  await user.click(add);
  expect(add).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent(NO_FILTER_FIELDS);
  expect(changed).toBe(0);
});

test('a field with no kind is not offered, and fields are offered in position order', () => {
  const mixed = { ...workOrders, fields: [
    field('f_b', 't20', 'Second', 'number', null, 2),
    field('f_gone', 't20', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'f_missing', targetFieldId: 'f_name' }, 0),
    field('f_a', 't20', 'First', 'text', null, 1),
  ] };
  expect(filterFields(mixed, tables).map(({ field: f, kind }) => [f.name, kind])).toEqual([['First', 'text'], ['Second', 'number']]);
  expect(newCondition(mixed, tables)).toEqual(c('f_a', 'is', ''));
});

test('another field starts the condition again; another condition keeps a value of the same shape and clears one that cannot be kept', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_title', 'contains', 'abc'), c('f_status', 'is', 'Open'), c('f_due', 'after', { period: 'thisMonth' })] }} />);
  const user = userEvent.setup();
  const op = (n: number) => within(cond(n)).getByLabelText('Condition');
  await user.selectOptions(await within(cond(1)).findByLabelText('Field'), 'Cost');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'eq', ''));
  expect(within(cond(1)).getByLabelText('Number')).toHaveValue('');
  await user.type(within(cond(1)).getByLabelText('Number'), '1.50');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'eq', '1.50'));
  await user.selectOptions(op(1), '≥');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'gte', '1.50'));
  await user.selectOptions(op(1), 'is empty');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'empty'));
  expect(within(cond(1)).queryByLabelText('Number')).not.toBeInTheDocument();
  await user.selectOptions(op(1), 'lt');   // by value: user-event matches an option's HTML, where < is written &lt;
  expect(latest.conditions[0]).toEqual(c('f_cost', 'lt', ''));
  expect(within(cond(1)).getByLabelText('Number')).toHaveValue('');

  await user.selectOptions(op(2), 'is any of');
  expect(latest.conditions[1]).toEqual(c('f_status', 'anyOf', ['Open']));
  expect(within(within(cond(2)).getByRole('group', { name: 'Choices' })).getByLabelText('Open')).toBeChecked();
  await user.selectOptions(op(2), 'is not');
  expect(latest.conditions[1]).toEqual(c('f_status', 'isNot', 'Open'));

  expect(within(cond(3)).queryByLabelText('Number of days')).not.toBeInTheDocument();
  await user.selectOptions(within(cond(3)).getByLabelText('Date or period'), 'the next N days');
  expect(latest.conditions[2]).toEqual(c('f_due', 'after', { period: 'nextDays', days: 7 }));
  await user.clear(within(cond(3)).getByLabelText('Number of days'));
  await user.type(within(cond(3)).getByLabelText('Number of days'), '30');
  await user.selectOptions(within(cond(3)).getByLabelText('Date or period'), 'the last N days');
  expect(latest.conditions[2]).toEqual(c('f_due', 'after', { period: 'lastDays', days: 30 }));
  await user.selectOptions(within(cond(3)).getByLabelText('Date or period'), 'yesterday');
  expect(latest.conditions[2]).toEqual(c('f_due', 'after', { period: 'yesterday' }));
  expect(within(cond(3)).queryByLabelText('Number of days')).not.toBeInTheDocument();
  expect(within(cond(3)).queryByLabelText('Date')).not.toBeInTheDocument();
});

test('a problem is drawn under its condition and describes its controls; the whole filter\'s sits by the heading', async () => {
  renderApp(<FilterBuilder table={workOrders} tables={tables} held={false} onChange={() => undefined}
    filter={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_cost', 'eq', 'x'), c('f_machine', 'is', { id: '9', label: null })] }}
    problems={{ filter: 'Give the conditions as a list', 'filter.1': 'Enter a number', 'filter.2': 'That record no longer exists' }} />);
  const builder = await screen.findByRole('group', { name: 'Filter' });
  expect(builder).toHaveAccessibleDescription('Give the conditions as a list');
  expect(cond(1)).not.toHaveAccessibleDescription(/./);
  expect(cond(2)).toHaveAccessibleDescription('Enter a number');
  expect(within(cond(2)).getByLabelText('Number')).toHaveAccessibleDescription('Enter a number');
  expect(within(cond(2)).getByLabelText('Number')).toHaveAttribute('aria-invalid', 'true');
  // The server's word for a record that is gone is the one the builder already shows, said once.
  expect(within(cond(3)).getAllByText('That record no longer exists')).toHaveLength(1);
  expect(cond(3)).toHaveAccessibleDescription('That record no longer exists');
});

test('the words for a table with no field to filter by', () => {
  expect(NO_FILTER_FIELDS).toBe('This table has no fields to filter by yet.');
});

test('a condition whose field changed kind starts its value afresh when a fitting condition is chosen', async () => {
  // A date field whose saved condition is a number's (`> 12`), as a formula left when it changed from number to date.
  let sent: Filter | null = null;
  renderApp(<FilterBuilder table={workOrders} tables={tables} held={false} problems={{}} onChange={(f) => { sent = f; }}
    filter={{ match: 'all', conditions: [c('f_due', 'gt', '12')] }} />);
  const user = userEvent.setup();
  expect(await within(cond(1)).findByLabelText('Condition')).toHaveValue('');
  await user.selectOptions(within(cond(1)).getByLabelText('Condition'), 'is before');
  expect(sent).toEqual({ match: 'all', conditions: [c('f_due', 'before', { period: 'today' })] });
});

test('a choice held twice by a saved condition is shown once', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    renderApp(<Holder start={{ match: 'all', conditions: [c('f_status', 'anyOf', ['Parts', 'Parts', 'Open'])] }} />);
    const choices = await within(cond(1)).findByRole('group', { name: 'Choices' });
    expect(within(choices).getAllByRole('checkbox').map((box) => box.parentElement?.textContent))
      .toEqual(['Open', 'Waiting', 'Done', 'Parts (no longer a choice)']);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

test('focus asked for by a change the holder did not take up is dropped, not moved on a later change', async () => {
  // A holder that lets the first change go by: the Remove below is never drawn.
  function Skipping({ start }: { start: Filter }) {
    const [filter, setFilter] = useState(start);
    const skipped = useRef(false);
    latest = filter;
    return <FilterBuilder table={workOrders} tables={tables} filter={filter} problems={{}} held={false}
      onChange={(next) => { if (skipped.current) setFilter(next); else skipped.current = true; }} />;
  }
  renderApp(<Skipping start={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_title', 'is', 'b'), c('f_title', 'is', 'c')] }} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));
  expect(latest.conditions).toHaveLength(3);
  const text = within(cond(1)).getByLabelText('Text');
  await user.type(text, 'x');
  expect(latest.conditions[0]).toEqual(c('f_title', 'is', 'ax'));
  expect(text).toHaveFocus();
  await user.type(text, 'y');
  expect(text).toHaveFocus();
  expect(within(cond(3)).getByLabelText('Text')).toHaveValue('c');
});

/** Work Orders with a person field, and the people of its app. */
const assigned: TableDef = { ...workOrders, fields: [...workOrders.fields, field('f_assigned', 't20', 'Assigned To', 'user', null, 7)] };
const withPeople = () => mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/people': { body: people } });
const GONE = '0b7f6c1e-2d4a-4c8e-9f3b-5a6d7e8f9a0b';

test('a person field starts as is me, with no value to give', async () => {
  withPeople();
  renderApp(<Holder table={assigned} start={{ match: 'all', conditions: [] }} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add condition' }));
  await user.selectOptions(within(cond(1)).getByLabelText('Field'), 'Assigned To');
  expect(latest.conditions[0]).toEqual(c('f_assigned', 'isMe', null));
  expect(optionsOf(within(cond(1)).getByLabelText('Condition'))).toEqual(['is me', 'is not me', 'is', 'is not', 'is empty', 'is not empty']);
  expect(within(cond(1)).getAllByRole('combobox')).toHaveLength(2);
  expect(within(cond(1)).queryByLabelText('Person')).not.toBeInTheDocument();
  expect(cond(1)).not.toHaveAccessibleDescription(/./);
});

test('is asks for a person and gives their id and name', async () => {
  withPeople();
  renderApp(<Holder table={assigned} start={{ match: 'all', conditions: [c('f_assigned', 'isMe')] }} />);
  const user = userEvent.setup();
  await user.selectOptions(await within(cond(1)).findByLabelText('Condition'), 'is');
  expect(latest.conditions[0]).toEqual(c('f_assigned', 'is', null));
  expect(cond(1)).toHaveAccessibleDescription('Choose a person');
  const person = within(cond(1)).getByRole('combobox', { name: 'Person' });
  expect(person).toHaveValue('');
  expect(person).toHaveAttribute('aria-invalid', 'true');
  await vi.waitFor(() => expect(optionsOf(person)).toEqual(['', 'Dana Reyes', 'Miguel Ortiz']));
  await user.selectOptions(person, 'Dana Reyes');
  expect(latest.conditions[0]).toEqual(c('f_assigned', 'is', { id: 'u-dana', label: 'Dana Reyes' }));
  expect(optionsOf(person)).toEqual(['Dana Reyes', 'Miguel Ortiz']);
  await user.selectOptions(within(cond(1)).getByLabelText('Condition'), 'is not');
  expect(latest.conditions[0]).toEqual(c('f_assigned', 'isNot', { id: 'u-dana', label: 'Dana Reyes' }));
});

test('a person who is gone is shown as not chosen, with the reason', async () => {
  withPeople();
  renderApp(<FilterBuilder table={assigned} tables={tables} held={false} onChange={() => undefined}
    filter={{ match: 'all', conditions: [c('f_assigned', 'is', { id: GONE, label: null })] }} problems={{ 'filter.0': PERSON_MESSAGES.gone }} />);
  const person = await within(cond(1)).findByRole('combobox', { name: 'Person' });
  expect(person).toHaveValue('');
  // The server's word for a person who is gone is the builder's own note, said once.
  expect(within(cond(1)).getAllByText('That person is no longer in this app')).toHaveLength(1);
  expect(cond(1)).toHaveAccessibleDescription('That person is no longer in this app');
  await vi.waitFor(() => expect(optionsOf(person)).toEqual(['', 'Dana Reyes', 'Miguel Ortiz']));
});

test('legend, emptyHint and offer word the builder and choose its fields for another page', async () => {
  const total = formula('f_total', 't20', 'Total', { k: 'op', op: '*', a: { k: 'field', id: 'f_cost' }, b: { k: 'num', v: '2' } }, 'number', '[Cost] * 2', -1);
  const withTotal: TableDef = { ...workOrders, fields: [total, ...workOrders.fields] };
  const noFormulas = (f: { type: string }) => f.type !== 'formula';
  let sent: Filter | null = null;
  const { unmount } = renderApp(<FilterBuilder table={withTotal} tables={tables} held={false} problems={{}} onChange={(f) => { sent = f; }}
    filter={{ match: 'all', conditions: [] }} legend="Which records" emptyHint="No conditions: people with this role see every record." offer={noFormulas} />);
  const user = userEvent.setup();
  expect(await screen.findByRole('group', { name: 'Which records' })).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Filter' })).not.toBeInTheDocument();
  expect(screen.getByText('No conditions: people with this role see every record.')).toBeInTheDocument();
  expect(screen.queryByText('No conditions: every record is in the report.')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  // The new condition starts on the first field offered, not on the formula before it.
  expect(sent).toEqual({ match: 'all', conditions: [c('f_title', 'is', '')] });
  unmount();
  renderApp(<FilterBuilder table={withTotal} tables={tables} held={false} problems={{}} onChange={() => undefined}
    filter={{ match: 'all', conditions: [c('f_title', 'is', 'a')] }} offer={noFormulas} />);
  expect(optionsOf(await within(cond(1)).findByLabelText('Field'))).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Photos']);
});

test('offer refusing every field leaves Add condition saying there is nothing to filter by', async () => {
  renderApp(<FilterBuilder table={workOrders} tables={tables} held={false} problems={{}} onChange={() => undefined}
    filter={{ match: 'all', conditions: [] }} offer={() => false} />);
  const add = await screen.findByRole('button', { name: 'Add condition' });
  expect(add).toHaveAttribute('aria-disabled', 'true');
  expect(add).toHaveAccessibleDescription(NO_FILTER_FIELDS);
  expect(newCondition(workOrders, tables, () => false)).toBeNull();
});

test('two conditions that pick a person say once that the people could not be read', async () => {
  mockApi({ 'GET /api/me': { body: owner },
    'GET /api/apps/app1/people': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<Holder table={assigned} start={{ match: 'any', conditions: [c('f_assigned', 'isMe'), c('f_assigned', 'is', { id: 'u-dana', label: 'Dana Reyes' }),
    c('f_assigned', 'isNot', { id: 'u-miguel', label: 'Miguel Ortiz' })] }} />);
  expect(await within(cond(2)).findByRole('alert')).toHaveTextContent("The people of this app couldn't be read.");
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(within(cond(3)).getByRole('combobox', { name: 'Person' })).toHaveValue('u-miguel');
});

test('when the line that spoke for the people is removed, the next line that picks a person says it', async () => {
  mockApi({ 'GET /api/me': { body: owner },
    'GET /api/apps/app1/people': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<Holder table={assigned} start={{ match: 'any', conditions: [c('f_title', 'is', 'a'), c('f_assigned', 'is', { id: 'u-dana', label: 'Dana Reyes' }),
    c('f_assigned', 'isNot', { id: 'u-miguel', label: 'Miguel Ortiz' })] }} />);
  const user = userEvent.setup();
  expect(await within(cond(2)).findByRole('alert')).toHaveTextContent("The people of this app couldn't be read.");
  expect(within(cond(3)).queryByRole('alert')).toBeNull();
  await user.click(within(cond(2)).getByRole('button', { name: 'Remove condition 2' }));
  // The third line is now the second, and the first that picks a person.
  expect(within(cond(2)).getByRole('combobox', { name: 'Person' })).toHaveValue('u-miguel');
  expect(await within(cond(2)).findByRole('alert')).toHaveTextContent("The people of this app couldn't be read.");
  expect(within(cond(2)).getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});
