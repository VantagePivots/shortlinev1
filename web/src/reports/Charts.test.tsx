import { act, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import type { SummaryGroup, SummaryResult } from '@shortline/shared';
import { ChartView, MARKERS } from './Charts';
import { CHART_COLOURS, chartModel, textWidth, type ChartModel } from './chartModel';
import { loadsByUnitResult, loadsResult, manyGroups } from './fixtures';

const NAME = 'Loads this month by farm unit';
const names = { groups: ['Farm unit'], values: ['Sum of Net weight', 'Average of Net weight'] };
const twoNames = { ...names, groups: ['Farm unit', 'Date'] };
const draw = (model: ChartModel, narrow = false) => render(<ChartView model={model} name={NAME} narrow={narrow} />).container;
const texts = (root: Element, selector: string) => Array.from(root.querySelectorAll(selector)).map((e) => e.textContent);
const num = (el: Element, attr: string) => Number(el.getAttribute(attr));
const group = (label: string, count: number, values: (string | null)[], groups: SummaryGroup[] | null = null): SummaryGroup =>
  ({ value: label, label, count, values, groups });
const result = (groups: SummaryGroup[]): SummaryResult => ({ kind: 'summary', truncated: false, total: { count: 0, values: [] }, groups });
/** Nothing in a drawing may be a number that could not be worked out. */
const sound = (root: Element) => expect(root.innerHTML).not.toMatch(/NaN|Infinity|undefined/);

test('a bar chart on a desktop: one image with a name and a description in words, a bar for each farm unit with its value, and round ticks', () => {
  const root = draw(chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names));
  const img = screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect(img).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
  expect([img.getAttribute('data-orient'), img.getAttribute('viewBox')]).toEqual(['vertical', '0 0 640 320']);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(bars.map((b) => [b.getAttribute('data-group'), b.getAttribute('fill')])).toEqual([['0', CHART_COLOURS[0]], ['1', CHART_COLOURS[0]]]);
  // Each bar is as tall as its value is large, and both stand on the zero line.
  expect(num(bars[0]!, 'height') / num(bars[1]!, 'height')).toBeCloseTo(150000.3 / 30999.5, 1);
  const zero = num(root.querySelector('.chart-zero')!, 'y1');
  for (const bar of bars) expect(num(bar, 'y') + num(bar, 'height')).toBeCloseTo(zero, 1);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  expect(texts(root, '.chart-name')).toEqual(['North 40', 'South 80']);
  expect(texts(root, '.chart-tick')).toEqual(['0', '50,000', '100,000', '150,000', '200,000']);
  expect(root.querySelector('.chart-legend')).toBeNull();
  // One image: nothing inside it, or beside it, takes focus.
  expect(root.querySelectorAll('a, button, [tabindex]').length).toBe(0);
  sound(root);
});

test('on a phone the bars lie down in 296 units: each name beside its bar, cut with an ellipsis when long, each value in its own place at the right', () => {
  const long = result([group('North 40 and the lower meadow', 3, ['150000.3']), group('South 80', 1, ['30999.5'])]);
  const root = draw(chartModel(long, { type: 'bar', value: 1 }, names), true);
  const img = screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect([img.getAttribute('data-orient'), img.getAttribute('viewBox'), img.getAttribute('width')]).toEqual(['horizontal', '0 0 296 84', '296']);
  expect(texts(root, '.chart-name')).toEqual(['North 40 and t…', 'South 80']);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(num(bars[0]!, 'width') / num(bars[1]!, 'width')).toBeCloseTo(150000.3 / 30999.5, 1);
  // Nothing is drawn past the drawing's edge, and no bar runs under the values.
  for (const bar of bars) expect(num(bar, 'x') + num(bar, 'width')).toBeLessThanOrEqual(296 - 74);
  for (const t of root.querySelectorAll('text')) expect(num(t, 'x')).toBeLessThanOrEqual(296);
  sound(root);
});

test('on a phone a name of wide Latin letters too long for its room is cut, and starts inside the drawing', () => {
  const nordic = result([group('Ærøskøbing Æble', 2, ['40']), group('Æsir Farm', 1, ['12'])]);
  const root = draw(chartModel(nordic, { type: 'bar', value: 1 }, names), true);
  expect(texts(root, '.chart-name')).toEqual(['Ærøskøbing Æ…', 'Æsir Farm']);
  // Each name is drawn ending at its x: it starts at x less its width, which is never left of the drawing.
  for (const t of root.querySelectorAll('.chart-name')) expect(num(t, 'x') - textWidth(t.textContent ?? '')).toBeGreaterThanOrEqual(0);
  sound(root);
});

test('lying down, short names that set the width of the names\' room are drawn whole', () => {
  const root = draw(chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names), true);
  expect(texts(root, '.chart-name')).toEqual(['North 40', 'South 80']);
});

test('more than 12 groups lie down on a desktop too', () => {
  const twelve = draw(chartModel(manyGroups(12), { type: 'bar', value: 1 }, names));
  expect(twelve.querySelector('svg')!.getAttribute('data-orient')).toBe('vertical');
  const thirteen = draw(chartModel(manyGroups(13), { type: 'bar', value: 1 }, names));
  expect([thirteen.querySelector('svg')!.getAttribute('data-orient'), thirteen.querySelectorAll('.chart-bar').length]).toEqual(['horizontal', 13]);
});

test('two groupings: each unit\'s bar is stacked by day, each day its own colour and its name in the legend, and the bar carries the unit\'s own value', () => {
  const root = draw(chartModel(loadsResult, { type: 'bar', value: 1 }, twoNames), true);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(bars.map((b) => [b.getAttribute('data-group'), b.getAttribute('data-series'), b.getAttribute('fill')]))
    .toEqual([['0', '0', CHART_COLOURS[0]], ['0', '1', CHART_COLOURS[1]], ['1', '2', CHART_COLOURS[2]]]);
  // The second day starts where the first ends.
  expect(num(bars[1]!, 'x')).toBeCloseTo(num(bars[0]!, 'x') + num(bars[0]!, 'width'), 1);
  expect(texts(root, '.chart-legend li')).toEqual(['2026-12-01', '2026-12-03', '2026-12-02']);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  sound(root);
});

test('a value of seventeen digits draws: plain grouped ticks, no number that could not be worked out, and the value itself where it has room', () => {
  const huge = result([group('North 40', 1, ['44000000530810539.62']), group('South 80', 1, ['0.000001'])]);
  const wide = draw(chartModel(huge, { type: 'bar', value: 1 }, names));
  // Its widest tick and the gap after it take 158.7 units, under a quarter of the drawing's 640, so the bars stand.
  expect(wide.querySelector('svg')!.getAttribute('data-orient')).toBe('vertical');
  expect(texts(wide, '.chart-value')).toEqual(['44000000530810539.62', '0.000001']);
  expect(texts(wide, '.chart-tick')).toEqual(['0', '20,000,000,000,000,000', '40,000,000,000,000,000', '60,000,000,000,000,000']);
  sound(wide);
  const phone = draw(chartModel(huge, { type: 'bar', value: 1 }, names), true);
  // On a phone the values have no room beside the bars: they are left out, never cut or rounded.
  expect(texts(phone, '.chart-value')).toEqual([]);
  expect(texts(phone, '.chart-tick')).toEqual(['0', '60,000,000,000,000,000']);
  for (const bar of phone.querySelectorAll('.chart-bar')) expect(num(bar, 'x') + num(bar, 'width')).toBeLessThanOrEqual(296);
  sound(phone);
  const line = draw(chartModel(huge, { type: 'line', value: 1 }, names), true);
  expect(texts(line, '.chart-tick')).toEqual(['0', '20,000,000,000,000,000', '40,000,000,000,000,000', '60,000,000,000,000,000']);
  sound(line);
});

test('values below zero are drawn on the other side of the zero line', () => {
  const mixed = result([group('Gain', 1, ['50']), group('Loss', 1, ['-30'])]);
  const root = draw(chartModel(mixed, { type: 'bar', value: 1 }, names));
  const zero = num(root.querySelector('.chart-zero')!, 'y1');
  const [gain, loss] = Array.from(root.querySelectorAll('.chart-bar'));
  expect(num(gain!, 'y') + num(gain!, 'height')).toBeCloseTo(zero, 1);
  expect(num(loss!, 'y')).toBeCloseTo(zero, 1);
  expect(texts(root, '.chart-tick')).toEqual(['-40', '-20', '0', '20', '40', '60']);
  sound(root);
});

test('a line chart: a group with no value leaves a gap, a lone point is still marked, and each line has its own marker and its name in the legend', () => {
  const months = result([
    group('October 2026', 2, ['30'], [group('North 40', 1, ['10']), group('South 80', 1, ['20'])]),
    group('November 2026', 1, ['5'], [group('South 80', 1, ['5'])]),
    group('December 2026', 2, ['30'], [group('North 40', 1, ['12']), group('South 80', 1, ['18'])]),
  ]);
  const root = draw(chartModel(months, { type: 'line', value: 1 }, { groups: ['Date', 'Farm unit'], values: ['Sum of Net weight'] }));
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, line chart' }))
    .toHaveAccessibleDescription('Sum of Net weight by Date and Farm unit. 3 groups. Largest: October 2026, 30.');
  const paths = Array.from(root.querySelectorAll('.chart-line'));
  // North 40 has no November: two strokes of one point each. South 80 is one stroke through all three months.
  expect(paths.map((p) => (p.getAttribute('d')!.match(/M/g) ?? []).length)).toEqual([2, 1]);
  expect(paths.map((p) => (p.getAttribute('d')!.match(/L/g) ?? []).length)).toEqual([0, 2]);
  const shapes = Array.from(root.querySelectorAll('svg[role="img"] .chart-marker')).map((m) => m.getAttribute('data-shape'));
  expect(shapes).toEqual(['circle', 'circle', 'square', 'square', 'square']);
  expect(texts(root, '.chart-legend li')).toEqual(['North 40', 'South 80']);
  expect(Array.from(root.querySelectorAll('.chart-legend .chart-marker')).map((m) => m.getAttribute('data-shape'))).toEqual(['circle', 'square']);
  expect(texts(root, '.chart-name')).toEqual(['October 2026', 'November 2026', 'December 2026']);
  expect(new Set(MARKERS).size).toBe(8);
  sound(root);
});

test('a line chart of 50 days on a phone names only the days it has room for', () => {
  const root = draw(chartModel(manyGroups(50), { type: 'line', value: 1 }, names), true);
  const shown = texts(root, '.chart-name');
  expect(shown.length).toBeLessThan(50);
  expect(shown[0]).toBe('G1');
  expect(root.querySelectorAll('svg[role="img"] .chart-marker').length).toBe(50);
  sound(root);
});

test('a pie: a slice for each group, named with its value in the legend; a single group is a whole circle', () => {
  const root = draw(chartModel(loadsByUnitResult, { type: 'pie', value: 1 }, names), true);
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, pie chart' })).toBeInTheDocument();
  expect(Array.from(root.querySelectorAll('.chart-slice')).map((s) => [s.tagName, s.getAttribute('fill')])).toEqual([['path', CHART_COLOURS[0]], ['path', CHART_COLOURS[1]]]);
  expect(texts(root, '.chart-legend li')).toEqual(['North 40: 150000.3', 'South 80: 30999.5']);
  sound(root);
  const one = draw(chartModel(result([group('North 40', 3, ['150000.3']), group('South 80', 1, ['0'])]), { type: 'pie', value: 1 }, names));
  expect(Array.from(one.querySelectorAll('.chart-slice')).map((s) => s.tagName)).toEqual(['circle']);
  expect(texts(one, '.chart-legend li')).toEqual(['North 40: 150000.3', 'South 80: 0']);
  sound(one);
});

test('Other is named in the legend with no number, and what the chart left out is said under it', () => {
  const root = draw(chartModel(manyGroups(12), { type: 'pie', value: 1 }, names));
  expect(texts(root, '.chart-legend li').at(-1)).toBe('Other');
  expect(texts(root, '.chart-note')).toEqual(['The 7 largest are drawn as themselves and the other 5 together as Other. The table has them all.']);
});

test('a chart that cannot be drawn says why in words and draws no image; a summary with no groups draws nothing at all', () => {
  const root = draw(chartModel(result([group('A', 1, ['5']), group('B', 1, ['-1'])]), { type: 'pie', value: 1 }, names));
  expect(root.textContent).toBe("A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.");
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(draw(chartModel(result([]), { type: 'bar', value: 0 }, names)).innerHTML).toBe('');
});

test('a blank beside a zero: the zero is a bar of no height with its value, the blank has neither; a line of one group is one marker', () => {
  const root = draw(chartModel(result([group('A', 1, [null]), group('B', 1, ['0'])]), { type: 'bar', value: 1 }, names));
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(bars.map((b) => [b.getAttribute('data-group'), b.getAttribute('height')])).toEqual([['1', '0']]);
  expect(texts(root, '.chart-value')).toEqual(['0']);
  expect(root.innerHTML).not.toMatch(/NaN/);
  sound(root);
  const line = draw(chartModel(result([group('Only', 1, ['5'])]), { type: 'line', value: 1 }, names));
  expect(line.querySelectorAll('svg[role="img"] .chart-marker').length).toBe(1);
  const d = line.querySelector('.chart-line')!.getAttribute('d')!;
  expect([(d.match(/M/g) ?? []).length, (d.match(/L/g) ?? []).length]).toEqual([1, 0]);
  sound(line);
});

const GEOMETRY = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'width', 'height'];
/** Every coordinate in a drawing is a finite number of at most two decimals, written plainly, and every text lies inside it. */
function inside(root: Element) {
  const svg = root.querySelector('svg[role="img"]')!;
  const [width, height] = [num(svg, 'width'), num(svg, 'height')];
  expect(svg.getAttribute('viewBox')).toBe(`0 0 ${width} ${height}`);
  const plainNumber = /^-?\d+(\.\d{1,2})?$/;
  for (const el of root.querySelectorAll('svg *')) {
    for (const attr of GEOMETRY) {
      const v = el.getAttribute(attr);
      if (v !== null) expect(v, `${el.tagName} ${attr}`).toMatch(plainNumber);
    }
    const d = el.getAttribute('d');
    if (d !== null) for (const token of d.split(/[\s,]+|(?=[MLAZ])|(?<=[MLAZ])/).filter((t) => t !== '' && !/^[MLAZ]$/.test(t))) expect(token, d).toMatch(plainNumber);
  }
  for (const t of svg.querySelectorAll('text')) {
    const [x, y, w] = [num(t, 'x'), num(t, 'y'), textWidth(t.textContent ?? '', t.classList.contains('chart-value'))];
    const anchor = t.getAttribute('text-anchor') ?? 'start';
    const start = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
    expect([t.textContent, start >= 0, start + w <= width, y - 9 >= 0, y + 3 <= height]).toEqual([t.textContent, true, true, true, true]);
  }
  // Ticks and names on one line keep 8 apart.
  for (const selector of ['.chart-tick', '.chart-name']) {
    const lines = new Map<string, [number, number][]>();
    for (const t of svg.querySelectorAll(selector)) {
      const [x, w] = [num(t, 'x'), textWidth(t.textContent ?? '')];
      const anchor = t.getAttribute('text-anchor') ?? 'start';
      const start = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
      lines.set(t.getAttribute('y')!, [...(lines.get(t.getAttribute('y')!) ?? []), [start, start + w]]);
    }
    for (const spans of lines.values()) {
      spans.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < spans.length; i++) expect(spans[i]![0] - spans[i - 1]![1], `${selector} ${JSON.stringify(spans)}`).toBeGreaterThanOrEqual(8);
    }
  }
  sound(root);
}

/** `units` farm units, each with `crops` second-level groups; crop c of unit u has the value (u + 1) × (c + 1) × 1000. */
const stacked = (units: number, crops: number): SummaryResult => result(Array.from({ length: units }, (_, u) =>
  group(`Farm unit ${u + 1}`, crops, [String(((u + 1) * crops * (crops + 1) * 1000) / 2)],
    Array.from({ length: crops }, (_, c) => group(`Crop ${c + 1}`, 1, [String((u + 1) * (c + 1) * 1000)])))));

test('hard cases draw inside the drawing at 640 and at 296, every coordinate plain and every value whole or left out', () => {
  const huge = result([group('North 40', 1, ['44000000530810539.62']), group('South 80', 1, ['0.000001'])]);
  const longNames = result([group('The far north pivot beside the river road', 1, ['12.5']), group('South', 1, ['7'])]);
  const months = result(['January 2026', 'February 2026', 'March 2026', 'April 2026', 'May 2026', 'June 2026', 'July 2026', 'August 2026',
    'September 2026', 'October 2026', 'November 2026', 'December 2026'].map((m, i) => group(m, 3, [String(1000 * (i + 1))],
    ['North 40', 'South 80', 'East'].map((u, j) => group(u, 1, [String(100 * (i + 1) + 37 * j)])))));
  const cases: [string, SummaryResult, 'bar' | 'line' | 'pie', { groups: string[]; values: string[] }][] = [
    ['one group', result([group('Only', 1, ['5'])]), 'bar', names],
    ['50 groups', manyGroups(50), 'bar', names],
    ['seventeen digits', huge, 'bar', names],
    ['all zero', result([group('A', 1, ['0']), group('B', 1, ['0'])]), 'bar', names],
    ['blanks', result([group('A', 1, [null]), group('B', 1, ['3']), group('C', 1, [null])]), 'bar', names],
    ['below zero', result([group('Gain', 1, ['50']), group('Loss', 1, ['-30']), group('Even', 1, ['0'])]), 'bar', names],
    ['only below zero', result([group('Loss', 1, ['-30']), group('Worse', 1, ['-0.5'])]), 'bar', names],
    ['long names', longNames, 'bar', names],
    ['stacked 5 by 4', stacked(5, 4), 'bar', twoNames],
    ['stacked past 8', stacked(3, 11), 'bar', twoNames],
    ['stacked with long names', result(['North 40', 'South 80', 'River pivot east side', 'Home place', 'Cedar Flats'].map((u, i) =>
      group(u, 4, [String((i + 1) * 9800)], ['Corn', 'Wheat', 'Alfalfa', 'Potatoes'].map((c, j) => group(c, 1, [String((i + 1) * (j + 2) * 700)]))))), 'bar', twoNames],
    ['line of one', result([group('Only', 1, ['5'])]), 'line', names],
    ['line of 50', manyGroups(50), 'line', names],
    ['line of seventeen digits', huge, 'line', names],
    ['line near equal', result([group('A', 1, ['1000000.1']), group('B', 1, ['1000000.3']), group('C', 1, ['1000000.2'])]), 'line', names],
    ['line below zero', result([group('A', 1, ['-100']), group('B', 1, ['-60'])]), 'line', names],
    ['line of months', months, 'line', { groups: ['Date', 'Farm unit'], values: ['Sum of Net weight'] }],
    ['pie of one', result([group('Only', 1, ['5'])]), 'pie', names],
    ['pie with nothing', result([group('A', 1, ['5']), group('B', 1, ['0']), group('C', 1, ['2'])]), 'pie', names],
    ['pie with Other', manyGroups(12), 'pie', names],
    ['East Asian names', result([group('北農場の第一区画トウモロコシ畑', 1, ['1200']), group('남쪽 농장 두 번째 구역', 1, ['800']), group('🚜🌽 Feld', 1, ['5'])]), 'bar', names],
    ['East Asian line', result(['北農場の第一区画トウモロコシ畑', '남쪽 농장 두 번째 구역', '東'].map((name, i) => group(name, 1, [String(i + 1)]))), 'line', names],
  ];
  // A place that could not be worked out is drawn at 0 and said with console.error: none of these has one.
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
  for (const [what, r, type, n] of cases) {
    const model = chartModel(r, { type, value: 1 }, n);
    expect([what, model.kind]).toEqual([what, type]);
    const arrived = new Set(r.groups.map((g) => g.values[0]));
    for (const narrow of [false, true]) {
      const root = draw(model, narrow);
      inside(root);
      for (const value of texts(root, '.chart-value')) expect(arrived.has(value), `${what}: ${value}`).toBe(true);
      if (narrow && type !== 'pie') expect(root.querySelector('svg')!.getAttribute('width')).toBe('296');
      if (narrow && type === 'bar') expect(root.querySelector('svg')!.getAttribute('data-orient')).toBe('horizontal');
      root.remove();
    }
  }
  expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

test('a place that cannot be worked out is drawn at 0 and said once, in words, for the chart', () => {
  const broken: ChartModel = { kind: 'bar', legend: false, whole: false, notes: [], description: 'Broken.',
    groups: [{ name: 'A', value: { n: Number.NaN, text: '1' } }], series: [{ name: 'Sum', values: [{ n: Number.NaN, text: '1' }] }] };
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const root = draw(broken);
    sound(root);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toMatch(/^The chart "Loads this month by farm unit" has \d+ places? that could not be worked out, drawn at 0\.$/);
  } finally {
    error.mockRestore();
  }
});

test('a line chart of twelve months names the first and the last month, at 640 and at 296', () => {
  const months = result(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    .map((m, i) => group(`${m} 2026`, 1, [String(i * 3 + 1)])));
  for (const narrow of [false, true]) {
    const root = draw(chartModel(months, { type: 'line', value: 1 }, names), narrow);
    const shown = texts(root, '.chart-name');
    expect([shown[0], shown.at(-1)]).toEqual(['January 2026', 'December 2026']);
    expect(root.querySelectorAll('.chart-name')[shown.length - 1]!.getAttribute('text-anchor')).toBe('end');
    inside(root);
    root.remove();
  }
  // Two groups whose names cannot both fit: the last is named.
  const two = draw(chartModel(result([group('A very long name of a group', 1, ['1']), group('Another long group name here', 1, ['2'])]), { type: 'line', value: 1 }, names), true);
  expect(texts(two, '.chart-name').at(-1)).toMatch(/^Another/);
  inside(two);
});

test('tick texts inside a line chart are drawn over its lines and markers, with a halo of the paper', () => {
  const huge = result([group('North 40', 1, ['44000000530810539.62']), group('South 80', 1, ['0.000001'])]);
  const root = draw(chartModel(huge, { type: 'line', value: 1 }, names), true);
  const ticks = Array.from(root.querySelectorAll('.chart-tick'));
  expect(ticks.length).toBe(4);
  const marks = Array.from(root.querySelectorAll('svg[role="img"] .chart-line, svg[role="img"] .chart-marker'));
  for (const tick of ticks) {
    expect(tick.classList.contains('chart-halo')).toBe(true);
    for (const mark of marks) expect(mark.compareDocumentPosition(tick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  // Ticks with a room of their own sit beside the drawing and need no halo.
  const small = draw(chartModel(huge, { type: 'line', value: 1 }, names));
  expect([small.querySelectorAll('.chart-tick').length, small.querySelectorAll('.chart-halo').length]).toEqual([4, 0]);
});

test('the names of a line chart\'s groups never run into each other, and a line of near-equal large values is not drawn flat', () => {
  const days = manyGroups(31, (i) => String(1000000 + i / 10));
  for (const narrow of [false, true]) {
    const root = draw(chartModel({ ...days, groups: days.groups.map((g, i) => ({ ...g, label: `December ${i + 1}, 2026` })) }, { type: 'line', value: 1 }, names), narrow);
    const spans = Array.from(root.querySelectorAll('.chart-name')).map((t) => {
      const [x, w] = [num(t, 'x'), textWidth(t.textContent ?? '')];
      const anchor = t.getAttribute('text-anchor') ?? 'start';
      return anchor === 'end' ? [x - w, x] : anchor === 'middle' ? [x - w / 2, x + w / 2] : [x, x + w];
    });
    expect(spans.length).toBeGreaterThan(1);
    for (let i = 1; i < spans.length; i++) expect(spans[i]![0]! - spans[i - 1]![1]!).toBeGreaterThanOrEqual(8);
    const ys = root.querySelector('.chart-line')!.getAttribute('d')!.split(/[ML]/).filter((p) => p.trim() !== '').map((p) => Number(p.trim().split(' ')[1]));
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(100);
    inside(root);
    root.remove();
  }
});

test('each of eight lines has its own marker shape, in the drawing and in the legend', () => {
  const eight = result(['A', 'B'].map((g) => group(g, 8, ['36'], Array.from({ length: 8 }, (_, c) => group(`Line ${c + 1}`, 1, [String(c + 1)])))));
  const root = draw(chartModel(eight, { type: 'line', value: 1 }, twoNames));
  expect(Array.from(root.querySelectorAll('.chart-legend .chart-marker')).map((m) => m.getAttribute('data-shape'))).toEqual([...MARKERS]);
  const drawn = Array.from(root.querySelectorAll('svg[role="img"] .chart-marker'));
  expect(drawn.map((m) => m.getAttribute('data-shape'))).toEqual(MARKERS.flatMap((s) => [s, s]));
  expect(drawn.map((m) => m.getAttribute('stroke') ?? m.getAttribute('fill'))).toEqual(CHART_COLOURS.flatMap((c) => [c, c]));
  inside(root);
});

test('lines, ticks and the zero line are drawn thinner than a line of the chart and never in a chart colour', () => {
  const root = draw(chartModel(result([group('Gain', 1, ['50']), group('Loss', 1, ['-30'])]), { type: 'line', value: 1 }, names));
  for (const rule of root.querySelectorAll('.chart-grid, .chart-zero')) {
    expect(rule.getAttribute('stroke')).toBeNull();
    expect(rule.getAttribute('aria-hidden') ?? rule.closest('[aria-hidden]')).toBeTruthy();
  }
  expect(root.querySelector('.chart-line')!.getAttribute('stroke-width')).toBe('2');
});

describe('drawn narrow when the room it has is too small for the wide drawing', () => {
  /** A stand-in for the browser's watch on a box's size: each watched box is told its width by `resize`. */
  const watching: { box: Element; told(entries: { contentRect: { width: number } }[]): void; on: boolean }[] = [];
  const original = globalThis.ResizeObserver;
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      private readonly told: (entries: { contentRect: { width: number } }[]) => void;
      constructor(told: (entries: { contentRect: { width: number } }[]) => void) { this.told = told; }
      observe(box: Element) { watching.push({ box, told: this.told, on: true }); }
      unobserve() {}
      disconnect() { for (const w of watching) if (w.told === this.told) w.on = false; }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    globalThis.ResizeObserver = original;
    watching.length = 0;
  });
  const resize = (width: number) => act(() => { for (const w of watching) if (w.on) w.told([{ contentRect: { width } }]); });
  const orient = () => screen.getByRole('img').getAttribute('data-orient');
  const bars = (narrow?: boolean) => render(<ChartView model={chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names)} name={NAME} narrow={narrow} />);

  test('600 px of room draws the bars lying down in 296 units; 700 draws them standing in 640', () => {
    bars();
    resize(600);
    expect([orient(), screen.getByRole('img').getAttribute('width')]).toEqual(['horizontal', '296']);
    resize(700);
    expect([orient(), screen.getByRole('img').getAttribute('width')]).toEqual(['vertical', '640']);
  });

  test('a box going from 700 to 600 px draws the chart again, narrow; the box watched is the one around the chart, not the chart', () => {
    bars();
    resize(700);
    expect(orient()).toBe('vertical');
    expect(watching.map((w) => w.box.className)).toEqual(['chart-room']);
    resize(600);
    expect(orient()).toBe('horizontal');
  });

  test('nothing is left watching once the chart is gone', () => {
    const { unmount } = bars();
    expect(watching.filter((w) => w.on)).toHaveLength(1);
    unmount();
    expect(watching.filter((w) => w.on)).toHaveLength(0);
  });

  test('narrow given wins over a room wide enough', () => {
    bars(true);
    resize(1000);
    expect(orient()).toBe('horizontal');
  });
});

test('one chart that had nothing to draw draws when its model has something, and says nothing once it has nothing again', () => {
  const cut = chartModel({ ...loadsByUnitResult, truncated: true }, { type: 'bar', value: 1 }, names);
  const drawn = chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names);
  const { rerender } = render(<ChartView model={cut} name={NAME} />);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  rerender(<ChartView model={drawn} name={NAME} />);
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' })).toBeInTheDocument();
  rerender(<ChartView model={cut} name={NAME} />);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});
