import { useState } from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Condition, Filter, FilterOp } from '@shortline/shared';
import { OPERATORS } from '@shortline/shared/filter';
import { mockApi, owner, renderApp } from '../test-utils';
import { FilterBuilder } from './FilterBuilder';
import { appTables, workOrders } from './fixtures';

// `without`: conditions a holder does not offer for any field (an automation leaves out "is me").

const tables = new Map(appTables.map((t) => [t.id, t]));
let latest: Filter = { match: 'all', conditions: [] };

function Holder({ start, without }: { start: Filter; without: readonly FilterOp[] }) {
  const [filter, setFilter] = useState(start);
  latest = filter;
  return <FilterBuilder table={workOrders} tables={tables} filter={filter} problems={{}} held={false} onChange={setFilter} without={without} />;
}

const cond = (n: number) => screen.getByRole('group', { name: `Condition ${n}` });
const optionsOf = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const c = (fieldId: string, op: Condition['op'], value: Condition['value'] = null): Condition => ({ fieldId, op, value });

beforeEach(() => mockApi({ 'GET /api/me': { body: owner } }));

test('a condition left out is not offered, for a new condition or a field chosen', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [] }} without={['contains', 'notContains', 'is']} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add condition' }));
  expect(within(cond(1)).getByLabelText('Field')).toHaveValue('f_title');
  // The first condition offered is the first one not left out.
  expect(within(cond(1)).getByLabelText('Condition')).toHaveDisplayValue('is not');
  expect(optionsOf(within(cond(1)).getByLabelText('Condition'))).toEqual(['is not', 'starts with', 'is empty', 'is not empty']);
  await user.selectOptions(within(cond(1)).getByLabelText('Field'), 'Status');
  expect(optionsOf(within(cond(1)).getByLabelText('Condition'))).toEqual(['is not', 'is any of', 'is empty', 'is not empty']);
  expect(latest.conditions[0]).toMatchObject({ fieldId: 'f_status', op: 'isNot' });
});

test('a new condition passes over a field whose every condition is left out, and choosing such a field changes nothing', async () => {
  // Every text condition, so Title (text) and Equipment (a link) have none left; Status keeps "is any of".
  renderApp(<Holder start={{ match: 'all', conditions: [] }} without={OPERATORS.text} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add condition' }));
  expect(latest.conditions).toEqual([c('f_status', 'anyOf', [])]);
  await user.selectOptions(within(cond(1)).getByLabelText('Field'), 'Title');
  expect(latest.conditions).toEqual([c('f_status', 'anyOf', [])]);
  expect(within(cond(1)).getByLabelText('Field')).toHaveValue('f_status');
});

test('a stored condition that is left out shows as no longer fitting, cannot be chosen again, and can be removed', async () => {
  const stored = c('f_title', 'contains', 'leak');
  renderApp(<Holder start={{ match: 'all', conditions: [stored] }} without={['contains']} />);
  const user = userEvent.setup();
  const op = within(await screen.findByRole('group', { name: 'Condition 1' })).getByLabelText('Condition');
  expect(op).toHaveDisplayValue('contains (no longer fits)');
  expect(optionsOf(op)).toEqual(['contains (no longer fits)', 'is', 'is not', 'does not contain', 'starts with', 'is empty', 'is not empty']);
  // The placeholder is no condition to choose: nothing changes without a choice.
  fireEvent.change(op, { target: { value: '' } });
  expect(latest.conditions).toEqual([stored]);
  await user.click(within(cond(1)).getByRole('button', { name: 'Remove condition 1' }));
  expect(latest.conditions).toEqual([]);
});
