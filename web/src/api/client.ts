import type { ApiError, ErrorCode } from '@tabulary/shared';
import { ROLE_MESSAGES, SEE_AS_HEADER } from '@tabulary/shared/roles';
import { seeAs, seeAsHeader } from '../roles/seeAs';

export class ApiFailure extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields?: Record<string, string>;
  /** True when the answer's body was the server's own error (the ApiError shape), so its code and words are the server's. */
  readonly fromServer: boolean;

  /** `status` is the HTTP status, or 0 when the server was not reached. */
  constructor(code: ErrorCode, message: string, fields?: Record<string, string>, status = 0, fromServer = false) {
    super(message);
    this.fromServer = fromServer;
    this.name = 'ApiFailure';
    this.code = code;
    this.status = status;
    this.fromServer = fromServer;
    if (fields) this.fields = fields;
  }
}

/**
 * True when the server's own error body said it refused, so nothing was done: a 4xx, or its 503 `busy`. Any other failure
 * (a lost answer, a proxy's page, a body cut short) leaves it unknown whether the request went through.
 */
export const refusedByServer = (err: unknown): err is ApiFailure =>
  err instanceof ApiFailure && err.fromServer && ((err.status >= 400 && err.status < 500) || err.code === 'busy');

const OFFLINE = "Can't reach Tabulary. Check your connection and try again.";
/** The message for a failure the app has nothing more to say about. */
export const UNEXPECTED = 'Something went wrong. Try again.';

const CODES: readonly ErrorCode[] = ['unauthenticated', 'email_unverified', 'forbidden', 'not_found', 'conflict', 'invalid', 'rate_limited', 'busy'];

const unauthenticatedListeners = new Set<() => void>();

/** Hears every 401 outside /api/auth/ (a session that ended); returns a function that stops listening. */
export function onUnauthenticated(listener: () => void): () => void {
  unauthenticatedListeners.add(listener);
  return () => {
    unauthenticatedListeners.delete(listener);
  };
}

const forbiddenListeners = new Set<() => void>();

/** Hears every 403 the API answers (a save a role, the cap or a paused account refused); returns a function that stops listening. */
export function onForbidden(listener: () => void): () => void {
  forbiddenListeners.add(listener);
  return () => {
    forbiddenListeners.delete(listener);
  };
}

const countListeners = new Set<() => void>();

/** Hears every saved request that changes how many records the account holds (see `changesCount`); returns a function that stops listening. */
export function onCountChanged(listener: () => void): () => void {
  countListeners.add(listener);
  return () => {
    countListeners.delete(listener);
  };
}

/**
 * Whether a request that was answered with success added or took away records: a record added (in a table or through a
 * form) or deleted (one at a time or ticked many at once), an import's run, an app made (a template's examples with it), the examples taken out, a table or an
 * app deleted.
 */
function changesCount(method: string, path: string): boolean {
  const route = path.split('?')[0]!;
  if (method === 'POST') return /^\/api\/(tables|forms)\/[^/]+\/records$/.test(route) || /^\/api\/tables\/[^/]+\/records\/delete$/.test(route) || /^\/api\/imports\/[^/]+\/run$/.test(route) || route === '/api/apps' || /^\/api\/apps\/[^/]+\/examples\/remove$/.test(route);
  if (method === 'DELETE') return /^\/api\/tables\/[^/]+(\/records\/[^/]+)?$/.test(route) || /^\/api\/apps\/[^/]+$/.test(route);
  return false;
}

/**
 * What an answer that is not a success means, for a request and an upload alike. Status 0 is a lost connection; a 401
 * outside /api/auth/ (a session that ended) tells the listeners; `seeAsGone` ends the seeing as a role that `sent` (the
 * See-As header's value the request went with, or null) names, if it is still the one being seen; a body in the ApiError
 * shape gives its code, message and fields; anything else (a proxy's error page, say) is the plain message with its
 * status.
 */
export function answerFailure(status: number, body: string, path: string, sent: string | null = null): ApiFailure {
  if (status === 0) return new ApiFailure('invalid', OFFLINE);
  if (status === 401 && !path.startsWith('/api/auth/')) for (const listener of [...unauthenticatedListeners]) listener();
  if (status === 403) for (const listener of [...forbiddenListeners]) listener();
  try {
    const { error } = JSON.parse(body) as Partial<ApiError>;
    if (error && typeof error.message === 'string' && CODES.includes(error.code as ErrorCode)) {
      // The role or person the tab was seeing the app as is gone: seeing as it ends here, whatever asked.
      if (error.code === 'conflict' && error.message === ROLE_MESSAGES.seeAsGone) seeAs.ended(sent);
      return new ApiFailure(error.code as ErrorCode, error.message, error.fields, status, true);
    }
  } catch {
    // Not our JSON; fall through to the plain message.
  }
  return new ApiFailure('invalid', UNEXPECTED, undefined, status);
}

/** How long a request waits for its answer, its body included, before it is given up as a lost connection is. */
export const API_TIMEOUT_MS = 30_000;

/**
 * Calls the Tabulary API with the session cookie (and the See-As header while seeing as a role). Throws ApiFailure on
 * any non-2xx answer or lost connection. A request whose answer, its body included, is not in within `opts.timeoutMs`
 * (API_TIMEOUT_MS unless given) is given up: it is aborted and throws what a lost connection throws, and an answer that
 * comes after that changes nothing.
 */
export async function api<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  const seeing = seeAsHeader();
  const sent = seeing[SEE_AS_HEADER] ?? null;
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(answerFailure(0, '', path));
      stop.abort();
    }, opts.timeoutMs ?? API_TIMEOUT_MS);
  });
  async function answered(): Promise<T> {
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        credentials: 'include',
        headers: { ...seeing, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: stop.signal,
      });
    } catch {
      throw answerFailure(0, '', path);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // Given up meanwhile: what came back is a lost connection, so no listener hears a late 401 or 403.
      throw stop.signal.aborted ? answerFailure(0, '', path) : answerFailure(res.status, text, path, sent);
    }
    if (res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiFailure('invalid', UNEXPECTED, undefined, res.status);
    }
  }
  try {
    const answer = await Promise.race([answered(), gaveUp]);
    if (changesCount(method, path)) for (const listener of [...countListeners]) listener();
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/** Said when a file's bytes stopped short of the size its answer gave, or could not be read to their end. */
export const CUT_SHORT = "The file didn't arrive whole, so it was not saved. Try again.";
/** The header that carries a file's size in bytes, read where `Content-Length` may not be. */
const FILE_SIZE_HEADER = 'X-File-Size';

/** A file fetched whole: its bytes and the name the server gave it. */
export interface Download {
  blob: Blob;
  name: string;
}

/** The name a `Content-Disposition` header gives: its `filename*` (UTF-8, percent-encoded), else its quoted `filename`, else `download`. */
export function fileNameOf(disposition: string | null): string {
  if (disposition) {
    const encoded = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(disposition);
    if (encoded) {
      try {
        const name = decodeURIComponent(encoded[1]!);
        if (name) return name;
      } catch {
        // A broken percent-encoding; the plain name follows.
      }
    }
    const plain = /filename\s*=\s*"([^"]*)"/i.exec(disposition);
    if (plain && plain[1]) return plain[1];
  }
  return 'download';
}

/**
 * Fetches a file with the session cookie (and the See-As header while seeing as a role) and reads it to its end. A lost
 * connection and an answer that is not a success throw what `api` throws. A body that cannot be read to its end, or
 * whose size is not the whole number `X-File-Size` gives, throws `CUT_SHORT`; so does a success answer without that
 * header (the server always sends it, so such an answer is not the file: a network's sign-in page, say). A part of a
 * file, or another answer, is never handed over as the file. When `signal` is aborted, what it was aborted with is
 * thrown, at whichever step the fetch had reached.
 */
export async function download(path: string, signal?: AbortSignal, body?: unknown): Promise<Download> {
  const stopped = () => {
    if (signal?.aborted) throw signal.reason;
  };
  const seeing = seeAsHeader();
  let res: Response;
  try {
    // With a `body` (too long for an address: a list of ids) the file is asked for by a POST.
    res = body === undefined
      ? await fetch(path, { method: 'GET', credentials: 'include', headers: seeing, signal })
      : await fetch(path, { method: 'POST', credentials: 'include', headers: { ...seeing, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch {
    stopped();
    throw answerFailure(0, '', path);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    stopped();
    throw answerFailure(res.status, text, path, seeing[SEE_AS_HEADER] ?? null);
  }
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    stopped();
    throw new ApiFailure('invalid', CUT_SHORT);
  }
  stopped();
  const size = res.headers.get(FILE_SIZE_HEADER);
  if (size === null || !/^\d+$/.test(size) || Number(size) !== blob.size) throw new ApiFailure('invalid', CUT_SHORT);
  return { blob, name: fileNameOf(res.headers.get('Content-Disposition')) };
}

/** Hands the file to the browser as a download; returns the address made for its bytes, for the caller to give up. */
export function saveDownload(file: Download): string {
  const href = URL.createObjectURL(file.blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = file.name;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
  return href;
}

/** Splits a failure into messages for named inputs and one general message. */
export function formErrors(err: unknown, inputs: readonly string[]): { fields: Record<string, string>; general: string | null } {
  if (!(err instanceof ApiFailure)) return { fields: {}, general: UNEXPECTED };
  const fields: Record<string, string> = {};
  const extra: string[] = [];
  for (const [key, message] of Object.entries(err.fields ?? {})) {
    if (inputs.includes(key)) fields[key] = message;
    else extra.push(message);
  }
  const general = extra.length ? extra.join(' ') : Object.keys(fields).length ? null : err.message;
  return { fields, general };
}
