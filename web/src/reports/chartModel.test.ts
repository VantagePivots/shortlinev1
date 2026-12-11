import type { SummaryGroup, SummaryResult } from '@tabulary/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHART_COLOURS, CHART_MESSAGES, chartModel, chartNumber, compareDecimal, fitText, otherText, scaleFor, textWidth, tickText } from './chartModel';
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

test('when only groups past the first 50 have values, the reason says the first 50 have none', () => {
  const blanks = manyGroups(50, () => null);
  const later = { ...blanks, groups: [...blanks.groups, group('G51', 1, ['5'])] };
  expect(chartModel(later, { type: 'bar', value: 1 }, names)).toEqual({ kind: 'none', reason: 'None of the first 50 groups has a value to draw.' });
  expect(CHART_MESSAGES.nothingDrawn).toBe('None of the first 50 groups has a value to draw.');
  const nested = result([...blanks.groups.map((g) => ({ ...g, groups: [group('Corn', 1, [null])] })), group('G51', 1, ['5'], [group('Corn', 1, ['5'])])]);
  expect(chartModel(nested, { type: 'line', value: 1 }, twoNames)).toEqual({ kind: 'none', reason: CHART_MESSAGES.nothingDrawn });
  expect(chartModel(blanks, { type: 'bar', value: 1 }, names)).toEqual({ kind: 'none', reason: CHART_MESSAGES.nothing });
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

test('a stacked bar keeps its 7 largest parts by value; Other is blank where none of the rest has a value', () => {
  // Nine days under one unit and one more under a second: day 1 is 100, the rest 1 to 8, the tenth only on U2.
  const days = (values: [string, string][]) => values.map(([label, v]) => group(label, 1, [v]));
  const r = result([
    group('U1', 9, ['136'], days([['D1', '100'], ['D2', '1'], ['D3', '2'], ['D4', '3'], ['D5', '4'], ['D6', '5'], ['D7', '6'], ['D8', '7'], ['D9', '8']])),
    group('U2', 1, ['0.5'], days([['D10', '0.5']])),
  ]);
  const m = chartModel(r, { type: 'bar', value: 1 }, twoNames);
  expect(m.kind === 'bar' && [m.series.map((s) => s.name), m.series.at(-1)!.values]).toEqual([
    ['D1', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'Other'], [{ n: 3, text: null }, { n: 0.5, text: null }]]);
  const gap = chartModel(result([group('U1', 9, ['45'], days(Array.from({ length: 9 }, (_, i) => [`D${i + 1}`, String(i + 1)] as [string, string]))), group('U2', 0, ['1'], [])]),
    { type: 'bar', value: 1 }, twoNames);
  expect(gap.kind === 'bar' && gap.series.at(-1)!.values).toEqual([{ n: 3, text: null }, null]);
});

test('a stacked bar with a part below zero is not drawn and says why; a line of the same parts and a bar of one grouping draw below zero', () => {
  const parts = result([group('U1', 2, ['0'], [group('Corn', 1, ['5']), group('Wheat', 1, ['-5'])]), group('U2', 1, [null], [group('Corn', 1, [null])])]);
  expect(chartModel(parts, { type: 'bar', value: 1 }, twoNames))
    .toEqual({ kind: 'none', reason: "A stacked bar chart can't show a value below zero, so the chart is not drawn. The table has every value." });
  expect(CHART_MESSAGES.negativeStack).toBe("A stacked bar chart can't show a value below zero, so the chart is not drawn. The table has every value.");
  expect(chartModel(parts, { type: 'line', value: 1 }, twoNames)).toMatchObject({ kind: 'line', series: [
    { name: 'Corn', values: [{ n: 5, text: '5' }, null] }, { name: 'Wheat', values: [{ n: -5, text: '-5' }, null] }] });
  expect(chartModel(result([group('U1', 1, ['5']), group('U2', 1, ['-5'])]), { type: 'bar', value: 1 }, names))
    .toMatchObject({ kind: 'bar', series: [{ values: [{ n: 5, text: '5' }, { n: -5, text: '-5' }] }] });
  // Past the first 50 groups nothing is drawn, so a part below zero there is not judged; zero written `-0` is zero.
  const later = result([...manyGroups(50).groups.map((g) => ({ ...g, groups: [group('Corn', 1, ['-0'])] })), group('G51', 1, ['-1'], [group('Corn', 1, ['-1'])])]);
  expect(chartModel(later, { type: 'bar', value: 1 }, twoNames)).toMatchObject({ kind: 'bar', notes: [CHART_MESSAGES.groupsCut] });
});

test('the largest group is told by its decimal text, exactly; the first of equals is named', () => {
  const describe = (values: string[], value = 1) => {
    const m = chartModel(result(values.map((v, i) => group(String.fromCharCode(65 + i), 1, [v]))), { type: 'line', value }, names);
    return m.kind === 'line' ? m.description.replace(/^.*Largest: /, '') : m.kind;
  };
  expect(describe(['1234567890123.456789', '1234567890123.456790'])).toBe('B, 1234567890123.456790.');
  expect(describe(['5', '5'])).toBe('A, 5.');
  expect(describe(['5', '5.0', '4.99'])).toBe('A, 5.');
  expect(describe(['-3', '-0.5', '-2'])).toBe('B, -0.5.');
  expect(describe(['-0', '0'])).toBe('A, -0.');
});

test('decimal texts compare exactly: equal values written differently, below zero, -0, different lengths and 25 digits', () => {
  const pairs: [string, string, number][] = [
    ['5', '5.0', 0], ['5.10', '5.1', 0], ['007', '7', 0], ['-0', '0', 0], ['-0.000', '0', 0],
    ['1', '2', -1], ['10', '9', 1], ['-10', '-9', -1], ['-1', '1', -1], ['0.5', '-0.5', 1],
    ['1234567890123.456789', '1234567890123.456790', -1], ['0.0000004', '0.00000039', 1], ['100.001', '99.999', 1],
    ['1234567890123456789012345', '1234567890123456789012344', 1], ['-1234567890123456789012345', '-1234567890123456789012344', -1],
  ];
  for (const [a, b, sign] of pairs) {
    expect([a, b, compareDecimal(a, b)]).toEqual([a, b, sign]);
    expect([b, a, compareDecimal(b, a)]).toEqual([b, a, -sign || 0]);
  }
});

test('second-level groups with the same name under two units are one series; an empty one and one named null are two', () => {
  const r = result([
    group('North 40', 2, ['3'], [{ value: null, label: '(empty)', count: 1, values: ['1'], groups: null }, { value: 'null', label: 'null', count: 1, values: ['2'], groups: null }]),
    group('South 80', 1, ['4'], [{ value: null, label: '(empty)', count: 1, values: ['4'], groups: null }]),
  ]);
  const m = chartModel(r, { type: 'bar', value: 1 }, twoNames);
  expect(m.kind === 'bar' && m.series.map((s) => [s.name, s.values.map((v) => v?.text ?? null)])).toEqual([['(empty)', ['1', '4']], ['null', ['2', null]]]);
});

test('a second-level text group named once by the summary is one series under one name in every first-level group, and in the legend', () => {
  const corn = (count: number, value: string): SummaryGroup => ({ value: '=corn', label: '=Corn', count, values: [value], groups: null });
  const crops = result([group('Case 340', 2, ['12'], [corn(2, '12')]), group('JD 8245R', 1, ['1'], [corn(1, '1')]), group('Kubota M7', 1, ['2'], [corn(1, '2')])]);
  const m = chartModel(crops, { type: 'bar', value: 1 }, { groups: ['Equipment', 'Title'], values: ['Sum of Cost'] });
  expect(m.kind === 'bar' && [m.legend, m.series.map((s) => [s.name, s.values.map((v) => v?.text ?? null)])]).toEqual([true, [['=Corn', ['12', '1', '2']]]]);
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
  const unsigned = result(nested.groups.map((g) => ({ ...g, groups: g.groups!.filter((d) => !d.values[0]?.startsWith('-0.')) })));
  expect(chartModel(nested, { type: 'bar', value: 1 }, twoNames)).toEqual({ kind: 'none', reason: CHART_MESSAGES.negativeStack });
  const models = [
    chartModel(flat, { type: 'bar', value: 1 }, names), chartModel(flat, { type: 'line', value: 1 }, names),
    chartModel(unsigned, { type: 'bar', value: 1 }, twoNames), chartModel(nested, { type: 'line', value: 1 }, twoNames),
    chartModel(result(hard.filter((v) => !v?.startsWith('-')).map((v, i) => group(`G${i + 1}`, 1, [v]))), { type: 'pie', value: 1 }, names),
  ];
  expect(models.map((m) => m.kind)).toEqual(['bar', 'line', 'bar', 'line', 'pie']);
  for (const m of models) expect(plain(m), JSON.stringify(m)).toBe(true);
  const bar = models[0]!;
  expect(bar.kind === 'bar' && [bar.series[0]!.values.map((v) => v?.text ?? null), bar.description]).toEqual([hard,
    'Sum of Net weight by Farm unit. 6 groups. Largest: G4, 1234567890123456789012345.']);
  const numbers = bar.kind === 'bar' ? bar.series[0]!.values.flatMap((v) => (v ? [v.n] : [])) : [];
  for (const values of [numbers, [4e-7], [-4e-7], [1.234567890123457e24], [-9.99e299, 9.99e299], [1.1e-300]]) {
    const s = scaleFor(values, false);
    expect([plain(s), s.ticks.length <= 7, s.lo <= Math.min(0, ...values), s.hi >= Math.max(0, ...values)], JSON.stringify([values, s])).toEqual([true, true, true, true]);
    const line = scaleFor(values, false, true);
    expect([plain(line), line.ticks.length <= 6, line.lo <= Math.min(...values), line.hi >= Math.max(...values)], JSON.stringify([values, line])).toEqual([true, true, true, true]);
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

test('a line\'s scale spans its values with round ticks, and holds zero when they cross it or the nearest is no more than half the farthest', () => {
  const texts = (values: number[], whole = false) => scaleFor(values, whole, true).ticks.map((t) => t.text);
  // Near-equal large weights are not drawn flat. (Their difference as nearest numbers is a little over 0.2, so the step is 0.1.)
  expect(texts([1000000.1, 1000000.3, 1000000.2])).toEqual(['1,000,000.1', '1,000,000.2', '1,000,000.3']);
  expect(texts([1000000.12, 1000000.31])).toEqual(['1,000,000.1', '1,000,000.15', '1,000,000.2', '1,000,000.25', '1,000,000.3', '1,000,000.35']);
  expect(texts([0, 10])).toEqual(['0', '5', '10']);
  expect(texts([40, 100])).toEqual(['0', '50', '100']);
  expect(texts([50, 100])).toEqual(['0', '50', '100']);
  expect(texts([60, 100])).toEqual(['60', '70', '80', '90', '100']);
  expect(texts([-100, -60])).toEqual(['-100', '-90', '-80', '-70', '-60']);
  expect(texts([-100, -50])).toEqual(['-100', '-50', '0']);
  expect(texts([-30, 50])).toEqual(['-40', '-20', '0', '20', '40', '60']);
  expect(texts([61, 99], true)).toEqual(['60', '70', '80', '90', '100']);
  // Ends that fall on a step get no tick past them, though dividing by the step rounds below (1.2 / 0.1) or above (1.12 / 0.01).
  expect([texts([1.2, 1.5]), texts([1.09, 1.12])]).toEqual([['1.2', '1.3', '1.4', '1.5'], ['1.09', '1.1', '1.11', '1.12']]);
  // Values whose difference is lost against their size are drawn as equal: from zero to the one farthest from zero.
  for (const values of [[1e15, 1e15 + 0.125], [4e15, 4e15 + 1], [-4e15, -4e15 - 1], [1e15 + 0.125, 1e15], [1e14, 1e14 + 3, 1e14 + 1], [1e14 + 5, 1e14]]) {
    const s = scaleFor(values, false, true);
    expect([values, s.lo <= Math.min(...values), s.hi >= Math.max(...values), plain(s)]).toEqual([values, true, true, true]);
  }
  expect(texts([999999999999999.9, 999999999999999.8])).toEqual(['0', '500,000,000,000,000', '1,000,000,000,000,000']);
  expect(texts([1000.5, 1001], true)).toEqual(['1,000', '1,001']);
  // All equal, or one group: from zero to the value, as a bar would be.
  expect([texts([7, 7]), texts([7]), texts([-7]), texts([0, 0])]).toEqual([['0', '2', '4', '6', '8'], ['0', '2', '4', '6', '8'], ['-8', '-6', '-4', '-2', '0'], ['0', '0.5', '1']]);
  // A bar's scale always holds zero.
  expect(scaleFor([60, 100], false).ticks.map((t) => t.text)).toEqual(['0', '50', '100']);
  // Fuzz: every line scale holds its values within at most 6 exact ticks a round step apart.
  let seed = 7;
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  for (let i = 0; i < 2000; i++) {
    const size = 10 ** Math.floor(random() * 24 - 12);
    const base = (random() - 0.3) * size * 10 ** Math.floor(random() * 8);
    const values = Array.from({ length: 1 + Math.floor(random() * 5) }, () => base + (random() - 0.5) * size);
    const s = scaleFor(values, i % 5 === 0, true);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    // A tick past the first or before the last that still holds every value would be one too many, unless it is zero.
    const spareLow = s.ticks.length > 2 && s.ticks[1]!.n <= low && s.lo !== 0;
    const spareHigh = s.ticks.length > 2 && s.ticks.at(-2)!.n >= high && s.hi !== 0;
    expect([plain(s), s.ticks.length >= 2 && s.ticks.length <= 6, s.lo <= low, s.hi >= high, spareLow, spareHigh], JSON.stringify([values, s]))
      .toEqual([true, true, true, true, false, false]);
  }
});

test('a text takes at least the room it takes in the app\'s font: digits, capitals, East Asian characters, emoji and bold values', () => {
  // Measured at 12 px in Chromium and WebKit with the app's font (system-ui, Inter on the machine measured), in units.
  const measured: [string, boolean, number][] = [
    ['0123456789', false, 71.16], ['0123456789', true, 73.42], ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', false, 212.63],
    ['abcdefghijklmnopqrstuvwxyz', false, 167], ['北農場の第一区画トウモロコシ', false, 168], ['북쪽농장', false, 44.16],
    ['ＡＢＣ１２３', false, 72], ['🚜🌽🐄', false, 45], ['👨‍👩‍👧', false, 15], ['…', false, 10.38],
    ['44000000530810539.62', true, 148.42], ['60,000,000,000,000,000', false, 142.81],
  ];
  for (const [text, bold, width] of measured) expect([text, bold, textWidth(text, bold) >= width]).toEqual([text, bold, true]);
  expect([textWidth('0'), textWidth('A'), textWidth('a'), textWidth('北'), textWidth('🚜'), textWidth('e\u0301'), textWidth('é'), textWidth('10', true)])
    .toEqual([7.6, 8.5, 6.8, 12, 15, 7.1, 7.1, (5 + 7.6) * 1.1]);
});

test('the wide Latin glyphs take their own room, so a name made mostly of them never starts past the left edge', () => {
  // Measured at 12 px in Chromium and WebKit with the app's font, in units, each the width of one glyph of ten in a row.
  const measured: [string, number][] = [['W', 12.09], ['M', 10.84], ['m', 10.51], ['w', 9.82], ['@', 11.59], ['%', 11.78]];
  for (const [glyph, width] of measured) {
    expect([glyph, textWidth(glyph) >= width]).toEqual([glyph, true]);
    expect([glyph, textWidth(glyph.repeat(10)) >= width * 10]).toEqual([glyph, true]);
  }
  expect(textWidth('WWW Mmm @ 100%') >= 3 * 12.09 + 10.84 + 2 * 10.51 + 11.59 + 11.78 + 4.89 + 2 * 7.58 + 3 * 3.38).toBe(true);
  // A name of them is cut to its room by that width.
  expect(textWidth(fitText('WMWMWMWMWMWMWMWMWMWM', 104)) <= 104).toBe(true);
});

test('ordinary names are measured as the browser draws them, never under and at most 8 % over, so those that fit a room are whole in it', () => {
  // Each drawn at 12 px in Chromium and WebKit with the app's font (system-ui, Inter on the machine measured), in units:
  // the larger of the two.
  const measured: [string, number][] = [
    ['January 2026', 78.99], ['February 2026', 83.79], ['March 2026', 68.88], ['April 2026', 59.18], ['May 2026', 57.18], ['June 2026', 61.07],
    ['July 2026', 56.69], ['August 2026', 73.13], ['September 2026', 95.25], ['October 2026', 78.93], ['November 2026', 91.91],
    ['December 2026', 91.91], ['Emma Williams', 85.40], ['Williams Farm', 79.16], ['Wahluke Slope', 83.90], ['Ben Calaway', 73.60],
    ['Maria Gonzalez', 88.27], ['José Martínez', 80.41], ['Phil Pruneda', 71.41], ['Tim Little', 51.71], ['Jill Smith', 51.10],
    ['North 40', 50.68], ['South 80', 51.40], ['Home Place', 68.16], ['West Meadow', 80.69], ['Lower Crab Creek', 102.68],
    ['Royal Slope', 66.36], ['Mattawa', 48.50], ['Othello', 40.21], ['Field 12', 42.83], ['Pivot 7 East', 65.96], ['JD 8245R', 56.22],
    ['Case IH Magnum', 97.36], ['Kubota M7', 61.04], ['Valley 8000 pivot', 98.50], ['Massey Ferguson', 100.13], ['New Holland T7', 89.10],
    ['Fill truck #2', 66.46], ['Open', 30.61], ['Done', 29.96], ['Waiting', 42.15], ['In progress', 63.90], ['On hold', 44.19],
    ['Ready to bill', 69.38], ['WWW Farm', 68.19], ['Mimi Mowww', 77.83], ['Winter wheat', 75.22], ['Alfalfa', 36.08], ['Timothy hay', 69.74],
    ['Week of 2026-11-29', 114.99], ['100% Moisture @ dock', 131.13], ['Mom & Pop Warehouse', 132.54], ['www.example.com', 107.85],
    ['william.m@example.com', 140.07], ['Little Field (left)', 87.77],
  ];
  for (const [name, width] of measured) {
    expect([name, textWidth(name) >= width, textWidth(name) <= width * 1.08]).toEqual([name, true, true]);
  }
  // A narrow chart's names have 96 units: each of these is drawn whole there.
  for (const name of ['December 2026', 'November 2026', 'Williams Farm', 'Emma Williams', 'Wahluke Slope']) expect(fitText(name, 96)).toBe(name);
});

test('Latin letters and signs beyond ASCII take at least the room they are drawn in, and a character not measured takes more', () => {
  // Each drawn at 12 px in Chromium and WebKit with the app's font, in units: the larger of the two.
  const glyphs: [string, number][] = [
    ['æ', 11.02], ['œ', 12], ['Æ', 11.94], ['Œ', 12.06], ['—', 12], ['½', 10.17], ['€', 8], ['×', 7.95], ['ß', 7.41], ['ø', 7.2],
    ['đ', 7.36], ['þ', 7.36], ['Ŋ', 9.05], ['ẞ', 8.25], ['Ж', 11.6],
  ];
  for (const [glyph, width] of glyphs) expect([glyph, textWidth(glyph) >= width]).toEqual([glyph, true]);
  const names: [string, number][] = [['Ærøskøbing Æble', 100.55], ['Œuvre — ½', 66.14], ['Æsir Farm', 57.81]];
  for (const [name, width] of names) expect([name, textWidth(name) >= width]).toEqual([name, true]);
  // A narrow chart's names have 96 units: this one is wider, so it is cut, and what is drawn fits.
  expect(fitText('Ærøskøbing Æble', 96)).toBe('Ærøskøbing Æ…');
  expect(textWidth('Ærøskøbing Æ…')).toBeLessThanOrEqual(96);
  // An accented letter takes its letter's room; a character the table does not hold takes the widest letter's, W's.
  expect([textWidth('é'), textWidth('Å'), textWidth('ẁ'), textWidth('Ж'), textWidth('ẞ')]).toEqual([7.1, 8.5, 9.9, 12.2, 12.2]);
});

test('black is the last of the chart colours, after the seven that are told apart by colour', () => {
  expect(CHART_COLOURS.at(-1)).toBe('#000000');
  expect(CHART_COLOURS.slice(0, -1)).not.toContain('#000000');
});

test('a long East Asian name is cut to its room by its real width, so it is never wider than the room', () => {
  const name = '北農場の第一区画トウモロコシ畑';
  for (const room of [96, 104, 192]) expect(textWidth(fitText(name, room))).toBeLessThanOrEqual(room);
  expect(fitText(name, 96)).toBe('北農場の第一区…');
});

test('a name too long for its room is cut with an ellipsis', () => {
  expect([fitText('North 40', 64), fitText('North 40 and the lower meadow', 64), fitText('North 40', 10), fitText('🚜🚜🚜🚜', 45)]).toEqual(['North 40', 'North 40…', '', '🚜🚜…']);
});

test('a name exactly as wide as its room is kept whole, however its widths add up', () => {
  // Each name's widths add up to a hair over its tenths in floating point (`Open`: 9.3 + 7.4 + 7.1 + 7.2 is
  // 31.000000000000004), and (width + 8) - 8 is a hair under that.
  for (const name of ['Open', 'Kubota M7', 'Grain']) {
    expect(textWidth(name) + 8 - 8).toBeLessThan(textWidth(name));
    expect(fitText(name, textWidth(name) + 8 - 8)).toBe(name);
  }
});

test('a name is cut between whole characters as a reader sees them, never inside one', () => {
  const family = '👨‍👩‍👧';
  // The family is five code points drawn as one emoji, so it takes the room of one emoji (15); the ellipsis takes 10.5.
  expect([fitText(`${family} farm`, 70), fitText(`${family} farm`, 33), fitText(`${family} farm`, 28), fitText(`${family} farm`, 20)])
    .toEqual([`${family} farm`, `${family} …`, `${family}…`, '']);
  expect(fitText('Cafe\u0301 du nord', 40)).toBe('Cafe\u0301…');
  // Without Intl.Segmenter the cut is between code points.
  const segmenter = Intl.Segmenter;
  try {
    (Intl as { Segmenter?: unknown }).Segmenter = undefined;
    expect([fitText('🚜🚜🚜🚜', 45), fitText('North 40 and the lower meadow', 64)]).toEqual(['🚜🚜…', 'North 40…']);
  } finally {
    (Intl as { Segmenter?: unknown }).Segmenter = segmenter;
  }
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

// A chart is always drawn inside a paper box (a tile or the chart's own panel); the page's grey shows only around that box.
test('the eight series colours each stand at least 3:1 against the paper a chart is drawn on, and at least 2.5:1 against the page around it', () => {
  const page = styleColour('ground');
  const paper = styleColour('paper');
  expect([page, paper]).toEqual([expect.stringMatching(/^#/), expect.stringMatching(/^#/)]);
  expect(CHART_COLOURS.length).toBe(8);
  expect(new Set(CHART_COLOURS).size).toBe(8);
  for (const colour of CHART_COLOURS) {
    expect(contrast(colour, page!), `${colour} on ${page}`).toBeGreaterThanOrEqual(2.5);
    expect(contrast(colour, paper!), `${colour} on ${paper}`).toBeGreaterThanOrEqual(3);
  }
});

// Colour vision deficiency simulation: Machado, Oliveira and Fernandes (2009), "A Physiologically-based Model for
// Simulation of Color Vision Deficiency", at severity 1.0, applied to linear RGB.
const MACHADO_2009: Record<string, number[][] | null> = {
  unsimulated: null,
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
/** The least CIE76 difference every pair of the colours keeps, as each kind of vision sees them. */
const LEAST_DIFFERENCE: Record<string, number> = { unsimulated: 8, deuteranopia: 8, protanopia: 8, tritanopia: 8 };
/**
 * The least difference of the first four as measured (blue, vermillion, wine, pink: of every four of the seven colours
 * before black, the four whose least difference under the worst kind of vision is the largest, 22.38 against 16.97 for
 * blue, vermillion, green and wine).
 */
const LEAST_FIRST_FOUR: Record<string, number> = { unsimulated: 28.57, deuteranopia: 26.16, protanopia: 22.38, tritanopia: 30.63 };

/** A colour in CIELAB (D65) as seen with `matrix` (none: as it is). */
const seenLab = (hex: string, matrix: number[][] | null) => {
  const linear = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = matrix ? matrix.map((row) => Math.min(1, Math.max(0, row[0]! * linear[0]! + row[1]! * linear[1]! + row[2]! * linear[2]!))) : linear;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4124564 * r! + 0.3575761 * g! + 0.1804375 * b!) / 0.95047);
  const y = f(0.2126729 * r! + 0.7151522 * g! + 0.072175 * b!);
  const z = f((0.0193339 * r! + 0.119192 * g! + 0.9503041 * b!) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const difference = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

test('the eight series colours stay apart as people with each kind of colour blindness see them, the first four furthest', () => {
  const least = (colours: readonly string[], matrix: number[][] | null) => {
    let min = Infinity;
    colours.forEach((a, i) => colours.slice(i + 1).forEach((b) => { min = Math.min(min, difference(seenLab(a, matrix), seenLab(b, matrix))); }));
    return min;
  };
  for (const [kind, matrix] of Object.entries(MACHADO_2009)) {
    expect(least(CHART_COLOURS, matrix), kind).toBeGreaterThanOrEqual(LEAST_DIFFERENCE[kind]!);
    // The first four are the colours most charts use: they keep the distance they were chosen for.
    expect(least(CHART_COLOURS.slice(0, 4), matrix), `${kind}, the first four`).toBeGreaterThanOrEqual(LEAST_FIRST_FOUR[kind]!);
  }
});
