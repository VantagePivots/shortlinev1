import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutomationDef, TableDef } from '@shortline/shared';
import { AUTOMATION_MESSAGES, noSuchField } from '@shortline/shared/automations';
import { FIELD_GONE_NAME } from '@shortline/shared/filter';
import { App } from '../App';
import { field } from '../tables/fixtures';
import { mockApi, mockApiHolding, owner, renderApp, typeText } from '../test-utils';
import { CHOOSE_FIELD } from './ActionsPart';
import { CHOOSE_FIELD_TO_INSERT, PLACEHOLDER_HINT, TEMPLATE_NAME_HINT } from './EmailActionEditor';
import { dueSoon, farmTables, orders, overdue, statusChanged, summaries, view } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au3': { body: view(overdue) },
};
const group = (name: string) => screen.getByRole('group', { name });
const inAction = (n: number) => within(group(`Action ${n}`));
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const body = (method: string) => JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === method)![1]?.body));
const { id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...overdueInput } = overdue;
/** What a box says of itself: its problem, if any, then how names in braces work. */
const said = (problem?: string) => (problem ? `${problem} ${PLACEHOLDER_HINT}` : PLACEHOLDER_HINT);

test('the foreman builds Overdue work orders: each morning at 06:00, an email for each work order that is overdue and not done', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/automations': { status: 201, body: overdue } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  await user.type(screen.getByLabelText('Automation name'), 'Overdue work orders');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'On a schedule');
  expect(within(group('Trigger')).getByText('Every day at 06:00')).toBeInTheDocument();
  for (const [n, fieldName, condition, choice] of [[1, 'Due', 'is before', null], [2, 'Status', 'is not', 'Done']] as const) {
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    const line = within(group(`Condition ${n}`));
    await user.selectOptions(line.getByLabelText('Field'), fieldName);
    await user.selectOptions(line.getByLabelText('Condition'), condition);
    if (choice) await user.selectOptions(line.getByLabelText('Choice'), choice);
  }
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.selectOptions(inAction(1).getByLabelText('Does'), 'Send an email');
  const one = inAction(1);
  expect(one.getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
  await user.type(one.getByLabelText('Address'), 'foreman@example.com');
  await user.type(one.getByLabelText('Subject'), 'Overdue: ');
  // A field of files can't be put in an email, so Photos is not offered.
  expect(options(one.getByLabelText('Field to insert'))).toEqual(['Choose a field', 'Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Closed on', 'Foreman email']);
  // Choosing changes nothing: Insert, which says where the field goes, puts it in.
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Title');
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: ');
  await user.click(one.getByRole('button', { name: 'Insert into Subject' }));
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}');
  await vi.waitFor(() => expect(one.getByLabelText('Subject')).toHaveFocus());
  expect(one.getByLabelText('Field to insert')).toHaveValue('');
  // Typed by hand, a name in braces is the same thing; a line break is kept.
  await typeText(user, one.getByLabelText('Message'), 'Machine: {Equipment}');
  await user.type(one.getByLabelText('Message'), '{Enter}Due: ');
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Due');
  await user.click(one.getByRole('button', { name: 'Insert into Message' }));
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  expect(one.getByText(PLACEHOLDER_HINT)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(true));
  expect(body('POST')).toEqual({ ...overdueInput, actions: [{ ...overdueInput.actions[0], id: '' }] });
});

test('what does not fit is said under the box it is about: an address that is not one, a name in braces that is no field, a subject left empty', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(one.getByLabelText('Address')).toHaveValue('foreman@example.com');
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}');
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  await user.clear(one.getByLabelText('Address'));
  await user.type(one.getByLabelText('Address'), 'ask Dave');
  expect(one.getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
  await typeText(user, one.getByLabelText('Message'), ' See {Machine}');
  expect(one.getByLabelText('Message')).toHaveAccessibleDescription(said(noSuchField('Machine')));
  await user.clear(one.getByLabelText('Subject'));
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(said(AUTOMATION_MESSAGES.subject));
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('an address can be one a field of the record holds; up to ten addresses, and removing one puts focus on the next', async () => {
  // The save is answered busy, so the page stays and what it sent can be read.
  mockApi({ ...base, 'PATCH /api/automations/au3': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = () => inAction(1);
  await screen.findByRole('group', { name: 'Action 1' });
  await user.click(one().getByRole('button', { name: 'Add address' }));
  const second = within(one().getByRole('group', { name: 'Address 2' }));
  await vi.waitFor(() => expect(second.getByLabelText('Address')).toHaveFocus());
  expect(options(second.getByLabelText('Send to'))).toEqual(['An address', 'An address held in a field']);
  await user.selectOptions(second.getByLabelText('Send to'), 'An address held in a field');
  // The fields that hold text; none is chosen for the designer, and Save waits for one.
  expect(second.getByLabelText('Field')).toHaveDisplayValue('');
  expect(second.getByLabelText('Field')).toHaveAccessibleDescription(CHOOSE_FIELD);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(options(second.getByLabelText('Field'))).toEqual(['', 'Title', 'Foreman email']);
  await user.selectOptions(second.getByLabelText('Field'), 'Foreman email');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  expect(body('PATCH').actions[0].to).toEqual([{ kind: 'address', address: 'foreman@example.com' }, { kind: 'field', fieldId: 'f_foreman' }]);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  for (let m = 3; m <= 10; m++) await user.click(one().getByRole('button', { name: 'Add address' }));
  expect(one().getByRole('button', { name: 'Add address' })).toBeDisabled();
  expect(one().getByText(AUTOMATION_MESSAGES.toTooMany)).toBeInTheDocument();
  await user.click(one().getByRole('button', { name: 'Remove address 1' }));
  await vi.waitFor(() => expect(within(one().getByRole('group', { name: 'Address 1' })).getByLabelText('Send to')).toHaveFocus());
  expect(within(one().getByRole('group', { name: 'Address 1' })).getByLabelText('Field')).toHaveDisplayValue('Foreman email');
});

test('a schedule that runs with no record offers only typed addresses and no fields to insert, and says where a record\'s field is still used', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  await user.selectOptions(within(await screen.findByRole('group', { name: 'Trigger' })).getByLabelText('Run for'), 'Once, with no record');
  const one = inAction(1);
  expect(options(within(one.getByRole('group', { name: 'Address 1' })).getByLabelText('Send to'))).toEqual(['An address']);
  expect(one.queryByLabelText('Field to insert')).not.toBeInTheDocument();
  expect(one.queryByRole('button', { name: /^Insert/ })).not.toBeInTheDocument();
  // How names in braces work is still said, under the message and by both boxes.
  expect(one.getByText(PLACEHOLDER_HINT)).toBeInTheDocument();
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(said(AUTOMATION_MESSAGES.noRecord));
  expect(one.getByLabelText('Message')).toHaveAccessibleDescription(said(AUTOMATION_MESSAGES.noRecord));
  expect(within(group('Conditions')).getByText(AUTOMATION_MESSAGES.noRecordFilter)).toBeInTheDocument();
});

const crew: TableDef = { ...orders, fields: [...orders.fields, field('f_who', 't20', 'Assigned to', 'user', null, 9)] };
const withCrew = { 'GET /api/apps/app1/tables': { body: farmTables.map((t) => (t.id === crew.id ? crew : t)) }, 'GET /api/apps/app1/people': { body: [] } };

test('an address can be the person a field holds', async () => {
  mockApi({ ...base, ...withCrew, 'GET /api/automations/au3': { body: { ...view(overdue), table: crew } },
    'PATCH /api/automations/au3': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(one.getByRole('button', { name: 'Add address' }));
  const second = within(one.getByRole('group', { name: 'Address 2' }));
  expect(options(second.getByLabelText('Send to'))).toEqual(['An address', 'An address held in a field', 'The person in a field']);
  await user.selectOptions(second.getByLabelText('Send to'), 'The person in a field');
  expect(options(second.getByLabelText('Field'))).toEqual(['', 'Assigned to']);
  expect(second.getByLabelText('Field')).toHaveDisplayValue('');
  expect(second.getByLabelText('Field')).toHaveAccessibleDescription(CHOOSE_FIELD);
  await user.selectOptions(second.getByLabelText('Field'), 'Assigned to');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  expect(body('PATCH').actions[0].to).toEqual([{ kind: 'address', address: 'foreman@example.com' }, { kind: 'person', fieldId: 'f_who' }]);
});

test('inserting a field puts it at the caret of the box that last had focus, which takes focus back with the caret after it', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const subject = one.getByLabelText('Subject') as HTMLInputElement;
  await user.click(subject);
  // The caret just after "Overdue:".
  subject.setSelectionRange(8, 8);
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Status');
  await user.click(one.getByRole('button', { name: 'Insert into Subject' }));
  expect(subject).toHaveValue('Overdue:{Status} {Title}');
  await vi.waitFor(() => expect(subject).toHaveFocus());
  expect([subject.selectionStart, subject.selectionEnd]).toEqual([16, 16]);
  // Typing goes on where the field was put.
  await user.keyboard('!');
  expect(subject).toHaveValue('Overdue:{Status}! {Title}');
  // Text chosen in the message is replaced by the field.
  const message = one.getByLabelText('Message') as HTMLTextAreaElement;
  await user.click(message);
  message.setSelectionRange(0, 7);
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Cost');
  await user.click(one.getByRole('button', { name: 'Insert into Message' }));
  expect(message).toHaveValue('{Cost}: {Equipment}\nDue: {Due}');
  await vi.waitFor(() => expect(message).toHaveFocus());
  expect([message.selectionStart, message.selectionEnd]).toEqual([6, 6]);
});

test('a box that has not had focus takes the field at its end', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Foreman email');
  await user.click(one.getByRole('button', { name: 'Insert into Message' }));
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}{Foreman email}');
  await vi.waitFor(() => expect(one.getByLabelText('Message')).toHaveFocus());
});

test('what was typed comes back: a line sent to a field and back to an address, and the action changed to another kind and back', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au3': { body: { ...overdue, version: 2 } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const line = () => within(inAction(1).getByRole('group', { name: 'Address 1' }));
  await screen.findByRole('group', { name: 'Action 1' });
  await user.type(line().getByLabelText('Address'), '.au');
  await user.selectOptions(line().getByLabelText('Send to'), 'An address held in a field');
  await user.selectOptions(line().getByLabelText('Field'), 'Foreman email');
  await user.selectOptions(line().getByLabelText('Send to'), 'An address');
  expect(line().getByLabelText('Address')).toHaveValue('foreman@example.com.au');
  await user.selectOptions(line().getByLabelText('Send to'), 'An address held in a field');
  expect(line().getByLabelText('Field')).toHaveDisplayValue('Foreman email');
  await user.selectOptions(line().getByLabelText('Send to'), 'An address');
  await typeText(user, inAction(1).getByLabelText('Message'), ' {Cost}');
  await user.selectOptions(inAction(1).getByLabelText('Does'), 'Add a record');
  await user.selectOptions(inAction(1).getByLabelText('Does'), 'Send an email');
  expect(line().getByLabelText('Address')).toHaveValue('foreman@example.com.au');
  expect(inAction(1).getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due} {Cost}');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  // Only the kind chosen is sent, as typed.
  expect(body('PATCH').actions).toEqual([{ ...overdue.actions[0], to: [{ kind: 'address', address: 'foreman@example.com.au' }],
    body: 'Machine: {Equipment}\nDue: {Due} {Cost}' }]);
});

test('removing the only address puts focus on Add address, and the list then says it needs one', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(one.getByRole('button', { name: 'Remove address 1' }));
  await vi.waitFor(() => expect(one.getByRole('button', { name: 'Add address' })).toHaveFocus());
  expect(one.getByRole('group', { name: 'To' })).toHaveAccessibleDescription(AUTOMATION_MESSAGES.toNeeded);
  // Said in its part, not again as a line of the action.
  expect(one.queryByText(/^Action 1, To/)).toBeNull();
});

test('a refused save about a recipient, the subject or the message puts focus on that box, which says it', async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: {
    'actions.0.to.1': AUTOMATION_MESSAGES.toField, 'actions.0.subject': 'The subject is refused', 'actions.0.body': 'The message is refused' } } } };
  mockApi({ ...base, 'GET /api/automations/au5': { body: view(dueSoon) }, 'PATCH /api/automations/au5': refused });
  renderApp(<App />, '/automations/au5/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(screen.getByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const fieldSelect = within(one.getByRole('group', { name: 'Address 2' })).getByLabelText('Field');
  await vi.waitFor(() => expect(fieldSelect).toHaveFocus());
  expect(fieldSelect).toHaveAccessibleDescription(AUTOMATION_MESSAGES.toField);
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(said('The subject is refused'));
  expect(one.getByLabelText('Message')).toHaveAccessibleDescription(said('The message is refused'));
  expect(one.queryByText(/^Action 1, /)).toBeNull();
});

test('while a save is out every box and list of the email is held: nothing typed or chosen changes it', async () => {
  const gate = mockApiHolding({ ...base, 'PATCH /api/automations/au3': { body: { ...overdue, version: 2 } } }, 'PATCH /api/automations/au3');
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const line = within(one.getByRole('group', { name: 'Address 1' }));
  await user.type(one.getByLabelText('Subject'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(one.getByLabelText('Subject')).toHaveAttribute('readonly'));
  for (const box of [line.getByLabelText('Address'), one.getByLabelText('Message')]) expect(box).toHaveAttribute('readonly');
  const insert = one.getByRole('button', { name: 'Insert into Subject' });
  for (const control of [line.getByLabelText('Send to'), line.getByRole('button', { name: 'Remove address 1' }), one.getByRole('button', { name: 'Add address' }),
    one.getByLabelText('Field to insert'), insert]) {
    expect(control).toHaveAttribute('aria-disabled', 'true');
    expect(control).not.toBeDisabled();
  }
  act(() => one.getByLabelText('Field to insert').focus());
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Title');
  // The list keeps focus and takes no choice; Insert puts nothing in.
  expect(one.getByLabelText('Field to insert')).toHaveFocus();
  expect(one.getByLabelText('Field to insert')).toHaveValue('');
  await user.click(insert);
  await user.selectOptions(line.getByLabelText('Send to'), 'An address held in a field');
  await user.click(one.getByRole('button', { name: 'Add address' }));
  await user.type(one.getByLabelText('Message'), 'x');
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}!');
  expect(line.getByLabelText('Address')).toBeInTheDocument();
  expect(one.queryByRole('group', { name: 'Address 2' })).toBeNull();
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('heading', { level: 2, name: 'Automations' })).toBeInTheDocument();
  expect(body('PATCH').actions[0].subject).toBe('Overdue: {Title}!');
});

test('a stored email opened and saved untouched goes back as it was, byte for byte', async () => {
  mockApi({ ...base, 'GET /api/automations/au5': { body: view(dueSoon) }, 'PATCH /api/automations/au5': { body: { ...dueSoon, version: 4 } } });
  renderApp(<App />, '/automations/au5/edit');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Action 1' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...dueInput } = dueSoon;
  expect(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH')![1]?.body)).toBe(JSON.stringify({ ...dueInput, version: 3 }));
});

test('a field gone or renamed since the save is shown as the server prints it and marked; a recipient field gone is listed as such', async () => {
  // As the server prints a template whose field is gone, and a recipient whose field is gone.
  const stale: AutomationDef = { ...statusChanged, actions: [{ id: 'ac1', kind: 'email', to: [{ kind: 'field', fieldId: 'f_gone' }],
    subject: `{${FIELD_GONE_NAME}} is now {Status}`, body: 'Machine: {Equipment}' }] };
  mockApi({ ...base, 'GET /api/automations/au4': { body: view(stale) } });
  renderApp(<App />, '/automations/au4/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(one.getByLabelText('Subject')).toHaveValue(`{${FIELD_GONE_NAME}} is now {Status}`);
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(said(noSuchField(FIELD_GONE_NAME)));
  const recipient = within(one.getByRole('group', { name: 'Address 1' })).getByLabelText('Field');
  expect(recipient).toHaveDisplayValue(FIELD_GONE_NAME);
  expect(recipient).toHaveAccessibleDescription(AUTOMATION_MESSAGES.toField);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('a field whose name holds a brace is not offered to insert, and the hint under the message says why', async () => {
  const braced: TableDef = { ...orders, fields: [...orders.fields, field('f_brace', 't20', 'Cost {est}', 'number', null, 9)] };
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: farmTables.map((t) => (t.id === braced.id ? braced : t)) },
    'GET /api/automations/au3': { body: { ...view(overdue), table: braced } } });
  renderApp(<App />, '/automations/au3/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(options(one.getByLabelText('Field to insert'))).not.toContain('Cost {est}');
  expect(one.getByText(TEMPLATE_NAME_HINT)).toBeInTheDocument();
  // Both boxes say both hints.
  for (const box of ['Subject', 'Message']) expect(one.getByLabelText(box)).toHaveAccessibleDescription(`${PLACEHOLDER_HINT} ${TEMPLATE_NAME_HINT}`);
});

test('the hint about braces is not shown when every field can be named', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(one.getByText(PLACEHOLDER_HINT)).toBeInTheDocument();
  expect(one.queryByText(TEMPLATE_NAME_HINT)).toBeNull();
});

test('a schedule with no record keeps a line sent to a field listed as it is, and says under Send to why it can\'t be', async () => {
  mockApi({ ...base, 'GET /api/automations/au4': { body: view(statusChanged) } });
  renderApp(<App />, '/automations/au4/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'On a schedule');
  await user.selectOptions(within(trigger).getByLabelText('Run for'), 'Once, with no record');
  const line = within(inAction(1).getByRole('group', { name: 'Address 1' }));
  expect(options(line.getByLabelText('Send to'))).toEqual(['An address', 'An address held in a field']);
  expect(line.getByLabelText('Send to')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.noRecord);
  expect(line.getByLabelText('Field')).toHaveDisplayValue('Foreman email');
  await user.selectOptions(line.getByLabelText('Send to'), 'An address');
  // Once it is an address, the field is no longer offered.
  expect(options(line.getByLabelText('Send to'))).toEqual(['An address']);
  expect(line.getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
});

test('Insert with no field chosen is held and says to choose one, afresh each press; choosing a field frees it', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const insert = one.getByRole('button', { name: 'Insert into Message' });
  expect(insert).toHaveAttribute('aria-disabled', 'true');
  expect(insert).not.toBeDisabled();
  await user.click(insert);
  const status = one.getByText(CHOOSE_FIELD_TO_INSERT);
  expect(status.closest('[role="status"]')).not.toBeNull();
  // From the keyboard too, and said again as new words.
  act(() => insert.focus());
  await user.keyboard('{Enter}');
  await vi.waitFor(() => expect(one.getByText(CHOOSE_FIELD_TO_INSERT)).not.toBe(status));
  expect(insert).toHaveFocus();
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Title');
  expect(insert).not.toHaveAttribute('aria-disabled');
  expect(one.queryByText(CHOOSE_FIELD_TO_INSERT)).toBeNull();
  // The button says where the field goes: the box that last had focus.
  await user.click(one.getByLabelText('Subject'));
  expect(one.getByRole('button', { name: 'Insert into Subject' })).toBe(insert);
  await user.click(one.getByLabelText('Message'));
  expect(one.getByRole('button', { name: 'Insert into Message' })).toBe(insert);
});

test('removing an address puts focus on the next one, and removing the last of two on the one before it', async () => {
  mockApi({ ...base, 'GET /api/automations/au5': { body: view(dueSoon) } });
  renderApp(<App />, '/automations/au5/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(one.getByRole('button', { name: 'Add address' }));
  await user.type(within(one.getByRole('group', { name: 'Address 3' })).getByLabelText('Address'), 'yard@example.com');
  // The middle one of three: the next takes its place, and focus.
  await user.click(one.getByRole('button', { name: 'Remove address 2' }));
  const second = within(one.getByRole('group', { name: 'Address 2' }));
  await vi.waitFor(() => expect(second.getByLabelText('Send to')).toHaveFocus());
  expect(second.getByLabelText('Address')).toHaveValue('yard@example.com');
  // The last of two: the one before it.
  await user.click(one.getByRole('button', { name: 'Remove address 2' }));
  await vi.waitFor(() => expect(within(one.getByRole('group', { name: 'Address 1' })).getByLabelText('Send to')).toHaveFocus());
  expect(one.queryByRole('group', { name: 'Address 2' })).toBeNull();
});

test('an address box asks for an address as typed: no capitals added, nothing filled in', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const address = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Address 1' })).getByLabelText('Address');
  expect(address).toHaveAttribute('type', 'email');
  expect(address).toHaveAttribute('inputmode', 'email');
  expect(address).toHaveAttribute('autocomplete', 'off');
  expect(address).toHaveAttribute('autocapitalize', 'none');
});

const crewed = { ...base, ...withCrew };

test('a stored email with odd recipients and templates, opened and saved untouched, goes back byte for byte', async () => {
  const odd: AutomationDef = { ...overdue, actions: [{ id: 'ac1', kind: 'email',
    to: [{ kind: 'person', fieldId: 'f_who' }, { kind: 'address', address: 'BOSS@EXAMPLE.COM' }, { kind: 'field', fieldId: 'f_foreman' },
      { kind: 'address', address: 'BOSS@EXAMPLE.COM' }],
    subject: '  Due\t{ Due } 🙂 שלום {{ } ', body: 'a\r\n\r\n{Title}  \r\nb\t}' }] };
  mockApi({ ...crewed, 'GET /api/automations/au3': { body: { ...view(odd), table: crew } }, 'PATCH /api/automations/au3': { body: { ...odd, version: 2 } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Action 1' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...oddInput } = odd;
  expect(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH')![1]?.body)).toBe(JSON.stringify({ ...oddInput, version: 1 }));
});

test('Field to insert leaves out names that cannot be written in braces, a line break or U+2028 among them, and offers a person field', async () => {
  const odd: TableDef = { ...crew, fields: [...crew.fields, field('f_two', 't20', 'Two\nlines', 'text', null, 10), field('f_sep', 't20', 'Para\u2028graph', 'text', null, 11)] };
  mockApi({ ...crewed, 'GET /api/apps/app1/tables': { body: farmTables.map((t) => (t.id === odd.id ? odd : t)) },
    'GET /api/automations/au3': { body: { ...view(overdue), table: odd } } });
  renderApp(<App />, '/automations/au3/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(options(one.getByLabelText('Field to insert'))).toEqual(['Choose a field', 'Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Closed on', 'Foreman email', 'Assigned to']);
  // The hint names every cause.
  expect(one.getByText("A field whose name contains {, } or a line break can't be used here.")).toBeInTheDocument();
});

test('a template typed with odd spaces and braces is sent as typed', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au3': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const subject = '  { title }\t{{ }} {due}  ';
  const message = ' \n{ Cost }\t\t{{ Equipment }\n} ';
  await user.clear(one.getByLabelText('Subject'));
  await typeText(user, one.getByLabelText('Subject'), subject);
  await user.clear(one.getByLabelText('Message'));
  await typeText(user, one.getByLabelText('Message'), message);
  expect(one.getByLabelText('Subject')).toHaveValue(subject);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  expect(body('PATCH').actions[0]).toEqual({ ...overdue.actions[0], subject, body: message });
});

test('while a save is out Insert, with a field chosen, puts nothing in by a click, Enter or Space, and says nothing', async () => {
  const gate = mockApiHolding({ ...base, 'PATCH /api/automations/au3': { body: { ...overdue, version: 2 } } }, 'PATCH /api/automations/au3');
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(one.getByLabelText('Subject'));
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Status');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(one.getByLabelText('Subject')).toHaveAttribute('readonly'));
  const insert = one.getByRole('button', { name: 'Insert into Subject' });
  expect(insert).toHaveAttribute('aria-disabled', 'true');
  await user.click(insert);
  act(() => insert.focus());
  await user.keyboard('{Enter}');
  await user.keyboard(' ');
  expect(fireEvent.keyDown(insert, { key: 'Enter' })).toBe(false);
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}');
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  expect(within(one.getByLabelText('Field to insert').closest('.template-insert') as HTMLElement).getByRole('status')).toHaveTextContent(/^$/);
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('heading', { level: 2, name: 'Automations' })).toBeInTheDocument();
});

test('a field inserted into text that printing again would change adds only the field: the rest stays as typed', async () => {
  const odd: AutomationDef = { ...overdue, actions: [{ ...(overdue.actions[0] as Extract<AutomationDef['actions'][number], { kind: 'email' }>), subject: '  Due\t{ Due } 🙂 {{ } ' }] };
  mockApi({ ...base, 'GET /api/automations/au3': { body: view(odd) } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const subject = one.getByLabelText('Subject') as HTMLInputElement;
  await user.click(subject);
  subject.setSelectionRange(2, 2);
  await user.selectOptions(one.getByLabelText('Field to insert'), 'Due');
  await user.click(one.getByRole('button', { name: 'Insert into Subject' }));
  expect(subject).toHaveValue('  {Due}Due\t{ Due } 🙂 {{ } ');
});
