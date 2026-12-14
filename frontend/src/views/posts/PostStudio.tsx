import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Calendar as CalendarIcon, Check, ChevronDown, Copy, ExternalLink, FileText, ImagePlus,
  Globe, Link2, MessageSquareText, Repeat2, RotateCcw, Save, Search, SendHorizontal, Sparkles, ThumbsUp, Trash2, Upload, X
} from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { ASPECTS, LENGTHS, POST_FORMATS, TONES, formatById, type Aspect, type Length, type Tone } from './postFormats';
import { buildImagePrompt, buildPostPrompt, buildResearchPrompt, LINKEDIN_MAX_CHARS, type Brief, type Persona } from './prompts';
import { AI_TOOLS, TASK_COPY, openInTool, type AiTool, type ToolTask } from './aiTools';
import { checkPost, visiblePart } from './postChecks';
import { MediaPicker } from './platforms/MediaPicker';
import { PublishPanel } from './platforms/PublishPanel';
import { SwipeSlides } from './platforms/FeedMedia';
import { usePlatforms } from './platforms/usePlatforms';
import { platformsApi } from './platforms/platformsApi';
import { mediaTypeOf } from './platforms/platformModel';
import { useSlides } from './platforms/useSlides';

const input = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

const STEPS = ['Format', 'Topic', 'Write', 'Media & publish'] as const;

/** Small brand tile used in the AI tool chips. */
export function ToolLogo({ tool, size = 'sm' }: { tool: AiTool; size?: 'sm' | 'md' }) {
  return (
    <span className={cn('flex shrink-0 items-center justify-center rounded-lg font-bold ring-2 ring-card', tool.tile,
      size === 'sm' ? 'h-6 w-6 text-xs' : 'h-8 w-8 text-sm')}>
      <span className={tool.id === 'gemini' ? 'bg-gradient-to-br from-[#4796E3] via-[#9177C7] to-[#CA6673] bg-clip-text text-transparent' : ''}>{tool.glyph}</span>
    </span>
  );
}

/** One row of AI tools that can do `task` (others are simply not shown), plus "Copy prompt". */
export function ToolChips({ task, onUse, onCopy }: { task: ToolTask; onUse: (tool: AiTool) => void; onCopy: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {AI_TOOLS.filter((t) => t.tasks.includes(task)).map((tool) => (
        <button key={tool.id} type="button" onClick={() => onUse(tool)} aria-label={`${TASK_COPY[task].title} with ${tool.name}`}
          className="inline-flex items-center gap-2 rounded-full border border-border bg-card py-1 pl-1 pr-3 text-sm font-medium text-foreground transition hover:border-primary/40 hover:shadow-sm">
          <ToolLogo tool={tool} /> {tool.name}
          {tool.bestFor === task && <span className="rounded-full bg-highlight-soft px-1.5 text-[10px] font-bold text-highlight-foreground ring-1 ring-highlight/40">Best</span>}
        </button>
      ))}
      <button type="button" onClick={onCopy} className="inline-flex items-center gap-1 px-1 text-xs font-semibold text-muted-foreground hover:text-primary">
        <Copy className="h-3.5 w-3.5" /> Copy prompt
      </button>
    </div>
  );
}

function Stepper({ step, maxStep, onGo }: { step: number; maxStep: number; onGo: (i: number) => void }) {
  return (
    <ol className="flex items-center">
      {STEPS.map((label, i) => {
        const done = i < step;
        const reachable = i <= maxStep;
        return (
          <li key={label} className={cn('flex items-center', i < STEPS.length - 1 && 'flex-1')}>
            <button type="button" disabled={!reachable} onClick={() => onGo(i)} aria-current={i === step ? 'step' : undefined}
              className={cn('flex items-center gap-2 rounded-full py-1 pr-2 text-sm transition', reachable ? 'cursor-pointer' : 'cursor-not-allowed opacity-50')}>
              <span className={cn('flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold transition',
                i === step ? 'bg-primary text-primary-foreground ring-4 ring-primary/15' : done ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground')}>
                {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={cn('hidden font-semibold sm:inline', i === step ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
            </button>
            {i < STEPS.length - 1 && <span className={cn('mx-2 h-px flex-1', i < step ? 'bg-primary/40' : 'bg-border')} />}
          </li>
        );
      })}
    </ol>
  );
}

function StepFooter({ onBack, onNext, nextLabel, nextDisabled, hint }: { onBack?: () => void; onNext?: () => void; nextLabel?: string; nextDisabled?: boolean; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
      {onBack ? <Button variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" /> Back</Button> : <span />}
      <div className="flex items-center gap-3">
        {hint && <span className="hidden text-xs text-muted-foreground sm:inline">{hint}</span>}
        {onNext && <Button size="lg" disabled={nextDisabled} onClick={onNext}>{nextLabel || 'Next'} <ArrowRight className="h-4 w-4" /></Button>}
      </div>
    </div>
  );
}

export function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}

export function LinkedInPreview({ text, imageUrl, images = [], aspect = 4 / 5, persona }: { text: string; imageUrl: string; /** Two or more: shown as slides. */ images?: string[]; aspect?: number; persona?: Persona }) {
  const [expanded, setExpanded] = useState(false);
  const visible = visiblePart(text);
  const truncated = text.trim().length > visible.length;
  const isPdf = imageUrl.toLowerCase().split('?')[0].endsWith('.pdf');
  const name = persona?.name || 'You';
  return (
    <div className="rounded-xl border border-border bg-white text-[#191919] shadow-sm dark:bg-card dark:text-foreground">
      <div className="flex gap-2.5 p-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/15 text-sm font-bold text-primary">{name.charAt(0).toUpperCase()}</span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="truncate text-xs text-[#666] dark:text-muted-foreground">{[persona?.jobTitle, persona?.companyName].filter(Boolean).join(' at ') || 'Your headline'}</p>
          <p className="text-xs text-[#666] dark:text-muted-foreground">Now · <Globe className="inline h-3 w-3 align-[-2px]" aria-hidden /></p>
        </div>
      </div>
      <div className="whitespace-pre-wrap px-3 pb-3 text-sm leading-relaxed">
        {text.trim() ? (expanded || !truncated ? text.trim() : <>{visible}<button type="button" onClick={() => setExpanded(true)} className="text-[#666] hover:underline">…see more</button></>)
          : <span className="text-[#999]">Your post will appear here exactly as people see it in the feed.</span>}
      </div>
      {images.length > 1 ? <SwipeSlides images={images} aspect={aspect} label="Slides" /> : imageUrl && (isPdf
        ? <div className="flex items-center gap-2 border-t border-border bg-muted/40 p-4 text-sm"><FileText className="h-5 w-5 text-primary" /> Carousel (PDF document)</div>
        : <img src={imageUrl} alt="Post visual" className="max-h-[420px] w-full border-t border-border object-cover" />)}
      <div className="flex justify-around border-t border-border py-2 text-xs font-semibold text-[#666] dark:text-muted-foreground">
        <span className="flex items-center gap-1"><ThumbsUp className="h-3.5 w-3.5" /> Like</span><span className="flex items-center gap-1"><MessageSquareText className="h-3.5 w-3.5" /> Comment</span><span className="flex items-center gap-1"><Repeat2 className="h-3.5 w-3.5" /> Repost</span><span className="flex items-center gap-1"><SendHorizontal className="h-3.5 w-3.5" /> Send</span>
      </div>
    </div>
  );
}

export function PostStudio({ token, generatorEndpoint, schedulerBase, accountWorkspace, persona, onSaved, children }: {
  token: string | null;
  generatorEndpoint: string;
  schedulerBase: string;
  accountWorkspace?: { accountId: string; accountName: string };
  persona?: Persona;
  onSaved: () => void;
  /** Extra tool shown on request from step 1 (the bulk PDF scheduler). */
  children?: React.ReactNode;
}) {
  const [formatId, setFormatId] = useState(POST_FORMATS[0].id);
  const [topic, setTopic] = useState('');
  const [audience, setAudience] = useState('');
  const [tone, setTone] = useState<Tone>('Professional');
  const [length, setLength] = useState<Length>('medium');
  const [extra, setExtra] = useState('');
  const [moreOptions, setMoreOptions] = useState(false);
  const [step, setStep] = useState(0);
  const [copilotImage, setCopilotImage] = useState('');
  const [showLink, setShowLink] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [content, setContent] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [aspect, setAspect] = useState<Aspect>(POST_FORMATS[0].aspect);
  const [imageLink, setImageLink] = useState('');
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState<'' | 'DRAFT' | 'SCHEDULED'>('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [lastTool, setLastTool] = useState<{ tool: string; task: ToolTask } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Multi-platform publishing (personal calendar only; managed accounts stay LinkedIn-only).
  const multi = !accountWorkspace;
  const platformsState = usePlatforms(multi);
  const slides = useSlides();
  const [importing, setImporting] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoBytes, setVideoBytes] = useState<number | null>(null);
  const [aspect2, setAspect2] = useState<number | null>(null);

  const format = formatById(formatId);
  const brief: Brief = { format, topic, audience, tone, length, extra };
  const researchPrompt = useMemo(() => buildResearchPrompt(brief, persona), [formatId, topic, audience, persona]); // eslint-disable-line react-hooks/exhaustive-deps
  const postPrompt = useMemo(() => buildPostPrompt(brief, persona), [formatId, topic, audience, tone, length, extra, persona]); // eslint-disable-line react-hooks/exhaustive-deps
  const imagePrompt = useMemo(() => buildImagePrompt(brief, aspect, content), [formatId, topic, tone, aspect, content]); // eslint-disable-line react-hooks/exhaustive-deps
  const checks = useMemo(() => checkPost(content), [content]);
  const passed = checks.filter((c) => c.ok).length;

  const chooseFormat = (id: string) => { setFormatId(id); setAspect(formatById(id).aspect); };

  const promptFor = (task: ToolTask) => task === 'research' ? researchPrompt : task === 'write' ? postPrompt : imagePrompt;

  const useTool = async (tool: AiTool, task: ToolTask) => {
    if (task !== 'image' && !topic.trim()) { showToast('Add your topic first.', 'error'); setStep(1); return; }
    const copied = await openInTool(tool, promptFor(task));
    setLastTool({ tool: tool.name, task });
    showToast(tool.prefills
      ? `${tool.name} opened with your prompt.${copied ? ' It’s also copied, in case you need to paste it.' : ''}`
      : `${tool.name} opened. ${copied ? 'Paste the prompt with Ctrl+V / ⌘V.' : 'Use “Copy prompt” and paste it there.'}`, 'success');
  };

  const copyPrompt = async (task: ToolTask) => {
    try { await navigator.clipboard.writeText(promptFor(task)); showToast('Prompt copied.', 'success'); }
    catch { showToast('Could not copy. Open “See the prompt” and copy it by hand.', 'error'); }
  };

  const generate = async () => {
    if (!topic.trim() || !token) return;
    setGenerating(true);
    try {
      // Co-Pilot gets the same format guidance as the external tools.
      const guidance = [
        `Format: ${format.name}. Structure: ${format.structure.join(' → ')}.`,
        `Tone: ${tone}. Length: ${LENGTHS[length].chars}.`,
        audience && `Audience: ${audience}.`,
        'Plain text only, no markdown. Hook in the first line. End with a question and 3–5 hashtags.',
        extra,
      ].filter(Boolean).join(' ');
      const data = await apiRequest<{ content: string; imageUrl?: string }>(generatorEndpoint, {
        method: 'POST', body: { postType: format.generatorType, topic, extraInstructions: guidance }
      });
      setContent(data.content);
      // Co-Pilot's quick image is rough (free generator, can have garbled text), so it's only
      // offered in the image step, never attached automatically.
      setCopilotImage(data.imageUrl || '');
      showToast('Your post is ready. Edit it below if you like.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Could not generate the post.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) { showToast('Files must be 8 MB or smaller.', 'error'); return; }
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(file.type) && file.type !== 'application/pdf') {
      showToast('Use a PNG, JPG, GIF or WebP image, or a PDF for a carousel.', 'error'); return;
    }
    setUploading(true);
    try {
      const data = await apiRequest<{ imageUrl: string }>(`${schedulerBase}/upload-image`, {
        method: 'POST', body: { base64: await readAsBase64(file), filename: file.name }, timeoutMs: 120_000
      });
      setImageUrl(data.imageUrl);
      setVideoUrl(''); setVideoBytes(null); slides.load();
      showToast(file.type === 'application/pdf' ? 'Carousel added.' : 'Image added.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Upload failed.', 'error');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const uploadVideo = async (file: File) => {
    setUploading(true);
    try {
      const data = await platformsApi.uploadVideo(await readAsBase64(file), file.name);
      setVideoUrl(data.videoUrl);
      setVideoBytes(data.bytes || file.size);
      setImageUrl(''); slides.load();
      showToast('Video added.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Video upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  };

  /** Pictures (and links to them) become slides, sized for every feed. */
  const addPictures = () => { setImageUrl(''); setVideoUrl(''); setVideoBytes(null); setAspect2(null); };
  const addFromLink = async (link: string) => {
    if (!multi) { setImageUrl(link); return; }
    setImporting(true);
    try {
      const picture = await platformsApi.readImage(link);
      addPictures();
      slides.add([picture]);
      setImageLink(''); setShowLink(false);
    } catch (err: any) {
      showToast(err.message || 'Could not use that image.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const useImageLink = () => {
    const link = imageLink.trim();
    if (!/^https:\/\/\S+$/i.test(link)) { showToast('Paste a full image link starting with https://', 'error'); return; }
    void addFromLink(link);
    if (!multi) setImageLink('');
  };

  const save = async (status: 'DRAFT' | 'SCHEDULED') => {
    if (!content.trim() || !token) return;
    if (content.length > LINKEDIN_MAX_CHARS) { showToast(`LinkedIn allows up to ${LINKEDIN_MAX_CHARS.toLocaleString()} characters.`, 'error'); return; }
    if (status === 'SCHEDULED' && (!scheduleTime || new Date(scheduleTime).getTime() < Date.now())) {
      showToast('Pick a date and time in the future.', 'error'); return;
    }
    setSaving(status);
    const when = status === 'SCHEDULED' ? new Date(scheduleTime) : new Date(Date.now() + 24 * 60 * 60 * 1000);
    try {
      const firstLine = content.trim().split('\n')[0];
      await apiRequest(schedulerBase, {
        method: 'POST',
        body: { title: (topic.trim() || firstLine).slice(0, 60) || 'Post', content: content.trim(), imageUrl: imageUrl || null, scheduledTime: when.toISOString(), status }
      });
      showToast(accountWorkspace && status === 'SCHEDULED'
        ? 'Submitted for approval. It won’t publish until approved.'
        : status === 'SCHEDULED' ? `Scheduled for ${when.toLocaleString()}.` : 'Saved to Drafts.', 'success');
      setContent(''); setImageUrl(''); setTopic(''); setExtra(''); setScheduleTime(''); setLastTool(null); setStep(0);
      onSaved();
    } catch (err: any) {
      showToast(err.message || 'Could not save the post.', 'error');
    } finally {
      setSaving('');
    }
  };

  const reset = () => { slides.load(); setVideoUrl(''); setVideoBytes(null); setAspect2(null); setCopilotImage(''); setContent(''); setImageUrl(''); setTopic(''); setAudience(''); setExtra(''); setLastTool(null); setStep(0); };

  const maxStep = !topic.trim() ? 1 : !content.trim() ? 2 : 3;
  const go = (i: number) => setStep(Math.min(i, maxStep));
  const research = AI_TOOLS.find((t) => t.id === 'perplexity')!;
  const isPdf = imageUrl.toLowerCase().split('?')[0].endsWith('.pdf');
  const hasMedia = !!(imageUrl || videoUrl || slides.slides.length);
  const firstImage = slides.slides.length ? slides.urls[0] || slides.previews[0] : imageUrl;
  // The last step shows the post in every feed, so it needs the width more than one LinkedIn preview.
  const wide = multi && step === 3;

  return (
    <div className={cn('grid gap-8', !wide && 'xl:grid-cols-[minmax(0,1fr)_380px]')}>
      {/* LEFT: one step at a time */}
      <div className="min-w-0 space-y-6">
        <Stepper step={step} maxStep={maxStep} onGo={go} />

        <section className="space-y-6 rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
          {/* STEP 1 — FORMAT */}
          {step === 0 && <>
            <div>
              <h2 className="text-xl font-bold text-foreground">What kind of post?</h2>
              <p className="mt-1 text-sm text-muted-foreground">Pick a format. The AI follows a structure that works for it.</p>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {POST_FORMATS.map((f) => {
                const active = formatId === f.id;
                return (
                  <button key={f.id} type="button" onClick={() => chooseFormat(f.id)} aria-pressed={active}
                    className={cn('flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition',
                      active ? 'border-primary bg-gradient-to-br from-highlight-soft/70 to-card shadow-md ring-1 ring-primary' : 'border-border bg-card hover:-translate-y-0.5 hover:border-highlight hover:shadow-md')}>
                    <span className={cn('flex h-11 w-11 items-center justify-center rounded-xl transition', active ? 'bg-primary text-primary-foreground' : 'bg-highlight-soft text-highlight-foreground')}><f.icon className="h-5 w-5" aria-hidden /></span>
                    <span className="text-sm font-semibold text-foreground">{f.name}</span>
                    <span className="text-xs leading-snug text-muted-foreground">{f.summary}</span>
                  </button>
                );
              })}
            </div>
            <div className="rounded-xl border border-highlight/40 border-l-4 border-l-highlight bg-highlight-soft/60 px-4 py-3 text-sm text-foreground/80">
              <span className="font-semibold text-highlight-foreground">{format.name}:</span> {format.structure.join(' → ')}
            </div>
            <StepFooter onNext={() => setStep(1)} nextLabel="Next: topic" />
            {children && (
              <div className="text-center">
                <button type="button" onClick={() => setShowBulk((v) => !v)} className="text-xs font-semibold text-muted-foreground hover:text-primary">
                  {showBulk ? 'Hide bulk upload' : 'Have many posts written already? Schedule them from a PDF'}
                </button>
              </div>
            )}
          </>}

          {/* STEP 2 — TOPIC */}
          {step === 1 && <>
            <div>
              <h2 className="text-xl font-bold text-foreground">What’s it about?</h2>
              <p className="mt-1 text-sm text-muted-foreground">One or two sentences is enough: an idea, a result, an article link or a question you often get.</p>
            </div>
            <textarea rows={4} autoFocus value={topic} onChange={(e) => setTopic(e.target.value)} className={cn(input, 'text-base leading-relaxed')}
              placeholder="e.g. Why most B2B lead lists go stale in 90 days, and the 3 checks we run before every campaign" />

            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <span className="flex items-center gap-1.5 text-muted-foreground"><Search className="h-4 w-4" /> Need facts first?</span>
              <button type="button" onClick={() => void useTool(research, 'research')} disabled={!topic.trim()}
                className="inline-flex items-center gap-2 rounded-full border border-border py-1 pl-1 pr-3 font-medium text-foreground transition hover:border-primary/40 disabled:opacity-40">
                <ToolLogo tool={research} /> Research with Perplexity <ExternalLink className="h-3 w-3 text-muted-foreground" />
              </button>
            </div>

            <div className="rounded-xl border border-border">
              <button type="button" onClick={() => setMoreOptions((v) => !v)} className="flex w-full items-center justify-between px-4 py-3 text-sm">
                <span className="font-semibold text-foreground">Options <span className="font-normal text-muted-foreground">· {tone}, {LENGTHS[length].label.toLowerCase()}{audience ? `, for ${audience}` : ''}</span></span>
                <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition', moreOptions && 'rotate-180')} />
              </button>
              {moreOptions && (
                <div className="grid gap-4 border-t border-border p-4 sm:grid-cols-2">
                  <label className="text-sm font-medium text-foreground">Who is it for?
                    <input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder={persona?.targetAudience || 'e.g. Sales leaders'} className={cn(input, 'mt-1.5')} />
                  </label>
                  <label className="text-sm font-medium text-foreground">Tone
                    <select value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={cn(input, 'mt-1.5')}>
                      {TONES.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </label>
                  <div className="text-sm font-medium text-foreground sm:col-span-2">Length
                    <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
                      {(Object.keys(LENGTHS) as Length[]).map((l) => (
                        <button key={l} type="button" onClick={() => setLength(l)}
                          className={cn('rounded-lg py-2 text-sm transition', length === l ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>
                          {LENGTHS[l].label} <span className="hidden text-xs text-muted-foreground md:inline">· {LENGTHS[l].chars.replace(' characters', '')}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="text-sm font-medium text-foreground sm:col-span-2">Extra instructions
                    <textarea rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} className={cn(input, 'mt-1.5')} placeholder="e.g. Mention our free data audit. One emoji at most." />
                  </label>
                </div>
              )}
            </div>
            <StepFooter onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel="Next: write" nextDisabled={!topic.trim()} hint={!topic.trim() ? 'Add a topic to continue' : undefined} />
          </>}

          {/* STEP 3 — WRITE */}
          {step === 2 && <>
            <div>
              <h2 className="text-xl font-bold text-foreground">Write your post</h2>
              <p className="mt-1 text-sm text-muted-foreground">Let Co-Pilot write it, or use the AI you already like. You can edit everything.</p>
            </div>

            {!content.trim() ? (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-3 rounded-2xl border border-primary/40 bg-primary/5 p-5">
                  <div className="flex items-center justify-between">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground"><Sparkles className="h-5 w-5" /></span>
                    <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground">Fastest</span>
                  </div>
                  <div>
                    <p className="font-semibold text-foreground">Co-Pilot writes it</p>
                    <p className="text-sm text-muted-foreground">Ready in a few seconds, in your voice.</p>
                  </div>
                  <Button className="mt-auto" size="lg" onClick={generate} loading={generating}>{generating ? 'Writing…' : 'Write my post'}</Button>
                </div>
                <div className="flex flex-col gap-3 rounded-2xl border border-border p-5">
                  <div className="flex -space-x-1.5">{AI_TOOLS.map((t) => <ToolLogo key={t.id} tool={t} size="md" />)}</div>
                  <div>
                    <p className="font-semibold text-foreground">Use your own AI</p>
                    <p className="text-sm text-muted-foreground">Opens with a ready-made prompt. Paste the answer below.</p>
                  </div>
                  <div className="mt-auto"><ToolChips task="write" onUse={(t) => void useTool(t, 'write')} onCopy={() => void copyPrompt('write')} /></div>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-4 py-2.5 text-sm">
                <span className="text-muted-foreground">Not quite right?</span>
                <Button size="sm" variant="secondary" loading={generating} onClick={generate}><RotateCcw className="h-3.5 w-3.5" /> Rewrite</Button>
                <span className="text-muted-foreground">or open in</span>
                {AI_TOOLS.filter((t) => t.tasks.includes('write')).map((t) => (
                  <button key={t.id} type="button" title={t.name} aria-label={`Write with ${t.name}`} onClick={() => void useTool(t, 'write')} className="transition hover:scale-110"><ToolLogo tool={t} /></button>
                ))}
              </div>
            )}

            {lastTool && (
              <div className="flex items-start gap-2 rounded-xl bg-success/10 p-3 text-sm text-foreground">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                <span><b>{lastTool.tool} opened in a new tab.</b> {TASK_COPY[lastTool.task].after}</span>
                <button type="button" aria-label="Dismiss" onClick={() => setLastTool(null)} className="ml-auto text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="post-text" className="text-sm font-semibold text-foreground">Your post</label>
                <span className={cn('text-xs tabular-nums', content.length > LINKEDIN_MAX_CHARS ? 'font-bold text-danger' : 'text-muted-foreground')}>
                  {content.length.toLocaleString()} / {LINKEDIN_MAX_CHARS.toLocaleString()}
                </span>
              </div>
              <textarea id="post-text" rows={content.trim() ? 14 : 5} value={content} onChange={(e) => setContent(e.target.value)} aria-label="Post text"
                placeholder="Your post appears here. You can also paste text from ChatGPT, Claude or anywhere else."
                className={cn(input, 'resize-y text-[15px] leading-relaxed')} />
            </div>
            <StepFooter onBack={() => setStep(1)} onNext={() => setStep(3)} nextLabel="Next: image & publish" nextDisabled={!content.trim()} />
          </>}

          {/* STEP 4 — IMAGE & PUBLISH */}
          {step === 3 && multi && <>
            <div>
              <h2 className="text-xl font-bold text-foreground">Add media and choose where it goes</h2>
              <p className="mt-1 text-sm text-muted-foreground">One picture, up to 10 slides, or a video. Optional, but Instagram needs one. Then pick your platforms and when to post.</p>
            </div>

            <div className={cn('grid gap-4', !hasMedia && 'md:grid-cols-2')}>
              <MediaPicker
                slides={slides}
                pdfUrl={imageUrl}
                videoUrl={videoUrl}
                uploading={uploading}
                platforms={platformsState.platforms.filter((p) => p.connected)}
                onImages={addPictures}
                onPdfFile={(f) => void upload(f)}
                onVideoFile={(f) => void uploadVideo(f)}
                onClear={() => { setImageUrl(''); setVideoUrl(''); setVideoBytes(null); }}
                onMeasure={setAspect2}
                extra={<>
                  {!showLink
                    ? <button type="button" onClick={() => setShowLink(true)} className="text-xs text-muted-foreground hover:text-primary">or use an image link</button>
                    : (
                      <div className="flex w-full gap-2">
                        <div className="relative flex-1">
                          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <input autoFocus value={imageLink} onChange={(e) => setImageLink(e.target.value)} placeholder="https://…" className={cn(input, 'py-2 pl-8')} />
                        </div>
                        <Button size="sm" variant="secondary" disabled={!imageLink.trim()} loading={importing} onClick={useImageLink}>Use</Button>
                      </div>
                    )}
                </>}
              />
              {!hasMedia && (
                <div className="flex flex-col gap-3 rounded-2xl border border-border p-5">
                  <p className="font-semibold text-foreground">Create one with AI</p>
                  <p className="text-sm text-muted-foreground">The prompt is built from your post. Download the image, then upload it here.</p>
                  <div className="flex gap-1 rounded-xl bg-muted p-1">
                    {(Object.keys(ASPECTS) as Aspect[]).map((a) => (
                      <button key={a} type="button" onClick={() => setAspect(a)} title={ASPECTS[a].use}
                        className={cn('flex-1 rounded-lg py-1.5 text-xs transition', aspect === a ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>
                        {ASPECTS[a].label}<span className="block text-[10px] text-muted-foreground">{ASPECTS[a].size.replace(' px', '')}</span>
                      </button>
                    ))}
                  </div>
                  <ToolChips task="image" onUse={(t) => void useTool(t, 'image')} onCopy={() => void copyPrompt('image')} />
                </div>
              )}
            </div>
            {!hasMedia && copilotImage && (
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-border p-3 text-sm">
                <img src={copilotImage} alt="" className="h-12 w-12 rounded-lg object-cover" />
                <span className="flex-1 text-muted-foreground">Co-Pilot also made a quick draft image. For best quality, create one with ChatGPT or Gemini.</span>
                <Button size="sm" variant="ghost" loading={importing} onClick={() => void addFromLink(copilotImage)}>Use it anyway</Button>
              </div>
            )}
            {lastTool?.task === 'image' && (
              <div className="flex items-start gap-2 rounded-xl bg-success/10 p-3 text-sm text-foreground">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                <span><b>{lastTool.tool} opened in a new tab.</b> {TASK_COPY.image.after}</span>
              </div>
            )}

            <PublishPanel
              content={content}
              title={topic}
              imageUrl={imageUrl || slides.urls[0] || ''}
              images={slides.urls}
              previews={slides.previews}
              mediaPending={slides.busy ? 'Your pictures are still being prepared.' : slides.failed ? 'One picture could not be added. Try it again or remove it.' : null}
              videoUrl={videoUrl}
              mediaType={mediaTypeOf(firstImage, videoUrl)}
              aspect={videoUrl ? aspect2 : slides.slides[0]?.aspect ?? null}
              videoBytes={videoBytes}
              authorName={persona?.name || 'You'}
              platformsState={platformsState}
              onSaved={() => { slides.load(); setContent(''); setImageUrl(''); setVideoUrl(''); setVideoBytes(null); setTopic(''); setExtra(''); setLastTool(null); setStep(0); onSaved(); }}
            />
            <StepFooter onBack={() => setStep(2)} />
          </>}

          {step === 3 && !multi && <>
            <div>
              <h2 className="text-xl font-bold text-foreground">Add an image and publish</h2>
              <p className="mt-1 text-sm text-muted-foreground">An image is optional, but posts with one get noticed more.</p>
            </div>

            {imageUrl ? (
              <div className="flex items-center gap-4 rounded-2xl border border-border p-4">
                {isPdf
                  ? <span className="flex h-16 w-16 items-center justify-center rounded-xl bg-primary/10"><FileText className="h-6 w-6 text-primary" /></span>
                  : <img src={imageUrl} alt="" className="h-16 w-16 rounded-xl object-cover" />}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-foreground">{isPdf ? 'Carousel added' : 'Image added'}</p>
                  <p className="text-sm text-muted-foreground">See it in the preview.</p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>Replace</Button>
                <Button size="icon" variant="ghost" aria-label="Remove image" onClick={() => setImageUrl('')}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => { e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files?.[0]); }}
                  className={cn('flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center transition', dragging ? 'border-primary bg-primary/5' : 'border-border')}
                >
                  <ImagePlus className="h-7 w-7 text-muted-foreground" />
                  <p className="font-semibold text-foreground">Upload an image</p>
                  <p className="text-xs text-muted-foreground">Drag it here · PNG, JPG, WebP, or a PDF carousel · 8 MB</p>
                  <Button size="sm" variant="secondary" loading={uploading} onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Choose file</Button>
                  {!showLink
                    ? <button type="button" onClick={() => setShowLink(true)} className="text-xs text-muted-foreground hover:text-primary">or use an image link</button>
                    : (
                      <div className="flex w-full gap-2">
                        <div className="relative flex-1">
                          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <input autoFocus value={imageLink} onChange={(e) => setImageLink(e.target.value)} placeholder="https://…" className={cn(input, 'py-2 pl-8')} />
                        </div>
                        <Button size="sm" variant="secondary" disabled={!imageLink.trim()} loading={importing} onClick={useImageLink}>Use</Button>
                      </div>
                    )}
                </div>
                <div className="flex flex-col gap-3 rounded-2xl border border-border p-5">
                  <p className="font-semibold text-foreground">Create one with AI</p>
                  <p className="text-sm text-muted-foreground">The prompt is built from your post. Download the image, then upload it here.</p>
                  <div className="flex gap-1 rounded-xl bg-muted p-1">
                    {(Object.keys(ASPECTS) as Aspect[]).map((a) => (
                      <button key={a} type="button" onClick={() => setAspect(a)} title={ASPECTS[a].use}
                        className={cn('flex-1 rounded-lg py-1.5 text-xs transition', aspect === a ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>
                        {ASPECTS[a].label}<span className="block text-[10px] text-muted-foreground">{ASPECTS[a].size.replace(' px', '')}</span>
                      </button>
                    ))}
                  </div>
                  <ToolChips task="image" onUse={(t) => void useTool(t, 'image')} onCopy={() => void copyPrompt('image')} />
                </div>
              </div>
            )}
            {!imageUrl && copilotImage && (
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-border p-3 text-sm">
                <img src={copilotImage} alt="" className="h-12 w-12 rounded-lg object-cover" />
                <span className="flex-1 text-muted-foreground">Co-Pilot also made a quick draft image. For best quality, create one with ChatGPT or Gemini.</span>
                <Button size="sm" variant="ghost" loading={importing} onClick={() => void addFromLink(copilotImage)}>Use it anyway</Button>
              </div>
            )}
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />

            {lastTool?.task === 'image' && (
              <div className="flex items-start gap-2 rounded-xl bg-success/10 p-3 text-sm text-foreground">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                <span><b>{lastTool.tool} opened in a new tab.</b> {TASK_COPY.image.after}</span>
              </div>
            )}

            <div className="space-y-3 rounded-2xl bg-muted/40 p-5">
              <p className="font-semibold text-foreground">{accountWorkspace ? 'When should it go out? (after approval)' : 'When should it go out?'}</p>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input type="datetime-local" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} aria-label="Publish date and time" className={cn(input, 'sm:max-w-xs')} />
                <div className="flex flex-1 gap-2">
                  <Button className="flex-1" size="lg" disabled={!scheduleTime || !!saving} loading={saving === 'SCHEDULED'} onClick={() => void save('SCHEDULED')}>
                    <CalendarIcon className="h-4 w-4" /> {accountWorkspace ? 'Submit' : 'Schedule'}
                  </Button>
                  <Button size="lg" variant="secondary" disabled={!!saving} loading={saving === 'DRAFT'} onClick={() => void save('DRAFT')}><Save className="h-4 w-4" /> Save draft</Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Best times are usually Tuesday to Thursday, 8–10 am for your audience.</p>
            </div>
            <StepFooter onBack={() => setStep(2)} />
          </>}
        </section>

        {step === 0 && showBulk && children}
      </div>

      {/* RIGHT: live preview */}
      {!wide && <aside className="space-y-4 xl:sticky xl:top-4 xl:self-start">
        <div className="flex items-center justify-between">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-highlight opacity-70" /><span className="relative inline-flex h-2 w-2 rounded-full bg-highlight" /></span>Live preview</p>
          {(content || hasMedia) && (
            <button type="button" onClick={reset} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-danger"><RotateCcw className="h-3 w-3" /> Start over</button>
          )}
        </div>
        <LinkedInPreview text={content} imageUrl={imageUrl || slides.previews[0] || ''} images={slides.previews} aspect={slides.slides[0]?.aspect ?? undefined} persona={persona} />
        {content.trim() && (
          <details className="group rounded-2xl border border-border bg-card">
            <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3">
              <span className={cn('flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold', passed === checks.length ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning')}>{passed}/{checks.length}</span>
              <span className="flex-1 text-sm font-semibold text-foreground">{passed === checks.length ? 'Looks great' : 'Quick improvements'}</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground transition group-open:rotate-180" />
            </summary>
            <ul className="space-y-2 border-t border-border px-4 py-3">
              {checks.map((c) => (
                <li key={c.id} className="flex items-start gap-2 text-sm">
                  {c.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
                  <span className={c.ok ? 'text-muted-foreground' : 'text-foreground'}>{c.label}{!c.ok && <span className="block text-xs text-muted-foreground">{c.tip}</span>}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>}
    </div>
  );
}
