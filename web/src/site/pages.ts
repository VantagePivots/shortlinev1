import { TRIAL_DAYS, TRIAL_PLAN, priceText, type Plan } from '../../../shared/src/plans';
import { compareLines, trialPromise, type LegalText, type SeatPrice } from '../../../shared/src/site';
import { HOME, LEGAL, NAV, PRICING, SITE_NAME } from './copy';

// The four public pages, each a whole HTML document made from strings: no script, its style inside it, and every value
// put into it escaped. Nothing here reads a file or the clock; the plugin gives each page what it shows.

export type SitePath = '/' | '/pricing' | '/terms' | '/privacy';
export const SITE_PATHS: readonly SitePath[] = ['/', '/pricing', '/terms', '/privacy'];

export interface SiteData { plans: readonly Plan[]; seat: SeatPrice; people: number; supportEmail: string; terms: LegalText; privacy: LegalText; css: string }

/** `robots.txt`: everything may be read but `/api/`. */
export const ROBOTS = 'User-agent: *\nAllow: /\nDisallow: /api/\n';

/** Text made safe to put between tags or inside a quoted attribute. */
export function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const num = (n: number) => n.toLocaleString('en-US');
const p = (text: string, cls?: string) => `<p${cls ? ` class="${cls}"` : ''}>${escape(text)}</p>`;
const link = (href: string, text: string, cls?: string) => `<a href="${escape(href)}"${cls ? ` class="${cls}"` : ''}>${escape(text)}</a>`;

/** The plan a trial runs on, as these figures have it. */
function trialPlan(plans: readonly Plan[]): Plan {
  const plan = plans.find((each) => each.id === TRIAL_PLAN);
  if (!plan) throw new Error(`No plan ${TRIAL_PLAN}`);
  return plan;
}

/** A sentence with the first place it shows `address` made a link to `href`; the whole sentence is the link when it does not show it. */
function sentenceLinking(sentence: string, address: string, href: string): string {
  const at = address === '' ? -1 : sentence.indexOf(address);
  if (at < 0) return link(href, sentence);
  return escape(sentence.slice(0, at)) + link(href, address) + escape(sentence.slice(at + address.length));
}

/** An address as `compareLines` shows it: no scheme, no `www.`, no closing slash. */
const shownAddress = (url: string) => url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

function home(data: SiteData): { main: string; description: string } {
  const flat = trialPlan(data.plans);
  const lines = compareLines(data.people, data.seat, flat);
  const { width, height } = HOME.picture;
  const templates = HOME.templates.map((t) => `<li class="template">
<h3>${escape(t.name)}</h3>
${p(t.text)}
<img src="${escape(t.picture)}" alt="${escape(t.alt)}" width="${width}" height="${height}" loading="lazy">
</li>`).join('\n');
  const main = `<h1>${escape(HOME.heading)}</h1>
${HOME.intro.map((text) => p(text)).join('\n')}
<section aria-labelledby="templates">
<h2 id="templates">${escape(HOME.templatesHeading)}</h2>
<ul class="templates">
${templates}
</ul>
${p(HOME.templatesAfter)}
</section>
<section aria-labelledby="compare">
<h2 id="compare">${escape(HOME.compareHeading)}</h2>
${p(lines.listed)}
${p(lines.sum, 'sum')}
${p(lines.flat, 'sum')}
<p class="source"><small>${sentenceLinking(lines.source, shownAddress(data.seat.source), data.seat.source)}</small></p>
</section>
<section aria-labelledby="try">
<h2 id="try">${escape(HOME.tryHeading)}</h2>
${p(trialPromise(TRIAL_DAYS, flat))}
<p class="actions">${link('/signup', NAV.signUp, 'button primary')} ${link('/pricing', HOME.seePricing)}</p>
</section>`;
  return { main, description: HOME.description };
}

function pricing(data: SiteData): { main: string; description: string } {
  const flat = trialPlan(data.plans);
  const c = PRICING.columns;
  const rows = [...data.plans].sort((a, b) => a.order - b.order).map((plan) => `<tr><th scope="row">${escape(plan.name)}</th><td data-label="${escape(c.records)}">${escape(num(plan.records))}</td><td data-label="${escape(c.month)}">${escape(priceText(plan.monthlyCents))}</td></tr>`).join('\n');
  const main = `<h1>${escape(PRICING.heading)}</h1>
${p(PRICING.intro)}
<table class="plans">
<thead><tr><th scope="col">${escape(c.plan)}</th><th scope="col">${escape(c.records)}</th><th scope="col">${escape(c.month)}</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${p(trialPromise(TRIAL_DAYS, flat))}
<p class="actions">${link('/signup', NAV.signUp, 'button primary')}</p>
<h2>${escape(PRICING.trialEndHeading)}</h2>
${p(PRICING.trialEnd)}
<h2>${escape(PRICING.capHeading)}</h2>
${p(PRICING.cap)}
<h2>${escape(PRICING.failedHeading)}</h2>
${p(PRICING.failed)}`;
  return { main, description: PRICING.intro };
}

function legal(words: (typeof LEGAL)['terms'], text: LegalText): { main: string; description: string } {
  const body = text.toCome
    ? p(words.toCome)
    : text.blocks.map((block) => (block.kind === 'heading' ? `<h2>${escape(block.text)}</h2>` : p(block.text))).join('\n');
  return { main: `<h1>${escape(words.heading)}</h1>\n${body}`, description: words.description };
}

const TITLES: Record<SitePath, string> = { '/': HOME.title, '/pricing': PRICING.title, '/terms': LEGAL.terms.title, '/privacy': LEGAL.privacy.title };

/** One public page as a whole HTML document: its style inside it, no script, every text escaped. */
export function sitePage(path: SitePath, data: SiteData): string {
  if (/<\/style/i.test(data.css)) throw new Error('The site style cannot hold </style>');
  const { main, description } =
    path === '/' ? home(data)
    : path === '/pricing' ? pricing(data)
    : path === '/terms' ? legal(LEGAL.terms, data.terms)
    : legal(LEGAL.privacy, data.privacy);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(TITLES[path])}</title>
<meta name="description" content="${escape(description)}">
<link rel="canonical" href="${escape(path)}">
<link rel="icon" href="data:,">
<style>
${data.css}
</style>
</head>
<body>
<header class="site-header">
<nav aria-label="${escape(SITE_NAME)}">
${link('/', SITE_NAME, 'brand')}
<span class="nav-links">${link('/pricing', NAV.pricing)} ${link('/signin', NAV.signIn)} ${link('/signup', NAV.signUp, 'button primary')}</span>
</nav>
</header>
<main>
${main}
</main>
<footer class="site-footer">
<p>${link('/terms', NAV.terms)} ${link('/privacy', NAV.privacy)}</p>
<p>${escape(NAV.questions)} ${link(`mailto:${data.supportEmail}`, data.supportEmail)}</p>
</footer>
</body>
</html>
`;
}
