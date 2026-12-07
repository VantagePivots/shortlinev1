import type { SummaryGroup, SummaryResult } from '@shortline/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHART_COLOURS, CHART_MESSAGES, chartModel, chartNumber, fitText, otherText, scaleFor, tickText } from './chartModel';
import { loadsByUnitResult, loadsResult, manyGroups } from './fixtures';

const names = { groups: ['Farm unit'], values: ['Sum of Net weight', 'Average of Net weight'] };
const twoNames = { ...names, groups: ['Farm unit', 'Date'] };
const group = (label: string, count: number, values: (string | null)[], groups: SummaryGroup[] | null = null): SummaryGroup =>
  ({ value: label, label, count, values, groups });
const result = (groups: SummaryGroup[]): SummaryResult => ({ kind: 'summary', truncated: false, total: { count: 0, values: [] }, groups });

test('a bar chart of the sum of Net weight by farm unit: one bar for each unit, its value the text that arrived', () => {
  expect(chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names)).toEqual({
    kind: 'bar', legend: false, whole: false, notes: [],
    groups: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    series: [{ name: 'Sum of Net weight', values: [{ n: 150000.3, text: '150000.3' }, { n: 30999.5, text: '30999.5' }] }],
    description: 'Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.',
  });
});

test('the count is drawn as the table shows it, on a scale of whole numbers', () => {
  const m = chartModel(manyGroups(3), { type: 'bar', value: 0 }, { groups: ['Status'], values: [] });
  expect(m).toMatchObject({ kind: 'bar', whole: true, groups: [{ name: 'G1', value: { n: 1, text: '1' } }, { name: 'G2', value: { n: 2, text: '2' } }, { name: 'G3', value: { n: 3, text: '3' } }],
    description: 'Count of records by Status. 3 groups. Largest: G3, 3.' });
  const thousands = chartModel(result([group('Open', 2340, [])]), { type: 'pie', value: 0 }, { groups: ['Status'], values: [] });
  expect(thousands).toMatchObject({ kind: 'pie', slices: [{ name: 'Open', value: { n: 2340, text: '2,340' } }], description: 'Count of records by Status. 1 group. Largest: Open, 2,340.' });
});

test('two groupings: each farm unit a bar of its own value, stacked by day; the days are the series, in the order they are first met', () => {
  const m = chartModel(loadsResult, { type: 'bar', value: 1 }, twoNames);
  expect(m).toEqual({
    kind: 'bar', legend: true, whole: false, notes: [],
    groups: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    series: [
      { name: '2026-12-01', values: [{ n: 99000.3, text: '99000.3' }, null] },
      { name: '2026-12-03', values: [{ n: 51000, text: '51000' }, null] },
      { name: '2026-12-02', values: [null, { n: 30999.5, text: '30999.5' }] },
    ],
    description: 'Sum of Net weight by Farm unit and Date. 2 groups. Largest: North 40, 150000.3.',
  });
});

test('a line leaves a gap where a group has no value: nothing is drawn as zero', () => {
  const months = result([group('October 2026', 2, ['10']), group('November 2026', 1, [null]), group('December 2026', 3, ['0'])]);
  const m = chartModel(months, { type: 'line', value: 1 }, { groups: ['Date'], values: ['Average of Net weight'] });
  expect(m).toMatchObject({ kind: 'line', series: [{ name: 'Average of Net weight', values: [{ n: 10, text: '10' }, null, { n: 0, text: '0' }] }] });
});

test('a pie: each group a slice; a value below zero, nothing above zero, and no value at all draw nothing and say why', () => {
  expect(chartModel(loadsByUnitResult, { type: 'pie', value: 1 }, names)).toEqual({
    kind: 'pie', notes: [], slices: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    description: 'Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.' });
  const pie = (values: (string | null)[]) => chartModel(result(values.map((v, i) => group(`G${i}`, 1, [v]))), { type: 'pie', value: 1 }, names);
  expect(pie(['5', '-0.01'])).toEqual({ kind: 'none', reason: "A pie chart can't show a value below zero, so the chart is not drawn. The table has every value." });
  expect(pie(['0', '0'])).toEqual({ kind: 'none', reason: 'Every value is zero, so there is no pie to draw.' });
  expect(pie([null, null])).toEqual({ kind: 'none', reason: 'None of the groups has a value to draw.' });
  // A group with no value has no slice; the others are drawn.
  expect(pie(['5', null, '0'])).toMatchObject({ kind: 'pie', slices: [{ name: 'G0' }, { name: 'G2' }] });
});

test('a cut-off summary draws no chart and says to narrow the filter; a summary with no groups draws nothing and says nothing', () => {
  expect(chartModel({ ...loadsByUnitResult, truncated: true }, { type: 'bar', value: 1 }, names))
    .toEqual({ kind: 'none', reason: 'This summary has more than 1,000 groups, so its chart is not drawn. Narrow the filter first.' });
  expect(chartModel(result([]), { type: 'bar', value: 0 }, names)).toEqual({ kind: 'none', reason: null });
  expect(chartModel(result([group('A', 1, [null])]), { type: 'bar', value: 1 }, names)).toEqual({ kind: 'none', reason: CHART_MESSAGES.nothing });
});

test('at most 50 groups are drawn, the first 50 in the summary\'s order, and the chart says so; the description counts them all', () => {
  const fifty = chartModel(manyGroups(50), { type: 'bar', value: 1 }, names);
  expect(fifty.kind === 'bar' && [fifty.groups.length, fifty.notes]).toEqual([50, []]);
  const more = chartModel(manyGroups(51), { type: 'line', value: 1 }, names);
  expect(more.kind === 'line' && [more.groups.length, more.groups.at(-1)!.name, more.notes, more.description])
    .toEqual([50, 'G50', ['Showing the first 50 groups in the chart. The table has them all.'], 'Sum of Net weight by Farm unit. 51 groups. Largest: G51, 51.']);
});

test('more than 8 slices: the 7 largest as themselves in the summary\'s order, the rest as Other with no number of its own', () => {
  expect(chartModel(manyGroups(8), { type: 'pie', value: 1 }, names)).toMatchObject({ kind: 'pie', notes: [] });
  const m = chartModel(manyGroups(12), { type: 'pie', value: 1 }, names);
  expect(m.kind === 'pie' && [m.slices.map((s) => s.name), m.slices.at(-1)!.value, m.notes]).toEqual([
    ['G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'Other'], { n: 15, text: null },
    ['The 7 largest are drawn as themselves and the other 5 together as Other. The table has them all.']]);
  expect(otherText(1)).toBe('The 7 largest are drawn as themselves and the other 1 together as Other. The table has them all.');
});

test('the largest slices keep their places, and a tie goes to the earlier group', () => {
  // Nine slices of 1 but for G5 of 2: G5 and the first six of the others stay; G8 and G9 are Other.
  const m = chartModel(manyGroups(9, (i) => (i === 5 ? '2' : '1')), { type: 'pie', value: 1 }, names);
  expect(m.kind === 'pie' && m.slices.map((s) => s.name)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'Other']);
});

/** `units` farm units, each with the same `crops` second-level groups; crop c of every unit has the value c. */
const stacked = (units: number, crops: number): SummaryResult => result(Array.from({ length: units }, (_, u) =>
  group(`U${u + 1}`, crops, [String((crops * (crops + 1)) / 2)], Array.from({ length: crops }, (_, c) => group(`C${c + 1}`, 1, [String(c + 1)])))));

test('more than 8 series: a bar keeps the 7 largest and stacks the rest as Other; a line draws the first 8 and says so', () => {
  const bar = chartModel(stacked(2, 10), { type: 'bar', value: 1 }, twoNames);
  expect(bar.kind === 'bar' && [bar.series.map((s) => s.name), bar.series.at(-1)!.values, bar.notes]).toEqual([
    ['C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'Other'], [{ n: 6, text: null }, { n: 6, text: null }],
    ['The 7 largest are drawn as themselves and the other 3 together as Other. The table has them all.']]);
  const line = chartModel(stacked(2, 10), { type: 'line', value: 1 }, twoNames);
  expect(line.kind === 'line' && [line.series.map((s) => s.name), line.notes]).toEqual([
    ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'], ['Showing the first 8 lines in the chart. The table has them all.']]);
  const eight = chartModel(stacked(2, 8), { type: 'bar', value: 1 }, twoNames);
  expect(eight.kind === 'bar' && [eight.series.length, eight.notes]).toEqual([8, []]);
});

test('a stacked bar ranks its parts by their sizes, so a part below zero counts; Other is blank where none of the rest has a value', () => {
  // Nine days under one unit and one more under a second: day 1 is -100, the rest 1 to 8, the tenth only on U2.
  const days = (values: [string, string][]) => values.map(([label, v]) => group(label, 1, [v]));
  const r = result([
    group('U1', 9, ['-64'], days([['D1', '-100'], ['D2', '1'], ['D3', '2'], ['D4', '3'], ['D5', '4'], ['D6', '5'], ['D7', '6'], ['D8', '7'], ['D9', '8']])),
    group('U2', 1, ['0.5'], days([['D10', '0.5']])),
  ]);
  const m = chartModel(r, { type: 'bar', value: 1 }, twoNames);
  expect(m.kind === 'bar' && [m.series.map((s) => s.name), m.series.at(-1)!.values]).toEqual([
    ['D1', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'Other'], [{ n: 3, text: null }, { n: 0.5, text: null }]]);
  const gap = chartModel(result([group('U1', 9, ['45'], days(Array.from({ length: 9 }, (_, i) => [`D${i + 1}`, String(i + 1)] as [string, string]))), group('U2', 0, ['1'], [])]),
    { type: 'bar', value: 1 }, twoNames);
  expect(gap.kind === 'bar' && gap.series.at(-1)!.values).toEqual([{ n: 3, text: null }, null]);
});

test('second-level groups with the same name under two units are one series; an empty one and one named null are two', () => {
  const r = result([
    group('North 40', 2, ['3'], [{ value: null, label: '(empty)', count: 1, values: ['1'], groups: null }, { value: 'null', label: 'null', count: 1, values: ['2'], groups: null }]),
    group('South 80', 1, ['4'], [{ value: null, label: '(empty)', count: 1, values: ['4'], groups: null }]),
  ]);
  const m = chartModel(r, { type: 'bar', value: 1 }, twoNames);
  expect(m.kind === 'bar' && m.series.map((s) => [s.name, s.values.map((v) => v?.text ?? null)])).toEqual([['(empty)', ['1', '4']], ['null', ['2', null]]]);
});

test('a value places its drawing by the number its text is nearest to, however large; text that is not a number has no place', () => {
  expect([chartNumber('44000000530810539.62'), chartNumber('-0.000001'), chartNumber('0'), chartNumber('1250.50')]).toEqual([44000000530810536, -0.000001, 0, 1250.5]);
  expect([null, '', 'NaN', 'Infinity', '1e5', '0x10', '1,250', ' 5', '5.'].map(chartNumber)).toEqual([null, null, null, null, null, null, null, null, null]);
  // Zero below zero is zero; a number too large or too small for a drawing to place has no place.
  expect(Object.is(chartNumber('-0'), 0)).toBe(true);
  expect([chartNumber('1'.padEnd(401, '0')), chartNumber('1'.padEnd(301, '0')), chartNumber(`0.${'0'.repeat(300)}1`)]).toEqual([null, null, null]);
});

/** True when every number in `x` is finite and not -0 and no text in it has NaN, Infinity or an exponent. */
const plain = (x: unknown): boolean =>
  typeof x === 'number' ? Number.isFinite(x) && !Object.is(x, -0)
    : typeof x === 'string' ? !/NaN|Infinity|\d[eE][+-]?\d/.test(x)
      : Array.isArray(x) ? x.every(plain)
        : x !== null && typeof x === 'object' ? Object.values(x).every(plain) : true;

test('hard values: huge, tiny, below zero, 25 digits and blank give plain numbers and the texts that arrived, with no NaN, Infinity or exponent', () => {
  const hard = ['44000000530810539.621927', '0.0000004', '-0', '1234567890123456789012345', null, '-0.0000004'];
  const flat = result(hard.map((v, i) => group(`G${i + 1}`, 1, [v])));
  const nested = result([group('U1', 6, ['1'], hard.map((v, i) => group(`D${i + 1}`, 1, [v]))), group('U2', 1, ['2'], [group('D1', 1, ['-0'])])]);
  const models = [
    chartModel(flat, { type: 'bar', value: 1 }, names), chartModel(flat, { type: 'line', value: 1 }, names),
    chartModel(nested, { type: 'bar', value: 1 }, twoNames), chartModel(nested, { type: 'line', value: 1 }, twoNames),
    chartModel(result(hard.filter((v) => !v?.startsWith('-')).map((v, i) => group(`G${i + 1}`, 1, [v]))), { type: 'pie', value: 1 }, names),
  ];
  for (const m of models) expect(m.kind === 'none' ? m : plain(m), JSON.stringify(m)).toBe(true);
  const bar = models[0]!;
  expect(bar.kind === 'bar' && [bar.series[0]!.values.map((v) => v?.text ?? null), bar.description]).toEqual([hard,
    'Sum of Net weight by Farm unit. 6 groups. Largest: G4, 1234567890123456789012345.']);
  const numbers = bar.kind === 'bar' ? bar.series[0]!.values.flatMap((v) => (v ? [v.n] : [])) : [];
  for (const values of [numbers, [4e-7], [-4e-7], [1.234567890123457e24], [-9.99e299, 9.99e299], [1.1e-300]]) {
    const s = scaleFor(values, false);
    expect([plain(s), s.ticks.length <= 7, s.lo <= Math.min(0, ...values), s.hi >= Math.max(0, ...values)], JSON.stringify([values, s])).toEqual([true, true, true, true]);
  }
  expect(scaleFor([4e-7], false).ticks.map((t) => t.text)).toEqual(['0', '0.0000001', '0.0000002', '0.0000003', '0.0000004']);
  expect(scaleFor([1.234567890123457e24], false).ticks.map((t) => t.text).at(-1)).toBe('1,500,000,000,000,000,000,000,000');
});

test('ticks are 1, 2 or 5 times a power of ten apart, start from zero, hold every value, and are written in plain grouped digits', () => {
  const texts = (values: number[], whole = false) => scaleFor(values, whole).ticks.map((t) => t.text);
  expect(texts([150000.3, 30999.5])).toEqual(['0', '50,000', '100,000', '150,000', '200,000']);
  expect(texts([44000000530810539.62])).toEqual(['0', '20,000,000,000,000,000', '40,000,000,000,000,000', '60,000,000,000,000,000']);
  expect(texts([0.0005, 0.0001])).toEqual(['0', '0.0002', '0.0004', '0.0006']);
  expect(texts([-30, 50])).toEqual(['-40', '-20', '0', '20', '40', '60']);
  expect(texts([-0.000001])).toEqual(['-0.000001', '-0.0000005', '0']);
  expect(texts([1000])).toEqual(['0', '500', '1,000']);
  expect(texts([0])).toEqual(['0', '0.5', '1']);
  // A count stays on whole numbers.
  expect(texts([1], true)).toEqual(['0', '1']);
  expect(texts([3, 1], true)).toEqual(['0', '1', '2', '3']);
  // Ends that fall on a step are not passed by one more tick, however the division rounds.
  expect([texts([0.7]), texts([-0.3, 0.3]), texts([0.6])]).toEqual([['0', '0.2', '0.4', '0.6', '0.8'], ['-0.4', '-0.2', '0', '0.2', '0.4'], ['0', '0.2', '0.4', '0.6']]);
  for (const values of [[150000.3], [44000000530810539.62], [-30, 50], [1e-6], [7], [999999999999999.999999 * 50000]]) {
    const s = scaleFor(values, false);
    expect(s.ticks.length).toBeLessThanOrEqual(7);
    expect([s.lo <= Math.min(0, ...values), s.hi >= Math.max(0, ...values), s.ticks.every((t) => Number.isFinite(t.n) && !/[eE]|NaN|Infinity/.test(t.text))]).toEqual([true, true, true]);
  }
  expect([tickText(5, 3), tickText(-25, -1), tickText(12, -4), tickText(0, 9), tickText(1, 20)]).toEqual(['5,000', '-2.5', '0.0012', '0', '100,000,000,000,000,000,000']);
});

test('a name too long for its room is cut with an ellipsis', () => {
  expect([fitText('North 40', 70), fitText('North 40 and the lower meadow', 70), fitText('North 40', 10), fitText('🚜🚜🚜🚜', 21)]).toEqual(['North 40', 'North 40 …', '', '🚜🚜…']);
});

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const styles = readFileSync(join(__dirname, '../styles.css'), 'utf8');
/** A colour of the style sheet's root, as it is written there. */
const styleColour = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(styles)?.[1];

test('the eight series colours each stand at least 3:1 against the page and against the paper a chart is drawn on', () => {
  const page = styleColour('ground');
  const paper = styleColour('paper');
  expect([page, paper]).toEqual([expect.stringMatching(/^#/), expect.stringMatching(/^#/)]);
  expect(CHART_COLOURS.length).toBe(8);
  expect(new Set(CHART_COLOURS).size).toBe(8);
  for (const colour of CHART_COLOURS) {
    expect(contrast(colour, page!), `${colour} on ${page}`).toBeGreaterThanOrEqual(3);
    expect(contrast(colour, paper!), `${colour} on ${paper}`).toBeGreaterThanOrEqual(3);
  }
});
