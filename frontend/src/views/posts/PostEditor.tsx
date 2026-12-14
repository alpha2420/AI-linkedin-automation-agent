import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Check, Eye, ImagePlus, MessageCircle, RotateCcw, Send, Share2, ThumbsUp, Trash2, X } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { cn } from '../../lib/cn';
import { LinkedInPreview, readAsBase64 } from './PostStudio';
import { StatusPill } from './PostBits';
import { LINKEDIN_MAX_CHARS, type Persona } from './prompts';
import { canDelete, canEdit, isPdf, statusOf, toLocalInput, whenLabel, type Post } from './postModel';
import { TargetStatusChips } from './platforms/TargetStatusChips';
import { platformsApi } from './platforms/platformsApi';
import { SlideStrip } from './platforms/SlideStrip';
import { useSlides } from './platforms/useSlides';
import { rescheduleTargets, retryChoicesFrom, type RetryChoices, type Target } from './platforms/platformModel';

const field = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

function quickTimes(now = new Date()): Array<{ label: string; value: Date }> {
  const at = (days: number, h: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h, 0);
  const nextMon = (8 - now.getDay()) % 7 || 7;
  return [
    { label: 'Tomorrow 9:00', value: at(1, 9) },
    { label: 'Tomorrow 13:00', value: at(1, 13) },
    { label: 'Next Monday 9:00', value: at(nextMon, 9) },
  ];
}

/**
 * Opens a post: edit text, image and time with a live LinkedIn preview, then save as draft,
 * schedule, publish now or delete. Published posts open read-only with their numbers.
 */
export function PostEditor({ post, workspace, persona, schedulerBase, busy, onClose, onSaved, onPublish, onDelete, onReview, onRetry }: {
  post: Post | null;
  workspace: boolean;
  persona?: Persona;
  schedulerBase: string;
  busy?: string;
  onClose: () => void;
  onSaved: () => void;
  onPublish: (post: Post) => void;
  onDelete: (post: Post) => void;
  onReview?: (post: Post, decision: 'APPROVE' | 'REJECT') => void;
  onRetry?: (post: Post) => void;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [when, setWhen] = useState('');
  const [saving, setSaving] = useState<'' | 'draft' | 'schedule'>('');
  const [uploading, setUploading] = useState(false);
  const [targetBusy, setTargetBusy] = useState<string | null>(null);
  const [retryChoices, setRetryChoices] = useState<RetryChoices | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Multi-platform posts: pictures are slides. Account posts keep their single image or PDF.
  const slides = useSlides();
  const { load: loadSlides } = slides;

  useEffect(() => {
    if (!post) return;
    setTitle(post.title || '');
    setContent(post.content || '');
    // Pictures become slides; a PDF, a video post or an account post stays as it is.
    const pictures = post.imageUrls && post.imageUrls.length > 1 ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [];
    const asSlides = !workspace && !isPdf(post.imageUrl);
    setImageUrl(asSlides ? '' : post.imageUrl || '');
    loadSlides(asSlides ? pictures : []);
    const future = new Date(post.scheduledTime).getTime() > Date.now();
    setWhen(toLocalInput(future ? post.scheduledTime : quickTimes()[0].value));
  }, [post, workspace, loadSlides]);

  if (!post) return <Modal open={false} onClose={onClose} />;

  const s = statusOf(post, workspace);
  const editable = canEdit(post);
  const savedPictures = post.imageUrls && post.imageUrls.length > 1 ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [];
  const pictures = slides.slides.length ? slides.urls : imageUrl ? [imageUrl] : [];
  const mediaChanged = slides.busy || slides.failed || pictures.join('\n') !== savedPictures.join('\n');
  const dirty = title !== (post.title || '') || content !== (post.content || '') || mediaChanged;
  const pictureMode = !workspace && !imageUrl && post.mediaType !== 'VIDEO';
  const targets = post.targets || [];
  const toLinkedIn = !targets.length || targets.some((t) => t.platform === 'LINKEDIN');
  const over = toLinkedIn && content.length > LINKEDIN_MAX_CHARS;

  const targetAction = async (t: Target, kind: 'retry' | 'cancel', connectionId?: string) => {
    setTargetBusy(t.id);
    try {
      await (kind === 'retry' ? platformsApi.retry(t.id, connectionId) : platformsApi.cancel(t.id));
      setRetryChoices(null);
      showToast(kind === 'retry' ? 'Retry queued. It goes out within a minute or two.' : 'Cancelled for this platform.', 'success');
      onSaved();
    } catch (err: any) {
      const choices = kind === 'retry' ? retryChoicesFrom(t.id, err) : null;
      setRetryChoices(choices);
      if (!choices) showToast(err?.message || (kind === 'retry' ? 'Could not retry.' : 'Could not cancel.'), 'error');
    } finally {
      setTargetBusy(null);
    }
  };

  /** Files chosen for a multi-platform post: pictures become slides, a PDF replaces them. */
  const addFiles = (files: File[]) => {
    const pdf = files.find((f) => f.type === 'application/pdf');
    if (pdf && !slides.slides.length) { void upload(pdf); return; }
    const images = files.filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));
    if (images.length < files.length) showToast(pdf ? 'A PDF can’t be mixed with pictures.' : 'Use PNG, JPG, GIF or WebP pictures.', 'error');
    if (images.length) { setImageUrl(''); slides.add(images); }
  };

  const upload = async (file?: File) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) { showToast('Files must be 8 MB or smaller.', 'error'); return; }
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(file.type) && file.type !== 'application/pdf') { showToast('Use a PNG, JPG, GIF or WebP image, or a PDF carousel.', 'error'); return; }
    setUploading(true);
    try {
      const data = await apiRequest<{ imageUrl: string }>(`${schedulerBase}/upload-image`, { method: 'POST', body: { base64: await readAsBase64(file), filename: file.name }, timeoutMs: 120_000 });
      setImageUrl(data.imageUrl);
    } catch (err: any) {
      showToast(err.message || 'Upload failed.', 'error');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const save = async (mode: 'draft' | 'schedule') => {
    if (!title.trim() || !content.trim()) { showToast('A post needs a title and some text.', 'error'); return; }
    if (over) { showToast(`LinkedIn allows ${LINKEDIN_MAX_CHARS.toLocaleString()} characters. Shorten the post first.`, 'error'); return; }
    if (slides.busy) { showToast('Your pictures are still being prepared. Try again in a moment.', 'info'); return; }
    if (slides.failed) { showToast('One picture could not be added. Try it again or remove it.', 'error'); return; }
    const date = new Date(when);
    if (mode === 'schedule' && (isNaN(date.getTime()) || date.getTime() < Date.now() + 60_000)) { showToast('Pick a time in the future.', 'error'); return; }
    setSaving(mode);
    try {
      await apiRequest(`${schedulerBase}/${post.id}`, {
        method: 'PUT',
        body: {
          title: title.trim(), content,
          ...(workspace ? { imageUrl: imageUrl || null } : mediaChanged ? { imageUrls: pictures, mediaType: !pictures.length ? 'NONE' : isPdf(pictures[0]) ? 'DOCUMENT' : 'IMAGE' } : {}),
          ...(mode === 'schedule' ? { scheduledTime: date.toISOString(), status: 'SCHEDULED' } : { status: 'DRAFT' }),
          // Multi-platform posts: move every destination by the same amount, keeping their own times.
          ...(!workspace && targets.length && mode === 'schedule' ? { targets: rescheduleTargets(targets, post.scheduledTime, date) } : {}),
        },
      });
      showToast(mode === 'draft' ? 'Saved as a draft.' : workspace ? 'Saved and sent for approval.' : `Scheduled for ${whenLabel(date.toISOString())}.`, 'success');
      onSaved();
      onClose();
    } catch (err: any) {
      showToast(err.message || 'Could not save the post.', 'error');
    } finally {
      setSaving('');
    }
  };

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        {canDelete(post, workspace) && (
          <Button variant="ghost" onClick={() => onDelete(post)} className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"><Trash2 className="h-4 w-4" /> Delete</Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!editable && <Button variant="secondary" onClick={onClose}>Close</Button>}
        {workspace && s === 'FAILED' && onRetry && <Button variant="secondary" loading={busy === `retry:${post.id}`} onClick={() => onRetry(post)}><RotateCcw className="h-4 w-4" /> Retry</Button>}
        {workspace && s === 'REVIEW' && !dirty && onReview && (
          <>
            <Button variant="secondary" loading={busy === `review:${post.id}`} onClick={() => onReview(post, 'REJECT')}><X className="h-4 w-4" /> Reject</Button>
            <Button loading={busy === `review:${post.id}`} onClick={() => onReview(post, 'APPROVE')}><Check className="h-4 w-4" /> Approve &amp; schedule</Button>
          </>
        )}
        {editable && (
          <>
            {s !== 'REVIEW' && !dirty && <Button variant="secondary" onClick={() => onPublish(post)}><Send className="h-4 w-4" /> Publish now</Button>}
            <Button variant="secondary" loading={saving === 'draft'} disabled={!!saving} onClick={() => void save('draft')}>Save as draft</Button>
            <Button loading={saving === 'schedule'} disabled={!!saving} onClick={() => void save('schedule')}><CalendarClock className="h-4 w-4" /> {workspace ? 'Send for approval' : 'Schedule'}</Button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <Modal open onClose={onClose} size="xl" footer={footer}
      title={<div className="flex items-center gap-3"><StatusPill status={s} /><span className="text-sm font-semibold text-foreground">{editable ? 'Edit post' : 'Post details'}</span></div>}>
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-5">
          {post.status === 'FAILED' && post.lastError && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"><b>Didn’t publish:</b> {post.lastError}</div>}
          {!workspace && targets.length > 0 && (
            <section className="space-y-2" aria-label="Destinations">
              <p className="text-xs font-semibold text-muted-foreground">Destinations</p>
              <TargetStatusChips targets={targets} busyId={targetBusy} retryChoices={retryChoices} onRetry={(t, connectionId) => void targetAction(t, 'retry', connectionId)} onCancel={(t) => void targetAction(t, 'cancel')} />
            </section>
          )}
          {post.status === 'MISSED' && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">This post’s time passed before it could go out. Pick a new time and schedule it again.</div>}
          {workspace && post.reviewNote && <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-800"><b>Review note:</b> {post.reviewNote}</div>}

          {!editable && (
            <div className="grid grid-cols-4 gap-3">
              {[[Eye, 'Views', post.impressions, 'text-sky-600 bg-sky-50'], [ThumbsUp, 'Likes', post.likes, 'text-teal-600 bg-teal-50'], [MessageCircle, 'Comments', post.comments, 'text-violet-600 bg-violet-50'], [Share2, 'Reposts', post.shares, 'text-amber-600 bg-amber-50']].map(([Icon, label, n, tone]) => {
                const I = Icon as typeof Eye;
                return (
                  <div key={label as string} className="rounded-xl border border-border p-3">
                    <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg', tone as string)}><I className="h-4 w-4" /></span>
                    <p className="mt-2 text-xl font-bold tabular-nums text-foreground">{post.statsSyncedAt ? (n as number) ?? 0 : '–'}</p>
                    <p className="text-xs text-muted-foreground">{label as string}</p>
                  </div>
                );
              })}
              <p className="col-span-4 -mt-1 text-[11px] text-muted-foreground">{post.statsSyncedAt ? `Read from LinkedIn ${whenLabel(post.statsSyncedAt)}. Updates every few hours while Co-Pilot runs.` : 'Not read from LinkedIn yet. Use “Refresh numbers” in All posts.'}</p>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-muted-foreground">Title <span className="font-normal">(only you see this)</span></span>
            <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} disabled={!editable} maxLength={200} />
          </label>

          <label className="block space-y-1.5">
            <span className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              Post text
              <span className={cn('tabular-nums', over ? 'text-rose-600' : content.length > LINKEDIN_MAX_CHARS * 0.9 ? 'text-amber-600' : '')}>{content.length.toLocaleString()} / {LINKEDIN_MAX_CHARS.toLocaleString()}</span>
            </span>
            <textarea className={cn(field, 'min-h-[260px] resize-y leading-relaxed', over && 'border-rose-400')} value={content} onChange={(e) => setContent(e.target.value)} disabled={!editable} />
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-muted-foreground">{pictureMode ? 'Pictures' : 'Image or carousel'}</span>
            {pictureMode && editable && (slides.slides.length
              ? <SlideStrip state={slides} onAddClick={() => fileRef.current?.click()} />
              : <Button variant="secondary" size="sm" loading={uploading} onClick={() => fileRef.current?.click()}><ImagePlus className="h-3.5 w-3.5" /> Add pictures</Button>)}
            {pictureMode && editable && <input ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" aria-label="Add pictures" className="hidden" onChange={(e) => { const files = [...(e.target.files || [])]; e.target.value = ''; addFiles(files); }} />}
            {pictureMode && !editable && (
              <div className="flex flex-wrap gap-2">
                {slides.previews.length ? slides.previews.map((src, i) => <img key={i} src={src} alt={`Picture ${i + 1}`} className="h-16 w-16 rounded-lg border border-border object-cover" />) : <p className="text-sm text-muted-foreground">No pictures.</p>}
              </div>
            )}
            {!pictureMode && post.mediaType === 'VIDEO' && !workspace && <p className="text-sm text-muted-foreground">This post has a video.</p>}
            {!pictureMode && (workspace || post.mediaType !== 'VIDEO') && <div className="flex items-center gap-3">
              {imageUrl
                ? (/\.pdf(\?|$)/i.test(imageUrl)
                  ? <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-border bg-muted text-xs font-bold text-primary">PDF</span>
                  : <img src={imageUrl} alt="" className="h-16 w-16 rounded-lg border border-border object-cover" />)
                : <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground"><ImagePlus className="h-5 w-5" /></span>}
              {editable && (
                <div className="flex flex-wrap gap-2">
                  <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
                  <Button variant="secondary" size="sm" loading={uploading} onClick={() => fileRef.current?.click()}><ImagePlus className="h-3.5 w-3.5" /> {imageUrl ? 'Replace' : 'Upload'}</Button>
                  {imageUrl && <Button variant="ghost" size="sm" onClick={() => setImageUrl('')}>Remove</Button>}
                </div>
              )}
            </div>}
          </div>

          {editable ? (
            <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-4">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><CalendarClock className="h-3.5 w-3.5" /> When should it go out?</span>
              <div className="flex flex-wrap items-center gap-2">
                <input type="datetime-local" className={cn(field, 'w-auto py-2')} value={when} min={toLocalInput(new Date())} onChange={(e) => setWhen(e.target.value)} />
                {quickTimes().map((q) => (
                  <button key={q.label} type="button" onClick={() => setWhen(toLocalInput(q.value))}
                    className={cn('rounded-full px-3 py-1 text-xs font-semibold ring-1 transition', when === toLocalInput(q.value) ? 'bg-primary/10 text-primary ring-primary/30' : 'bg-card text-muted-foreground ring-border hover:text-foreground')}>
                    {q.label}
                  </button>
                ))}
              </div>
              {workspace && <p className="text-xs text-muted-foreground">Account posts need approval before they publish. Saving changes sends this post for approval again.</p>}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{s === 'PUBLISHED' ? 'Published' : 'Publishing'} {whenLabel(post.publishedAt || post.scheduledTime)}</p>
          )}
        </div>

        <div className="lg:sticky lg:top-0 lg:self-start">
          <p className="mb-2 text-xs font-semibold text-muted-foreground">Preview</p>
          <LinkedInPreview text={content} imageUrl={imageUrl || slides.previews[0] || ''} images={slides.previews} aspect={slides.slides[0]?.aspect ? Math.min(1.91, Math.max(0.8, slides.slides[0].aspect)) : undefined} persona={persona} />
        </div>
      </div>
    </Modal>
  );
}
