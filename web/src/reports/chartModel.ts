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
  nothingDrawn: `None of the first ${REPORT_LIMITS.chartGroups} groups has a value to draw.`,
  negativeStack: "A stacked bar chart can't show a value below zero, so the chart is not drawn. The table has every value.",
  groupsCut: `Showing the first ${REPORT_LIMITS.chartGroups} groups in the chart. The table has them all.`,
  linesCut: `Showing the first ${REPORT_LIMITS.chartSeries} lines in the chart. The table has them all.`,
};
/** The note under a pie or a stacked bar whose smallest `rest` slices or parts are drawn together as one. */
export const otherText = (rest: number): string =>
  `The ${REPORT_LIMITS.chartSeries - 1} largest are drawn as themselves and the other ${groupDigits(String(rest))} together as Other. The table has them all.`;
export const OTHER = 'Other';

/**
 * The eight series colours, each 3:1 against the page and a tile, and apart from each other as people with each kind of
 * colour blindness see them: the Okabe-Ito set, four of them darkened, with Tol's wine in place of the orange (which,
 * darkened, matched the vermillion for a red-green colour-blind reader). The first four, which most charts use, are the
 * four of the seven that stay furthest apart; black is last, since a part of a stacked bar in solid black reads as a hole.
 */
export const CHART_COLOURS = ['#0072B2', '#D55E00', '#882255', '#C2739F', '#009E73', '#97902A', '#4795C1', '#000000'] as const;

export const CHART_FONT = 12;
/** Characters an East Asian script writes full width: Hangul, kana, CJK ideographs and their marks, full-width forms. */
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u;
/** Code points that take no room of their own: joiners, variation selectors and combining marks. */
const NO_ROOM = /[\u200B-\u200D\uFE00-\uFE0F\p{Mn}\p{Me}]/u;
const ELLIPSIS_WIDTH = 10.5;
/**
 * Each character's room at the chart's 12 units, by the width it is drawn at in the app's font (the advance
 * `getComputedTextLength` gives in Chromium and WebKit, the larger of the two, alone and in a run, at weight 400 and at
 * the value labels' 600 over 1.1), rounded up to the next tenth with a little to spare: every printable ASCII
 * character, then the letters and signs of Latin-1 and Latin Extended-A and the common signs after them that are not
 * a letter of this table with an accent (the accented ones measured no wider than their letter, but for those listed).
 * Characters of one width are listed together.
 */
const WIDTHS: Readonly<Record<string, number>> = Object.fromEntries(([
  [3, 'ijl'], [3.3, 'I'], [3.4, ' '], [3.6, '!,.:'], [3.7, "';"], [3.9, '`'], [4, 't'], [4.1, '|'], [4.4, '/\\'],
  [4.5, '()[]f'], [4.8, 'r'], [5, '1'], [5.2, '{}'], [5.6, '-_'], [5.7, '^'], [5.8, '"'], [6.1, '*'], [6.2, '?'], [6.4, 's'],
  [6.6, 'x'], [6.7, 'kz'], [6.8, 'avy'], [6.9, 'JLc'], [7.1, '7e'], [7.2, 'Fhnu'], [7.3, 'Eo'], [7.4, '25bdgpq'],
  [7.5, '3689'], [7.6, '0Z'], [7.7, '#P'], [7.8, '4$&RST'], [7.9, 'B'], [8, '+<=>~'], [8.1, 'K'], [8.2, 'Y'], [8.3, 'X'],
  [8.5, 'AV'], [8.7, 'D'], [8.8, 'C'], [9, 'GHU'], [9.1, 'N'], [9.3, 'OQ'], [9.9, 'w'], [10.6, 'm'], [10.9, 'M'],
  [11.7, '@'], [11.9, '%'], [12.2, 'W'],
  [2.9, '′'], [3, 'ıł'], [3.1, '‚'], [3.3, '‘’'], [3.4, '\u00A0ĩĭ'], [3.5, '¦ï'], [3.6, '¡·'], [3.7, '¸¹'], [3.9, '´ſ'],
  [4, 'ŧ'], [4.2, 'ľ'], [4.5, 'ī'], [4.6, 'ŀ'], [4.7, 'ť‹›'], [5.3, '„'], [5.4, '²³'], [5.5, 'ª°º'], [5.6, '“”'], [5.7, '″'],
  [5.8, '¯'], [5.9, 'ĳ'], [6.1, '–†‡'], [6.2, '¿'], [6.4, 'ĸ'], [6.7, '¥§ŉ'], [6.8, 'Ŀ•'], [6.9, '¢'], [7.1, '«µ»ð'],
  [7.2, '¨ħŁŋ'], [7.3, '¶ø'], [7.4, '£þđ™'], [7.5, 'ß'], [7.7, 'Þ'], [7.8, 'Ŧ'], [8, '¬±×÷'], [8.1, '®€'], [8.6, 'ď'],
  [8.7, 'Đ'], [8.8, '¤'], [8.9, 'Ð'], [9.1, 'Ŋ'], [9.3, 'Ø'], [9.4, 'Ħ'], [9.7, '¼'], [10.1, 'Ĳ'], [10.2, '½'], [10.7, '¾'],
  [11, '©'], [11.1, 'æ'], [12, 'Æ'], [12.1, 'Œœ—'], [16.1, '‰'],
] as const).flatMap(([width, chars]) => Array.from(chars, (c) => [c, width])));
/** A character the table does not hold takes the room of the widest Latin letter, `W`: too much, never too little. */
const OTHER_WIDTH = 12.2;

/**
 * The room one code point takes at the chart's 12 units, at least what it takes in the app's font: a full width East
 * Asian character 12, a character of the table its own width (`WIDTHS`), a letter with an accent whose letter is
 * printable ASCII its letter's width, the ellipsis 10.5, a joiner or a combining mark nothing, any other character 12.2.
 */
function charWidth(c: string): number {
  if (NO_ROOM.test(c)) return 0;
  if (WIDE.test(c)) return 12;
  const known = WIDTHS[c];
  if (known !== undefined) return known;
  if (c === '…') return ELLIPSIS_WIDTH;
  const [letter = '', ...marks] = c.normalize('NFD');
  return marks.length > 0 && letter.charCodeAt(0) < 0x7f ? (WIDTHS[letter] ?? OTHER_WIDTH) : OTHER_WIDTH;
}

/** The room a character as a reader sees it takes: an emoji, however many code points it joins, 15. */
function clusterWidth(cluster: string): number {
  if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(cluster)) return 15;
  let width = 0;
  for (const c of cluster) width += charWidth(c);
  return width;
}

/** The room a drawing allows a text, by its characters as a reader sees them; a bold text takes a tenth more. */
export const textWidth = (text: string, bold = false): number => {
  let width = 0;
  for (const cluster of clusters(text)) width += clusterWidth(cluster);
  return bold ? width * 1.1 : width;
};

/** Whole digits with commas between each three: `2340` is `2,340`. */
function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Beyond these sizes a drawing can't place a number (its scale would pass the largest JavaScript number, or reach zero).
 * No number Shortline stores or works out comes near them: a number field is `numeric(21,6)`, and a formula's numbers
 * stay inside ±10^15.
 */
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

/** The parts of plain decimal text: its sign, its whole digits with no leading zeros, its fraction with no trailing ones. */
function decimalParts(text: string): { negative: boolean; whole: string; fraction: string } {
  const [whole = '', fraction = ''] = text.replace(/^-/, '').split('.');
  const parts = { whole: whole.replace(/^0+/, ''), fraction: fraction.replace(/0+$/, '') };
  return { negative: text.startsWith('-') && (parts.whole !== '' || parts.fraction !== ''), ...parts };
}

/** Which of two plain decimal texts is the larger, exactly: below zero when `a` is less, zero when equal, above when more. */
export function compareDecimal(a: string, b: string): number {
  const x = decimalParts(a);
  const y = decimalParts(b);
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const size = x.whole.length - y.whole.length || (x.whole < y.whole ? -1 : x.whole > y.whole ? 1 : 0)
    || (x.fraction < y.fraction ? -1 : x.fraction > y.fraction ? 1 : 0);
  return Math.sign(x.negative ? -size : size);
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
  // The largest is told from the decimal text exactly (two values can share their nearest number); a count is exact.
  const larger = (a: ChartValue, b: ChartValue) => (whole ? a.n > b.n : compareDecimal(a.text!, b.text!) > 0);
  for (const group of all) if (group.value && (top === null || larger(group.value, top.value!))) top = group;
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
  const twoLevels = result.groups.some((group) => group.groups !== null);
  /** Why nothing is drawn: the first 50 groups have no value, though a group after them may. */
  const noneDrawn = (): ChartModel => {
    const later = result.groups.slice(drawn.length).flatMap((group) => (twoLevels ? group.groups ?? [] : [group]));
    return { kind: 'none', reason: later.some((group) => valueOf(group) !== null) ? CHART_MESSAGES.nothingDrawn : CHART_MESSAGES.nothing };
  };

  if (!twoLevels) {
    const series = [{ name: what, values: groups.map((g) => g.value) }];
    if (nothing(series)) return noneDrawn();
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
  if (nothing(series)) return noneDrawn();
  // A stack holds its parts on one side of zero; parts below zero would not add up to what the stack shows.
  if (chart.type === 'bar' && series.some((s) => s.values.some((v) => v !== null && v.n < 0))) return { kind: 'none', reason: CHART_MESSAGES.negativeStack };
  if (series.length > limit && chart.type === 'line') {
    series = series.slice(0, limit);
    notes.push(CHART_MESSAGES.linesCut);
  } else if (series.length > limit) {
    const kept = largest(series, limit - 1, (s) => s.values.reduce((sum, v) => sum + (v ? v.n : 0), 0));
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
 * The scale of a drawing: its step the smallest of 1, 2 or 5 times a power of ten that is at least a quarter of the
 * span (at least 1 when `whole`), its ticks the step's multiples from at or below the lowest value to at or above the
 * highest, so there are at most six, each written exactly by `tickText`.
 *
 * A bar's scale always holds zero, because a bar's length is its value. A `line`'s spans its values and holds zero only
 * when they cross it or when the one nearest zero is no more than half as far from it as the farthest, so values close
 * together far from zero are not drawn flat. All values equal (one group, say) give a line's scale from zero to the
 * value, as a bar's; all zero gives 0 to 1.
 */
export function scaleFor(values: number[], whole: boolean, line = false): Scale {
  const finite = values.filter((v) => Number.isFinite(v));
  const least = finite.length > 0 ? Math.min(...finite) : 0;
  const most = finite.length > 0 ? Math.max(...finite) : 0;
  const zero = !line || least === most || (least <= 0 && most >= 0) || (most > 0 ? least <= most / 2 : most >= least / 2);
  const low = zero ? Math.min(0, least) : least;
  let high = zero ? Math.max(0, most) : most;
  if (high === low) high = low + 1;
  const span = high - low;
  let e = Math.floor(Math.log10(span / 4));
  if (power(e) > span / 4) e -= 1;
  let m = [1, 2, 5].find((k) => k * power(e) >= span / 4);
  if (m === undefined) { m = 1; e += 1; }
  if (whole && e < 0) { m = 1; e = 0; }
  const step = times(m, e);
  // Values whose difference is lost against their size (a million millionth of it) are drawn as equal: from zero to
  // the one farthest from zero, so every value is inside the scale. So a tick's multiple of the step stays a whole number
  // a JavaScript number holds exactly.
  if (Math.max(Math.abs(low), Math.abs(high)) / step > 1e12) return scaleFor([Math.abs(most) >= Math.abs(least) ? most : least], whole, true);
  const at = (k: number) => (k === 0 ? 0 : times(k * m, e));
  // The division may round across a multiple, by one at most; the ends are set right against the values themselves.
  let first = Math.floor(low / step);
  if (at(first) > low) first -= 1;
  else if (at(first + 1) <= low) first += 1;
  let last = Math.ceil(high / step);
  if (at(last) < high) last += 1;
  else if (at(last - 1) >= high) last -= 1;
  const ticks: Tick[] = [];
  for (let k = first; k <= last && ticks.length < 7; k++) ticks.push({ n: at(k), text: tickText(k * m, e) });
  return { lo: ticks[0]!.n, hi: ticks.at(-1)!.n, ticks };
}

/** The characters of `text` as a reader sees them (an emoji of several code points is one), or its code points. */
function clusters(text: string): string[] {
  if (typeof Intl.Segmenter !== 'function') return Array.from(text);
  return Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text), (s) => s.segment);
}

/** Widths are sums of tenths, which floating point adds a hair off: a text this little over its room still fits it. */
const HAIR = 1e-6;

/**
 * `text` as it fits `width` by `textWidth`: whole when it does, else as many whole characters as leave room for `…` after
 * them, never cut inside a character a reader sees as one; nothing when none fits.
 */
export function fitText(text: string, width: number): string {
  if (!(width > 0)) return '';
  if (textWidth(text) <= width + HAIR) return text;
  let kept = '';
  let used = 0;
  for (const cluster of clusters(text)) {
    used += clusterWidth(cluster);
    if (used + ELLIPSIS_WIDTH > width + HAIR) break;
    kept += cluster;
  }
  return kept === '' ? '' : `${kept}…`;
}
