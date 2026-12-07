import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { ListResult, SummaryResult } from '@shortline/shared';
import { App } from '../App';
import { refreshReports } from '../reports/api';
import { CHART_MESSAGES } from '../reports/chartModel';
import { tileCutText } from '../reports/ReportTile';
import { appTables, KUBOTA, loadsByUnitResult, loadsByUnitView, loadsResult, loadsView, manyGroups, openPage1, openView, order } from '../reports/fixtures';
import { mockApi, mockApiGated, owner, renderApp, type Gate } from '../test-utils';
import { HOME_INVITE } from './HomeTiles';

const five: ListResult = { ...openPage1, pageSize: 5, pages: 21, records: openPage1.records.slice(0, 5),
  groups: [{ ...openPage1.groups![0]! }, { ...openPage1.groups![1]!, size: 2 }] };
const byDay = { ...loadsView, report: { ...loadsView.report, name: 'Loads by day' } };
const summaries = [
  { id: 'rp1', tableId: 't20', name: 'Open work orders by machine', kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], uses: [], tableName: 'Work Orders' },
  { id: 'rp2', tableId: 't12', name: 'Loads by day', kind: 'summary', columns: [], uses: [], tableName: 'Loads' },
  { id: 'rp3', tableId: 't12', name: 'Loads this month by farm unit', kind: 'summary', columns: [], uses: [], tableName: 'Loads' },
];
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: summaries },
  'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 3 } },
  'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: five },
  'GET /api/reports/rp2': { body: byDay }, 'GET /api/reports/rp2/run': { body: loadsResult },
  'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult },
};
const tile = (name: string) => screen.findByRole('article', { name });
const rowTexts = (table: HTMLElement) => within(table).getAllByRole('row').map((r) => Array.from(r.querySelectorAll('th, td')).map((c) => c.textContent));
const asked = (part: string) => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes(part));
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

test('the chosen reports are tiles in the order chosen: a list\'s first records and totals, a chart with its words, a summary\'s first groups; each opens its report', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const list = await tile('Open work orders by machine');
  await within(list).findByRole('link', { name: 'Belt · 2026-11-20' });
  expect(screen.getAllByRole('article').map((a) => within(a).getByRole('heading', { level: 3 }).textContent))
    .toEqual(['Open work orders by machine', 'Loads this month by farm unit', 'Loads by day']);
  expect(screen.getByRole('heading', { level: 2, name: 'Chosen reports' })).toBeInTheDocument();

  // A list: its name opens the report, its table is named, its first five records each open their record, then its count and totals.
  expect(within(list).getByRole('link', { name: 'Open work orders by machine' })).toHaveAttribute('href', '/reports/rp1');
  expect(within(list).getByRole('link', { name: 'Open work orders by machine' })).toHaveAccessibleDescription('Work Orders');
  expect(list).toHaveTextContent('Work Orders');
  expect(within(list).getAllByRole('listitem').slice(0, 5).map((li) => [li.textContent, li.querySelector('a')!.getAttribute('href')])).toEqual([
    ['Belt · 2026-11-20', '/tables/t20/records/11'], ['Filter · 2026-12-02', '/tables/t20/records/12'], ['Seat · 2026-12-03', '/tables/t20/records/13'],
    ['Kubota job 1 · 2026-12-04', '/tables/t20/records/100'], ['Kubota job 2 · 2026-12-04', '/tables/t20/records/101']]);
  expect(Array.from(list.querySelectorAll('.report-totals-block p, .report-totals-block li')).map((e) => e.textContent)).toEqual(['104 records', 'Sum of Cost 1351.7']);
  expect(within(list).queryByRole('table')).not.toBeInTheDocument();

  // A summary with a chart: the chart drawn for a narrow space, its description in words beneath, and no table.
  const charted = await tile('Loads this month by farm unit');
  const chart = await within(charted).findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect(chart).toHaveAttribute('data-orient', 'horizontal');
  expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
  expect(within(charted).getByText('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.', { selector: 'p' })).toBeVisible();
  expect(within(charted).queryByRole('table')).not.toBeInTheDocument();
  expect(within(charted).getByRole('link', { name: 'Loads this month by farm unit' })).toHaveAttribute('href', '/reports/rp3');

  // A summary with no chart: its first-level groups with the count and the first value, and the grand total.
  const summary = await tile('Loads by day');
  expect(rowTexts(await within(summary).findByRole('table', { name: 'Loads by day' }))).toEqual([
    ['Farm unit', 'Count', 'Sum of Net weight'], ['North 40', '3', '150000.3'], ['South 80', '1', '30999.5'], ['Total', '4', '180999.8']]);

  // Each tile ran its own report once, a page of five records.
  expect(asked('/run').sort()).toEqual(['/api/reports/rp1/run?page=1&size=5', '/api/reports/rp2/run?page=1&size=5', '/api/reports/rp3/run?page=1&size=5']);
  expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveAttribute('href', '/apps/app1/home');
});

test('each tile is read on its own: one still loading says so in its own space while the others are drawn; one that fails says so there, and Try again is held while it runs', async () => {
  const gate = mockApiGated(base, ['GET /api/reports/rp2/run']);
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const list = await tile('Open work orders by machine');
  await within(list).findByRole('link', { name: 'Belt · 2026-11-20' });
  const slow = await tile('Loads by day');
  expect(slow).toHaveAttribute('aria-busy', 'true');
  expect(within(slow).getByRole('status')).toHaveTextContent('Loading report...');
  expect(slow).toHaveClass('tile');
  gate('GET /api/reports/rp2/run').after = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
  await act(async () => { gate('GET /api/reports/rp2/run').release(); });
  expect(await within(slow).findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  expect(within(slow).getByRole('link', { name: 'Loads by day' })).toHaveAttribute('href', '/reports/rp2');
  expect(within(list).getByRole('link', { name: 'Belt · 2026-11-20' })).toBeInTheDocument();
  expect(screen.getAllByRole('alert')).toHaveLength(1);

  gate('GET /api/reports/rp2/run').after = null;
  const again = within(slow).getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  await user.click(again);
  expect(asked('/api/reports/rp2/run')).toHaveLength(2);
  await act(async () => { gate('GET /api/reports/rp2/run').release(); });
  expect(await within(slow).findByRole('table')).toBeInTheDocument();
  expect(within(slow).queryByRole('alert')).not.toBeInTheDocument();
  // The button is gone: focus is on the tile's name, not on the page body.
  await vi.waitFor(() => expect(within(slow).getByRole('link', { name: 'Loads by day' })).toHaveFocus());
});

test('a report that needs changing says so in its tile with the way to change it; a report that is gone, or that this person may not see, has no tile', async () => {
  mockApi({ ...base,
    'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } } } },
    'GET /api/reports/rp2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/reports/rp2/run': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/reports/rp3': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this table" } } },
    'GET /api/reports/rp3/run': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this table" } } } });
  renderApp(<App />, '/apps/app1');
  const broken = await tile('Open work orders by machine');
  expect(await within(broken).findByText('This report needs changing before it can run.')).toBeInTheDocument();
  expect(within(broken).getByRole('link', { name: 'Edit report' })).toHaveAttribute('href', '/reports/rp1/edit');
  expect(within(broken).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  // Nothing is left where the two other reports were: the list holds one item.
  expect(document.querySelectorAll('ul.tiles > li')).toHaveLength(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a session that ended while the tiles are read opens one sign-in dialog, and each tile says it is loading meanwhile', async () => {
  const ended = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };
  mockApi({ ...base, 'GET /api/reports/rp1/run': ended, 'GET /api/reports/rp2/run': ended, 'GET /api/reports/rp3/run': ended });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  await vi.waitFor(() => expect(asked('/run')).toHaveLength(3));
  await vi.waitFor(() => expect(screen.getAllByRole('article').filter((a) => a.getAttribute('aria-busy') === null)).toHaveLength(3));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  for (const article of screen.getAllByRole('article')) expect(within(article).getByRole('status')).toHaveTextContent('Loading report...');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a list with no records says so; a record whose first two fields are blank is named by its record name; a summary with more than 8 groups says how many it shows', async () => {
  const blank = { ...order(7, 'Record 7', '', null), values: { ...order(7, '', '', null).values, f_title: null, f_due: null } };
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp2'], version: 3 } },
    'GET /api/reports/rp1/run': { body: { ...five, records: [blank, order(8, 'Belt', '', 1)], groups: null, total: 2, totals: [] } },
    'GET /api/reports/rp2/run': { body: manyGroups(9) } });
  renderApp(<App />, '/apps/app1');
  const list = await tile('Open work orders by machine');
  expect((await within(list).findAllByRole('listitem')).map((li) => li.textContent)).toEqual(['Record 7', 'Belt · 1']);
  expect(list.querySelector('.report-totals-block')).toHaveTextContent('2 records');
  const summary = await tile('Loads by day');
  const table = await within(summary).findByRole('table');
  expect(rowTexts(table).map((r) => r[0])).toEqual(['Farm unit', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'Total']);
  expect(within(summary).getByText('Showing the first 8 of 9 groups.')).toBeInTheDocument();
});

test('a tile whose list has no records says so', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 3 } },
    'GET /api/reports/rp1/run': { body: { ...five, records: [], groups: [], total: 0, totals: [] } } });
  renderApp(<App />, '/apps/app1');
  expect(await within(await tile('Open work orders by machine')).findByText('No records match this report.')).toBeInTheDocument();
});

test('an app with no chosen reports invites choosing in one line; nothing of the home is drawn while its list loads or for an app that is gone', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } }, ['GET /api/apps/app1/home']);
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  expect(screen.queryByText(HOME_INVITE)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
  await act(async () => { gate('GET /api/apps/app1/home').release(); });
  expect(await screen.findByText('Choose reports to show here.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveAttribute('href', '/apps/app1/home');
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Chosen reports' })).not.toBeInTheDocument();
});

test('a home list that is not found draws nothing; one that cannot be read says so over the page\'s own lists, and Try again reads it again', async () => {
  const { 'GET /api/apps/app1/home': _home, ...without } = base;
  mockApi(without);
  const answered = client();
  const first = renderApp(<App />, '/apps/app1', answered);
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  await vi.waitFor(() => expect(answered.getQueryState(['app-home', 'app1'])?.status).toBe('error'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
  first.unmount();

  mockApi({ ...base, 'GET /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent("The reports for this page couldn't be read. Someone else is changing this app. Try again.");
  expect(screen.getByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  const gate = mockApiGated(base, ['GET /api/apps/app1/home']);
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent("The reports for this page couldn't be read.");
  await act(async () => { gate('GET /api/apps/app1/home').release(); });
  expect(await tile('Open work orders by machine')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveFocus());
});

test('a report saved or deleted elsewhere in the app reads the home list and every tile again', async () => {
  mockApi(base);
  const shared = client();
  renderApp(<App />, '/apps/app1', shared);
  await within(await tile('Open work orders by machine')).findByRole('link', { name: 'Belt · 2026-11-20' });
  await within(await tile('Loads by day')).findByRole('table');
  expect(asked('/api/apps/app1/home')).toHaveLength(1);
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 4 } } });
  await act(async () => { await refreshReports(shared, { id: 't12', appId: 'app1' }); });
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(asked('/api/apps/app1/home')).toHaveLength(2);
  expect(asked('/api/reports/rp1/run')).toHaveLength(2);
});

test('a tile that goes away on a read in the background while focus is inside it puts focus on the page\'s heading', async () => {
  const gone = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  mockApi(base);
  const shared = client();
  renderApp(<App />, '/apps/app1', shared);
  const user = userEvent.setup();
  // The report is deleted elsewhere: its tile is read again and found gone.
  const name = within(await tile('Loads this month by farm unit')).getByRole('link', { name: 'Loads this month by farm unit' });
  await user.click(screen.getByRole('heading', { level: 1 }));
  name.focus();
  expect(name).toHaveFocus();
  mockApi({ ...base, 'GET /api/reports/rp3': gone, 'GET /api/reports/rp3/run': gone });
  await act(async () => { await shared.invalidateQueries({ queryKey: ['report'] }); await shared.invalidateQueries(); });
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());

  // The home list read again without a tile that holds focus.
  within(await tile('Loads by day')).getByRole('link', { name: 'Loads by day' }).focus();
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 4 } } });
  await act(async () => { await refreshReports(shared, { id: 't12', appId: 'app1' }); });
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a tile that goes away while focus is elsewhere leaves focus where it is', async () => {
  mockApi(base);
  const shared = client();
  renderApp(<App />, '/apps/app1', shared);
  const other = within(await tile('Open work orders by machine')).getByRole('link', { name: 'Open work orders by machine' });
  await tile('Loads by day');
  other.focus();
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 4 } } });
  await act(async () => { await refreshReports(shared, { id: 't12', appId: 'app1' }); });
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(other).toHaveFocus();
});

test('the app\'s reports are a compact list under their tables\' names: the first 10, then Show all, which puts focus on the first report it brings in', async () => {
  const many = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `l${i}`, tableId: 't12', name: `Loads report ${i + 1}`, kind: 'list', columns: [], uses: [], tableName: 'Loads' })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `w${i}`, tableId: 't20', name: `Work report ${i + 1}`, kind: 'list', columns: [], uses: [], tableName: 'Work Orders' })),
  ];
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: many } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: 'Reports' });
  expect(section).toHaveClass('app-reports', 'report-links');
  expect(within(section).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Loads', 'Work Orders']);
  const links = () => within(section).getAllByRole('link').map((a) => [a.getAttribute('aria-label'), a.textContent, a.getAttribute('href')]);
  expect(links()).toHaveLength(10);
  expect(links()[0]).toEqual(['Open Loads report 1', 'Loads report 1', '/reports/l0']);
  expect(links()[9]).toEqual(['Open Work report 6', 'Work report 6', '/reports/w5']);
  await user.click(within(section).getByRole('button', { name: 'Show all 12 reports' }));
  expect(links()).toHaveLength(12);
  expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(within(section).getByRole('link', { name: 'Open Work report 7' })).toHaveFocus());
  // The app has no forms, and an empty home adds no heading: the page's sections are its reports and its tables.
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Reports', 'Tables']);
});

test('a cut-off summary\'s tile shows its first groups and says there are more without counting them; its total stays; its chart says why it is not drawn', async () => {
  const cut = (result: SummaryResult): SummaryResult => ({ ...result, truncated: true });
  const twoLevels: SummaryResult = cut({ ...loadsResult, total: { count: 1500, values: ['999999.5', '666.66'] } });
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp2', 'rp3'], version: 3 } },
    'GET /api/reports/rp2/run': { body: twoLevels }, 'GET /api/reports/rp3/run': { body: cut(loadsByUnitResult) } });
  const first = renderApp(<App />, '/apps/app1');
  // Two groupings: the cut counts the lines of both levels, so the two first-level groups that came are all it can say.
  const summary = await tile('Loads by day');
  expect(rowTexts(await within(summary).findByRole('table')).map((r) => r[0])).toEqual(['Farm unit', 'North 40', 'South 80', 'Total']);
  expect(rowTexts(within(summary).getByRole('table')).at(-1)).toEqual(['Total', '1,500', '999999.5']);
  expect(within(summary).getByText(tileCutText(2))).toBeInTheDocument();
  expect(tileCutText(2)).toBe('Showing the first 2 groups. This report has more than it can show; narrow its filter to see the rest.');
  expect(tileCutText(1)).toBe('Showing the first group. This report has more than it can show; narrow its filter to see the rest.');
  expect(summary).not.toHaveTextContent(/ of \d/);
  const charted = await tile('Loads this month by farm unit');
  expect(await within(charted).findByText(CHART_MESSAGES.truncated)).toBeInTheDocument();
  expect(within(charted).queryByRole('img')).not.toBeInTheDocument();
  first.unmount();

  // One grouping cut at the limit: the first 8, and no claim that there are 1,000.
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp2'], version: 3 } }, 'GET /api/reports/rp2/run': { body: cut(manyGroups(1000)) } });
  renderApp(<App />, '/apps/app1');
  const many = await tile('Loads by day');
  expect(rowTexts(await within(many).findByRole('table')).map((r) => r[0])).toEqual(['Farm unit', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'Total']);
  expect(within(many).getByText('Showing the first 8 groups. This report has more than it can show; narrow its filter to see the rest.')).toBeInTheDocument();
  expect(many).not.toHaveTextContent('1,000 groups');
});

test('a Try again answered with a report that is gone puts focus on the next tile\'s name, or on Choose reports when no tile is left', async () => {
  const busy = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
  const gone = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  const runKey = 'GET /api/reports/rp1/run';
  const runs = () => asked('/api/reports/rp1/run').length;
  /** Answers the held run, once it has been asked for the nth time, with `answer`. */
  async function answerRun(gate: (key: string) => Gate, n: number, answer: typeof busy) {
    await vi.waitFor(() => expect(runs()).toBe(n));
    gate(runKey).after = answer;
    await act(async () => { gate(runKey).release(); });
  }
  const user = userEvent.setup();

  let gate = mockApiGated(base, [runKey]);
  const first = renderApp(<App />, '/apps/app1');
  await answerRun(gate, 1, busy);
  const broken = await tile('Open work orders by machine');
  await within(broken).findByRole('alert');
  await within(await tile('Loads this month by farm unit')).findByRole('img');
  const again = within(broken).getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveFocus();
  await answerRun(gate, 2, gone);
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
  await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Loads this month by farm unit' })).toHaveFocus());
  first.unmount();

  fetchMock.resetMocks();
  gate = mockApiGated({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 3 } } }, [runKey]);
  renderApp(<App />, '/apps/app1');
  await answerRun(gate, 1, busy);
  const only = await tile('Open work orders by machine');
  await within(only).findByRole('alert');
  await user.click(within(only).getByRole('button', { name: 'Try again' }));
  await answerRun(gate, 2, gone);
  await vi.waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveFocus());
});

test('a Try again for the home list answered that the app is gone puts focus on the page\'s heading', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await screen.findByRole('alert');
  const gate = mockApiGated({ ...base, 'GET /api/apps/app1/home': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } }, ['GET /api/apps/app1/home']);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(asked('/api/apps/app1/home')).toHaveLength(2));
  await act(async () => { gate('GET /api/apps/app1/home').release(); });
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a tile whose report could not be read is named by what its alert says', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 3 } },
    'GET /api/reports/rp1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1');
  const article = await screen.findByRole('article', { name: 'Someone else is changing this app. Try again.' });
  expect(within(article).getByRole('alert')).toBeInTheDocument();
});

test('a list tile names each record by the first two fields it shows that have text for it, leaving files out', async () => {
  const withPhotos: ListResult = { ...five, columns: ['f_photos', 'f_title', 'f_machine', 'f_due'], groups: null,
    records: [{ ...order(11, 'Belt', '2026-11-20', 1), values: { ...order(11, 'Belt', '2026-11-20', 1).values, f_title: null } },
      { ...order(12, 'Filter', '2026-12-02', 1, KUBOTA), values: { ...order(12, 'Filter', '2026-12-02', 1, KUBOTA).values, f_photos: [{ id: 'p1', name: 'a.jpg', size: 1, contentType: 'image/jpeg', hasThumb: false }] } }] };
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 3 } }, 'GET /api/reports/rp1/run': { body: withPhotos } });
  renderApp(<App />, '/apps/app1');
  const list = await tile('Open work orders by machine');
  await within(list).findByRole('link', { name: 'JD 8245R · 2026-11-20' });
  expect(Array.from(list.querySelectorAll('.tile-records li')).map((li) => li.textContent)).toEqual(['JD 8245R · 2026-11-20', 'Filter · Kubota M7']);
});

test('with none chosen, the invitation waits for the app\'s reports and is left out when the app has none to choose', async () => {
  const empty = { ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } };
  const gate = mockApiGated(empty, ['GET /api/apps/app1/reports']);
  const answered = client();
  const first = renderApp(<App />, '/apps/app1', answered);
  await vi.waitFor(() => expect(answered.getQueryState(['app-home', 'app1'])?.status).toBe('success'));
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  expect(screen.queryByText(HOME_INVITE)).not.toBeInTheDocument();
  await act(async () => { gate('GET /api/apps/app1/reports').release(); });
  expect(await screen.findByText(HOME_INVITE)).toBeInTheDocument();
  expect(asked('/api/apps/app1/reports')).toHaveLength(1);
  first.unmount();

  mockApi({ ...empty, 'GET /api/apps/app1/reports': { body: [] } });
  const none = client();
  renderApp(<App />, '/apps/app1', none);
  await vi.waitFor(() => expect(none.getQueryState(['app-reports', 'app1'])?.status).toBe('success'));
  await vi.waitFor(() => expect(none.getQueryState(['app-home', 'app1'])?.status).toBe('success'));
  expect(screen.queryByText(HOME_INVITE)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
});

test('two reports of one name under two tables are each described by their table\'s name in the app\'s list', async () => {
  const same = [
    { id: 'a', tableId: 't12', name: 'This week', kind: 'list', columns: [], uses: [], tableName: 'Loads' },
    { id: 'b', tableId: 't20', name: 'This week', kind: 'list', columns: [], uses: [], tableName: 'Work Orders' },
  ];
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: same } });
  renderApp(<App />, '/apps/app1');
  const section = await screen.findByRole('region', { name: 'Reports' });
  const links = within(section).getAllByRole('link', { name: 'Open This week' });
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['/reports/a', '/reports/b']);
  expect(links[0]).toHaveAccessibleDescription('Loads');
  expect(links[1]).toHaveAccessibleDescription('Work Orders');
});

describe('a role holder', () => {
  const member = { ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } };
  const viewOnly = { design: false, add: false, change: false, delete: false, export: false, readOnly: [] };

  test('nothing invites a role holder to choose reports', async () => {
    // The app has reports, none chosen.
    mockApi({ ...member, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
    const answered = client();
    const first = renderApp(<App />, '/apps/app1', answered);
    expect(await screen.findByRole('link', { name: 'Open Loads by day' })).toBeInTheDocument();
    await vi.waitFor(() => expect(answered.getQueryState(['app-home', 'app1'])?.status).toBe('success'));
    expect(screen.queryByText(HOME_INVITE)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
    expect(document.querySelector('.home-tiles')).toBeNull();
    first.unmount();

    // With reports chosen, the tiles are drawn, and there is still no way to choose.
    mockApi(member);
    renderApp(<App />, '/apps/app1');
    expect(await tile('Loads by day')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
  });

  test('a tile that needs fixing says so, and links to Edit report only for someone who may design its table', async () => {
    const broken = { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.' } } };
    mockApi({ ...member, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: viewOnly } } }, 'GET /api/reports/rp1/run': broken });
    renderApp(<App />, '/apps/app1');
    const list = await tile('Open work orders by machine');
    expect(await within(list).findByText('This report needs changing before it can run.')).toBeInTheDocument();
    expect(within(list).queryByRole('link', { name: 'Edit report' })).not.toBeInTheDocument();
  });
});
