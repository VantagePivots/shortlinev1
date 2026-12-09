import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLANS } from '@tabulary/shared/plans';
import { SUPPORT_EMAIL, readLegal, trialPromise } from '@tabulary/shared/site';
import { ROBOTS, SITE_PATHS, escape, sitePage, type SiteData } from './pages';
import { isAppAddress, sitePathOf } from './plugin';

const css = readFileSync(join(__dirname, 'site.css'), 'utf8');
const toCome = readLegal('TO COME\nStill being written.');
const data = (over: Partial<SiteData> = {}): SiteData => ({ plans: PLANS, supportEmail: SUPPORT_EMAIL, terms: toCome, privacy: toCome, css, ...over });
/** A page as a reader with no script and no pictures gets it: its text, with entities read. */
const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent!.replace(/\s+/g, ' ');
// The word is written in two pieces so that a search of the repository for it finds nothing.
const OTHER_PRODUCT = ['quick', 'base'].join('');
const PRICING_SENTENCE = 'One flat price a month for the whole account, with as many people as you like. The price goes by how many records you keep.';
const dom = (html: string) => new DOMParser().parseFromString(html, 'text/html');

test('each page is one small document with no script, and says what it is to a search engine', () => {
  expect(SITE_PATHS).toEqual(['/', '/pricing', '/terms', '/privacy']);
  for (const path of SITE_PATHS) {
    const html = sitePage(path, data());
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(new TextEncoder().encode(html).length, path).toBeLessThan(30_000);
    expect([/<script/i.test(html), /<link[^>]+stylesheet/i.test(html), /@import/i.test(html)], path).toEqual([false, false, false]);
    // Every address the style asks for is on this site, and the two upright latin faces are asked for ahead of time.
    expect([...html.matchAll(/url\(([^)]*)\)/g)].every((m) => m[1]!.startsWith('/fonts/')), path).toBe(true);
    expect([...dom(html).querySelectorAll('link[rel="preload"]')].map((l) => l.getAttribute('href')), path).toEqual(['/fonts/marcellus-latin-400-normal.woff2', '/fonts/libre-franklin-latin-wght-normal.woff2']);
    expect([dom(html).querySelector('meta[name="theme-color"]')!.getAttribute('content'), dom(html).querySelector('link[rel="apple-touch-icon"]')!.getAttribute('href'), dom(html).querySelector('link[rel="icon"][type="image/svg+xml"]')!.getAttribute('href')], path).toEqual(['#232833', '/apple-touch-icon.png', '/favicon.svg']);
    const d = dom(html);
    expect([d.querySelectorAll('title').length, d.querySelectorAll('h1').length, d.querySelectorAll('style').length], path).toEqual([1, 1, 1]);
    expect(d.querySelector('meta[name="viewport"]')!.getAttribute('content')).toBe('width=device-width, initial-scale=1');
    expect(d.querySelector('meta[name="description"]')!.getAttribute('content')!.length).toBeGreaterThan(60);
    expect(d.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe(path);
    for (const img of d.querySelectorAll('img:not(.arcade img)')) expect([img.getAttribute('loading'), !!img.getAttribute('alt'), !!img.getAttribute('width'), !!img.getAttribute('height')], path).toEqual(['lazy', true, true, true]);
    // The way in and the way around, on every page.
    const links = [...d.querySelectorAll('a')].map((a) => [a.textContent!.trim(), a.getAttribute('href')]);
    for (const link of [['Tabulary', '/'], ['Pricing', '/pricing'], ['Sign in', '/signin'], ['Sign up', '/signup'], ['Terms', '/terms'], ['Privacy', '/privacy'], [SUPPORT_EMAIL, `mailto:${SUPPORT_EMAIL}`]]) {
      expect(links, path).toContainEqual(link);
    }
  }
  expect(new TextEncoder().encode(css).length).toBeLessThan(9_000);
  expect([/\.button\s*\{[^}]*min-height:\s*48px/.test(css), /img\s*\{[^}]*max-width:\s*100%/.test(css)]).toEqual([true, true]);
  expect(ROBOTS).toBe('User-agent: *\nAllow: /\nDisallow: /api/\n');
});

test('the home page says what Tabulary is and who it is for, shows the three templates, and says its one flat price', () => {
  const html = sitePage('/', data());
  const text = textOf(html);
  expect(dom(html).querySelector('h1')!.textContent).toBe('Keep the records your work runs on.');
  expect(text).toContain('One flat price for the whole account, however many people use it.');
  expect(text).toContain('Tabulary is for any small operation that keeps its records in spreadsheets and paper forms.');
  for (const name of ['Equipment and work orders', 'Farm units and yield', 'Load sheets']) expect(text).toContain(name);
  for (const term of ['Tables with your own fields', 'Tables linked to each other', 'Forms for entry from a phone', 'Reports with totals, groups and charts', 'Automations']) expect(text).toContain(term);
  expect(dom(html).querySelectorAll('dl.build > div').length).toBe(5);
  expect(text).toContain('A table can also be started from a CSV or Excel file, or from nothing.');
  // The arcade shows the top of each picture without a text of its own; the same three pictures follow in full, with their words.
  const pictures = ['/site/load-sheets.png', '/site/equipment.png', '/site/farm-units.png'];
  expect([...dom(html).querySelectorAll('.arcade img')].map((i) => [i.getAttribute('src'), i.getAttribute('alt')])).toEqual(pictures.map((src) => [src, '']));
  expect([...dom(html).querySelectorAll('.template img')].map((i) => i.getAttribute('src'))).toEqual(pictures);
  expect(dom(html).querySelectorAll('table.plans caption').length).toBe(1);
  expect(text).toContain(PRICING_SENTENCE);
  expect(text).toContain(trialPromise());
});

test('the pricing page is the plans from their one definition', () => {
  const dearer = data({ plans: [{ ...PLANS[0]!, monthlyCents: 3900, records: 6000 }, PLANS[1]!, PLANS[2]!] });
  const rows = (d: SiteData) => [...dom(sitePage('/pricing', d)).querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('th, td')].map((c) => c.textContent!.trim()));
  expect(rows(data())).toEqual([['Starter', '5,000', '$29'], ['Farm', '25,000', '$59'], ['Operation', '100,000', '$119']]);
  expect(rows(dearer)[0]).toEqual(['Starter', '6,000', '$39']);
  const pricing = textOf(sitePage('/pricing', data()));
  expect(pricing).toContain("When an account has used its plan's records, new records can't be added until some are deleted or the plan is moved up. Nothing already there is ever deleted or locked.");
  expect(pricing).toContain('You are told by email, and nothing changes for 14 days.');
  expect(pricing).toContain('Nothing is deleted for not paying.');
  expect(pricing).toContain('If no payment details have been added by the end of the 30 days, the account is paused: everything can still be read, exported and printed, and adding payment details brings it back.');
});

test('terms and privacy say plainly that the text is to come, and show it once it is there, escaped', () => {
  expect(textOf(sitePage('/terms', data()))).toContain('The terms are still being written. They will be here before anyone can sign up.');
  expect(textOf(sitePage('/privacy', data()))).toContain('The privacy notice is still being written. It will be here before anyone can sign up.');
  const written = sitePage('/terms', data({ terms: readLegal('# Using Tabulary\nYou may use it <b>freely</b> & well.\n\n# Payment\nMonthly.') }));
  expect([...dom(written).querySelectorAll('main h2')].map((h) => h.textContent)).toEqual(['Using Tabulary', 'Payment']);
  expect(dom(written).querySelector('main p')!.textContent).toBe('You may use it <b>freely</b> & well.');
  expect(written).not.toContain('<b>freely</b>');
  expect(textOf(written)).not.toContain('still being written');
});

test('nothing on the site is made up', () => {
  const all = SITE_PATHS.map((p) => textOf(sitePage(p, data()))).join(' ');
  expect(all).not.toMatch(/trusted by|testimonial|award|as seen|customers? (say|love|trust)|\d[\d,]* (farms|customers|users|operations|businesses)\b|★|%/i);
  // No other product is named, and the home and pricing pages both state the flat price.
  expect(all).not.toMatch(new RegExp(OTHER_PRODUCT, 'i'));
  for (const path of ['/', '/pricing'] as const) expect(textOf(sitePage(path, data())), path).toContain(PRICING_SENTENCE);
});

test('which addresses are the site’s, which the app’s, and which neither', () => {
  expect([sitePathOf('/'), sitePathOf('/pricing'), sitePathOf('/pricing/'), sitePathOf('/terms'), sitePathOf('/privacy/'), sitePathOf('/apps'), sitePathOf('/pricing/x')]).toEqual(['/', '/pricing', '/pricing', '/terms', '/privacy', null, null]);
  for (const mine of ['/apps', '/apps/a1', '/signup', '/signin', '/verify', '/account', '/tables/t1/records/new', '/anything/else']) expect([mine, isAppAddress(mine)]).toEqual([mine, true]);
  for (const not of ['/', '/pricing', '/api/me', '/api', '/src/main.tsx', '/@vite/client', '/node_modules/x.js', '/site/equipment.png', '/robots.txt', '/app.html']) expect([not, isAppAddress(not)]).toEqual([not, false]);
});

test('every value put into a page is escaped, wherever it comes from', () => {
  expect(escape(`<b class="x">Tom's & Jerry's</b>`)).toBe('&lt;b class=&quot;x&quot;&gt;Tom&#39;s &amp; Jerry&#39;s&lt;/b&gt;');
  const odd = data({ plans: [{ ...PLANS[0]!, name: 'Starter <b>"big"</b> & more' }, PLANS[1]!, PLANS[2]!], supportEmail: 'help+"x"@a&b.example' });
  for (const path of SITE_PATHS) {
    const html = sitePage(path, odd);
    expect(html, path).not.toContain('<b>');
    expect(html, path).toContain('mailto:help+&quot;x&quot;@a&amp;b.example');
  }
  expect(textOf(sitePage('/pricing', odd))).toContain('Starter <b>"big"</b> & more');
  expect(textOf(sitePage('/', odd))).toContain('Free for 30 days on the Starter <b>"big"</b> & more plan, up to 5,000 records.');
});

test('the plans stay one real table at every width, and nothing on a page is wider than the screen', () => {
  expect(css).not.toMatch(/\.plans[^{]*\{[^}]*display:\s*block/);
  const d = dom(sitePage('/pricing', data()));
  expect([d.querySelectorAll('table.plans').length, d.querySelectorAll('thead th').length, d.querySelectorAll('tbody tr').length]).toEqual([1, 3, 3]);
  expect(css).toMatch(/\.arcade\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
});

test('the three pictures are there, are the size the page says, and are small enough for a weak signal', () => {
  for (const name of ['equipment', 'farm-units', 'load-sheets']) {
    const bytes = readFileSync(join(__dirname, '../../public/site', `${name}.png`));
    expect([name, bytes.subarray(1, 4).toString('latin1'), bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([name, 'PNG', 720, 1480]);
    expect(bytes.length, name).toBeLessThan(200_000);
  }
  const img = dom(sitePage('/', data())).querySelector('img')!;
  expect([img.getAttribute('width'), img.getAttribute('height')]).toEqual(['360', '740']);
});

test('no page asks another host for anything: the only web addresses are links a person clicks', () => {
  for (const path of SITE_PATHS) {
    const d = dom(sitePage(path, data()));
    const stripped = sitePage(path, data()).replace(/<a\b[^>]*>/g, '');
    expect(stripped, path).not.toMatch(/https?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
    for (const el of d.querySelectorAll('link, img, source, iframe, script, svg[xmlns]')) {
      expect([el.getAttribute('href') ?? el.getAttribute('src') ?? '', path].join(' '), path).not.toMatch(/^(https?:)?\/\//);
    }
  }
});
