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
