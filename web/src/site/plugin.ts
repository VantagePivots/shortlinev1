import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { PLANS } from '../../../shared/src/plans';
import { SUPPORT_EMAIL, readLegal } from '../../../shared/src/site';
import { FONT_FILES, fontCss, headLinks } from './fonts';
import { ROBOTS, SITE_PATHS, sitePage, type SitePath } from './pages';

// Serves the four public pages in development and in preview, and writes them in a build, beside the app's own entry
// (`app.html`). The shared figures are imported by their paths: a configuration file's imports are bundled before the
// workspace's own package names resolve.

/** The address as a page of the site, or null: `/pricing` and `/pricing/` are the pricing page. */
export function sitePathOf(pathname: string): SitePath | null {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return (SITE_PATHS as readonly string[]).includes(path) ? (path as SitePath) : null;
}

/** Whether an address is the app's to draw: not a page of the site, not `/api/`, not a file, not one of Vite's own. */
export function isAppAddress(pathname: string): boolean {
  if (!pathname.startsWith('/') || sitePathOf(pathname) !== null) return false;
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  if (pathname.startsWith('/@') || pathname.startsWith('/__') || pathname.startsWith('/node_modules/')) return false;
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !last.includes('.');
}

/** The files a page is made from, read again for each page so an edit shows on the next load. */
const fileAt = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function pageOf(path: SitePath): string {
  return sitePage(path, {
    plans: PLANS, supportEmail: SUPPORT_EMAIL,
    terms: readLegal(fileAt('../../../shared/legal/terms.txt')),
    privacy: readLegal(fileAt('../../../shared/legal/privacy.txt')),
    css: fileAt('./site.css'),
  });
}

/** Where a build writes each page. */
const FILE_OF: Record<SitePath, string> = { '/': 'index.html', '/pricing': 'pricing/index.html', '/terms': 'terms/index.html', '/privacy': 'privacy/index.html' };

const requireFrom = createRequire(import.meta.url);
/** A font file's bytes, from the font package that holds it. */
const fontBytes = (name: string): Buffer | null => {
  const font = FONT_FILES.find((f) => f.file === name);
  return font ? readFileSync(requireFrom.resolve(font.from)) : null;
};

const serveSite: Connect.NextHandleFunction = (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const url = new URL(req.url ?? '/', 'http://site');
  const answer = (type: string, body: string) => {
    res.statusCode = 200;
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const page = sitePathOf(url.pathname);
  if (page) return answer('text/html; charset=utf-8', pageOf(page));
  const font = url.pathname.startsWith('/fonts/') ? fontBytes(url.pathname.slice('/fonts/'.length)) : null;
  if (font) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'font/woff2');
    res.setHeader('Content-Length', font.length);
    res.end(req.method === 'HEAD' ? undefined : font);
    return;
  }
  if (url.pathname === '/robots.txt') return answer('text/plain; charset=utf-8', ROBOTS);
  if (isAppAddress(url.pathname) && (req.headers.accept ?? '').includes('text/html')) req.url = '/app.html';
  next();
};

/** Serves the four pages in development and writes them in a build, beside the app. */
export function sitePlugin(): Plugin {
  return {
    name: 'tabulary-site',
    config: (config) => ({
      appType: 'mpa',
      build: { rolldownOptions: { input: resolve(config.root ?? process.cwd(), 'app.html') } },
    }),
    configureServer(server) {
      server.middlewares.use(serveSite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveSite);
    },
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => html.replace('</head>', `${headLinks()}\n<style>\n${fontCss()}\n</style>\n</head>`),
    },
    generateBundle() {
      for (const font of FONT_FILES) this.emitFile({ type: 'asset', fileName: `fonts/${font.file}`, source: readFileSync(requireFrom.resolve(font.from)) });
      for (const path of SITE_PATHS) this.emitFile({ type: 'asset', fileName: FILE_OF[path], source: pageOf(path) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: ROBOTS });
    },
  };
}
