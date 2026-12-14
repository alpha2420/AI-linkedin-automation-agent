import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { showToast } from '../../../toast';
import { platformsApi } from './platformsApi';
import { MAX_SLIDES, blobToBase64, moveItem, renderSlide, type SlideFit, type SlideShape } from './slides';

export interface Slide {
  id: string;
  /** The picture as the user added it; absent on a saved post until it has to be prepared again. */
  source?: Blob;
  /** The finished picture on the server; null while it is being prepared. */
  url: string | null;
  /** What to show: the finished picture. */
  preview: string;
  /** Width ÷ height of the finished picture, once known. */
  aspect: number | null;
  fit: SlideFit;
  status: 'working' | 'ready' | 'error';
  error?: string;
}

const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * The pictures of one post. Adding one fits it to the post's shape and uploads the result;
 * changing the shape or the fit does the same again. A slower, older result never replaces a
 * newer one.
 */
export function useSlides() {
  const [slides, setSlides] = useState<Slide[]>([]);
  const [shape, setShapeState] = useState<SlideShape>('portrait');
  const latest = useRef(slides);
  latest.current = slides;
  const runs = useRef(new Map<string, number>());

  const patch = useCallback((id: string, change: Partial<Slide>) => setSlides((list) => list.map((s) => {
    if (s.id !== id) return s;
    if (change.preview && change.preview !== s.preview && s.preview.startsWith('blob:')) URL.revokeObjectURL(s.preview);
    return { ...s, ...change };
  })), []);

  useEffect(() => () => { for (const s of latest.current) if (s.preview.startsWith('blob:')) URL.revokeObjectURL(s.preview); }, []);

  const prepare = useCallback(async (slide: Slide, nextShape: SlideShape, fit: SlideFit | null) => {
    const run = (runs.current.get(slide.id) || 0) + 1;
    runs.current.set(slide.id, run);
    const current = () => runs.current.get(slide.id) === run;
    patch(slide.id, { status: 'working', error: undefined });
    try {
      const source = slide.source ?? await platformsApi.readImage(slide.url!);
      const done = await renderSlide(source, nextShape, fit);
      if (!current()) return;
      patch(slide.id, { source, preview: URL.createObjectURL(done.blob), aspect: done.width / done.height, fit: done.fit });
      const { imageUrl } = await platformsApi.uploadImage(await blobToBase64(done.blob));
      if (current()) patch(slide.id, { url: imageUrl, status: 'ready' });
    } catch (e: any) {
      if (current()) patch(slide.id, { status: 'error', error: e?.message || 'This picture could not be added.' });
    }
  }, [patch]);

  const add = useCallback((files: Blob[]) => {
    const room = MAX_SLIDES - latest.current.length;
    if (files.length > room) showToast(room > 0 ? `A post can have ${MAX_SLIDES} pictures. The first ${room} were added.` : `A post can have ${MAX_SLIDES} pictures. Remove one to add another.`, 'info');
    const taken = files.slice(0, Math.max(0, room));
    if (!taken.length) return;
    // A moving GIF on its own keeps moving; every other shape would turn it into a still picture.
    const nextShape = !latest.current.length && taken.length === 1 && taken[0].type === 'image/gif' ? 'original' : shape;
    if (nextShape !== shape) setShapeState(nextShape);
    const added = taken.map((source): Slide => ({ id: newId(), source, url: null, preview: URL.createObjectURL(source), aspect: null, fit: 'fill', status: 'working' }));
    setSlides((list) => [...list, ...added]);
    // Two at a time: ten large photos at once would stall a phone.
    const queue = [...added];
    const next = async (): Promise<void> => { const s = queue.shift(); if (s) { await prepare(s, nextShape, null); await next(); } };
    void next();
    void next();
    // A saved picture that is only a link must become an upload before others can join it.
    for (const s of latest.current) if (!s.source && s.url && !/\/uploads\//.test(s.url)) void prepare(s, nextShape, null);
  }, [prepare, shape]);

  const setShape = useCallback((next: SlideShape) => {
    setShapeState(next);
    for (const s of latest.current) void prepare(s, next, null);
  }, [prepare]);

  const setFit = useCallback((id: string, fit: SlideFit) => {
    const s = latest.current.find((x) => x.id === id);
    if (s) void prepare(s, shape, fit);
  }, [prepare, shape]);

  const retry = useCallback((id: string) => {
    const s = latest.current.find((x) => x.id === id);
    if (s) void prepare(s, shape, null);
  }, [prepare, shape]);

  const remove = useCallback((id: string) => {
    runs.current.set(id, (runs.current.get(id) || 0) + 1);
    setSlides((list) => list.filter((s) => { if (s.id === id && s.preview.startsWith('blob:')) URL.revokeObjectURL(s.preview); return s.id !== id; }));
  }, []);

  const move = useCallback((from: number, to: number) => setSlides((list) => moveItem(list, from, to)), []);

  /** Replace everything with the pictures of a saved post (already prepared), or with nothing. */
  const load = useCallback((urls: string[] = [], emptyShape: SlideShape = 'portrait') => {
    for (const s of latest.current) {
      runs.current.set(s.id, (runs.current.get(s.id) || 0) + 1);
      if (s.preview.startsWith('blob:')) URL.revokeObjectURL(s.preview);
    }
    setShapeState(urls.length ? 'original' : emptyShape);
    setSlides(urls.map((url) => ({ id: newId(), url, preview: url, aspect: null, fit: 'fill', status: 'ready' })));
  }, []);

  /** A saved picture was shown for the first time: the first one tells which shape the post uses. */
  const measured = useCallback((id: string, aspect: number) => {
    patch(id, { aspect });
    if (latest.current[0]?.id === id) setShapeState(Math.abs(aspect - 0.8) < 0.01 ? 'portrait' : Math.abs(aspect - 1) < 0.01 ? 'square' : 'original');
  }, [patch]);

  return useMemo(() => ({
    slides, shape, add, setShape, setFit, retry, remove, move, load, measured,
    urls: slides.map((s) => s.url).filter((u): u is string => !!u),
    previews: slides.map((s) => s.preview),
    busy: slides.some((s) => s.status === 'working'),
    failed: slides.some((s) => s.status === 'error'),
  }), [slides, shape, add, setShape, setFit, retry, remove, move, load, measured]);
}

export type SlidesState = ReturnType<typeof useSlides>;
