import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLANS } from '@shortline/shared/plans';
import { COMPARE_PEOPLE, SEAT_PRICE, SUPPORT_EMAIL, compareLines, readLegal, trialPromise } from '@shortline/shared/site';
import { ROBOTS, SITE_PATHS, escape, sitePage, type SiteData } from './pages';
import { isAppAddress, sitePathOf } from './plugin';

const css = readFileSync(join(__dirname, 'site.css'), 'utf8');
const toCome = readLegal('TO COME\nStill being written.');
const data = (over: Partial<SiteData> = {}): SiteData => ({ plans: PLANS, seat: SEAT_PRICE, people: COMPARE_PEOPLE, supportEmail: SUPPORT_EMAIL, terms: toCome, privacy: toCome, css, ...over });
/** A page as a reader with no script and no pictures gets it: its text, with entities read. */
const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent!.replace(/\s+/g, ' ');
const dom = (html: string) => new DOMParser().parseFromString(html, 'text/html');

test('each page is one small document with no script, and says what it is to a search engine', () => {
  expect(SITE_PATHS).toEqual(['/', '/pricing', '/terms', '/privacy']);
  for (const path of SITE_PATHS) {
    const html = sitePage(path, data());
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(new TextEncoder().encode(html).length, path).toBeLessThan(30_000);
    expect([/<script/i.test(html), /<link[^>]+stylesheet/i.test(html), /@import|url\(|@font-face/i.test(html)], path).toEqual([false, false, false]);
    const d = dom(html);
    expect([d.querySelectorAll('title').length, d.querySelectorAll('h1').length, d.querySelectorAll('style').length], path).toEqual([1, 1, 1]);
    expect(d.querySelector('meta[name="viewport"]')!.getAttribute('content')).toBe('width=device-width, initial-scale=1');
    expect(d.querySelector('meta[name="description"]')!.getAttribute('content')!.length).toBeGreaterThan(60);
    expect(d.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe(path);
    for (const img of d.querySelectorAll('img')) expect([img.getAttribute('loading'), !!img.getAttribute('alt'), !!img.getAttribute('width'), !!img.getAttribute('height')], path).toEqual(['lazy', true, true, true]);
    // The way in and the way around, on every page.
    const links = [...d.querySelectorAll('a')].map((a) => [a.textContent!.trim(), a.getAttribute('href')]);
    for (const link of [['Shortline', '/'], ['Pricing', '/pricing'], ['Sign in', '/signin'], ['Sign up', '/signup'], ['Terms', '/terms'], ['Privacy', '/privacy'], [SUPPORT_EMAIL, `mailto:${SUPPORT_EMAIL}`]]) {
      expect(links, path).toContainEqual(link);
    }
  }
  expect(new TextEncoder().encode(css).length).toBeLessThan(8_000);
  expect([/\.button\s*\{[^}]*min-height:\s*48px/.test(css), /img\s*\{[^}]*max-width:\s*100%/.test(css)]).toEqual([true, true]);
  expect(ROBOTS).toBe('User-agent: *\nAllow: /\nDisallow: /api/\n');
});

test('the home page says what Shortline is and who it is for, shows the three templates, and sets its price beside paying by the seat', () => {
  const html = sitePage('/', data());
  const text = textOf(html);
  expect(dom(html).querySelector('h1')!.textContent).toBe('Tables, forms and reports for your operation, at one flat price');
  expect(text).toContain('Shortline is an app builder for farms and ag businesses.');
  expect(text).toContain('There is no code to write and no charge for each person.');
  for (const name of ['Equipment and work orders', 'Farm units and yield', 'Load sheets']) expect(text).toContain(name);
  expect([...dom(html).querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/site/equipment.png', '/site/farm-units.png', '/site/load-sheets.png']);
  const lines = compareLines(12);
  for (const line of [lines.listed, lines.sum, lines.flat, lines.source]) expect(text).toContain(line);
  expect(text).toContain('12 × $35 = $420 a month');
  expect(dom(html).querySelector(`a[href="${SEAT_PRICE.source}"]`)).not.toBeNull();
  expect(text).toContain(trialPromise());
});

test('the arithmetic is worked from the figures, wherever they are changed; the pricing page is the plans from their one definition', () => {
  const dearer = data({ people: 10, seat: { ...SEAT_PRICE, centsPerSeat: 4000, checked: '2027-02-01' }, plans: [{ ...PLANS[0]!, monthlyCents: 3900, records: 6000 }, PLANS[1]!, PLANS[2]!] });
  const home = textOf(sitePage('/', dearer));
  expect(home).toContain('For 10 people that is 10 × $40 = $400 a month.');
  expect(home).toContain("Shortline's Starter plan is $39 a month for everyone, for up to 6,000 records.");
  expect(home).toContain('on 2027-02-01');
  expect(home).not.toContain('$420');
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
  const written = sitePage('/terms', data({ terms: readLegal('# Using Shortline\nYou may use it <b>freely</b> & well.\n\n# Payment\nMonthly.') }));
  expect([...dom(written).querySelectorAll('main h2')].map((h) => h.textContent)).toEqual(['Using Shortline', 'Payment']);
  expect(dom(written).querySelector('main p')!.textContent).toBe('You may use it <b>freely</b> & well.');
  expect(written).not.toContain('<b>freely</b>');
  expect(textOf(written)).not.toContain('still being written');
});

test('nothing on the site is made up', () => {
  const all = SITE_PATHS.map((p) => textOf(sitePage(p, data()))).join(' ');
  expect(all).not.toMatch(/trusted by|testimonial|award|as seen|customers? (say|love|trust)|\d[\d,]* (farms|customers|users|operations|businesses)\b|★|%/i);
  // The only other product named is the one whose listed price is cited, and it is named with its source and day.
  expect(all.match(/Quickbase/g)!.length).toBe(3);
  expect(all).toContain('quickbase.com/plans-and-pricing on 2026-12-07');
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
  expect(textOf(sitePage('/', odd))).toContain('Shortline\'s Starter <b>"big"</b> & more plan is $29 a month');
});

test('the plans stack into one block a plan on a narrow phone, and nothing on a page is wider than the screen', () => {
  const narrow = css.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
  expect(narrow).toMatch(/\.plans (tr|tbody|td)[^{]*\{[^}]*display:\s*block/);
  expect(narrow).toMatch(/\.plans thead[^{]*\{[^}]*(position:\s*absolute|display:\s*none)/);
  const cells = [...dom(sitePage('/pricing', data())).querySelectorAll('tbody td')].map((td) => td.getAttribute('data-label'));
  expect(cells).toEqual(['Records', 'A month', 'Records', 'A month', 'Records', 'A month']);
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
