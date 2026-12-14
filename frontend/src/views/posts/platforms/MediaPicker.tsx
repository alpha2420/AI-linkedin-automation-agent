import { useRef, useState, type ReactNode } from 'react';
import { FileText, Film, ImagePlus, Images, Ruler, Trash2, Upload } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { showToast } from '../../../toast';
import { SlideStrip } from './SlideStrip';
import { MAX_SLIDES } from './slides';
import type { SlidesState } from './useSlides';
import { classifyFile, ratioAdvice, type Capabilities, type PlatformId } from './platformModel';

const ACCEPT_IMAGES = 'image/png,image/jpeg,image/gif,image/webp';

/**
 * Drop zone for up to ten pictures (they become slides), one video, or one PDF. Pictures are
 * prepared and uploaded by `slides`; uploading a video or PDF is the parent's job.
 */
export function MediaPicker({ slides, pdfUrl, videoUrl, uploading, platforms, onPdfFile, onVideoFile, onClear, onMeasure, onImages, extra }: {
  slides: SlidesState;
  pdfUrl: string;
  videoUrl: string;
  /** A video or PDF is being uploaded. */
  uploading: boolean;
  /** Selected platforms, for the video shape advice. */
  platforms: { id: PlatformId; capabilities: Capabilities }[];
  onPdfFile: (file: File) => void;
  onVideoFile: (file: File) => void;
  /** Remove the video or PDF. */
  onClear: () => void;
  /** Width ÷ height of the video once the browser has read it. */
  onMeasure: (aspect: number | null) => void;
  /** Called before pictures are added, so the parent can drop a video or PDF. */
  onImages: () => void;
  /** Extra controls under the drop zone (e.g. "or use an image link"). */
  extra?: ReactNode;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [aspect, setAspect] = useState<number | null>(null);
  const hasSlides = slides.slides.length > 0;

  const take = (list?: FileList | null) => {
    const files = [...(list || [])];
    if (fileRef.current) fileRef.current.value = '';
    if (!files.length) return;
    const pictures: File[] = [];
    let single: { file: File; kind: 'VIDEO' | 'DOCUMENT' } | null = null;
    for (const file of files) {
      const kind = classifyFile(file);
      if ('error' in kind) showToast(files.length > 1 ? `${file.name}: ${kind.error}` : kind.error, 'error');
      else if (kind.kind === 'IMAGE') pictures.push(file);
      else single ??= { file, kind: kind.kind };
    }
    if (pictures.length || hasSlides) {
      // A post has pictures or a video, never both: every platform treats them as different posts.
      if (single) showToast(`Pictures can’t be mixed with a ${single.kind === 'VIDEO' ? 'video' : 'PDF'} in one post. The ${single.kind === 'VIDEO' ? 'video' : 'PDF'} was left out.`, 'info');
      if (pictures.length) { onImages(); slides.add(pictures); }
      return;
    }
    if (single?.kind === 'VIDEO') onVideoFile(single.file);
    else if (single) onPdfFile(single.file);
  };

  const input = (
    <input ref={fileRef} type="file" multiple className="hidden" aria-label={hasSlides ? 'Add more pictures' : 'Choose pictures, a video or a PDF'}
      accept={hasSlides ? ACCEPT_IMAGES : `${ACCEPT_IMAGES},application/pdf,video/mp4,video/quicktime`} onChange={(e) => take(e.target.files)} />
  );
  const drop = {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(false); take(e.dataTransfer.files); } },
  };

  if (hasSlides) {
    const n = slides.slides.length;
    return (
      <div {...drop} className={cn('space-y-3 rounded-2xl border p-4 transition', dragging ? 'border-primary bg-primary/5' : 'border-border')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 font-semibold text-foreground">
            <Images className="h-4 w-4 text-primary" /> {n === 1 ? '1 picture' : `${n} slides`}
            <span className="text-xs font-normal text-muted-foreground">{n === 1 ? '· add more to make swipeable slides' : '· drag to change the order'}</span>
          </p>
          <Button size="sm" variant="ghost" onClick={() => slides.load()}><Trash2 className="h-3.5 w-3.5" /> Remove all</Button>
        </div>
        <SlideStrip state={slides} onAddClick={() => fileRef.current?.click()} />
        {input}
      </div>
    );
  }

  if (videoUrl || pdfUrl) {
    const advice = videoUrl ? ratioAdvice(aspect, platforms) : null;
    return (
      <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-border p-4">
        {videoUrl ? (
          <video src={videoUrl} preload="metadata" muted className="h-20 w-20 rounded-xl bg-black object-cover" aria-label="Attached video"
            onLoadedMetadata={(e) => { const { videoWidth: w, videoHeight: h } = e.currentTarget; const a = w > 0 && h > 0 ? w / h : null; setAspect(a); onMeasure(a); }} />
        ) : <span className="flex h-20 w-20 items-center justify-center rounded-xl bg-primary/10"><FileText className="h-7 w-7 text-primary" /></span>}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 font-semibold text-foreground">{videoUrl ? <><Film className="h-4 w-4 text-primary" /> Video added</> : 'PDF added'}</p>
          {advice
            ? <p className="mt-0.5 flex items-start gap-1.5 text-xs text-muted-foreground"><Ruler className="mt-px h-3.5 w-3.5 shrink-0" /> {advice}</p>
            : <p className="mt-0.5 text-xs text-muted-foreground">{pdfUrl ? 'PDFs only publish to LinkedIn. To post slides everywhere, add them as pictures instead.' : 'Choose platforms to see how it fits.'}</p>}
        </div>
        <Button size="sm" variant="secondary" loading={uploading} onClick={() => fileRef.current?.click()}>Replace</Button>
        <Button size="icon" variant="ghost" aria-label="Remove media" onClick={() => { setAspect(null); onMeasure(null); onClear(); }}><Trash2 className="h-4 w-4" /></Button>
        {input}
      </div>
    );
  }

  return (
    <div {...drop} className={cn('flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center transition', dragging ? 'border-primary bg-primary/5' : 'border-border')}>
      <span className="flex items-center gap-2 text-muted-foreground"><ImagePlus className="h-6 w-6" /><Film className="h-6 w-6" /></span>
      <p className="font-semibold text-foreground">Add pictures or a video</p>
      <p className="text-xs text-muted-foreground">Choose up to {MAX_SLIDES} pictures together to make slides. They are sized for every feed automatically.</p>
      <Button size="sm" variant="secondary" loading={uploading} onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Choose files</Button>
      <p className="text-[11px] text-muted-foreground">JPG, PNG, WebP or GIF · MP4 or MOV up to 200 MB · PDF for LinkedIn only</p>
      {extra}
      {input}
    </div>
  );
}
