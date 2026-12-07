// Writing a file's bytes to a stream with back-pressure, for the CSV writer and the zip writer alike.
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';

/**
 * A stream written with back-pressure: a write that is not taken at once waits for `drain`, and a wait ends on the
 * stream's `error` or `close` too, rejecting with the stream's error, so a file that fails ends its writer rather than
 * leaving it waiting. The stream's `error` is listened for from the moment it is given, so no error of it goes unheard.
 */
export class Sink {
  private failure: Error | null = null;

  constructor(private readonly out: Writable) {
    out.on('error', (err: Error) => {
      this.failure ??= err;
    });
  }

  /** The stream's error, or one that says it closed, when it can no longer be written. */
  private refusal(): Error | null {
    if (this.failure) return this.failure;
    if (this.out.errored) return this.out.errored;
    if (this.out.destroyed || this.out.writableEnded) return new Error('The file was closed before it was written whole');
    return null;
  }

  async write(chunk: string | Buffer): Promise<void> {
    const refused = this.refusal();
    if (refused) throw refused;
    if (this.out.write(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)) return;
    const out = this.out;
    await new Promise<void>((resolve, reject) => {
      const settle = (err: Error | null): void => {
        out.off('drain', onDrain);
        out.off('error', onError);
        out.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };
      const onDrain = (): void => settle(null);
      const onError = (err: Error): void => settle(err);
      const onClose = (): void => settle(this.refusal() ?? new Error('The file was closed before it was written whole'));
      out.on('drain', onDrain);
      out.on('error', onError);
      out.on('close', onClose);
    });
  }

  /** Ends the stream and waits until it has finished, rejecting with its error when it failed. */
  async end(): Promise<void> {
    const refused = this.refusal();
    if (refused) throw refused;
    this.out.end();
    await finished(this.out, { readable: false });
    if (this.failure) throw this.failure;
  }
}
