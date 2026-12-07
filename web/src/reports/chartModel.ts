import type { GroupValue, ReportChart, SummaryGroup, SummaryResult } from '@shortline/shared';
import { COUNT_NAME, REPORT_LIMITS } from '@shortline/shared/reports';

// What a chart of a summary draws, worked out from the summary's result as it arrived: its groups, its lines, stacks or
// slices, what is left out and the words that say so, its scale and the text that fits a drawing. Nothing here draws.
//
// Nothing a person reads off a chart as a number is worked out here: a value's text is the decimal text that arrived
// (a count with its thousands grouped, as the summary's table shows it), and a tick's text is written from whole
// digits. The nearest JavaScript number of a value (`n`) only places it in a drawing.

export interface ChartValue { n: number; text: string | null }
export interface ChartGroup { name: string; value: ChartValue | null }
export interface ChartSeries { name: string; values: (ChartValue | null)[] }
export type ChartModel =
  | { kind: 'none'; reason: string | null }
  | { kind: 'bar' | 'line'; groups: ChartGroup[]; series: ChartSeries[]; legend: boolean; whole: boolean; notes: string[]; description: string }
  | { kind: 'pie'; slices: { name: string; value: ChartValue }[]; notes: string[]; description: string };

export const CHART_MESSAGES = {
  truncated: `This summary has more than ${groupDigits(String(REPORT_LIMITS.maxGroups))} groups, so its chart is not drawn. Narrow the filter first.`,
  negativePie: "A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.",
  emptyPie: 'Every value is zero, so there is no pie to draw.',
  nothing: 'None of the groups has a value to draw.',
  groupsCut: `Showing the first ${REPORT_LIMITS.chartGroups} groups in the chart. The table has them all.`,
  linesCut: `Showing the first ${REPORT_LIMITS.chartSeries} lines in the chart. The table has them all.`,
};
/** The note under a pie or a stacked bar whose smallest `rest` slices or parts are drawn together as one. */
export const otherText = (rest: number): string =>
  `The ${REPORT_LIMITS.chartSeries - 1} largest are drawn as themselves and the other ${groupDigits(String(rest))} together as Other. The table has them all.`;
export const OTHER = 'Other';

/** The eight series colours: the Okabe-Ito set, four of them darkened to stand 3:1 against the page. */
export const CHART_COLOURS = ['#0072B2', '#D55E00', '#009E73', '#BA8100', '#4795C1', '#C2739F', '#97902A', '#000000'] as const;

export const CHART_FONT = 12;
/** The room a drawing allows a text: 7 units for each character (a code point). */
export const textWidth = (text: string): number => Array.from(text).length * 7;

/** Whole digits with commas between each three: `2340` is `2,340`. */
function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Beyond these sizes a drawing can't place a number (its scale would pass the largest JavaScript number, or reach zero). */
const LARGEST = 1e300;
const SMALLEST = 1e-300;

/** A value's place in a drawing: the number its decimal text is nearest to, or null when it is not plain decimal text. */
export function chartNumber(text: string | null): number | null {
  if (text === null || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  if (n === 0) return 0;
  const size = Math.abs(n);
  return Number.isFinite(n) && size < LARGEST && size > SMALLEST ? n : null;
}

const countValue = (count: number): ChartValue => ({ n: count, text: groupDigits(String(count)) });
const decimalValue = (text: string | null): ChartValue | null => {
  const n = chartNumber(text);
  return n === null ? null : { n, text };
};

/** The `n` largest of `items` by `size`, in their own order; a tie goes to the earlier. */
function largest<T>(items: T[], n: number, size: (item: T) => number): Set<number> {
  const order = items.map((item, i) => ({ i, size: size(item) })).sort((a, b) => b.size - a.size || a.i - b.i);
  return new Set(order.slice(0, n).map((o) => o.i));
}

/** Second-level groups told apart by the type and text of their value, so `(empty)` and a group named `null` are two. */
const groupKey = (value: GroupValue) => `${typeof value}:${String(value)}`;

/** `names`: the summary's groupings and values in words (`Farm unit`; `Sum of Net`), as the summary's table heads them. */
export function chartModel(result: SummaryResult, chart: ReportChart, names: { groups: string[]; values: string[] }): ChartModel {
  if (result.truncated) return { kind: 'none', reason: CHART_MESSAGES.truncated };
  if (result.groups.length === 0) return { kind: 'none', reason: null };
  const whole = chart.value === 0;
  const what = whole ? COUNT_NAME : (names.values[chart.value - 1] ?? '');
  const valueOf = (group: SummaryGroup): ChartValue | null => (whole ? countValue(group.count) : decimalValue(group.values[chart.value - 1] ?? null));
  const limit = REPORT_LIMITS.chartSeries;

  const all = result.groups.map((group) => ({ name: group.label, value: valueOf(group) }));
  let top: ChartGroup | null = null;
  for (const group of all) if (group.value && (top === null || group.value.n > top.value!.n)) top = group;
  const count = result.groups.length;
  const description = `${what} by ${names.groups.join(' and ')}. ${groupDigits(String(count))} ${count === 1 ? 'group' : 'groups'}.`
    + (top ? ` Largest: ${top.name}, ${top.value!.text}.` : '');

  if (chart.type === 'pie') {
    const slices = all.flatMap((group) => (group.value ? [{ name: group.name, value: group.value }] : []));
    if (slices.some((s) => s.value.n < 0)) return { kind: 'none', reason: CHART_MESSAGES.negativePie };
    if (slices.length === 0) return { kind: 'none', reason: CHART_MESSAGES.nothing };
    if (!slices.some((s) => s.value.n > 0)) return { kind: 'none', reason: CHART_MESSAGES.emptyPie };
    if (slices.length <= limit) return { kind: 'pie', slices, notes: [], description };
    const kept = largest(slices, limit - 1, (s) => s.value.n);
    const rest = slices.filter((_, i) => !kept.has(i));
    return {
      kind: 'pie', description, notes: [otherText(rest.length)],
      slices: [...slices.filter((_, i) => kept.has(i)), { name: OTHER, value: { n: rest.reduce((sum, s) => sum + s.value.n, 0), text: null } }],
    };
  }

  const drawn = result.groups.slice(0, REPORT_LIMITS.chartGroups);
  const groups = all.slice(0, REPORT_LIMITS.chartGroups);
  const notes = result.groups.length > drawn.length ? [CHART_MESSAGES.groupsCut] : [];
  const nothing = (series: ChartSeries[]) => series.every((s) => s.values.every((v) => v === null));

  if (!result.groups.some((group) => group.groups !== null)) {
    const series = [{ name: what, values: groups.map((g) => g.value) }];
    if (nothing(series)) return { kind: 'none', reason: CHART_MESSAGES.nothing };
    return { kind: chart.type, groups, series, legend: false, whole, notes, description };
  }

  const keys: string[] = [];
  const named = new Map<string, string>();
  for (const group of drawn) {
    for (const inner of group.groups ?? []) {
      const key = groupKey(inner.value);
      if (!named.has(key)) { named.set(key, inner.label); keys.push(key); }
    }
  }
  let series: ChartSeries[] = keys.map((key) => ({
    name: named.get(key)!,
    values: drawn.map((group) => {
      const inner = (group.groups ?? []).find((g) => groupKey(g.value) === key);
      return inner ? valueOf(inner) : null;
    }),
  }));
  if (nothing(series)) return { kind: 'none', reason: CHART_MESSAGES.nothing };
  if (series.length > limit && chart.type === 'line') {
    series = series.slice(0, limit);
    notes.push(CHART_MESSAGES.linesCut);
  } else if (series.length > limit) {
    const kept = largest(series, limit - 1, (s) => s.values.reduce((sum, v) => sum + (v ? Math.abs(v.n) : 0), 0));
    const rest = series.filter((_, i) => !kept.has(i));
    const other: ChartSeries = {
      name: OTHER,
      values: drawn.map((_, g) => {
        const parts = rest.flatMap((s) => (s.values[g] ? [s.values[g]!.n] : []));
        return parts.length === 0 ? null : { n: parts.reduce((sum, n) => sum + n, 0), text: null };
      }),
    };
    series = [...series.filter((_, i) => kept.has(i)), other];
    notes.push(otherText(rest.length));
  }
  return { kind: chart.type, groups, series, legend: true, whole, notes, description };
}

export interface Tick { n: number; text: string }
export interface Scale { lo: number; hi: number; ticks: Tick[] }

/** `k × 10^e` in plain digits, grouped in threes before the point: no exponent, no rounding. */
export function tickText(k: number, e: number): string {
  if (k === 0) return '0';
  const sign = k < 0 ? '-' : '';
  const digits = BigInt(Math.abs(k)).toString();
  if (e >= 0) return sign + groupDigits(digits + '0'.repeat(e));
  const padded = digits.padStart(-e + 1, '0');
  const point = padded.length + e;
  const fraction = padded.slice(point).replace(/0+$/, '');
  return sign + groupDigits(padded.slice(0, point)) + (fraction ? `.${fraction}` : '');
}

/** `10^e`, and `k × 10^e`, as the nearest JavaScript number: a negative power divides, which is nearer than multiplying. */
const power = (e: number) => (e >= 0 ? 10 ** e : 1 / 10 ** -e);
const times = (k: number, e: number) => (e >= 0 ? k * 10 ** e : k / 10 ** -e);

/**
 * The scale that holds every value and zero: its step the smallest of 1, 2 or 5 times a power of ten that is at least a
 * quarter of the span (at least 1 when `whole`), its ticks the step's multiples from at or below the low end to at or
 * above the high end, so there are at most seven, each written exactly by `tickText`.
 */
export function scaleFor(values: number[], whole: boolean): Scale {
  const finite = values.filter((v) => Number.isFinite(v));
  const low = Math.min(0, ...finite);
  const top = Math.max(0, ...finite);
  const high = top === low ? low + 1 : top;
  const span = high - low;
  let e = Math.floor(Math.log10(span / 4));
  if (power(e) > span / 4) e -= 1;
  let m = [1, 2, 5].find((k) => k * power(e) >= span / 4);
  if (m === undefined) { m = 1; e += 1; }
  if (whole && e < 0) { m = 1; e = 0; }
  const step = times(m, e);
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  const ticks: Tick[] = [];
  for (let k = first; k <= last; k++) {
    ticks.push({ n: k === 0 ? 0 : times(k * m, e), text: tickText(k * m, e) });
  }
  return { lo: ticks[0]!.n, hi: ticks.at(-1)!.n, ticks };
}

/** `text` as it fits `width`: whole when it does, else cut with `…`; nothing when fewer than two characters fit. */
export function fitText(text: string, width: number): string {
  const room = Math.floor(width / 7);
  const chars = Array.from(text);
  if (chars.length <= room) return text;
  if (!(room >= 2)) return '';
  return `${chars.slice(0, room - 1).join('')}…`;
}
