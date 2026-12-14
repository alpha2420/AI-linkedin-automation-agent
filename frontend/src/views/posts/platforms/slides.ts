// Pictures of a post: the shape every picture is fitted to, so one post suits every feed, and
// the canvas work that does it. Everything is finished in the browser; the server stores the
// result as it is.

export const MAX_SLIDES = 10;

/** 'portrait' and 'square' are one size for every feed; 'original' keeps each picture's own shape. */
export type SlideShape = 'portrait' | 'square' | 'original';
/** 'fill' crops to the frame; 'fit' shows the whole picture with a matching background. */
export type SlideFit = 'fill' | 'fit';

export const SHAPES: Record<SlideShape, { label: string; ratio: string; hint: string }> = {
  portrait: { label: 'Portrait 4:5', ratio: '4 / 5', hint: 'Best for every feed. Takes the most space on phones.' },
  square: { label: 'Square 1:1', ratio: '1 / 1', hint: 'Looks the same on every platform.' },
  original: { label: 'Keep its shape', ratio: '', hint: 'For wide pictures such as banners. Very tall or very wide ones get a little background so Instagram accepts them.' },
};

const FRAME: Record<'portrait' | 'square', [number, number]> = { portrait: [1080, 1350], square: [1080, 1080] };
/** Instagram's documented limits for pictures: shape 4:5 to 1.91:1, width up to 1440. */
const MIN_RATIO = 4 / 5;
const MAX_RATIO = 1.91;
const MAX_WIDTH = 1440;

/** Pixel size of the finished picture. */
export function frameSize(width: number, height: number, shape: SlideShape): [number, number] {
  if (shape !== 'original') return FRAME[shape];
  const ratio = Math.min(MAX_RATIO, Math.max(MIN_RATIO, width / height));
  // The frame holds the whole picture without enlarging it.
  const w = Math.min(MAX_WIDTH, Math.max(320, Math.round(Math.max(width, height * ratio))));
  return [w, Math.round(w / ratio)];
}

/** Crop when little would be lost; otherwise show the whole picture (text at the edges stays readable). */
export function suggestedFit(width: number, height: number, shape: SlideShape): SlideFit {
  const [fw, fh] = frameSize(width, height, shape);
  const a = width / height;
  const b = fw / fh;
  return Math.min(a, b) / Math.max(a, b) >= 0.88 ? 'fill' : 'fit';
}

/** Where the picture is drawn inside the frame. */
export function placement(width: number, height: number, frameW: number, frameH: number, fit: SlideFit) {
  const scale = (fit === 'fill' ? Math.max : Math.min)(frameW / width, frameH / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (frameW - w) / 2, y: (frameH - h) / 2, w, h };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** The single colour around a picture's edge (pixels as RGBA), or null when the edge is mixed. */
export function edgeColour(pixels: Uint8ClampedArray, width: number, height: number): string | null {
  const sum = [0, 0, 0];
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x > 0 && y > 0 && x < width - 1 && y < height - 1) continue;
      count++;
      for (let c = 0; c < 3; c++) {
        const v = pixels[(y * width + x) * 4 + c];
        sum[c] += v;
        low[c] = Math.min(low[c], v);
        high[c] = Math.max(high[c], v);
      }
    }
  }
  if (!count || high.some((v, c) => v - low[c] > 24)) return null;
  return `rgb(${sum.map((s) => Math.round(s / count)).join(', ')})`;
}

async function open(source: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('This picture could not be opened. Save it as JPG or PNG and add it again.');
  } finally {
    // The decoded picture no longer needs the link.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function canvas(w: number, h: number) {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  const ctx = el.getContext('2d', { willReadFrequently: w < 100 });
  if (!ctx) throw new Error('This browser cannot prepare pictures. Try another browser.');
  ctx.imageSmoothingQuality = 'high';
  return { el, ctx };
}

export interface RenderedSlide { blob: Blob; width: number; height: number; fit: SlideFit }

/**
 * Fits a picture to the chosen shape and returns a JPG every platform accepts. An animated GIF
 * that keeps its own shape is left alone, because a JPG would stop it moving.
 */
export async function renderSlide(source: Blob, shape: SlideShape, wanted: SlideFit | null = null): Promise<RenderedSlide> {
  const img = await open(source);
  const { naturalWidth: w, naturalHeight: h } = img;
  if (source.type === 'image/gif' && shape === 'original') return { blob: source, width: w, height: h, fit: 'fill' };
  const [fw, fh] = frameSize(w, h, shape);
  const fit = wanted ?? suggestedFit(w, h, shape);
  const { el, ctx } = canvas(fw, fh);
  ctx.fillStyle = '#ffffff'; // under transparent pictures
  ctx.fillRect(0, 0, fw, fh);

  if (fit === 'fit') {
    // Background: the picture's own edge colour when it has one, else a soft blur of it. The blur
    // is a tiny copy enlarged, which works in every browser.
    const tiny = canvas(24, 24);
    tiny.ctx.fillStyle = '#ffffff';
    tiny.ctx.fillRect(0, 0, 24, 24);
    tiny.ctx.drawImage(img, 0, 0, 24, 24);
    const colour = edgeColour(tiny.ctx.getImageData(0, 0, 24, 24).data, 24, 24);
    if (colour) {
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, fw, fh);
    } else {
      const bg = placement(w, h, fw, fh, 'fill');
      ctx.drawImage(tiny.el, bg.x - fw * 0.05, bg.y - fh * 0.05, bg.w + fw * 0.1, bg.h + fh * 0.1);
    }
  }
  const at = placement(w, h, fw, fh, fit);
  ctx.drawImage(img, at.x, at.y, at.w, at.h);

  const blob = await new Promise<Blob | null>((resolve) => el.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new Error('This picture could not be prepared. Try another one.');
  return { blob, width: fw, height: fh, fit };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]*;base64,/, ''));
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64: string, type: string): Blob {
  return new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type });
}
