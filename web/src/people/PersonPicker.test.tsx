import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { UserValue } from '@shortline/shared';
import { mockApi, mockApiGated, renderApp } from '../test-utils';
import { AppScope } from './api';
import { PersonPicker, plainName } from './PersonPicker';

const people = [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }];
const PEOPLE = 'GET /api/apps/app1/people';

function Held({ start = null, readOnly = false, noNone = false }: { start?: UserValue | null; readOnly?: boolean; noNone?: boolean }) {
  const [value, setValue] = useState<UserValue | null>(start);
  return (
    <AppScope.Provider value="app1">
      <PersonPicker label="Assigned To" value={value} readOnly={readOnly} noNone={noNone} onCommit={setValue} />
      <span data-testid="value">{JSON.stringify(value)}</span>
    </AppScope.Provider>
  );
}
const picker = () => screen.getByRole('combobox', { name: 'Assigned To' });
const options = () => [...picker().querySelectorAll('option')].map((o) => o.textContent);

test('the people of the app, in the order given, after No one; a pick is the person, No one is nothing', async () => {
  mockApi({ [PEOPLE]: { body: people } });
  renderApp(<Held />);
  await waitFor(() => expect(options()).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await userEvent.selectOptions(picker(), 'Miguel Ortiz');
  expect(screen.getByTestId('value')).toHaveTextContent('{"id":"u-miguel","label":"Miguel Ortiz"}');
  await userEvent.selectOptions(picker(), 'No one');
  expect(screen.getByTestId('value')).toHaveTextContent('null');
});

test('the person a value names stays shown before the list has come, and when they are no longer a person of the app', async () => {
  const gate = mockApiGated({ [PEOPLE]: { body: people } }, [PEOPLE]);
  renderApp(<Held start={{ id: 'u-gone', label: 'Sam Field' }} />);
  expect(options()).toEqual(['No one', 'Sam Field']);
  expect(picker()).toHaveValue('u-gone');
  expect(screen.getByRole('status')).toHaveTextContent('Loading people...');
  gate(PEOPLE).release();
  await waitFor(() => expect(options()).toEqual(['No one', 'Sam Field', 'Dana Reyes', 'Miguel Ortiz']));
  expect(picker()).toHaveValue('u-gone');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

test('held, it keeps focus and its value; with noNone there is no No one', async () => {
  mockApi({ [PEOPLE]: { body: people } });
  const { unmount } = renderApp(<Held start={{ id: 'u-dana', label: 'Dana Reyes' }} readOnly />);
  await waitFor(() => expect(options()).toHaveLength(3));
  picker().focus();
  await userEvent.selectOptions(picker(), 'Miguel Ortiz').catch(() => undefined);
  expect([picker().getAttribute('aria-disabled'), screen.getByTestId('value').textContent]).toEqual(['true', '{"id":"u-dana","label":"Dana Reyes"}']);
  expect(picker()).toHaveFocus();
  unmount();
  renderApp(<Held noNone />);
  await waitFor(() => expect(options()).toEqual(['', 'Dana Reyes', 'Miguel Ortiz']));
});

test('a list that could not be read says so, and Try again keeps focus while it asks and then lists the people', async () => {
  const gate = mockApiGated({ [PEOPLE]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, [PEOPLE]);
  renderApp(<Held />);
  gate(PEOPLE).release();
  expect(await screen.findByRole('alert')).toHaveTextContent("The people of this app couldn't be read. Someone else is changing this app. Try again.");
  const again = screen.getByRole('button', { name: 'Try again' });
  gate(PEOPLE).after = { body: people };
  await userEvent.click(again);
  expect([again.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', again]);
  gate(PEOPLE).release();
  await waitFor(() => expect(options()).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await vi.waitFor(() => expect(picker()).toHaveFocus());
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a picker drawn outside an AppScope is a mistake of the page, and says so loudly', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(() => render(
      <QueryClientProvider client={new QueryClient()}>
        <PersonPicker label="Assigned To" value={null} onCommit={() => undefined} />
      </QueryClientProvider>,
    )).toThrow('PersonPicker is drawn outside an AppScope');
    expect(fetchMock.mock.calls).toHaveLength(0);
  } finally {
    errors.mockRestore();
  }
});

test('a bracketed line is a plain name only when another person of the list shares it', () => {
  const a = { userId: 'u1', name: 'Dana Reyes (dana@example.com)' };
  const b = { userId: 'u2', name: 'Dana Reyes (dana.r@example.com)' };
  const own = { userId: 'u3', name: 'Sam (night shift)' };
  const alone = { userId: 'u4', name: 'Lee Park (lee@example.com)' };
  expect([a, b, own, alone].map((p) => plainName(p, [a, b, own, alone]))).toEqual(['Dana Reyes', 'Dana Reyes', 'Sam (night shift)', 'Lee Park (lee@example.com)']);
  // Names that differ only in capitals are bracketed as one name, as the server does.
  const lower = { userId: 'u5', name: 'dana reyes (dr@example.com)' };
  expect([a, lower].map((p) => plainName(p, [a, lower]))).toEqual(['Dana Reyes', 'dana reyes']);
});
