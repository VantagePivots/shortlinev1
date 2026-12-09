import { TRIAL_DAYS, TRIAL_PLAN, priceText, type Plan } from '../../../shared/src/plans';
import { trialPromise, type LegalText } from '../../../shared/src/site';
import { MARK_BOX, MARK_PATH } from './brand';
import { HOME, LEGAL, NAV, PRICING, SITE_NAME } from './copy';
import { fontCss, headLinks } from './fonts';

// The four public pages, each a whole HTML document made from strings: no script, its style inside it, and every value
// put into it escaped. Nothing here reads a file or the clock; the plugin gives each page what it shows.

export type SitePath = '/' | '/pricing' | '/terms' | '/privacy';
export const SITE_PATHS: readonly SitePath[] = ['/', '/pricing', '/terms', '/privacy'];

export interface SiteData { plans: readonly Plan[]; supportEmail: string; terms: LegalText; privacy: LegalText; css: string }

/** `robots.txt`: everything may be read but `/api/`. */
export const ROBOTS = 'User-agent: *\nAllow: /\nDisallow: /api/\n';

/** Text made safe to put between tags or inside a quoted attribute. */
export function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const num = (n: number) => n.toLocaleString('en-US');
const p = (text: string, cls?: string) => `<p${cls ? ` class="${cls}"` : ''}>${escape(text)}</p>`;
const link = (href: string, text: string, cls?: string, current?: boolean) => `<a href="${escape(href)}"${cls ? ` class="${cls}"` : ''}${current ? ' aria-current="page"' : ''}>${escape(text)}</a>`;

/** The plan a trial runs on, as these figures have it. */
function trialPlan(plans: readonly Plan[]): Plan {
  const plan = plans.find((each) => each.id === TRIAL_PLAN);
  if (!plan) throw new Error(`No plan ${TRIAL_PLAN}`);
  return plan;
}

const MARK = `<svg class="mark" viewBox="${MARK_BOX}" width="32" height="24" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="${MARK_PATH}"/></svg>`;

/** The plans as one table: its caption, then a row for each plan, smallest first. */
function plansTable(plans: readonly Plan[]): string {
  const c = PRICING.columns;
  const rows = [...plans].sort((a, b) => a.order - b.order).map((plan) => `<tr><th scope="row">${escape(plan.name)}</th><td>${escape(num(plan.records))}</td><td>${escape(priceText(plan.monthlyCents))}</td></tr>`).join('\n');
  return `<table class="plans">
<caption>${escape(PRICING.caption)}</caption>
<thead><tr><th scope="col">${escape(c.plan)}</th><th scope="col">${escape(c.records)}</th><th scope="col">${escape(c.month)}</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>`;
}

function home(data: SiteData): { hero: string; main: string; description: string } {
  const flat = trialPlan(data.plans);
  const { width, height } = HOME.picture;
  const arches = HOME.templates.map((t) => `<li><img src="${escape(t.picture)}" alt="" width="${width}" height="${height}"></li>`).join('\n');
  const hero = `<section class="hero">
<div class="hero-in">
<h1>${escape(HOME.heading)}</h1>
${p(HOME.lead, 'lead')}
<p class="actions">${link('/signup', NAV.signUp, 'button primary')} ${link('/pricing', HOME.seePricing)}</p>
${p(trialPromise(TRIAL_DAYS, flat), 'trial')}
<ul class="arcade">
${arches}
</ul>
</div>
</section>`;
  const build = HOME.build.map((row) => `<div><dt>${escape(row.term)}</dt><dd>${escape(row.text)}</dd></div>`).join('\n');
  const templates = HOME.templates.map((t) => `<li class="template">
<h3>${escape(t.name)}</h3>
${p(t.text)}
<img src="${escape(t.picture)}" alt="${escape(t.alt)}" width="${width}" height="${height}" loading="lazy">
</li>`).join('\n');
  const main = `<section aria-labelledby="build">
<h2 id="build">${escape(HOME.buildHeading)}</h2>
${p(HOME.buildFor)}
<dl class="build">
${build}
</dl>
</section>
<section aria-labelledby="templates">
<h2 id="templates">${escape(HOME.templatesHeading)}</h2>
${p(HOME.templatesIntro)}
<ul class="templates">
${templates}
</ul>
${p(HOME.templatesAfter)}
</section>
<section aria-labelledby="price">
<h2 id="price">${escape(HOME.priceHeading)}</h2>
${p(PRICING.intro)}
${plansTable(data.plans)}
<p>${link('/pricing', HOME.seePricing)}</p>
</section>`;
  return { hero, main, description: HOME.description };
}

function pricing(data: SiteData): { hero: string; main: string; description: string } {
  const flat = trialPlan(data.plans);
  const main = `<h1>${escape(PRICING.heading)}</h1>
${p(PRICING.intro)}
${plansTable(data.plans)}
${p(trialPromise(TRIAL_DAYS, flat))}
<p class="actions">${link('/signup', NAV.signUp, 'button primary')}</p>
<h2>${escape(PRICING.trialEndHeading)}</h2>
${p(PRICING.trialEnd)}
<h2>${escape(PRICING.capHeading)}</h2>
${p(PRICING.cap)}
<h2>${escape(PRICING.failedHeading)}</h2>
${p(PRICING.failed)}`;
  return { hero: '', main, description: PRICING.intro };
}

function legal(words: (typeof LEGAL)['terms'], text: LegalText): { hero: string; main: string; description: string } {
  const body = text.toCome
    ? p(words.toCome)
    : text.blocks.map((block) => (block.kind === 'heading' ? `<h2>${escape(block.text)}</h2>` : p(block.text))).join('\n');
  return { hero: '', main: `<h1>${escape(words.heading)}</h1>\n${body}`, description: words.description };
}

const TITLES: Record<SitePath, string> = { '/': HOME.title, '/pricing': PRICING.title, '/terms': LEGAL.terms.title, '/privacy': LEGAL.privacy.title };

/** One public page as a whole HTML document: its style inside it, no script, every text escaped. */
export function sitePage(path: SitePath, data: SiteData): string {
  if (/<\/style/i.test(data.css)) throw new Error('The site style cannot hold </style>');
  const { hero, main, description } =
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
${headLinks()}
<style>
${fontCss()}
${data.css}
</style>
</head>
<body class="${path === '/' ? 'home' : 'inner'}${path === '/terms' || path === '/privacy' ? ' prose' : ''}">
<header class="site-header">
<nav aria-label="${escape(SITE_NAME)}">
<a href="/" class="brand"><span class="brand-line">${MARK}<span class="wordmark">${escape(SITE_NAME)}</span></span></a>
<span class="nav-links">${link('/pricing', NAV.pricing, undefined, path === '/pricing')} ${link('/signin', NAV.signIn)} ${link('/signup', NAV.signUp, 'button primary')}</span>
</nav>
</header>
<main>
${hero}
<div class="wrap">
${main}
</div>
</main>
<footer class="site-footer">
<div class="foot">
<p>${link('/terms', NAV.terms)} ${link('/privacy', NAV.privacy)}</p>
<p>${escape(NAV.questions)} ${link(`mailto:${data.supportEmail}`, data.supportEmail)}</p>
</div>
</footer>
</body>
</html>
`;
}
