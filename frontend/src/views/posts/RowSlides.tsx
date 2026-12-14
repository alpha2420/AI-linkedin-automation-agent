import { useEffect, useRef } from 'react';
import { ImagePlus } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { showToast } from '../../toast';
import { SlideStrip } from './platforms/SlideStrip';
import { useSlides } from './platforms/useSlides';
import type { SlideShape } from './platforms/slides';

/**
 * The pictures of one post in a bulk plan. Mount it with the row's pictures; every finished
 * change is reported back, and `onBusy` says when leaving would lose a picture being prepared.
 */
export function RowSlides({ day, urls, shape, onChange, onBusy }: {
  day: number;
  urls: string[];
  /** Shape for a post that has no pictures yet. */
  shape: SlideShape;
  onChange: (urls: string[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const slides = useSlides();
  const fileRef = useRef<HTMLInputElement>(null);
  const report = useRef({ onChange, onBusy });
  report.current = { onChange, onBusy };

  useEffect(() => { slides.load(urls, shape); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const key = slides.urls.join('\n');
  const saved = useRef(urls.join('\n'));
  // Until the row's pictures are loaded the list is empty; that must not be reported as "all removed".
  const started = useRef(urls.length === 0);
  useEffect(() => {
    if (!started.current) { if (!key) return; started.current = true; }
    if (key === saved.current) return;
    saved.current = key;
    report.current.onChange(key ? key.split('\n') : []);
  }, [key]);

  useEffect(() => { report.current.onBusy(slides.busy); }, [slides.busy]);
  useEffect(() => () => report.current.onBusy(false), []);
  useEffect(() => { if (slides.failed) showToast(`A picture for day ${day} could not be added. Try it again or remove it.`, 'error'); }, [slides.failed, day]);

  const add = (files: File[]) => {
    const images = files.filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));
    if (images.length < files.length) showToast('Use PNG, JPG, GIF or WebP pictures here.', 'error');
    if (images.length) slides.add(images);
  };

  return (
    <div className="space-y-2">
      {slides.slides.length
        ? <SlideStrip state={slides} onAddClick={() => fileRef.current?.click()} />
        : <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}><ImagePlus className="h-3.5 w-3.5" /> Add pictures</Button>}
      <input ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" aria-label={`Add pictures to day ${day}`}
        onChange={(e) => { const files = [...(e.target.files || [])]; e.target.value = ''; add(files); }} />
    </div>
  );
}
