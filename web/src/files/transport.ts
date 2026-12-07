import type { AttachmentValue } from '@shortline/shared';
import { SEE_AS_HEADER } from '@shortline/shared/roles';
import { ApiFailure, answerFailure, UNEXPECTED } from '../api/client';
import { seeAsHeader } from '../roles/seeAs';

/** An upload stopped on purpose (Cancel, leaving the page): never shown as a failure. */
export class UploadCancelled extends Error {
  constructor() {
    super('The upload was cancelled');
    this.name = 'UploadCancelled';
  }
}

export interface SendOptions {
  /** Bytes of the request sent so far, of how many. */
  onProgress(sent: number, total: number): void;
  /** Aborting it stops the upload, which then rejects with UploadCancelled. */
  signal: AbortSignal;
}

/**
 * Posts one file, and its thumbnail when there is one, with the session cookie (and the See-As header while seeing as a
 * role), reporting progress as it goes (which `fetch` cannot). Resolves with whatever the route answers with status 201;
 * rejects with the failure `api` would give for the same answer, or with UploadCancelled when the signal aborts.
 */
export function postFile<T>(path: string, file: File, thumb: Blob | null, { onProgress, signal }: SendOptions): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new UploadCancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    const seeing = seeAsHeader();
    const stop = () => xhr.abort();
    const settle = (finish: () => void) => {
      signal.removeEventListener('abort', stop);
      finish();
    };
    // The browser reports no total when it cannot work one out; the bytes being sent stand in for it then.
    const bodyBytes = file.size + (thumb?.size ?? 0);
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total > 0 ? e.total : bodyBytes);
    xhr.onload = () => settle(() => {
      if (xhr.status !== 201) {
        reject(answerFailure(xhr.status, xhr.responseText, path, seeing[SEE_AS_HEADER] ?? null));
        return;
      }
      try {
        resolve(JSON.parse(xhr.responseText) as T);
      } catch {
        reject(new ApiFailure('invalid', UNEXPECTED, undefined, xhr.status));
      }
    });
    xhr.onerror = () => settle(() => reject(answerFailure(0, '', path)));
    xhr.onabort = () => settle(() => reject(new UploadCancelled()));
    signal.addEventListener('abort', stop);
    const body = new FormData();
    body.append('file', file, file.name);
    if (thumb) body.append('thumb', thumb, 'thumb.jpg');
    xhr.open('POST', path);
    xhr.withCredentials = true;
    // Every request of the tab carries the See-As header while it is seeing an app as a role, uploads too.
    for (const [name, value] of Object.entries(seeing)) xhr.setRequestHeader(name, value);
    // No Content-Type of our own: the browser writes the multipart boundary.
    xhr.send(body);
  });
}

/** Uploads a file to a record's field: resolves with the file as the server keeps it. */
export const sendFile = (path: string, file: File, thumb: Blob | null, opts: SendOptions): Promise<AttachmentValue> =>
  postFile<AttachmentValue>(path, file, thumb, opts);
