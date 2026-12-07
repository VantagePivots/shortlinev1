import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { REPORT_LIMITS } from '@shortline/shared/reports';
import { usePhone } from '../usePhone';
import { CHART_COLOURS, CHART_FONT, fitText, scaleFor, textWidth, type ChartModel, type Scale, type Tick } from './chartModel';

// A chart of a summary drawn as SVG from its model (chartModel.ts): bars standing or lying down, lines with a marker at
// each value, or a pie, with the legend and notes beneath as text. The drawing is one image to a screen reader, named and
// described in words; nothing in it takes focus. Only the geometry is worked out here: every text a person reads is a
// value's text as it arrived, a tick's text, or a name.

/** The shape of each series' marker on a line chart, by its place: lines are told apart without their colours. */
export const MARKERS = ['circle', 'square', 'triangle', 'diamond', 'triangle-down', 'plus', 'ring', 'box'] as const;
type Marker = (typeof MARKERS)[number];

const WIDE = 640;
const NARROW = 296;
/**
 * The room the wide drawing needs to be drawn at its own size, so its text is 12 px: its units plus the chart box's
 * padding (12 px) and border (2 px) on both sides, as `.chart` in styles.css has them on a screen 640 px or wider. Under
 * that the narrow drawing is drawn instead.
 */
const WIDE_ROOM = WIDE + 2 * (12 + 2);
/** The most room a line chart's group name takes: the longest month with its year, `September 2026`. */
const NAME_ROOM = 102;
const KIND_NAMES = { bar: 'bar chart', line: 'line chart', pie: 'pie chart' } as const;

/** How many places of the chart being drawn could not be worked out (were not finite numbers); `ChartView` says so. */
let unplaced = 0;
/**
 * A coordinate as the drawing writes it: rounded to two decimals, never -0. A place that is not a finite number is drawn
 * at 0 and counted, so the chart reports it rather than writing NaN into the drawing.
 */
const at = (v: number): number => {
  const rounded = Math.round(v * 100) / 100;
  if (!Number.isFinite(rounded)) { unplaced += 1; return 0; }
  return rounded === 0 ? 0 : rounded;
};
const colourOf = (series: number) => CHART_COLOURS[series % CHART_COLOURS.length]!;
const widest = (texts: string[], bold = false) => Math.max(0, ...texts.map((t) => textWidth(t, bold)));
/** Where `n` falls between `from` (at the scale's low end) and `to` (at its high end). */
const place = (scale: Scale, n: number, from: number, to: number) => from + ((n - scale.lo) / (scale.hi - scale.lo)) * (to - from);

type Anchor = 'start' | 'middle' | 'end';
/** Where a text of width `w` at `x` begins and ends, by its anchor. */
const spanOf = (x: number, w: number, anchor: Anchor): [number, number] =>
  anchor === 'start' ? [x, x + w] : anchor === 'end' ? [x - w, x] : [x - w / 2, x + w / 2];
// The parts below are drawn by plain functions, not components, so every place is worked out while the chart is drawn
// and `ChartView` knows whether each was found.
function text(key: string, className: string, x: number, y: number, words: string, anchor: Anchor = 'start') {
  return <text key={key} x={at(x)} y={at(y)} textAnchor={anchor} className={className}>{words}</text>;
}

/** A rule across or down the drawing at one tick: the zero line, or a grid line. Both are drawn thin in the line colour. */
function rule(key: string, n: number, x1: number, y1: number, x2: number, y2: number) {
  return <line key={key} className={n === 0 ? 'chart-zero' : 'chart-grid'} x1={at(x1)} y1={at(y1)} x2={at(x2)} y2={at(y2)} />;
}

/** A line chart's marker of `shape`, centred on `x`, `y`. The ring and the box are hollow; the others are filled. */
function marker(key: string, shape: Marker, x: number, y: number, colour: string, series?: number) {
  const common = { className: shape === 'ring' || shape === 'box' ? 'chart-marker chart-hollow' : 'chart-marker', 'data-shape': shape, 'data-series': series };
  const hollow = { fill: 'none', stroke: colour, strokeWidth: 2 };
  const path = (points: [number, number][]) => `M${points.map(([dx, dy]) => `${at(x + dx)} ${at(y + dy)}`).join(' L')} Z`;
  switch (shape) {
    case 'circle': return <circle key={key} {...common} cx={at(x)} cy={at(y)} r={4.5} fill={colour} />;
    case 'ring': return <circle key={key} {...common} cx={at(x)} cy={at(y)} r={4} {...hollow} />;
    case 'square': return <rect key={key} {...common} x={at(x - 4)} y={at(y - 4)} width={8} height={8} fill={colour} />;
    case 'box': return <rect key={key} {...common} x={at(x - 3.5)} y={at(y - 3.5)} width={7} height={7} {...hollow} />;
    case 'triangle': return <path key={key} {...common} d={path([[0, -5.5], [5.5, 4], [-5.5, 4]])} fill={colour} />;
    case 'triangle-down': return <path key={key} {...common} d={path([[0, 5.5], [-5.5, -4], [5.5, -4]])} fill={colour} />;
    case 'diamond': return <path key={key} {...common} d={path([[0, -6], [6, 0], [0, 6], [-6, 0]])} fill={colour} />;
    case 'plus': return <path key={key} {...common} fill={colour}
      d={path([[-1.75, -5.5], [1.75, -5.5], [1.75, -1.75], [5.5, -1.75], [5.5, 1.75], [1.75, 1.75], [1.75, 5.5], [-1.75, 5.5], [-1.75, 1.75], [-5.5, 1.75], [-5.5, -1.75], [-1.75, -1.75]])} />;
  }
}

/** What a drawing gives the frame: its size, its parts, and for bars which way they run. */
interface Drawing { width: number; height: number; body: ReactNode; orient?: 'horizontal' | 'vertical' }
interface LegendItem { name: string; colour: string; marker?: Marker }

/** A bar or a line chart's model: its groups and its series. */
type SeriesModel = Extract<ChartModel, { kind: 'bar' | 'line' }>;
type PieModel = Extract<ChartModel, { kind: 'pie' }>;

/** One part of a bar's stack: from `from` to `to` on the scale. */
interface Part { series: number; from: number; to: number }

/** Each group's stack: values above zero one after another from zero, values below zero the other way. */
function stacksOf(model: SeriesModel) {
  return model.groups.map((_, g) => {
    let above = 0;
    let below = 0;
    const parts: Part[] = [];
    model.series.forEach((series, s) => {
      const value = series.values[g];
      if (!value) return;
      if (value.n >= 0) { parts.push({ series: s, from: above, to: above + value.n }); above += value.n; }
      else { parts.push({ series: s, from: below, to: below + value.n }); below += value.n; }
    });
    return { parts, above, below };
  });
}

function barDrawing(model: SeriesModel, width: number, narrow: boolean): Drawing {
  const stacks = stacksOf(model);
  const scale = scaleFor(stacks.flatMap((s) => [s.below, s.above]), model.whole);
  const tickWidth = widest(scale.ticks.map((t) => t.text));
  const lying = narrow || model.groups.length > REPORT_LIMITS.chartAcross || tickWidth + 8 > width / 4;
  const values = model.groups.map((g) => g.value?.text ?? null);
  const bar = (g: number, part: Part, x: number, y: number, w: number, h: number) => (
    <rect key={`${g}-${part.series}`} className="chart-bar" data-group={g} data-series={part.series} fill={colourOf(part.series)}
      x={at(x)} y={at(y)} width={at(w)} height={at(h)} />
  );

  if (lying) {
    const rows = model.groups.length;
    const bottom = 4 + 28 * rows;
    const namesRoom = Math.min(widest(model.groups.map((g) => g.name)) + 8, narrow ? 104 : 200);
    const valueWidth = widest(values.flatMap((v) => (v === null ? [] : [v])), true);
    const valuesRoom = valueWidth > 0 && valueWidth + 8 <= (width * 2) / 5 ? valueWidth + 8 : 0;
    const left = namesRoom;
    const right = width - valuesRoom - 4;
    const xOf = (n: number) => place(scale, n, left, right);
    const ticks = scale.ticks;
    const first = ticks[0]!;
    const last = ticks.at(-1)!;
    const anchorOf = (t: Tick): Anchor => (t === first ? 'start' : t === last ? 'end' : 'middle');
    // Every tick's text when each stays 8 clear of the next (the first runs right from its tick, the last left), else the
    // first and the last, else the last alone.
    const apart = (some: Tick[]) => some.every((t, i) => {
      if (i === 0) return true;
      const before = some[i - 1]!;
      return spanOf(xOf(t.n), textWidth(t.text), anchorOf(t))[0] - spanOf(xOf(before.n), textWidth(before.text), anchorOf(before))[1] >= 8;
    });
    const shown = apart(ticks) ? ticks : apart([first, last]) ? [first, last] : [last];
    const body = (
      <>
        {ticks.map((t) => rule(`r${t.text}`, t.n, xOf(t.n), 4, xOf(t.n), bottom))}
        {stacks.flatMap((stack, g) => stack.parts.map((part) => {
          const [a, b] = [xOf(part.from), xOf(part.to)];
          return bar(g, part, Math.min(a, b), 4 + 28 * g + 5, Math.abs(b - a), 18);
        }))}
        {model.groups.map((group, g) => (
          text(`n${g}`, 'chart-name', namesRoom - 6, 4 + 28 * g + 18, fitText(group.name, namesRoom - 8), 'end')
        ))}
        {valuesRoom > 0 ? values.map((v, g) => (v === null ? null
          : text(`v${g}`, 'chart-value', width - 2, 4 + 28 * g + 18, v, 'end'))) : null}
        {shown.map((t) => text(`t${t.text}`, 'chart-tick', xOf(t.n), bottom + 16, t.text, anchorOf(t)))}
      </>
    );
    return { width, height: bottom + 24, body, orient: 'horizontal' };
  }

  const height = 320;
  const [top, bottom] = [18, height - 28];
  const room = tickWidth + 8;
  const yOf = (n: number) => place(scale, n, bottom, top);
  const band = (width - room) / model.groups.length;
  const barWidth = Math.min(band * 0.7, 72);
  const body = (
    <>
      {scale.ticks.map((t) => rule(`r${t.text}`, t.n, room, yOf(t.n), width, yOf(t.n)))}
      {scale.ticks.map((t) => text(`t${t.text}`, 'chart-tick', room - 6, yOf(t.n) + 4, t.text, 'end'))}
      {stacks.flatMap((stack, g) => stack.parts.map((part) => {
        const [a, b] = [yOf(part.from), yOf(part.to)];
        return bar(g, part, room + band * g + (band - barWidth) / 2, Math.min(a, b), barWidth, Math.abs(b - a));
      }))}
      {values.map((v, g) => {
        if (v === null || textWidth(v, true) > band - 4) return null;
        const { above, below } = stacks[g]!;
        // A stack only below zero has its value under it, unless that would run into the names: then it sits on the zero line.
        const onlyBelow = above === 0 && below < 0;
        const y = !onlyBelow ? yOf(above) - 4 : yOf(below) + 14 <= bottom + 6 ? yOf(below) + 14 : yOf(0) - 4;
        return text(`v${g}`, 'chart-value', room + band * (g + 0.5), y, v, 'middle');
      })}
      {model.groups.map((group, g) => (
        text(`n${g}`, 'chart-name', room + band * (g + 0.5), height - 8, fitText(group.name, band - 6), 'middle')
      ))}
    </>
  );
  return { width, height, body, orient: 'vertical' };
}

/**
 * Which groups of a line chart are named: the last always, anchored at its end; before it every `k`th from the first (the
 * first anchored at its start, the others at their middle), `k` the smallest that keeps each name 8 clear of the next.
 * A name that would run into the last is left out. Each is fitted to `NAME_ROOM`.
 */
function lineNames(names: string[], xs: number[], width: number) {
  const fitted = names.map((name) => fitText(name, NAME_ROOM));
  const count = names.length;
  type Shown = { g: number; anchor: Anchor; from: number; to: number };
  const shownAt = (g: number, anchor: Anchor): Shown => {
    const [from, to] = spanOf(xs[g]!, textWidth(fitted[g]!), anchor);
    return { g, anchor, from, to };
  };
  const named = (shown: Shown[]) => shown.map((s) => ({ g: s.g, anchor: s.anchor, text: fitted[s.g]! }));
  if (count === 1) return named([shownAt(0, 'middle')]);
  const last = shownAt(count - 1, 'end');
  for (let k = 1; k < count; k++) {
    const shown: Shown[] = [];
    for (let g = 0; g < count - 1; g += k) {
      const one = shownAt(g, g === 0 ? 'start' : 'middle');
      if (one.from >= 0 && one.to + 8 <= last.from) shown.push(one);
    }
    if (shown.every((s, i) => i === 0 || s.from - shown[i - 1]!.to >= 8)) return named([...shown, last]);
  }
  return named([last]);
}

function lineDrawing(model: SeriesModel, width: number, narrow: boolean): Drawing {
  const height = narrow ? 240 : 320;
  const [top, bottom] = [18, height - 28];
  const scale = scaleFor(model.series.flatMap((s) => s.values.flatMap((v) => (v ? [v.n] : []))), model.whole, true);
  const tickWidth = widest(scale.ticks.map((t) => t.text));
  // Ticks too wide for a room of their own are written inside the drawing, over their lines.
  const within = tickWidth + 8 > (width * 2) / 5;
  const room = within ? 0 : tickWidth + 8;
  const yOf = (n: number) => place(scale, n, bottom, top);
  const [left, right] = [room + 8, width - 12];
  const count = model.groups.length;
  const xs = model.groups.map((_, g) => (count === 1 ? (left + right) / 2 : left + (g * (right - left)) / (count - 1)));
  const names = lineNames(model.groups.map((g) => g.name), xs, width);
  const body = (
    <>
      {scale.ticks.map((t) => rule(`r${t.text}`, t.n, room, yOf(t.n), width, yOf(t.n)))}
      {within ? null : scale.ticks.map((t) => text(`t${t.text}`, 'chart-tick', room - 6, yOf(t.n) + 4, t.text, 'end'))}
      {model.series.map((series, s) => {
        let joined = false;
        const strokes: string[] = [];
        series.values.forEach((v, g) => {
          if (v) strokes.push(`${joined ? 'L' : 'M'}${at(xs[g]!)} ${at(yOf(v.n))}`);
          joined = v !== null;
        });
        return strokes.length === 0 ? null : <path key={`l${s}`} className="chart-line" data-series={s} d={strokes.join(' ')} fill="none" stroke={colourOf(s)} strokeWidth={2} strokeLinejoin="round" />;
      })}
      {model.series.map((series, s) => series.values.map((v, g) => (v
        ? marker(`m${s}-${g}`, MARKERS[s % MARKERS.length]!, xs[g]!, yOf(v.n), colourOf(s), s) : null)))}
      {names.map((n) => text(`n${n.g}`, 'chart-name', xs[n.g]!, height - 8, n.text, n.anchor))}
      {/* Ticks inside the drawing go over the lines and markers, with a halo of the paper, so no mark hides a digit. */}
      {within ? scale.ticks.map((t) => text(`t${t.text}`, 'chart-tick chart-halo', 4, yOf(t.n) - 4, t.text)) : null}
    </>
  );
  return { width, height, body };
}

function pieDrawing(model: PieModel, width: number, narrow: boolean): Drawing {
  const r = narrow ? 100 : 120;
  const [cx, cy] = [width / 2, 4 + r];
  const total = model.slices.reduce((sum, s) => sum + s.value.n, 0);
  const drawn = model.slices.map((slice, s) => ({ s, n: slice.value.n })).filter((d) => d.n > 0);
  let angle = 0;
  const point = (a: number) => `${at(cx + r * Math.sin(a))} ${at(cy - r * Math.cos(a))}`;
  const body = drawn.length === 1
    ? <circle className="chart-slice" data-series={drawn[0]!.s} cx={at(cx)} cy={at(cy)} r={r} fill={colourOf(drawn[0]!.s)} />
    : drawn.map(({ s, n }) => {
      const from = angle;
      angle += (n / total) * 2 * Math.PI;
      const large = angle - from > Math.PI ? 1 : 0;
      return <path key={s} className="chart-slice" data-series={s} fill={colourOf(s)} d={`M${at(cx)} ${at(cy)} L${point(from)} A${r} ${r} 0 ${large} 1 ${point(angle)} Z`} />;
    });
  return { width, height: 2 * r + 8, body };
}

function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="chart-legend">
      {items.map((item, i) => (
        <li key={i}>
          <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
            {item.marker
              ? marker('m', item.marker, 7, 7, item.colour)
              : <rect x={1} y={1} width={12} height={12} fill={item.colour} />}
          </svg>
          <span>{item.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** The drawing of a chart that is drawn, and how many of its places could not be worked out. */
function drawingOf(model: Exclude<ChartModel, { kind: 'none' }>, narrow: boolean) {
  const width = narrow ? NARROW : WIDE;
  unplaced = 0;
  const drawing = model.kind === 'pie' ? pieDrawing(model, width, narrow)
    : model.kind === 'bar' ? barDrawing(model, width, narrow) : lineDrawing(model, width, narrow);
  return { drawing, unplaced };
}

/**
 * Whether the box `room` (whose width is the room the chart has, whatever is drawn in it) is too small for the wide
 * drawing: null until it has been measured, and always where the browser can't watch a box's size. Measured before the
 * first paint, then again each time the box's width changes; the answer changes, and the chart is drawn again, only
 * when the width crosses the room the wide drawing needs.
 */
function useTooSmall(room: RefObject<HTMLDivElement | null>, watching: boolean): boolean | null {
  const [tooSmall, setTooSmall] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const box = room.current;
    if (!watching || !box || typeof ResizeObserver !== 'function') return;
    // A box with no width is not laid out (not shown yet): it says nothing about the room.
    const measure = (width: number) => { if (width > 0) setTooSmall(width < WIDE_ROOM); };
    measure(box.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) measure(last.contentRect.width);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [room, watching]);
  return tooSmall;
}

/**
 * A chart, drawn narrow (296 units wide, bars lying down) when the room it has is under what the wide drawing needs: on
 * a phone from the first draw, and wherever the box it is in is measured too small. `narrow` draws it narrow whatever
 * the room (a home page tile).
 */
export function ChartView({ model, name, narrow: forced = false }: { model: ChartModel; name: string; narrow?: boolean }) {
  const id = useId();
  const room = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const tooSmall = useTooSmall(room, model.kind !== 'none');
  const narrow = forced || phone || tooSmall === true;
  const drawn = model.kind === 'none' ? null : drawingOf(model, narrow);
  const lost = drawn?.unplaced ?? 0;
  useEffect(() => {
    if (lost > 0) console.error(`The chart "${name}" has ${lost} ${lost === 1 ? 'place' : 'places'} that could not be worked out, drawn at 0.`);
  }, [lost, name]);
  if (model.kind === 'none') return model.reason === null ? null : <p className="chart-none">{model.reason}</p>;
  const { drawing } = drawn!;
  const legend: LegendItem[] | null = model.kind === 'pie'
    ? model.slices.map((slice, s) => ({ name: slice.value.text === null ? slice.name : `${slice.name}: ${slice.value.text}`, colour: colourOf(s) }))
    : model.legend ? model.series.map((series, s) => ({ name: series.name, colour: colourOf(s), marker: model.kind === 'line' ? MARKERS[s % MARKERS.length] : undefined }))
      : null;
  return (
    <div ref={room} className="chart-room">
      <figure className="chart">
        <svg role="img" aria-labelledby={`${id}-title`} aria-describedby={`${id}-desc`} className="chart-svg" data-chart={model.kind}
          data-orient={drawing.orient} viewBox={`0 0 ${drawing.width} ${drawing.height}`} width={drawing.width} height={drawing.height}
          fontSize={CHART_FONT}>
          <title id={`${id}-title`}>{`${name}, ${KIND_NAMES[model.kind]}`}</title>
          <desc id={`${id}-desc`}>{model.description}</desc>
          <g aria-hidden="true">{drawing.body}</g>
        </svg>
        {legend ? <Legend items={legend} /> : null}
        {model.notes.map((note, i) => <p key={i} className="chart-note">{note}</p>)}
      </figure>
    </div>
  );
}
