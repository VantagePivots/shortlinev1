import { FILE_KINDS, FILE_LIMITS, fileExtension } from '@shortline/shared/files';
import { decodeImage, type Decoded } from './draw';

/** The extensions of the kinds that are photos: the files worth decoding before they are sent. */
const PHOTO_EXTENSIONS: readonly string[] = FILE_KINDS.filter((k) => k.mark === 'photo').flatMap((k) => k.extensions);
/** A thumbnail is drawn at these qualities in turn until one is small enough. */
const THUMB_QUALITIES = [0.8, 0.6, 0.4] as const;

/** A size brought within a longest edge, keeping its shape; never made larger, and never below 1 px. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A photo is shrunk before it is sent when its longest edge is over 2400 px or it is over 2 MB. */
export function shouldShrink(file: { size: number }, width: number, height: number): boolean {
  return Math.max(width, height) > FILE_LIMITS.shrinkMaxEdge || file.size > FILE_LIMITS.shrinkOverBytes;
}

/** The name with its extension replaced by `.jpg` (added when it has none). */
export function jpegName(name: string): string {
  return fileExtension(name) === '' ? `${name}.jpg` : `${name.slice(0, name.lastIndexOf('.'))}.jpg`;
}

/** What is sent for a file a person picked: the file, or the photo redrawn smaller, and a thumbnail when one was drawn. */
export interface Prepared {
  file: File;
  thumb: Blob | null;
}

/**
 * Gets a picked file ready to send. A photo is decoded once: a big one (not a GIF, whose animation would be lost) is redrawn
 * within 2400 px as a JPEG, which also drops its embedded location, unless it already fitted and that would not make it
 * smaller; then a thumbnail within 400 px and 100 KB is drawn if it can be. Anything else, a picture this browser cannot
 * decode, and one that cannot be drawn, is sent as it is with no thumbnail.
 */
export async function prepareUpload(file: File, decode: (file: Blob) => Promise<Decoded | null> = decodeImage): Promise<Prepared> {
  const extension = fileExtension(file.name);
  const asItIs: Prepared = { file, thumb: null };
  if (!PHOTO_EXTENSIONS.includes(extension)) return asItIs;
  const picture = await decode(file).catch(() => null);
  if (!picture) return asItIs;
  try {
    let sent = file;
    if (extension !== 'gif' && shouldShrink(file, picture.width, picture.height)) {
      const size = fitWithin(picture.width, picture.height, FILE_LIMITS.shrinkMaxEdge);
      const drawn = await picture.toJpeg(size.width, size.height, FILE_LIMITS.shrinkQuality);
      if (!drawn) return asItIs;
      const fitted = size.width === picture.width && size.height === picture.height;
      if (!fitted || drawn.size < file.size) sent = new File([drawn], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
    }
    const edge = fitWithin(picture.width, picture.height, FILE_LIMITS.thumbMaxEdge);
    let thumb: Blob | null = null;
    for (const quality of THUMB_QUALITIES) {
      const drawn = await picture.toJpeg(edge.width, edge.height, quality);
      if (!drawn) break;
      if (drawn.size <= FILE_LIMITS.thumbMaxBytes) {
        thumb = drawn;
        break;
      }
    }
    return { file: sent, thumb };
  } catch {
    return asItIs;
  } finally {
    picture.close();
  }
}
