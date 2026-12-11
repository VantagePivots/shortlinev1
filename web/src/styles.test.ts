import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const styles = readFileSync(join(__dirname, 'styles.css'), 'utf8');

/** The page's style sheet, put in the document for one test, and the look it gives a control drawn in `html`. */
function drawn(html: string) {
  const sheet = document.createElement('style');
  sheet.textContent = styles;
  document.head.append(sheet);
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.append(host);
  return {
    look: (selector: string) => {
      const style = getComputedStyle(host.querySelector(selector)!);
      return { opacity: style.opacity, cursor: style.cursor };
    },
    done: () => { sheet.remove(); host.remove(); },
  };
}

const held = { opacity: '0.55', cursor: 'not-allowed' };

test('a held button, a held link drawn as a button and a held list or box look held on a page no rule names', () => {
  const page = drawn(`<section class="run-log">
    <button id="again" aria-disabled="true">Run again</button>
    <a id="edit" class="button" href="/x" aria-disabled="true">Edit</a>
    <select id="pick" aria-disabled="true"><option>One</option></select>
    <input id="tick" type="checkbox" aria-disabled="true">
    <button id="free">Older runs</button>
  </section>`);
  try {
    expect(page.look('#again')).toEqual(held);
    expect(page.look('#edit')).toEqual(held);
    expect(page.look('#pick')).toEqual(held);
    expect(page.look('#tick')).toEqual(held);
    expect(page.look('#free')).not.toEqual(held);
  } finally {
    page.done();
  }
});

test('a control that is unavailable for another reason (a tab, a menu item, a plain link) keeps its own look', () => {
  const page = drawn(`<div class="record-form report-design">
    <button id="tab" role="tab" aria-disabled="true">Runs</button>
    <button id="item" role="menuitem" aria-disabled="true">Rename</button>
    <a id="here" href="/x" aria-disabled="true" aria-current="page">This page</a>
  </div>`);
  try {
    for (const id of ['#tab', '#item', '#here']) expect(page.look(id), id).not.toEqual(held);
  } finally {
    page.done();
  }
});

test('the held look is stated once, for no single page', () => {
  const rules = styles.split('}').map((r) => r.trim()).filter((r) => r.includes("aria-disabled='true']") && !r.includes('@media'));
  expect(rules).toHaveLength(1);
  // No selector of it starts at a page's class.
  const selectors = rules[0]!.slice(0, rules[0]!.indexOf('{')).split(',').map((s) => s.trim());
  for (const selector of selectors) expect(selector, selector).not.toMatch(/^\.[\w-]+\s/);
});

test('the print rule for the band that says a role is being seen as is written once', () => {
  expect(styles.match(/@media print \{ \.see-as\b/g)).toHaveLength(1);
});

const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (hex: string) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
const over = (fg: string, alpha: number, bg: string) => `#${rgb(fg).map((c, i) => Math.round(c * alpha + rgb(bg)[i]! * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(styles)?.[1] ?? '';

test('the page colour and the box edge are the ones chosen, and text on the page reaches 4.5:1', () => {
  expect(token('ground')).toBe('#e6e9ee');
  expect(token('rule')).toBe('#c8cdd6');
  expect(styles).toContain('--lift: 0 1px 2px rgba(26,30,39,.07), 0 2px 8px rgba(26,30,39,.06);');
  for (const name of ['ink', 'muted', 'link']) expect(ratio(token(name), token('ground')), name).toBeGreaterThanOrEqual(4.5);
  // The focus ring is not text: it needs 3:1.
  expect(ratio(token('focus'), token('ground'))).toBeGreaterThanOrEqual(3);
});

test('every text colour on the dark side column reaches 4.5:1 on its background', () => {
  const dusk = token('dusk');
  const here = over('#e3b35a', 0.14, dusk);
  const hover = over('#ffffff', 0.06, dusk);
  const pairs: [string, string][] = [
    ['#e8eaee', dusk], ['#a9b0bc', dusk], ['#ffffff', dusk], ['#ffffff', here], ['#e8eaee', hover], ['#a9b0bc', hover],
  ];
  for (const [fg, bg] of pairs) expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
});

test('the boxes carry the lift and print carries none', () => {
  expect(styles).toMatch(/\.panel-body, [^{]*\.tile[^{]*\{ box-shadow: var\(--lift\); \}/);
  expect(styles).toMatch(/@media print \{\s*\*, \*::before, \*::after \{ box-shadow: none !important; \}/);
  // The Build page's boxes carry it; a chart, drawn inside a tile or a page, has no frame or shadow of its own.
  const lifted = styles.match(/\.panel-body, [^{]*\.tile[^{]*(?=\{ box-shadow: var\(--lift\); \})/)![0];
  expect(lifted).toMatch(/\.build-box\b/);
  expect(lifted).not.toMatch(/\.chart\b/);
  expect(lifted).not.toMatch(/\.chart-none\b/);
});
