import type { ApiError, ErrorCode } from '@shortline/shared';

export class ApiFailure extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields?: Record<string, string>;

  /** `status` is the HTTP status, or 0 when the server was not reached. */
  constructor(code: ErrorCode, message: string, fields?: Record<string, string>, status = 0) {
    super(message);
    this.name = 'ApiFailure';
    this.code = code;
    this.status = status;
    if (fields) this.fields = fields;
  }
}

const OFFLINE = "Can't reach Shortline. Check your connection and try again.";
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

/**
 * What an answer that is not a success means, for a request and an upload alike. Status 0 is a lost connection; a 401
 * outside /api/auth/ (a session that ended) tells the listeners; a body in the ApiError shape gives its code, message and
 * fields; anything else (a proxy's error page, say) is the plain message with its status.
 */
export function answerFailure(status: number, body: string, path: string): ApiFailure {
  if (status === 0) return new ApiFailure('invalid', OFFLINE);
  if (status === 401 && !path.startsWith('/api/auth/')) for (const listener of [...unauthenticatedListeners]) listener();
  try {
    const { error } = JSON.parse(body) as Partial<ApiError>;
    if (error && typeof error.message === 'string' && CODES.includes(error.code as ErrorCode)) {
      return new ApiFailure(error.code as ErrorCode, error.message, error.fields, status);
    }
  } catch {
    // Not our JSON; fall through to the plain message.
  }
  return new ApiFailure('invalid', UNEXPECTED, undefined, status);
}

/** Calls the Shortline API with the session cookie. Throws ApiFailure on any non-2xx answer or lost connection. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'include',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw answerFailure(0, '', path);
  }
  if (!res.ok) throw answerFailure(res.status, await res.text().catch(() => ''), path);
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiFailure('invalid', UNEXPECTED, undefined, res.status);
  }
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
