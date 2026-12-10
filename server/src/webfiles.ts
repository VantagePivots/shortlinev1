// The web app's built files, given by the server itself when WEB_DIR names them: a file, a folder's own page, and the app's
// page for any other address (the app draws its own screens, such as /apps and /account). A host that has a proxy in
// front does the same through the proxy (deploy/Caddyfile) and leaves WEB_DIR unset; one with only a tunnel in front has
// no other way to show the app. Only a read is answered, and nothing outside the folder is ever given.
import { realpathSync, statSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';

const gzipped = promisify(gzip);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const SQUEEZABLE = new Set(['.html', '.js', '.css', '.svg', '.txt', '.json', '.webmanifest']);
const MIN_SQUEEZE_BYTES = 1024;
const YEAR_SECONDS = 31536000;

/** The file a request's path is for, or null when nothing is to be given: not a path inside the folder, or a name with an extension that is not there. */
async function find(root: string, rawPath: string): Promise<string | null> {
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (path.includes('\0') || path.includes('\\')) return null;
  const parts = path.split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '.' || p === '..')) return null;
  const inside = async (candidate: string): Promise<string | null> => {
    const real = await realpath(candidate).catch(() => null);
    return real !== null && (real === root || real.startsWith(root + sep)) ? real : null;
  };
  const wanted = join(root, ...parts);
  const found = await stat(wanted).catch(() => null);
  if (found?.isFile()) return inside(wanted);
  if (found?.isDirectory()) {
    const page = join(wanted, 'index.html');
    if ((await stat(page).catch(() => null))?.isFile()) return inside(page);
  }
  // A name that is a file's (it has an extension) and is not there is not the app's.
  if (found === null && extname(parts.at(-1) ?? '') !== '') return null;
  return inside(join(root, 'app.html'));
}

/**
 * The handler of a read that no route took: the web app's file for it, or null when this server gives none (the caller
 * then answers as it always has). `https` adds Strict-Transport-Security.
 */
export function webFiles(dir: string, https: boolean): (req: FastifyRequest, reply: FastifyReply) => Promise<boolean> {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`WEB_DIR is not a folder: ${dir}`);
  const root = realpathSync(dir);
  const squeezed = new Map<string, Buffer>();
  return async (req, reply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const path = req.url.split('?')[0]!;
    if (path === '/api' || path.startsWith('/api/')) return false;
    const file = await find(root, path);
    if (file === null) return false;
    const info = await stat(file);
    const ext = extname(file);
    let body: Buffer<ArrayBufferLike> = await readFile(file);
    reply.type(TYPES[ext] ?? 'application/octet-stream');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    if (https) reply.header('Strict-Transport-Security', `max-age=${YEAR_SECONDS}`);
    reply.header('Cache-Control', file.startsWith(join(root, 'assets') + sep) ? `public, max-age=${YEAR_SECONDS}, immutable` : 'no-cache');
    if (SQUEEZABLE.has(ext)) {
      reply.header('Vary', 'Accept-Encoding');
      const accepts = String(req.headers['accept-encoding'] ?? '').split(',').some((e) => e.trim().split(';')[0]!.toLowerCase() === 'gzip');
      if (accepts && body.length >= MIN_SQUEEZE_BYTES) {
        const key = `${file}:${info.mtimeMs}:${info.size}`;
        let small = squeezed.get(key);
        if (!small) {
          small = await gzipped(body);
          squeezed.set(key, small);
        }
        body = small;
        reply.header('Content-Encoding', 'gzip');
      }
    }
    await reply.status(200).send(body);
    return true;
  };
}
