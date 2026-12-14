// How several pictures look in a feed: swipeable slides (Instagram, LinkedIn documents) or a
// photo grid (Facebook, X, Telegram, Discord, LinkedIn photos).

import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../../lib/cn';

export function SwipeSlides({ images, aspect, label }: { images: string[]; aspect: number; label: string }) {
  const [at, setAt] = useState(0);
  const i = Math.min(at, images.length - 1);
  const arrow = 'absolute top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#1f2328] shadow transition hover:bg-white';
  return (
    <div role="group" aria-label={label}>
      <div className="relative overflow-hidden bg-[#eceef0]" style={{ aspectRatio: String(aspect) }}>
        <img src={images[i]} alt={`Slide ${i + 1} of ${images.length}`} className="h-full w-full object-cover" />
        <span className="absolute right-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white">{i + 1}/{images.length}</span>
        {i > 0 && <button type="button" aria-label="Previous slide" className={cn(arrow, 'left-2')} onClick={() => setAt(i - 1)}><ChevronLeft className="h-4 w-4" /></button>}
        {i < images.length - 1 && <button type="button" aria-label="Next slide" className={cn(arrow, 'right-2')} onClick={() => setAt(i + 1)}><ChevronRight className="h-4 w-4" /></button>}
      </div>
      <div className="flex justify-center gap-1 pt-2" aria-hidden>
        {images.map((_, n) => <span key={n} className={cn('h-1.5 w-1.5 rounded-full', n === i ? 'bg-[#0a66c2]' : 'bg-[#c9cdd2]')} />)}
      </div>
    </div>
  );
}

/** Two side by side, three as one large and two small, four in a square, more with "+N". */
export function PhotoGrid({ images }: { images: string[] }) {
  const shown = images.slice(0, 4);
  const more = images.length - shown.length;
  return (
    <div className="grid aspect-square grid-cols-2 gap-0.5 overflow-hidden bg-white" style={shown.length > 2 ? { gridTemplateRows: '1fr 1fr' } : { aspectRatio: '8 / 5' }} role="group" aria-label={`${images.length} pictures in a grid`}>
      {shown.map((src, i) => (
        <div key={i} className={cn('relative min-h-0 overflow-hidden bg-[#eceef0]', shown.length === 3 && i === 0 && 'row-span-2')}>
          <img src={src} alt={`Picture ${i + 1}`} className="absolute inset-0 h-full w-full object-cover" />
          {more > 0 && i === 3 && <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-lg font-bold text-white">+{more}</span>}
        </div>
      ))}
    </div>
  );
}
