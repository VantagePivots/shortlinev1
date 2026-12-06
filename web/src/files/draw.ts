/** A decoded picture, the right way up: the only code that decodes or draws one. */
export interface Decoded {
  /** Upright: a photo's orientation is already applied. */
  width: number;
  height: number;
  /** The picture drawn at this size on white, as a JPEG; null when it cannot be. */
  toJpeg(width: number, height: number, quality: number): Promise<Blob | null>;
  /** Lets go of the decoded pixels. */
  close(): void;
}

type Surface = { canvas: OffscreenCanvas | HTMLCanvasElement; context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D };

function surface(width: number, height: number): Surface | null {
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  return context ? { canvas, context } : null;
}

function jpegOf(canvas: OffscreenCanvas | HTMLCanvasElement, quality: number): Promise<Blob | null> {
  if (canvas instanceof HTMLCanvasElement) return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}

/**
 * Decodes a picture, upright, or null when this browser cannot (a test browser has no way to; Chromium cannot read HEIC),
 * in which case the file is sent as it is. Nothing is loaded into an element, so a picture that cannot be read logs nothing.
 */
export async function decodeImage(file: Blob): Promise<Decoded | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return null;
  }
  return {
    width: bitmap.width,
    height: bitmap.height,
    async toJpeg(width, height, quality) {
      const drawn = surface(width, height);
      if (!drawn) return null;
      try {
        drawn.context.fillStyle = '#fff';
        drawn.context.fillRect(0, 0, width, height);
        drawn.context.imageSmoothingQuality = 'high';
        drawn.context.drawImage(bitmap, 0, 0, width, height);
        const blob = await jpegOf(drawn.canvas, quality);
        // A browser that cannot write JPEG gives a PNG instead: that is no drawing for our purpose.
        return blob && blob.type === 'image/jpeg' ? blob : null;
      } catch {
        return null;
      } finally {
        // Lets go of the canvas's pixels at once rather than whenever it is collected.
        drawn.canvas.width = 0;
        drawn.canvas.height = 0;
      }
    },
    close: () => bitmap.close(),
  };
}
