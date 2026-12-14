import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand, Plus, RefreshCw, Shrink, Trash2 } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Spinner } from '../../../components/ui/Spinner';
import { MAX_SLIDES, SHAPES, type SlideShape } from './slides';
import type { SlidesState } from './useSlides';

const tool = 'flex h-8 flex-1 items-center justify-center text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent';

/**
 * The post's pictures in order: drag (or use the arrows) to reorder, crop or show the whole
 * picture, remove, add more, and one shape for all of them.
 */
export function SlideStrip({ state, onAddClick }: { state: SlidesState; onAddClick: () => void }) {
  const { slides, shape } = state;
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const many = slides.length > 1;

  const move = (from: number, to: number, focus?: 'Earlier' | 'Later') => {
    state.move(from, to);
    // Keep the keyboard on the picture that moved.
    if (focus) requestAnimationFrame(() => list.current?.children[to]?.querySelector<HTMLButtonElement>(`[data-move="${focus}"]`)?.focus());
  };

  return (
    <div className="space-y-3">
      <div>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Picture shape">
          {(Object.keys(SHAPES) as SlideShape[]).map((id) => (
            <button key={id} type="button" role="radio" aria-checked={shape === id} onClick={() => shape !== id && state.setShape(id)}
              className={cn('inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition',
                shape === id ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary' : 'border-border bg-card text-muted-foreground hover:text-foreground')}>
              <span aria-hidden className={cn('rounded-[3px] border-2 border-current', id === 'portrait' ? 'h-4 w-[13px]' : id === 'square' ? 'h-3.5 w-3.5' : 'h-3 w-[18px] border-dashed')} />
              {SHAPES[id].label}
              {id === 'portrait' && <span className="rounded-full bg-highlight-soft px-1.5 text-[10px] font-bold text-highlight-foreground ring-1 ring-highlight/40">Best</span>}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">{SHAPES[shape].hint}{shape === 'original' && many ? ' Instagram crops every slide to the shape of the first.' : ''}</p>
      </div>

      <ol ref={list} className="grid grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-3" aria-label="Pictures in order">
        {slides.map((s, i) => (
          <li key={s.id}
            draggable={many}
            onDragStart={(e) => { setDragging(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
            onDragOver={(e) => { if (dragging !== null) { e.preventDefault(); e.stopPropagation(); setOver(i); } }}
            onDrop={(e) => { if (dragging !== null) { e.preventDefault(); e.stopPropagation(); move(dragging, i); setDragging(null); setOver(null); } }}
            onDragEnd={() => { setDragging(null); setOver(null); }}
            className={cn('overflow-hidden rounded-xl border bg-card transition', many && 'cursor-grab active:cursor-grabbing',
              dragging === i && 'opacity-40', over === i && dragging !== null && dragging !== i ? 'border-primary ring-2 ring-primary/30' : s.status === 'error' ? 'border-rose-300' : 'border-border')}>
            <div className="relative bg-muted" style={{ aspectRatio: SHAPES[shape].ratio || '1 / 1' }}>
              <img src={s.preview} alt={`Picture ${i + 1}`} draggable={false} className="h-full w-full object-contain"
                onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (!s.aspect && s.status === 'ready' && w && h) state.measured(s.id, w / h); }} />
              {many && <span className="absolute left-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-black/65 px-1 text-[11px] font-bold text-white">{i + 1}</span>}
              {s.status === 'working' && <span role="status" aria-label={`Preparing picture ${i + 1}`} className="absolute inset-0 flex items-center justify-center bg-card/60"><Spinner /></span>}
              {s.status === 'error' && (
                <button type="button" onClick={() => state.retry(s.id)} className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-rose-50/95 p-2 text-center text-[11px] font-medium leading-tight text-rose-800">
                  <RefreshCw className="h-4 w-4" aria-hidden /> {s.error}<span className="font-bold underline">Try again</span>
                </button>
              )}
            </div>
            <div className="flex divide-x divide-border border-t border-border">
              {many && <button type="button" data-move="Earlier" className={tool} disabled={i === 0} aria-label={`Move picture ${i + 1} earlier`} onClick={() => move(i, i - 1, 'Earlier')}><ChevronLeft className="h-4 w-4" /></button>}
              {s.source && shape !== 'original' && (
                <button type="button" className={tool} disabled={s.status === 'working'} title={s.fit === 'fit' ? 'Fill the frame (crops the edges)' : 'Show the whole picture'}
                  aria-label={s.fit === 'fit' ? `Fill the frame with picture ${i + 1}` : `Show all of picture ${i + 1}`} onClick={() => state.setFit(s.id, s.fit === 'fit' ? 'fill' : 'fit')}>
                  {s.fit === 'fit' ? <Expand className="h-3.5 w-3.5" /> : <Shrink className="h-3.5 w-3.5" />}
                </button>
              )}
              <button type="button" className={cn(tool, 'hover:text-rose-600')} aria-label={`Remove picture ${i + 1}`} onClick={() => state.remove(s.id)}><Trash2 className="h-3.5 w-3.5" /></button>
              {many && <button type="button" data-move="Later" className={tool} disabled={i === slides.length - 1} aria-label={`Move picture ${i + 1} later`} onClick={() => move(i, i + 1, 'Later')}><ChevronRight className="h-4 w-4" /></button>}
            </div>
          </li>
        ))}
        {slides.length < MAX_SLIDES && (
          <li>
            <button type="button" onClick={onAddClick}
              className="flex h-full min-h-32 w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-border p-2 text-xs font-semibold text-muted-foreground transition hover:border-primary/50 hover:text-primary">
              <Plus className="h-5 w-5" /> Add more
              <span className="font-normal">{slides.length} of {MAX_SLIDES}</span>
            </button>
          </li>
        )}
      </ol>
    </div>
  );
}
