// Posts with several pictures ("slides"). The pictures are stored in order in
// ScheduledPost.imageUrls; imageUrl always repeats the first one, so every place that only knows
// about a single image keeps working. One picture (or a PDF) uses imageUrl alone.

/** The most pictures one post can hold. Telegram albums and Discord messages stop at 10. */
export const MAX_POST_IMAGES = 10;

/** How LinkedIn shows several pictures: swipeable pages (a document) or a photo grid. */
export const SLIDE_LAYOUTS = ['SLIDES', 'GRID'] as const;
export type SlideLayout = typeof SLIDE_LAYOUTS[number];

/** Every picture of a post, in order. */
export function postImageUrls(post: { imageUrl?: string | null; imageUrls?: string[] | null }): string[] {
  if (post.imageUrls && post.imageUrls.length > 1) return post.imageUrls;
  return post.imageUrl ? [post.imageUrl] : [];
}

interface JpegInfo { width: number; height: number; components: number }

/** Size and colour channels of a JPEG from its frame header; null when it is not a JPEG. */
export function jpegInfo(data: Buffer): JpegInfo | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < data.length) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1];
    if (marker === 0xff) { at += 1; continue; } // fill byte
    // SOF0–SOF15 carry the size, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const info = { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7), components: data[at + 9] };
      return info.width && info.height ? info : null;
    }
    const length = data.readUInt16BE(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

/**
 * A PDF with one picture per page, each page exactly the size of its picture. LinkedIn shows it
 * as swipeable slides. JPEG data goes into a PDF unchanged, so nothing is re-compressed.
 * Returns null when a picture is not a plain RGB or grey JPEG (the caller then uses a photo grid).
 */
export function slidesPdf(images: Buffer[]): Buffer | null {
  const infos = images.map(jpegInfo);
  if (!images.length || infos.some((i) => !i || (i.components !== 3 && i.components !== 1))) return null;

  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (part: string | Buffer) => {
    const data = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    chunks.push(data);
    length += data.length;
  };
  const object = (id: number, ...parts: Array<string | Buffer>) => {
    offsets[id] = length;
    put(`${id} 0 obj\n`);
    parts.forEach(put);
    put('\nendobj\n');
  };

  // Objects: 1 = catalog, 2 = page list, then page / drawing / picture for each slide.
  const first = (i: number) => 3 + i * 3;
  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${first(i)} 0 R`).join(' ')}] >>`);
  images.forEach((data, i) => {
    const { width, height, components } = infos[i]!;
    const draw = `q ${width} 0 0 ${height} 0 0 cm /Im Do Q`;
    object(first(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im ${first(i) + 2} 0 R >> >> /Contents ${first(i) + 1} 0 R >>`);
    object(first(i) + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(first(i) + 2,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${components === 3 ? 'DeviceRGB' : 'DeviceGray'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`,
      data, '\nendstream');
  });
  const start = length;
  const count = 3 + images.length * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) put(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
