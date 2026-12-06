// Uploads the web tests hold and release. A test file first mocks the transport:
//   vi.mock('<path to>/files/transport', async (original) => ({ ...(await original<typeof import('<path to>/files/transport')>()), sendFile: vi.fn() }));
// and then calls gateSends() in a beforeEach.
import type { AttachmentValue } from '@shortline/shared';
import { sendFile, UploadCancelled } from './transport';

export interface Send {
  path: string;
  file: File;
  thumb: Blob | null;
  signal: AbortSignal;
  progress(sent: number, total: number): void;
  finish(value: AttachmentValue): void;
  fail(err: unknown): void;
}

/** Every upload started since this was called, in order; none answers until the test says so. A cancelled one rejects as the real transport does. */
export function gateSends(): Send[] {
  const sends: Send[] = [];
  vi.mocked(sendFile).mockReset();
  vi.mocked(sendFile).mockImplementation((path, file, thumb, opts) => new Promise<AttachmentValue>((resolve, reject) => {
    sends.push({ path, file, thumb, signal: opts.signal, progress: opts.onProgress, finish: resolve, fail: reject });
    opts.signal.addEventListener('abort', () => reject(new UploadCancelled()));
  }));
  return sends;
}

/** The pending file an upload answers with: `file<n>`, named `photo<n>.jpg`. */
export const fileValue = (n: number, extra: Partial<AttachmentValue> = {}): AttachmentValue =>
  ({ id: `file${n}`, name: `photo${n}.jpg`, size: 2048, contentType: 'image/jpeg', hasThumb: true, ...extra });

/** A file as a person picks it. */
export const picked = (name: string, type = 'image/jpeg', size = 2048): File => new File([new Uint8Array(size)], name, { type });
