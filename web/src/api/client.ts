import type { ApiError, ErrorCode } from '@shortline/shared';

export class ApiFailure extends Error {
  readonly code: ErrorCode;
  readonly fields?: Record<string, string>;

  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'ApiFailure';
    this.code = code;
    if (fields) this.fields = fields;
  }
}

const OFFLINE = "Can't reach Shortline. Check your connection and try again.";
const UNEXPECTED = 'Something went wrong. Try again.';

const CODES: readonly ErrorCode[] = ['unauthenticated', 'email_unverified', 'forbidden', 'not_found', 'conflict', 'invalid', 'rate_limited'];

async function failureFrom(res: Response): Promise<ApiFailure> {
  try {
    const { error } = (await res.json()) as Partial<ApiError>;
    if (error && typeof error.message === 'string' && CODES.includes(error.code as ErrorCode)) {
      return new ApiFailure(error.code as ErrorCode, error.message, error.fields);
    }
  } catch {
    // Not our JSON (a proxy error page, say); fall through to the plain message.
  }
  return new ApiFailure('invalid', UNEXPECTED);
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
    throw new ApiFailure('invalid', OFFLINE);
  }
  if (!res.ok) throw await failureFrom(res);
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiFailure('invalid', UNEXPECTED);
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
