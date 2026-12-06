import type { Decoded } from './draw';
import { fitWithin, jpegName, prepareUpload, shouldShrink } from './prepare';

const MB = 1024 * 1024;
const file = (name: string, type: string, size: number) => new File([new Uint8Array(size)], name, { type });

/** A picture as the test "decodes" it: its upright size, and how many bytes each drawing of it comes to (null: the drawing fails). */
function picture(width: number, height: number, bytesFor: (w: number, h: number, quality: number) => number | null = (w, h) => Math.round((w * h) / 10)) {
  const drawn: [number, number, number][] = [];
  const close = vi.fn();
  const decoded: Decoded = {
    width,
    height,
    toJpeg: async (w, h, quality) => {
      drawn.push([w, h, quality]);
      const n = bytesFor(w, h, quality);
      return n === null ? null : new Blob([new Uint8Array(n)], { type: 'image/jpeg' });
    },
    close,
  };
  return { drawn, close, decode: vi.fn(async (_file: Blob) => decoded as Decoded | null) };
}

test('a size is brought within a longest edge keeping its shape, and never made larger', () => {
  expect(fitWithin(4000, 3000, 2400)).toEqual({ width: 2400, height: 1800 });
  expect(fitWithin(3024, 4032, 2400)).toEqual({ width: 1800, height: 2400 });
  expect(fitWithin(2401, 2401, 2400)).toEqual({ width: 2400, height: 2400 });
  expect(fitWithin(800, 600, 2400)).toEqual({ width: 800, height: 600 });
  expect(fitWithin(4000, 3, 400)).toEqual({ width: 400, height: 1 });
});

test('a photo is shrunk when its longest edge is over 2400 px or it is over 2 MB', () => {
  expect(shouldShrink({ size: MB }, 2400, 1800)).toBe(false);
  expect(shouldShrink({ size: MB }, 2401, 100)).toBe(true);
  expect(shouldShrink({ size: MB }, 100, 2401)).toBe(true);
  expect(shouldShrink({ size: 2 * MB }, 800, 600)).toBe(false);
  expect(shouldShrink({ size: 2 * MB + 1 }, 800, 600)).toBe(true);
  expect(['photo.png', 'IMG_0042.HEIC', 'scan.final.webp', 'noextension'].map(jpegName)).toEqual(['photo.jpg', 'IMG_0042.jpg', 'scan.final.jpg', 'noextension.jpg']);
});

test('a big photo is redrawn once at 2400 px as a JPEG, with a 400 px thumbnail, and the decoded picture is let go', async () => {
  const original = file('IMG_0042.HEIC', 'image/heic', 6 * MB);
  const p = picture(4032, 3024);
  const { file: sent, thumb } = await prepareUpload(original, p.decode);
  expect([sent.name, sent.type, sent.size]).toEqual(['IMG_0042.jpg', 'image/jpeg', 432_000]);
  expect([thumb?.type, thumb?.size]).toEqual(['image/jpeg', 12_000]);
  expect(p.drawn).toEqual([[2400, 1800, 0.85], [400, 300, 0.8]]);
  expect(p.decode).toHaveBeenCalledTimes(1);
  expect(p.decode).toHaveBeenCalledWith(original);
  expect(p.close).toHaveBeenCalledTimes(1);
});

test('a small photo is sent as it is, with a thumbnail', async () => {
  const original = file('ticket.jpg', 'image/jpeg', 500 * 1024);
  const p = picture(1600, 1200);
  const { file: sent, thumb } = await prepareUpload(original, p.decode);
  expect(sent).toBe(original);
  expect(thumb?.size).toBe(12_000);
  expect(p.drawn).toEqual([[400, 300, 0.8]]);
});

test('a picture over 2 MB that already fits is redrawn at its own size, unless that would not make it smaller', async () => {
  const original = file('scan.png', 'image/png', 3 * MB);
  const smaller = picture(2000, 1500);
  const first = await prepareUpload(original, smaller.decode);
  expect([first.file.name, first.file.type, first.file.size]).toEqual(['scan.jpg', 'image/jpeg', 300_000]);
  expect(smaller.drawn[0]).toEqual([2000, 1500, 0.85]);
  const larger = picture(2000, 1500, (w) => (w === 2000 ? 4 * MB : 9000));
  const second = await prepareUpload(original, larger.decode);
  expect(second.file).toBe(original);
  expect(second.thumb?.size).toBe(9000);
});

test('a thumbnail is drawn at lower quality until it is within 100 KB, and left out when none is', async () => {
  const original = file('ticket.jpg', 'image/jpeg', 500 * 1024);
  const heavy = picture(1600, 1200, (_w, _h, quality) => ({ 0.8: 150_000, 0.6: 120_000, 0.4: 90_000 })[quality] ?? null);
  expect((await prepareUpload(original, heavy.decode)).thumb?.size).toBe(90_000);
  expect(heavy.drawn).toEqual([[400, 300, 0.8], [400, 300, 0.6], [400, 300, 0.4]]);
  const never = picture(1600, 1200, () => 200_000);
  const prepared = await prepareUpload(original, never.decode);
  expect([prepared.file, prepared.thumb]).toEqual([original, null]);
});

test('what the browser cannot decode, what cannot be drawn, and what is not a picture, is sent as it is', async () => {
  const heic = file('IMG_0042.HEIC', 'image/heic', 6 * MB);
  expect(await prepareUpload(heic, async () => null)).toEqual({ file: heic, thumb: null });
  const undrawable = picture(4032, 3024, () => null);
  const kept = await prepareUpload(heic, undrawable.decode);
  expect([kept.file, kept.thumb]).toEqual([heic, null]);
  expect(undrawable.close).toHaveBeenCalledTimes(1);
  const notPictures = [file('ticket.pdf', 'application/pdf', 3 * MB), file('notes.txt', 'text/plain', 10), file('loads.xlsx', '', 3 * MB)];
  for (const f of notPictures) {
    const p = picture(1, 1);
    expect(await prepareUpload(f, p.decode)).toEqual({ file: f, thumb: null });
    expect(p.decode).not.toHaveBeenCalled();
  }
});

test('a GIF keeps its bytes, so its animation, and still gets a thumbnail', async () => {
  const gif = file('loading.gif', 'image/gif', 3 * MB);
  const p = picture(3000, 2000);
  const { file: sent, thumb } = await prepareUpload(gif, p.decode);
  expect(sent).toBe(gif);
  expect(thumb?.size).toBe(Math.round((400 * 267) / 10));
  expect(p.drawn).toEqual([[400, 267, 0.8]]);
});

test('without a way to decode pictures, as in a test browser, every file is sent as it is', async () => {
  const photo = file('ticket.jpg', 'image/jpeg', 6 * MB);
  expect(await prepareUpload(photo)).toEqual({ file: photo, thumb: null });
});

test('a drawing that throws sends the file as it is, and the decoded picture is still let go', async () => {
  const original = file('IMG_0042.jpg', 'image/jpeg', 6 * MB);
  const p = picture(4032, 3024, () => {
    throw new Error('out of memory');
  });
  expect(await prepareUpload(original, p.decode)).toEqual({ file: original, thumb: null });
  expect(p.close).toHaveBeenCalledTimes(1);
});
