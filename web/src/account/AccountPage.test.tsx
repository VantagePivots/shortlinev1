import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StrictMode } from 'react';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { AUTH_MESSAGES } from '@shortline/shared/auth';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { WAIT_ASKS, WAIT_EVERY_MS } from './AccountPage';
import { leave } from './api';
import { billing, standing, usage } from './fixtures';

const routes = (b: object, s: object = standing({ state: 'trial', trialDaysLeft: 23, usage: usage(3412) })) => ({
  'GET /api/me': { body: owner }, 'GET /api/account/standing': { body: s }, 'GET /api/account/billing': { body: b } });
const paid = billing({ state: 'active', trialDaysLeft: null, nextPaymentOn: '2027-01-06', hasPaymentDetails: true });
const confirmsSent = () => fetchMock.requests().filter((r) => r.url.endsWith('/confirm'));
const standingReads = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/standing')).length;
const planButtons = () => within(screen.getByRole('region', { name: 'Plan' })).queryAllByRole('button').map((b) => b.textContent);

/** Where the router is: the address the page left itself at, and a way to move as a link and the browser's Back do. */
const where = { path: '', to: (_path: string) => {}, back: () => {} };
function Where() {
  const l = useLocation();
  const navigate = useNavigate();
  where.path = `${l.pathname}${l.search}`;
  where.to = (path) => void navigate(path);
  where.back = () => void navigate(-1);
  return null;
}

let went: string[];
beforeEach(() => { went = []; vi.spyOn(leave, 'to').mockImplementation((url) => { went.push(url); }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

test('a trial: the plan, the records used, the days left, the plans to choose from, and one button', async () => {
  mockApi(routes(billing()));
  renderApp(<App />, '/account');
  expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  const plan = within(screen.getByRole('region', { name: 'Plan' }));
  expect(plan.getByText('Starter: 5,000 records, $29 a month')).toBeVisible();
  expect(plan.getByText('23 days left in your trial')).toBeVisible();
  expect(plan.getAllByRole('button').map((b) => b.textContent)).toEqual(['Add payment details for Starter']);
  expect(within(screen.getByRole('region', { name: 'Records' })).getByText('3,412 of 5,000 records')).toBeVisible();
  const plans = within(screen.getByRole('group', { name: 'Plan to pay for' }));
  expect(plans.getAllByRole('radio').map((r) => [(r as HTMLInputElement).checked, r.closest('label')!.textContent])).toEqual([
    [true, 'Starter: 5,000 records, $29 a month (your plan)'], [false, 'Farm: 25,000 records, $59 a month'], [false, 'Operation: 100,000 records, $119 a month']]);
  expect(screen.getByRole('link', { name: 'Account' })).toHaveAttribute('href', '/account');
  // The header's links, in order: the account's page stands before Sign out.
  expect(Array.from(screen.getByRole('banner').querySelectorAll('a, button')).map((e) => e.textContent)).toEqual(['Shortline', 'Account', 'Sign out']);
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
});

test('a paid plan lists the plans with the next one up and offers no choice to pay for', async () => {
  mockApi(routes(paid, standing()));
  renderApp(<App />, '/account');
  const plans = within(await screen.findByRole('region', { name: 'Plans' }));
  expect(plans.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Starter: 5,000 records, $29 a month (your plan)', 'Farm: 25,000 records, $59 a month', 'Operation: 100,000 records, $119 a month']);
  expect(plans.getByText('The next plan up, Farm, holds 25,000 records for $59 a month.')).toBeVisible();
  expect(screen.queryByRole('radio')).toBeNull();
});

test('Add payment details pays for the plan chosen and leaves for the provider’s page; while it is out the button is held and keeps focus', async () => {
  const gate = mockApiGated({ ...routes(billing()), 'POST /api/account/billing/checkout': { body: { url: 'https://pay.example/c/1' } } }, ['POST /api/account/billing/checkout']);
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  await user.click(await screen.findByRole('radio', { name: /^Farm:/ }));
  const button = screen.getByRole('button', { name: /^Add payment details for / });
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).not.toBeDisabled();
  expect(button).toHaveFocus();
  expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent("Opening the payment provider's page...");
  // What was pressed stays as it was: the plan chosen cannot be changed while the request is out.
  await user.click(screen.getByRole('radio', { name: /^Operation:/ }));
  expect(screen.getByRole('radio', { name: /^Farm:/ })).toBeChecked();
  await user.click(button);                                 // held: a second press sends nothing
  gate('POST /api/account/billing/checkout').release();
  await waitFor(() => expect(went).toEqual(['https://pay.example/c/1']));
  const sent = fetchMock.requests().filter((r) => r.method === 'POST');
  expect(sent).toHaveLength(1);
  expect(await sent[0]!.clone().json()).toEqual({ plan: 'farm' });
});

test('a provider that cannot be reached says so, lets the button go and keeps focus on it; a second failure is a fresh alert', async () => {
  mockApi({ ...routes(billing()), 'POST /api/account/billing/checkout': { status: 503, body: { error: { code: 'busy', message: "The payment provider can't be reached right now. Try again in a moment." } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  await user.click(await screen.findByRole('radio', { name: /^Farm:/ }));
  const button = screen.getByRole('button', { name: /^Add payment details for / });
  await user.click(button);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent("The payment provider can't be reached right now. Try again in a moment.");
  expect(button).not.toHaveAttribute('aria-disabled');
  expect(button).toHaveFocus();
  expect(screen.getByRole('radio', { name: /^Farm:/ })).toBeChecked();
  expect(screen.getByRole('status', { name: 'Payment' })).toBeEmptyDOMElement();
  expect(went).toEqual([]);
  await user.click(button);
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent("The payment provider can't be reached right now. Try again in a moment.");
  expect(button).toHaveFocus();
});

test('back from the provider: waiting, then paid, with focus on the heading and the address cleaned', async () => {
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  const user = userEvent.setup();
  renderApp(<><App /><Where /></>, '/account?checkout=sc_1');
  const status = await screen.findByRole('status', { name: 'Payment' });
  await waitFor(() => expect(status).toHaveTextContent('Waiting for the payment provider to confirm...'));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
  expect(screen.queryByText(/is paid/)).toBeNull();
  // While the provider is confirming, Check again is offered, and Add payment details beside it for a person who left the page with the browser's Back button: a press ends the open page.
  expect(planButtons()).toEqual(['Check again', 'Add payment details for Starter']);
  expect(screen.getByRole('group', { name: 'Plan to pay for' })).toBeVisible();
  await vi.waitFor(() => expect(where.path).toBe('/account'));
  const readsBefore = standingReads();
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/confirm': { body: paid } });
  const again = screen.getByRole('button', { name: 'Check again' });
  await user.click(again);
  expect(await screen.findByText('Your Starter plan is paid. It renews on 2027-01-06 for $29.')).toBeVisible();
  // The button pressed is gone with the waiting: focus goes to the heading, never the page body.
  expect(again).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
  expect(status).toBeEmptyDOMElement();
  expect(planButtons()).toEqual(['Change plan', 'Payment details and invoices']);
  const confirms = confirmsSent();
  expect(confirms).toHaveLength(2);
  expect(await confirms[0]!.clone().json()).toEqual({ checkout: 'sc_1' });
  expect(await confirms[1]!.clone().json()).toEqual({ checkout: 'sc_1' });
  // The state changed, so the line under the header is read again.
  await waitFor(() => expect(standingReads()).toBe(readsBefore + 1));
  // Coming back reads the account from the answer to that one question, not a second time.
  expect(fetchMock.requests().some((r) => r.url.endsWith('/api/account/billing'))).toBe(false);
});

test('a confirm that changes nothing does not read the standing again', async () => {
  const b = billing({ trialDaysLeft: 5 });
  const gate = mockApiGated({ ...routes(b, standing({ state: 'trial', trialDaysLeft: 5, usage: usage(3412) })), 'POST /api/account/billing/confirm': { body: b } },
    ['POST /api/account/billing/confirm']);
  renderApp(<App />, '/account?checkout=sc_1');
  // The line under the header is drawn from the standing first; then the provider answers.
  expect(await screen.findByText('Your trial ends in 5 days.')).toBeVisible();
  gate('POST /api/account/billing/confirm').release();
  expect(await screen.findByText('5 days left in your trial')).toBeVisible();
  expect(confirmsSent()).toHaveLength(1);
  expect(standingReads()).toBe(1);
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
});

test('a page that is waiting asks again by itself every three seconds, and after twenty asks says so and stops', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  renderApp(<App />, '/account?checkout=sc_1');
  const asks = () => confirmsSent().length;
  await vi.waitFor(() => expect(asks()).toBe(1));
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS);
  await vi.waitFor(() => expect(asks()).toBe(2));
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * WAIT_ASKS);
  await vi.waitFor(() => expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent(
    'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.'));
  const stopped = asks();
  expect(stopped).toBe(WAIT_ASKS);
  // The asks are used up but the answer still says waiting: still Check again, with the plan to choose beside it.
  expect(planButtons()).toEqual(['Check again', 'Add payment details for Starter']);
  expect(screen.getByRole('group', { name: 'Plan to pay for' })).toBeVisible();
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 3);
  expect(asks()).toBe(stopped);
  // Check again still asks, and starts no new run of asks by itself.
  await act(async () => { screen.getByRole('button', { name: 'Check again' }).click(); });
  await vi.waitFor(() => expect(asks()).toBe(stopped + 1));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).not.toHaveAttribute('aria-disabled'));
  // Its answer still says waiting, so still Check again, with the words that it has not confirmed yet.
  expect(planButtons()).toEqual(['Check again', 'Add payment details for Starter']);
  expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent(
    'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.');
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 3);
  expect(asks()).toBe(stopped + 1);
});

test('an answer that the provider has not been paid ends the waiting and gives the buttons back, with focus on the heading', async () => {
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  const user = userEvent.setup();
  renderApp(<App />, '/account?checkout=sc_1');
  const again = await screen.findByRole('button', { name: 'Check again' });
  expect(planButtons()).toEqual(['Check again', 'Add payment details for Starter']);
  mockApi({ ...routes(billing()), 'POST /api/account/billing/confirm': { body: billing() } });
  await user.click(again);
  await waitFor(() => expect(planButtons()).toEqual(['Add payment details for Starter']));
  expect(screen.getByRole('group', { name: 'Plan to pay for' })).toBeVisible();
  expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent('No payment details were added.');
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
});

test('coming back with the checkout\u2019s address and nothing paid, the answer is not waiting: the page says no payment details were added and offers them again at once', async () => {
  mockApi({ ...routes(billing()), 'POST /api/account/billing/confirm': { body: billing() } });
  renderApp(<App />, '/account?checkout=sc_1');
  const status = await screen.findByRole('status', { name: 'Payment' });
  await waitFor(() => expect(status).toHaveTextContent('No payment details were added.'));
  const button = screen.getByRole('button', { name: 'Add payment details for Starter' });
  expect(button).not.toHaveAttribute('aria-disabled');
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
});

test('coming back paid says nothing of payment details not added', async () => {
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/confirm': { body: paid } });
  renderApp(<App />, '/account?checkout=sc_1');
  await screen.findByText(/^Your Starter plan is paid\./);
  expect(screen.getByRole('status', { name: 'Payment' })).toBeEmptyDOMElement();
});

test('the page asks again only once its last ask is answered: never two out at once', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = billing({ waiting: true });
  const gate = mockApiGated({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } }, ['POST /api/account/billing/confirm']);
  const confirm = gate('POST /api/account/billing/confirm');
  confirm.release();                                         // the ask on arrival is answered at once
  renderApp(<App />, '/account?checkout=sc_1');
  const asks = () => confirmsSent().length;
  expect(await screen.findByRole('button', { name: 'Check again' })).toBeVisible();
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS);
  await vi.waitFor(() => expect(asks()).toBe(2));            // out, and not answered
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 4);
  expect(asks()).toBe(2);
  confirm.release();
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS);
  await vi.waitFor(() => expect(asks()).toBe(3));
  confirm.release();
});

test('leaving the page stops its asking', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  renderApp(<><App /><Where /></>, '/account?checkout=sc_1');
  expect(await screen.findByRole('button', { name: 'Check again' })).toBeVisible();
  const asks = () => confirmsSent().length;
  act(() => where.to('/apps'));
  await vi.waitFor(() => expect(where.path).toBe('/apps'));
  const left = asks();
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 5);
  expect(asks()).toBe(left);
});

test('under StrictMode coming back asks the provider once', async () => {
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/confirm': { body: paid } });
  renderApp(<StrictMode><App /></StrictMode>, '/account?checkout=sc_1');
  expect(await screen.findByText('Your Starter plan is paid. It renews on 2027-01-06 for $29.')).toBeVisible();
  expect(confirmsSent()).toHaveLength(1);
});

test('someone else’s page, and coming back having given nothing', async () => {
  mockApi({ ...routes(billing()), 'POST /api/account/billing/confirm': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const first = renderApp(<App />, '/account?checkout=sc_theirs');
  expect(await screen.findByRole('alert')).toHaveTextContent('That is not a page this account came back from');
  expect(screen.getByText('23 days left in your trial')).toBeVisible();
  first.unmount();
  mockApi(routes(billing()));
  renderApp(<><App /><Where /></>, '/account?left=1');
  const status = await screen.findByRole('status', { name: 'Payment' });
  await waitFor(() => expect(status).toHaveTextContent('No payment details were added.'));
  await vi.waitFor(() => expect(where.path).toBe('/account'));
  // Said once: away and Back again, the address no longer carries the mark, and the line says nothing.
  act(() => where.to('/apps'));
  await vi.waitFor(() => expect(where.path).toBe('/apps'));
  act(() => where.back());
  await vi.waitFor(() => expect(where.path).toBe('/account'));
  expect(await screen.findByText('23 days left in your trial')).toBeVisible();
  expect(screen.getByRole('status', { name: 'Payment' })).toBeEmptyDOMElement();
});

test.each([
  [billing({ state: 'past_due', trialDaysLeft: null, payBy: '2026-12-21', hasPaymentDetails: true }), 'A payment failed. Update the payment details by 2026-12-21; after that day the account is paused until it is paid.', ['Update payment details']],
  [billing({ state: 'paused', pausedWhy: 'unpaid', trialDaysLeft: null, hasPaymentDetails: true }), 'The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.', ['Update payment details']],
  [billing({ state: 'paused', pausedWhy: 'trial', trialDaysLeft: null }), 'Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.', ['Add payment details for Starter']],
  [billing({ state: 'paused', pausedWhy: 'ended', trialDaysLeft: null, hasPaymentDetails: true }), 'Your plan has ended, so the account is paused. Add payment details to carry on; everything is still here.', ['Add payment details for Starter']],
  [billing({ state: 'paused', pausedWhy: 'operator', trialDaysLeft: null, hasPaymentDetails: true }), 'Shortline has paused this account. Write to support@shortline.example about it; everything is still here.', []],
  [billing({ state: 'comp', plan: 'farm', trialDaysLeft: null }), 'Your Farm plan was set for you by Shortline. There is nothing to pay.', []],
  [billing({ state: 'active', trialDaysLeft: null, endsOn: '2027-01-06', hasPaymentDetails: true }), 'Your Starter plan is paid until 2027-01-06 and will not renew. After that day the account is paused until payment details are added.', ['Change plan', 'Payment details and invoices']],
  [billing({ state: 'active', trialDaysLeft: null, startsOn: '2027-01-06', hasPaymentDetails: true }), 'Your Starter plan starts on 2027-01-06. You will not be charged before then.', ['Change plan', 'Payment details and invoices']],
  [billing({ state: 'active', trialDaysLeft: null, startsOn: '2027-01-06', endsOn: '2027-01-06', hasPaymentDetails: true }), 'Your Starter plan was cancelled before it started, so you will not be charged. After 2027-01-06 the account is paused until payment details are added.', ['Change plan', 'Payment details and invoices']],
])('each state in words, with the buttons it calls for (%#)', async (b, words, buttons) => {
  mockApi({ ...routes(b), 'POST /api/account/billing/portal': { body: { url: 'https://pay.example/p/1' } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  expect(await screen.findByText(words)).toBeVisible();
  expect(planButtons()).toEqual(buttons);
  if (buttons[0] === 'Update payment details' || buttons[0] === 'Change plan') {
    await user.click(screen.getByRole('button', { name: buttons[0] }));
    await waitFor(() => expect(went).toEqual(['https://pay.example/p/1']));
    const sent = fetchMock.requests().filter((r) => r.method === 'POST');
    expect(sent.map((r) => new URL(r.url, 'http://localhost').pathname)).toEqual(['/api/account/billing/portal']);
  }
});

test('a 404 from anything but coming back keeps the server’s words', async () => {
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/portal': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  const button = await screen.findByRole('button', { name: 'Change plan' });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(/^Not found$/);
  expect(button).toHaveFocus();
  expect(went).toEqual([]);
});

test('the loading line is plain text: the page’s one status line is the Payment line', async () => {
  const gate = mockApiGated(routes(billing()), ['GET /api/account/billing']);
  renderApp(<App />, '/account');
  await screen.findByRole('status', { name: 'Payment' });
  expect(within(screen.getByRole('main')).getByText('Loading...')).not.toHaveAttribute('role');
  expect(within(screen.getByRole('main')).getAllByRole('status').map((s) => s.getAttribute('aria-label'))).toEqual(['Payment']);
  gate('GET /api/account/billing').release();
  expect(await screen.findByText('23 days left in your trial')).toBeVisible();
});

test('Payment details and invoices opens the provider’s own page too', async () => {
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/portal': { body: { url: 'https://pay.example/p/2' } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  await user.click(await screen.findByRole('button', { name: 'Payment details and invoices' }));
  await waitFor(() => expect(went).toEqual(['https://pay.example/p/2']));
});

test('the choice of plan stands above the button that pays, and the button says which plan it is for', async () => {
  mockApi(routes(billing()));
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  const button = await screen.findByRole('button', { name: 'Add payment details for Starter' });
  const choice = screen.getByRole('group', { name: 'Plan to pay for' });
  expect(choice.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Plan' })).toContainElement(choice);
  await user.click(screen.getByRole('radio', { name: /^Farm:/ }));
  expect(screen.getByRole('button', { name: 'Add payment details for Farm' })).toBeVisible();
});

test('in a trial, before leaving, it is said that the first payment is taken when the trial ends; not said once the trial is over, or when it is not a trial', async () => {
  mockApi(routes(billing()));
  const first = renderApp(<App />, '/account');
  const plan = within(await screen.findByRole('region', { name: 'Plan' }));
  const note = plan.getByText('You will not be charged before 2027-01-06, the day after your trial ends.');
  const button = plan.getByRole('button', { name: /^Add payment details/ });
  expect(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  first.unmount();
  mockApi(routes(billing({ state: 'paused', pausedWhy: 'trial', trialDaysLeft: null, firstPaymentOn: null }), standing({ state: 'paused', pausedWhy: 'trial' })));
  renderApp(<App />, '/account');
  await screen.findByRole('button', { name: /^Add payment details/ });
  expect(screen.queryByText('You will not be charged before 2027-01-06, the day after your trial ends.')).toBeNull();
});

test('a trial ending too soon to wait for says the card is charged today', async () => {
  mockApi(routes(billing({ trialDaysLeft: 0, firstPaymentOn: '2026-12-13', firstPaymentAtOnce: true })));
  renderApp(<App />, '/account');
  expect(await screen.findByText('Your trial ends too soon for the first payment to wait: the card is charged today, when you add payment details.')).toBeVisible();
  expect(screen.queryByText(/You will not be charged before/)).toBeNull();
});

test('the account is read again just before leaving: if the first payment is now taken at once, the page says so and does not leave', async () => {
  const user = userEvent.setup();
  mockApi({ ...routes(billing()), 'POST /api/account/billing/checkout': { body: { url: 'https://pay.example/c/1' } } });
  renderApp(<App />, '/account');
  const button = await screen.findByRole('button', { name: 'Add payment details for Starter' });
  mockApi({ ...routes(billing({ trialDaysLeft: 1, firstPaymentOn: '2026-12-13', firstPaymentAtOnce: true })), 'POST /api/account/billing/checkout': { body: { url: 'https://pay.example/c/1' } } });
  await user.click(button);
  expect(await screen.findByText(/the card is charged today/)).toBeVisible();
  expect(went).toEqual([]);
  expect(fetchMock.requests().filter((r) => r.url.endsWith('/checkout'))).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Add payment details for Starter' })).not.toHaveAttribute('aria-disabled');
  await user.click(screen.getByRole('button', { name: 'Add payment details for Starter' }));
  await waitFor(() => expect(went).toEqual(['https://pay.example/c/1']));
});

test('a checkout refused because the plan turned out to be paid reads the account again', async () => {
  const user = userEvent.setup();
  const refused = { status: 409, body: { error: { code: 'conflict', message: 'Your Starter plan is paid. It renews on 2027-01-06 for $29.' } } };
  mockApi({ ...routes(billing()), 'POST /api/account/billing/checkout': refused });
  renderApp(<App />, '/account');
  const button = await screen.findByRole('button', { name: 'Add payment details for Starter' });
  // The read made just before leaving still says trial; the refusal comes after it, and the next read says paid.
  let reads = 0;
  fetchMock.mockResponse(async (req) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/account/billing' && req.method === 'GET') { reads += 1; return JSON.stringify(reads === 1 ? billing() : paid); }
    if (pathname === '/api/account/billing/checkout') return { status: 409, body: JSON.stringify(refused.body) };
    if (pathname === '/api/account/standing') return JSON.stringify(standing());
    return JSON.stringify(owner);
  });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Your Starter plan is paid.');
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Add payment details/ })).toBeNull());
  expect(reads).toBe(2);
});

describe('after Change plan', () => {
  const MARK = 'shortline.portal';
  const farmPaid = billing({ ...paid, plan: 'farm', usage: usage(3_412, 25_000) });
  const statusText = () => screen.getByRole('status', { name: 'Payment' }).textContent;

  test('it is said, beside the button, that a change on the provider’s page can take a minute to show', async () => {
    mockApi(routes(paid, standing()));
    renderApp(<App />, '/account');
    await screen.findByRole('button', { name: 'Change plan' });
    expect(within(screen.getByRole('region', { name: 'Plan' })).getByText("A change made on the provider's page can take a minute to show here.")).toBeVisible();
  });

  test('leaving by Change plan marks the way out; the page, back, reads again until its plan or cap is not the one it left with', async () => {
    sessionStorage.removeItem(MARK);
    mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/portal': { body: { url: 'https://pay.example/p/2' } } });
    const user = userEvent.setup();
    const first = renderApp(<App />, '/account');
    await user.click(await screen.findByRole('button', { name: 'Change plan' }));
    await waitFor(() => expect(went).toEqual(['https://pay.example/p/2']));
    expect(sessionStorage.getItem(MARK)).not.toBeNull();
    first.unmount();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reads = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/billing') && r.method === 'GET').length;
    mockApi(routes(paid, standing()));
    renderApp(<App />, '/account');
    await waitFor(() => expect(statusText()).toBe('Checking whether the plan has changed...'));
    expect(sessionStorage.getItem(MARK)).toBeNull();
    const before = reads();
    mockApi(routes(farmPaid, standing({ usage: usage(3_412, 25_000) })));
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS + 100); });
    await screen.findByText(/^Your Farm plan is paid\./);
    await waitFor(() => expect(statusText()).toBe(''));
    expect(reads()).toBeGreaterThan(before);
    const settled = reads();
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 3); });
    expect(reads()).toBe(settled);
    expect(screen.getByText('3,412 of 25,000 records')).toBeVisible();
  });

  test('when the answer never shows a change the page stops, says it can take a minute, and offers Check again, held while it checks', async () => {
    sessionStorage.setItem(MARK, JSON.stringify({ at: Date.now(), plan: 'starter', cap: 5_000, state: 'active' }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi(routes(paid, standing()));
    renderApp(<App />, '/account');
    await waitFor(() => expect(statusText()).toBe('Checking whether the plan has changed...'));
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 12); });
    await waitFor(() => expect(statusText()).toBe('The change has not shown yet. It can take a minute.'));
    const button = screen.getByRole('button', { name: 'Check again' });
    const reads = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/billing')).length;
    const stopped = reads();
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 3); });
    expect(reads()).toBe(stopped);
    mockApi(routes(farmPaid, standing({ usage: usage(3_412, 25_000) })));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(button);
    await screen.findByText(/^Your Farm plan is paid\./);
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(statusText()).toBe('');
  });

  test('a mark that is old, or one the page did not make, is not read as a return', async () => {
    sessionStorage.setItem(MARK, JSON.stringify({ at: Date.now() - 3 * 3_600_000, plan: 'starter', cap: 5_000, state: 'active' }));
    mockApi(routes(paid, standing()));
    renderApp(<App />, '/account');
    await screen.findByRole('button', { name: 'Change plan' });
    expect(screen.getByRole('status', { name: 'Payment' })).toBeEmptyDOMElement();
    sessionStorage.setItem(MARK, 'not json');
    cleanup();
    renderApp(<App />, '/account');
    await screen.findByRole('button', { name: 'Change plan' });
    expect(screen.getByRole('status', { name: 'Payment' })).toBeEmptyDOMElement();
  });
});

test('the cap is said on the page too; anyone but the owner is told who looks after it, and asked nothing more', async () => {
  mockApi(routes(billing({ usage: usage(5000) })));
  const first = renderApp(<App />, '/account');
  expect(await within(await screen.findByRole('region', { name: 'Records' })).findByText(/^You have used all 5,000 of your records, so no more can be added\./)).toBeVisible();
  first.unmount();
  fetchMock.mockClear();
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/account/standing': { body: standing({ isOwner: false, usage: null }) } });
  renderApp(<App />, '/account');
  expect(await screen.findByText('The plan and payments of this account are looked after by Dana Reyes, its owner.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /payment|plan/i })).toBeNull();
  expect(fetchMock.requests().some((r) => r.url.endsWith('/api/account/billing'))).toBe(false);
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
});

test('an account that could not be read says so; Try again keeps focus and shows it when it works', async () => {
  const gate = mockApiGated({ 'GET /api/me': { body: owner }, 'GET /api/account/standing': { body: standing() },
    'GET /api/account/billing': { status: 503, body: { error: { code: 'busy', message: 'That took too long. Try again.' } } } }, ['GET /api/account/billing']);
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  gate('GET /api/account/billing').release();
  expect(await screen.findByRole('alert')).toHaveTextContent("The account couldn't be read. That took too long. Try again.");
  gate('GET /api/account/billing').after = { body: billing() };
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveFocus();
  expect(again).toHaveAttribute('aria-disabled', 'true');
  gate('GET /api/account/billing').release();
  expect(await screen.findByText('23 days left in your trial')).toBeVisible();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
});

// jsdom lays nothing out, so a width cannot be measured here; the rules that make the page one column of full-width,
// 48 px buttons are pinned instead. The 360 px layout has been measured only by hand in a browser; no automated test
// measures it yet.
test('the page keeps to one column of full-width buttons at least 48 px tall', () => {
  const css = readFileSync(join(__dirname, '../styles.css'), 'utf8');
  expect(css).toMatch(/\.account-page button \{[^}]*width: 100%[^}]*min-height: var\(--tap\)/);
  expect(css).toMatch(/\.account-page \{[^}]*overflow-wrap: anywhere/);
});

describe('the Password part', () => {
  const field = (name: string) => within(screen.getByRole('region', { name: 'Password' })).getByLabelText(name);
  const passwordPosts = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/password'));

  test('a password is changed from the account page: the fields are emptied and it says the other devices were signed out; a wrong current password is said under its field with what was typed kept; someone who is not the owner has the part too', async () => {
    mockApi({ ...routes(billing()), 'POST /api/account/password': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { current: 'That is not your current password' } } } } });
    const user = userEvent.setup();
    const first = renderApp(<App />, '/account');
    const part = within(await screen.findByRole('region', { name: 'Password' }));
    expect(part.getByRole('heading', { name: 'Password', level: 2 })).toBeVisible();
    expect(field('Current password')).toHaveAttribute('autocomplete', 'current-password');
    expect(field('New password')).toHaveAttribute('autocomplete', 'new-password');
    const status = screen.getByRole('status', { name: 'Password' });
    expect(status).toBeEmptyDOMElement();
    await user.type(field('Current password'), 'not the one');
    await user.type(field('New password'), 'a new long password');
    const button = part.getByRole('button', { name: 'Change password' });
    await user.click(button);
    expect(await part.findByText('That is not your current password', { selector: '.field-error' })).toBeVisible();
    expect(field('Current password')).toHaveValue('not the one');
    expect(field('New password')).toHaveValue('a new long password');
    expect(button).toHaveFocus();
    expect(status).toBeEmptyDOMElement();
    const [sent] = passwordPosts();
    expect(sent!.method).toBe('POST');
    expect(await sent!.clone().json()).toEqual({ current: 'not the one', password: 'a new long password' });

    mockApi({ ...routes(billing()), 'POST /api/account/password': { status: 204 } });
    await user.clear(field('Current password'));
    await user.type(field('Current password'), 'the right one');
    await user.click(button);
    await vi.waitFor(() => expect(status).toHaveTextContent('Your password is changed. Your other devices have been signed out.'));
    expect(field('Current password')).toHaveValue('');
    expect(field('New password')).toHaveValue('');
    expect(part.queryByText('That is not your current password')).toBeNull();
    expect(button).toHaveFocus();
    // The plan's part is as it was.
    expect(planButtons()).toEqual(['Add payment details for Starter']);
    first.unmount();

    // Anyone but the owner has the part too, under who looks after the plan.
    fetchMock.mockClear();
    mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/account/standing': { body: standing({ isOwner: false, usage: null }) },
      'POST /api/account/password': { status: 204 } });
    renderApp(<App />, '/account');
    expect(await screen.findByText('The plan and payments of this account are looked after by Dana Reyes, its owner.')).toBeVisible();
    await user.type(field('Current password'), 'the right one');
    await user.type(field('New password'), 'a new long password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    await vi.waitFor(() => expect(screen.getByRole('status', { name: 'Password' })).toHaveTextContent(AUTH_MESSAGES.passwordChanged));
    expect(passwordPosts()).toHaveLength(1);
  });

  test('the button is held while the change is out and keeps focus; a password too short is said under its field; each other failure is a fresh alert', async () => {
    const gate = mockApiGated({ ...routes(billing()),
      'POST /api/account/password': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { password: 'Use at least 10 characters' } } } } },
    ['POST /api/account/password']);
    const user = userEvent.setup();
    renderApp(<App />, '/account');
    await screen.findByRole('region', { name: 'Password' });
    await user.type(field('Current password'), 'the right one');
    await user.type(field('New password'), 'short');
    const button = screen.getByRole('button', { name: 'Change password' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    await user.click(button);
    await user.keyboard('{Enter}');
    expect(passwordPosts()).toHaveLength(1);
    gate('POST /api/account/password').release();
    expect(await screen.findByText('Use at least 10 characters', { selector: '.field-error' })).toBeVisible();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(field('New password')).toHaveValue('short');

    gate('POST /api/account/password').after = { status: 503, body: { error: { code: 'busy', message: 'Shortline is busy. Try again in a moment.' } } };
    await user.click(button);
    gate('POST /api/account/password').release();
    const part = within(screen.getByRole('region', { name: 'Password' }));
    const first = await part.findByRole('alert');
    expect(first).toHaveTextContent('Shortline is busy. Try again in a moment.');
    await user.click(button);
    gate('POST /api/account/password').release();
    await vi.waitFor(() => expect(part.getByRole('alert')).not.toBe(first));
    expect(part.getByRole('alert')).toHaveTextContent('Shortline is busy. Try again in a moment.');
    expect(field('Current password')).toHaveValue('the right one');
    expect(field('New password')).toHaveValue('short');
    expect(button).toHaveFocus();
  });

  test('while the provider is confirming, the plan offers Check again beside Add payment details, and the page has one status line for each part', async () => {
    mockApi(routes(billing({ waiting: true })));
    renderApp(<App />, '/account');
    await screen.findByRole('region', { name: 'Password' });
    expect(planButtons()).toEqual(['Check again', 'Add payment details for Starter']);
    expect(within(screen.getByRole('main')).getAllByRole('status').map((s) => s.getAttribute('aria-label'))).toEqual(['Payment', 'Password']);
  });

  test('an account that could not be read still has the part, and what was typed in it stays when Try again brings the account', async () => {
    const gate = mockApiGated({ 'GET /api/me': { body: owner }, 'GET /api/account/standing': { body: standing() },
      'GET /api/account/billing': { status: 503, body: { error: { code: 'busy', message: 'That took too long. Try again.' } } } }, ['GET /api/account/billing']);
    const user = userEvent.setup();
    renderApp(<App />, '/account');
    gate('GET /api/account/billing').release();
    expect(await screen.findByRole('alert')).toHaveTextContent("The account couldn't be read.");
    await user.type(field('Current password'), 'the right one');
    gate('GET /api/account/billing').after = { body: billing() };
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    gate('GET /api/account/billing').release();
    expect(await screen.findByText('23 days left in your trial')).toBeVisible();
    expect(field('Current password')).toHaveValue('the right one');
  });
});
