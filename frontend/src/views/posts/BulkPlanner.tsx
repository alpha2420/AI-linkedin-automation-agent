import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CalendarCheck, Check, ChevronDown, Download, FileSpreadsheet, FileText, ImagePlus, Images, Minus, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { ASPECTS, TONES, type Aspect, type Tone } from './postFormats';
import type { Persona } from './prompts';
import { AI_TOOLS, openInTool, type AiTool } from './aiTools';
import { ToolChips, ToolLogo } from './PostStudio';
import {
  TEMPLATE_CSV, assignDates, buildBulkImagePrompt, buildPlanPrompt, buildRowImagePrompt, joinPictures, matchFilesToRows, parseTable, rowHasPdf, type BulkRow
} from './bulkModel';
import { PlatformPicker } from './platforms/PlatformPicker';
import { PlatformLogo } from './platforms/PlatformLogo';
import { ConnectDrawer } from './platforms/ConnectDrawer';
import { usePlatforms } from './platforms/usePlatforms';
import { createPost, platformsApi } from './platforms/platformsApi';
import { MAX_SLIDES, blobToBase64, renderSlide, type SlideShape } from './platforms/slides';
import { RowSlides } from './RowSlides';
import {
  PLATFORM_META, PLATFORM_ORDER, blockedReason, bulkProblems, bulkTargets, defaultConnectionIds, earliest, timeOfDay, type Capabilities, type PlatformId, type ValidationIssue,
} from './platforms/platformModel';

const input = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
const STEPS = ['Plan with AI', 'Upload', 'Images', 'Schedule'] as const;
const MAX_POSTS = 500;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** The picture size chosen for the plan, as the shape every picture is fitted to. */
const SHAPE_FOR: Record<Aspect, SlideShape> = { portrait: 'portrait', square: 'square', landscape: 'original' };
const isUpload = (url: string) => /\/uploads\//.test(url);

const tomorrow = () => { const d = new Date(Date.now() + 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^;]+;base64,/, ''));
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });
}

/** Markdown tables ("| Day | Post |") pasted from a chat answer. */
function markdownTable(text: string): string[][] | null {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|'));
  if (lines.length < 2) return null;
  return lines.filter((l) => !/^\|[\s:|-]+\|$/.test(l)).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/<br\s*\/?>/gi, '\n')));
}

async function tableFromText(text: string): Promise<unknown[][]> {
  const cleaned = text.replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
  const md = markdownTable(cleaned);
  if (md) return md;
  const XLSX = await import('xlsx');
  const wb = XLSX.read(cleaned, { type: 'string', raw: false });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }) as unknown[][];
}

async function tableFromSheet(file: File): Promise<unknown[][]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '', dateNF: 'yyyy-mm-dd' }) as unknown[][];
}

function Stepper({ step, maxStep, onGo }: { step: number; maxStep: number; onGo: (i: number) => void }) {
  return (
    <ol className="flex items-center">
      {STEPS.map((label, i) => (
        <li key={label} className={cn('flex items-center', i < STEPS.length - 1 && 'flex-1')}>
          <button type="button" disabled={i > maxStep} onClick={() => onGo(i)} aria-current={i === step ? 'step' : undefined}
            className={cn('flex items-center gap-2 py-1 pr-2 text-sm', i > maxStep && 'cursor-not-allowed opacity-50')}>
            <span className={cn('flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
              i === step ? 'bg-primary text-primary-foreground ring-4 ring-primary/15' : i < step ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground')}>
              {i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className={cn('hidden font-semibold sm:inline', i === step ? 'text-foreground' : 'text-muted-foreground')}>{label}</span>
          </button>
          {i < STEPS.length - 1 && <span className={cn('mx-2 h-px flex-1', i < step ? 'bg-primary/40' : 'bg-border')} />}
        </li>
      ))}
    </ol>
  );
}

export function BulkPlanner({ token, schedulerBase, accountWorkspace, persona, onDone, onClose }: {
  token: string | null;
  schedulerBase: string;
  accountWorkspace?: { accountId: string; accountName: string };
  persona?: Persona;
  onDone: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState(0);
  // Plan
  const [days, setDays] = useState(30);
  const [perDay, setPerDay] = useState(1);
  const [themes, setThemes] = useState('');
  const [audience, setAudience] = useState('');
  const [tone, setTone] = useState<Tone>('Professional');
  const [moreOptions, setMoreOptions] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  // Upload
  const [rows, setRows] = useState<BulkRow[]>([]);
  const [pasted, setPasted] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Images
  const [aspect, setAspect] = useState<Aspect>(accountWorkspace ? 'square' : 'portrait');
  const [perPost, setPerPost] = useState(1);
  /** The open row is still preparing a picture. */
  const [rowBusy, setRowBusy] = useState(false);
  const [uploadingImages, setUploadingImages] = useState<{ done: number; total: number } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  // Schedule
  const [startDate, setStartDate] = useState(tomorrow());
  const [times, setTimes] = useState<string[]>(['09:00']);
  const [skipWeekends, setSkipWeekends] = useState(false);
  const [saving, setSaving] = useState(false);
  // Multi-platform (personal calendar only; managed accounts stay LinkedIn-only).
  const multi = !accountWorkspace;
  const platformsState = usePlatforms(multi);
  const [targets, setTargets] = useState<PlatformId[]>([]);
  const [timing, setTiming] = useState<'same' | 'suggested'>('same');
  const [suggested, setSuggested] = useState<Partial<Record<PlatformId, { hhmm: string; reason: string }>>>({});
  const [connecting, setConnecting] = useState<PlatformId | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const pickedOnce = useRef(false);

  const sheetRef = useRef<HTMLInputElement>(null);
  const imagesRef = useRef<HTMLInputElement>(null);
  const rowImageRef = useRef<HTMLInputElement>(null);
  const rowImageTarget = useRef<string | null>(null);

  const platformInfo = useMemo(() => new Map(platformsState.platforms.map((p) => [p.id, p])), [platformsState.platforms]);
  useEffect(() => {
    if (pickedOnce.current || platformsState.loading || !platformsState.platforms.length) return;
    pickedOnce.current = true;
    if (platformInfo.get('LINKEDIN')?.connected) setTargets(['LINKEDIN']);
  }, [platformsState.loading, platformsState.platforms, platformInfo]);
  const connectionIds = useMemo(() => defaultConnectionIds(platformsState.platforms), [platformsState.platforms]);
  const capsMap = useMemo(() => Object.fromEntries(platformsState.platforms.map((p) => [p.id, p.capabilities])) as Partial<Record<PlatformId, Capabilities>>, [platformsState.platforms]);
  const problems = useMemo(() => bulkProblems(rows, targets, capsMap), [rows, targets, capsMap]);
  const pickerIssues = useMemo(() => Object.fromEntries(Object.entries(problems).map(([id, p]) => [id, [{ level: 'error', code: 'BULK', message: `${p!.count} post${p!.count === 1 ? '' : 's'}: ${p!.reason}` }]])) as Partial<Record<PlatformId, ValidationIssue[]>>, [problems]);
  const blocked = useMemo(() => Object.fromEntries(platformsState.platforms.map((p) => [p.id, rows.some(rowHasPdf) ? blockedReason(p.id, p.capabilities, 'DOCUMENT') : null])) as Partial<Record<PlatformId, string | null>>, [platformsState.platforms, rows]);
  const suggestKey = [...targets].sort().join(',');
  useEffect(() => {
    if (!multi || timing !== 'suggested' || !targets.length) return;
    let alive = true;
    platformsApi.bestTimes(targets, { days: 7 })
      .then((r) => { if (alive) setSuggested(Object.fromEntries(r.suggestions.filter((x) => x.times[0]).map((x) => [x.platform, { hhmm: timeOfDay(x.times[0].at), reason: x.times[0].reason }]))); })
      .catch(() => { if (alive) { setSuggested({}); showToast('Suggested times are unavailable right now; your own times are used.', 'info'); } });
    return () => { alive = false; };
  }, [suggestKey, timing, multi]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleTarget = (id: PlatformId) => setTargets((ts) => ts.includes(id) ? ts.filter((x) => x !== id) : [...ts, id].sort((a, b) => PLATFORM_ORDER.indexOf(a) - PLATFORM_ORDER.indexOf(b)));
  const suggestedHHMM = useMemo(() => Object.fromEntries(Object.entries(suggested).map(([k, v]) => [k, v!.hhmm])) as Partial<Record<PlatformId, string>>, [suggested]);

  const planPrompt = useMemo(() => buildPlanPrompt({ days, perDay, themes, audience, tone }, persona), [days, perDay, themes, audience, tone, persona]);
  const dates = useMemo(() => assignDates(rows, { startDate, times, skipWeekends }), [rows, startDate, times, skipWeekends]);
  const withImage = rows.filter((r) => r.imageUrls?.length).length;
  // Account calendars publish one picture per post; the personal calendar takes slides.
  const maxPictures = multi ? MAX_SLIDES : 1;
  const slidesEach = multi ? perPost : 1;
  const maxStep = rows.length ? 3 : 1;

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Prompt copied.', 'success'); }
    catch { showToast('Could not copy the prompt.', 'error'); }
  };

  const openPlan = async (tool: AiTool) => {
    await openInTool(tool, planPrompt);
    setOpened(tool.name);
  };

  const loadRows = (table: unknown[][]) => {
    const { rows: parsed, error } = parseTable(table);
    if (error) { showToast(error, 'error'); return false; }
    if (parsed.length > MAX_POSTS) { showToast(`Up to ${MAX_POSTS} posts at a time. Only the first ${MAX_POSTS} were kept.`, 'info'); }
    setRows(parsed.slice(0, MAX_POSTS));
    setTimes((t) => t.length ? t : ['09:00']);
    showToast(`Found ${Math.min(parsed.length, MAX_POSTS)} posts.`, 'success');
    setStep(2);
    return true;
  };

  const readPdf = async (file: File) => {
    const data = await apiRequest<{ posts: Array<{ title: string; content: string; imageUrl: string | null }> }>(`${schedulerBase}/upload-pdf/preview`, {
      method: 'POST', body: { pdfBase64: await readBase64(file), images: [], startDateTime: new Date(Date.now() + 86400000).toISOString() }, timeoutMs: 180_000
    });
    const parsed: BulkRow[] = data.posts.map((p, i) => ({ id: `pdf-${i}-${Math.random().toString(36).slice(2, 7)}`, day: i + 1, title: (p.title || p.content.split('\n')[0]).slice(0, 60), content: p.content, imageUrls: p.imageUrl ? [p.imageUrl] : undefined }));
    if (!parsed.length) { showToast('No posts found in that PDF.', 'error'); return; }
    setRows(parsed.slice(0, MAX_POSTS));
    showToast(`Found ${parsed.length} posts in the PDF.`, 'success');
    setStep(2);
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    try {
      if (/\.pdf$/i.test(file.name)) await readPdf(file);
      else if (/\.(csv|tsv|txt)$/i.test(file.name)) loadRows(await tableFromText(await file.text()));
      else if (/\.(xlsx|xls|ods)$/i.test(file.name)) loadRows(await tableFromSheet(file));
      else showToast('Use a CSV, Excel or PDF file.', 'error');
    } catch (e: any) {
      showToast(e?.message || 'Could not read that file.', 'error');
    } finally {
      setReading(false);
      if (sheetRef.current) sheetRef.current.value = '';
    }
  };

  const readPasted = async () => {
    setReading(true);
    try { loadRows(await tableFromText(pasted)); }
    catch { showToast('Could not read the pasted text. Paste the CSV or the table exactly as the AI gave it.', 'error'); }
    finally { setReading(false); }
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE_CSV], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'linkedin-posts-template.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  /** Closing an open post while its picture is being made would lose the picture. */
  const preparing = () => {
    if (rowBusy) showToast('A picture is still being prepared. Try again in a moment.', 'info');
    return rowBusy;
  };

  const uploadOne = async (file: Blob, name: string, alone: boolean) => {
    // Posts that can go to several platforms get a JPG sized for every feed; an account's
    // LinkedIn calendar keeps the file as it is. A GIF on its own keeps moving.
    const shape = alone && file.type === 'image/gif' ? 'original' : SHAPE_FOR[aspect];
    const ready = multi && file.type.startsWith('image/') ? (await renderSlide(file, shape)).blob : file;
    if (ready.size > MAX_FILE_BYTES) throw new Error(`${name} is over 8 MB.`);
    const data = await apiRequest<{ imageUrl: string }>(`${schedulerBase}/upload-image`, {
      method: 'POST', body: { base64: await blobToBase64(ready), filename: name }, timeoutMs: 120_000
    });
    return data.imageUrl;
  };

  /** Uploads files to their posts, three at a time, keeping the order inside each post. */
  const uploadTo = async (matches: { rowId: string; files: File[] }[], left: File[]) => {
    if (preparing()) return;
    const jobs = matches.flatMap((m) => m.files.map((file, at) => ({ rowId: m.rowId, file, at, alone: m.files.length === 1 })));
    if (!jobs.length) {
      if (left.length) showToast('There was no post left for these pictures. Open a post to add or replace its pictures.', 'info');
      return;
    }
    setExpanded(null); // an open post would not see the new pictures
    const before = new Map(rows.map((r) => [r.id, r.imageUrls]));
    const done = new Map<string, string[]>(matches.map((m) => [m.rowId, []]));
    const failed: string[] = [];
    let finished = 0;
    setUploadingImages({ done: 0, total: jobs.length });
    const next = async (): Promise<void> => {
      const job = jobs.shift();
      if (!job) return;
      try {
        const list = done.get(job.rowId)!;
        list[job.at] = await uploadOne(job.file, job.file.name, job.alone && !before.get(job.rowId)?.length);
        // `flat` drops the places of pictures that have not arrived yet.
        setRows((rs) => rs.map((r) => r.id === job.rowId ? { ...r, imageUrls: joinPictures(before.get(r.id), list.flat(), maxPictures) } : r));
      } catch { failed.push(job.file.name); }
      setUploadingImages((p) => p && { ...p, done: ++finished });
      await next();
    };
    const total = jobs.length;
    await Promise.all([next(), next(), next()]);
    setUploadingImages(null);
    const notes = [
      failed.length && `${failed.length} could not be added (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}).`,
      left.length && `${left.length} left out: no free post${maxPictures > 1 ? `, or more than ${maxPictures} for one post` : ''}.`,
    ].filter(Boolean).join(' ');
    const added = total - failed.length;
    const posts = [...done.values()].filter((l) => l.flat().length).length;
    showToast(`${added} picture${added === 1 ? '' : 's'} added to ${posts} post${posts === 1 ? '' : 's'}.${notes ? ` ${notes}` : ''}`, failed.length ? 'error' : left.length ? 'info' : 'success');
  };

  const uploadImages = async (files: File[]) => {
    const { matches, left } = matchFilesToRows(files, rows, { perPost: slidesEach, max: maxPictures });
    if (imagesRef.current) imagesRef.current.value = '';
    await uploadTo(matches, left);
  };

  const uploadRowImages = async (files: File[]) => {
    const row = rows.find((r) => r.id === rowImageTarget.current);
    if (rowImageRef.current) rowImageRef.current.value = '';
    if (!row || !files.length) return;
    const room = maxPictures - (row.imageUrls?.length || 0);
    await uploadTo([{ rowId: row.id, files: files.slice(0, Math.max(0, room)) }], files.slice(Math.max(0, room)));
  };

  /**
   * Links from the sheet become uploads: other platforms and posts with several pictures cannot
   * use a link. Runs before anything is scheduled, so a broken link never leaves half a plan.
   */
  const importLinks = async (): Promise<BulkRow[] | null> => {
    const linked = rows.filter((r) => !rowHasPdf(r) && r.imageUrls?.some((u) => !isUpload(u)));
    if (!linked.length) return rows;
    const ready = new Map<string, string[]>();
    const bad: number[] = [];
    setUploadingImages({ done: 0, total: linked.length });
    for (const [i, r] of linked.entries()) {
      try {
        const urls: string[] = [];
        for (const url of r.imageUrls!) urls.push(isUpload(url) ? url : await uploadOne(await platformsApi.readImage(url), `Day ${r.day}`, r.imageUrls!.length === 1));
        ready.set(r.id, urls);
      } catch { bad.push(r.day); }
      setUploadingImages({ done: i + 1, total: linked.length });
    }
    setUploadingImages(null);
    const out = rows.map((r) => (ready.has(r.id) ? { ...r, imageUrls: ready.get(r.id) } : r));
    setRows(out);
    if (!bad.length) return out;
    showToast(`The image link of day ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? '…' : ''} could not be opened. Remove it or upload the picture. Nothing was scheduled yet.`, 'error');
    return null;
  };

  const schedule = async () => {
    if (!rows.length || !token) return;
    const now = Date.now();
    if (dates.some((d) => d.getTime() < now)) { showToast('Some posts would be in the past. Pick a later start date.', 'error'); return; }
    if (multi) {
      if (!targets.length) { showToast('Choose at least one platform.', 'error'); return; }
      const bad = Object.entries(problems)[0];
      if (bad) { showToast(`${PLATFORM_META[bad[0] as PlatformId].name}: ${bad[1]!.count} post${bad[1]!.count === 1 ? '' : 's'} can’t go there (${bad[1]!.reason}). Deselect it or fix those posts.`, 'error'); return; }
    }
    const legacy = !multi || (targets.length === 1 && targets[0] === 'LINKEDIN' && timing === 'same' && !rows.some((r) => (r.imageUrls?.length || 0) > 1));
    setSaving(true);
    try {
      if (!legacy) {
        const ready = await importLinks();
        if (!ready) return;
        // One request per post, each with its own destinations and times.
        setProgress({ done: 0, total: ready.length });
        let done = 0;
        for (let i = 0; i < ready.length; i++) {
          const r = ready[i];
          const pictures = r.imageUrls || [];
          const t = bulkTargets(dates[i], targets, timing, suggestedHHMM, connectionIds);
          await createPost({
            title: r.title || `Day ${r.day}`, content: r.content, imageUrl: pictures[0] || null, videoUrl: null,
            ...(rowHasPdf(r) ? {} : { imageUrls: pictures }),
            mediaType: !pictures.length ? 'NONE' : rowHasPdf(r) ? 'DOCUMENT' : 'IMAGE',
            scheduledTime: earliest(t, dates[i]).toISOString(), status: 'SCHEDULED', targets: t,
          });
          done++;
          setProgress({ done, total: ready.length });
        }
        showToast(`${done} posts scheduled on ${targets.map((id) => PLATFORM_META[id].name).join(', ')}. See them in Calendar.`, 'success');
        setRows([]); setStep(0); setPasted('');
        onDone();
        return;
      }
      const data = await apiRequest<{ count?: number; message?: string }>(`${schedulerBase}/upload-pdf/confirm`, {
        method: 'POST',
        body: { posts: rows.map((r, i) => ({ title: r.title || `Day ${r.day}`, content: r.content, imageUrl: r.imageUrls?.[0] || null, scheduledTime: dates[i].toISOString() })) }
      });
      showToast(accountWorkspace ? `${data.count ?? rows.length} posts submitted for approval.` : `${data.count ?? rows.length} posts scheduled. See them in Calendar.`, 'success');
      setRows([]); setStep(0); setPasted('');
      onDone();
    } catch (e: any) {
      showToast(progress ? `${e?.message || 'Could not schedule the posts.'} The posts before it were saved; check Calendar.` : e?.message || 'Could not schedule the posts.', 'error');
    } finally {
      setSaving(false);
      setProgress(null);
    }
  };

  const toggleRow = (id: string) => {
    if (preparing()) return;
    setExpanded(expanded === id ? null : id);
  };

  const last = dates[dates.length - 1];

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-foreground">Plan a month of posts</h2>
          <p className="mt-1 text-sm text-muted-foreground">Let AI write the whole calendar, upload it once, and every post is scheduled for you.</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}><X className="h-4 w-4" /> Close</Button>
      </div>

      <Stepper step={step} maxStep={maxStep} onGo={(i) => { if (!preparing()) setStep(Math.min(i, maxStep)); }} />

      <div className="space-y-6 rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        {/* 1. PLAN */}
        {step === 0 && <>
          <div className="grid gap-6 md:grid-cols-2">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-foreground">How many days?</p>
              <div className="flex gap-2">
                {[7, 14, 30].map((d) => (
                  <button key={d} type="button" onClick={() => setDays(d)}
                    className={cn('flex-1 rounded-xl border py-2.5 text-sm font-semibold transition', days === d ? 'border-primary bg-primary/5 text-primary ring-1 ring-primary' : 'border-border text-foreground hover:border-primary/40')}>
                    {d} days
                  </button>
                ))}
                <input type="number" min={1} max={90} value={days} onChange={(e) => setDays(Math.max(1, Math.min(90, Number(e.target.value) || 1)))} aria-label="Custom number of days" className={cn(input, 'w-20 text-center')} />
              </div>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-semibold text-foreground">Posts per day</p>
              <div className="flex gap-2">
                {[1, 2, 3].map((n) => (
                  <button key={n} type="button" onClick={() => { setPerDay(n); setTimes(['09:00', '13:00', '17:00'].slice(0, n)); }}
                    className={cn('flex-1 rounded-xl border py-2.5 text-sm font-semibold transition', perDay === n ? 'border-primary bg-primary/5 text-primary ring-1 ring-primary' : 'border-border text-foreground hover:border-primary/40')}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <label className="block text-sm font-semibold text-foreground">What should the posts be about? <span className="font-normal text-muted-foreground">(optional)</span>
            <textarea rows={3} value={themes} onChange={(e) => setThemes(e.target.value)} className={cn(input, 'mt-1.5 font-normal')}
              placeholder="e.g. Data quality tips, customer results, behind the scenes at our team, industry news, our free audit offer" />
          </label>
          <div className="rounded-xl border border-border">
            <button type="button" onClick={() => setMoreOptions((v) => !v)} className="flex w-full items-center justify-between px-4 py-3 text-sm">
              <span className="font-semibold text-foreground">Options <span className="font-normal text-muted-foreground">· {tone}{audience ? `, for ${audience}` : ''}</span></span>
              <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition', moreOptions && 'rotate-180')} />
            </button>
            {moreOptions && (
              <div className="grid gap-4 border-t border-border p-4 sm:grid-cols-2">
                <label className="text-sm font-medium text-foreground">Who is it for?
                  <input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder={persona?.targetAudience || 'e.g. Sales leaders'} className={cn(input, 'mt-1.5')} />
                </label>
                <label className="text-sm font-medium text-foreground">Tone
                  <select value={tone} onChange={(e) => setTone(e.target.value as Tone)} className={cn(input, 'mt-1.5')}>{TONES.map((t) => <option key={t}>{t}</option>)}</select>
                </label>
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-2xl bg-primary/5 p-5">
            <p className="font-semibold text-foreground">Create all {days * perDay} posts with AI</p>
            <p className="text-sm text-muted-foreground">Opens with a ready-made prompt. It writes every post and gives you a CSV file.</p>
            <ToolChips task="write" onUse={(t) => void openPlan(t)} onCopy={() => void copy(planPrompt)} />
            {opened && (
              <div className="flex items-start gap-2 rounded-xl bg-card p-3 text-sm text-foreground">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                <span><b>{opened} opened in a new tab.</b> When it’s done, download the CSV (or copy the table) and come back for step 2.</span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
            <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary">
              <Download className="h-4 w-4" /> Prefer to write them yourself? Download the template
            </button>
            <Button size="lg" onClick={() => setStep(1)}>I have my posts <ArrowRight className="h-4 w-4" /></Button>
          </div>
        </>}

        {/* 2. UPLOAD */}
        {step === 1 && <>
          <div>
            <h3 className="text-lg font-bold text-foreground">Upload your posts</h3>
            <p className="mt-1 text-sm text-muted-foreground">The CSV or Excel file from the AI, the template you filled in, or a PDF with “Day 1, Day 2…” sections.</p>
          </div>
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer.files?.[0]); }}
            className={cn('flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-10 text-center transition', dragging ? 'border-primary bg-primary/5' : 'border-border')}
          >
            <FileSpreadsheet className="h-9 w-9 text-primary" />
            <p className="text-base font-semibold text-foreground">Drop your file here</p>
            <p className="text-sm text-muted-foreground">CSV · Excel · PDF</p>
            <Button loading={reading} onClick={() => sheetRef.current?.click()}><Upload className="h-4 w-4" /> Choose file</Button>
            <input ref={sheetRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.ods,.pdf" className="hidden" onChange={(e) => void readFile(e.target.files?.[0])} />
          </div>
          {!showPaste ? (
            <button type="button" onClick={() => setShowPaste(true)} className="text-sm font-semibold text-primary hover:underline">Or paste the table from the chat instead</button>
          ) : (
            <div className="space-y-2">
              <textarea rows={6} value={pasted} onChange={(e) => setPasted(e.target.value)} className={cn(input, 'font-mono text-xs')}
                placeholder={'Paste the CSV or the table here, e.g.\nDay,Format,Title,Post,Image idea\n1,Tips list,…'} />
              <Button variant="secondary" disabled={!pasted.trim()} loading={reading} onClick={() => void readPasted()}>Read posts</Button>
            </div>
          )}
          <div className="flex justify-between border-t border-border pt-5">
            <Button variant="ghost" onClick={() => setStep(0)}><ArrowLeft className="h-4 w-4" /> Back</Button>
            {rows.length > 0 && <Button size="lg" onClick={() => setStep(2)}>Continue with {rows.length} posts <ArrowRight className="h-4 w-4" /></Button>}
          </div>
        </>}

        {/* 3. IMAGES */}
        {step === 2 && <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-foreground">{multi ? 'Add pictures' : 'Add images'} <span className="text-sm font-normal text-muted-foreground">(optional)</span></h3>
              <p className="mt-1 text-sm text-muted-foreground">{withImage} of {rows.length} posts have {multi ? 'pictures' : 'an image'}.</p>
            </div>
            <div className="h-2 w-40 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${rows.length ? (withImage / rows.length) * 100 : 0}%` }} /></div>
          </div>

          {multi && (
            <div className="grid gap-4 rounded-2xl bg-muted/40 p-4 sm:grid-cols-2">
              <div>
                <p id="per-post" className="text-sm font-semibold text-foreground">Pictures in each post</p>
                <div className="mt-2 flex items-center gap-3" role="group" aria-labelledby="per-post">
                  <div className="inline-flex items-center rounded-xl border border-border bg-card">
                    <button type="button" aria-label="Fewer pictures" disabled={perPost <= 1} onClick={() => setPerPost((n) => n - 1)} className="flex h-10 w-10 items-center justify-center text-foreground disabled:opacity-30"><Minus className="h-4 w-4" /></button>
                    <output className="w-8 text-center text-base font-bold tabular-nums text-foreground" aria-live="polite">{perPost}</output>
                    <button type="button" aria-label="More pictures" disabled={perPost >= MAX_SLIDES} onClick={() => setPerPost((n) => n + 1)} className="flex h-10 w-10 items-center justify-center text-foreground disabled:opacity-30"><Plus className="h-4 w-4" /></button>
                  </div>
                  <p className="text-xs text-muted-foreground">{perPost === 1 ? 'One picture for each post. Choose more for swipeable slides.' : `${perPost} swipeable slides for each post, ${perPost * rows.length} pictures in all.`}</p>
                </div>
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">Picture size</p>
                <div className="mt-2 flex gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Picture size">
                  {(['portrait', 'square', 'landscape'] as const).map((a) => (
                    <button key={a} type="button" role="radio" aria-checked={aspect === a} onClick={() => setAspect(a)}
                      className={cn('flex-1 rounded-lg py-1.5 text-xs transition', aspect === a ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>
                      {ASPECTS[a].label}{a === 'portrait' && <span className="ml-1 text-[10px] font-bold text-highlight-foreground">Best</span>}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">{aspect === 'landscape' ? 'Pictures keep their own shape.' : 'Every picture you add is fitted to this size.'}</p>
              </div>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-3 rounded-2xl border border-border p-5">
              <p className="font-semibold text-foreground">1. Create them with AI</p>
              <p className="text-sm text-muted-foreground">Opens one chat that makes the images <b className="text-foreground">one at a time</b>.</p>
              <ol className="list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">
                <li>It makes the {slidesEach > 1 ? 'first slide of Day 1' : 'Day 1 image'}. Download it.</li>
                <li>Type <b className="text-foreground">next</b> for {slidesEach > 1 ? 'the next slide' : 'Day 2'}, and so on.</li>
                <li>Upload them all {slidesEach > 1 ? 'here, named day1-1, day1-2, day2-1…' : 'here (in order, or named day1, day2…)'}</li>
              </ol>
              {!multi && <div className="flex gap-1 rounded-xl bg-muted p-1">
                {(Object.keys(ASPECTS) as Aspect[]).map((a) => (
                  <button key={a} type="button" onClick={() => setAspect(a)}
                    className={cn('flex-1 rounded-lg py-1.5 text-xs transition', aspect === a ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>
                    {ASPECTS[a].label}
                  </button>
                ))}
              </div>}
              <ToolChips task="image" onUse={(t) => void openInTool(t, buildBulkImagePrompt(rows, aspect, slidesEach))} onCopy={() => void copy(buildBulkImagePrompt(rows, aspect, slidesEach))} />
            </div>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); void uploadImages(Array.from(e.dataTransfer.files || [])); }}
              className={cn('flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition', dragging ? 'border-primary bg-primary/5' : 'border-border')}
            >
              <ImagePlus className="h-7 w-7 text-muted-foreground" />
              <p className="font-semibold text-foreground">2. Upload all {multi ? 'pictures' : 'images'} at once</p>
              <p className="text-xs text-muted-foreground">{multi
                ? <>Named <b className="text-foreground">day1-1, day1-2, day2-1…</b> they go to the right post, in that order. {perPost > 1 ? `Other names: the first ${perPost} go to the first post without pictures, the next ${perPost} to the one after.` : 'Other names fill the posts in order.'}</>
                : 'Named day1, day2… they go to the right post. Otherwise in order.'}</p>
              {uploadingImages
                ? <p className="text-sm font-semibold text-primary">Uploading {uploadingImages.done} of {uploadingImages.total}…</p>
                : <Button size="sm" variant="secondary" onClick={() => imagesRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Choose {multi ? 'pictures' : 'images'}</Button>}
              <input ref={imagesRef} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" className="hidden" onChange={(e) => void uploadImages(Array.from(e.target.files || []))} />
            </div>
          </div>

          <ul className="max-h-[420px] divide-y divide-border overflow-y-auto rounded-2xl border border-border">
            {rows.map((r) => (
              <li key={r.id} className="p-3">
                <div className="flex items-center gap-3">
                  <span className="w-12 shrink-0 text-xs font-bold text-muted-foreground">Day {r.day}</span>
                  {r.imageUrls?.length
                    ? rowHasPdf(r)
                      ? <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10"><FileText className="h-4 w-4 text-primary" aria-label="PDF" /></span>
                      : <span className="relative h-10 w-10 shrink-0"><img src={r.imageUrls[0]} alt="" className="h-full w-full rounded-lg object-cover" />
                          {r.imageUrls.length > 1 && <span className="absolute -bottom-1 -right-1 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-bold leading-4 text-primary-foreground" aria-label={`${r.imageUrls.length} pictures`}>{r.imageUrls.length}</span>}
                        </span>
                    : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted"><ImagePlus className="h-4 w-4 text-muted-foreground" /></span>}
                  <button type="button" aria-expanded={expanded === r.id} onClick={() => toggleRow(r.id)} className="min-w-0 flex-1 text-left">
                    <p className="truncate text-sm font-semibold text-foreground">{r.title}</p>
                    <p className="truncate text-xs text-muted-foreground">{r.format ? `${r.format} · ` : ''}{r.content.replace(/\s+/g, ' ').slice(0, 90)}</p>
                  </button>
                  {r.imageUrls?.length ? (
                    multi && !rowHasPdf(r)
                      ? <Button size="sm" variant="ghost" aria-label={`Edit pictures for day ${r.day}`} onClick={() => toggleRow(r.id)}><Images className="h-3.5 w-3.5" /> <span className="hidden sm:inline">{expanded === r.id ? 'Close' : 'Edit'}</span></Button>
                      : <Button size="icon" variant="ghost" aria-label={`Remove image for day ${r.day}`} onClick={() => setRows((rs) => rs.map((x) => x.id === r.id ? { ...x, imageUrls: undefined } : x))}><Trash2 className="h-4 w-4" /></Button>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="sm" variant="ghost" aria-label={`Upload ${multi ? 'pictures' : 'an image'} for day ${r.day}`} disabled={!!uploadingImages} onClick={() => { rowImageTarget.current = r.id; rowImageRef.current?.click(); }}><Upload className="h-3.5 w-3.5" /></Button>
                      {AI_TOOLS.filter((t) => t.tasks.includes('image')).slice(0, 2).map((t) => (
                        <button key={t.id} type="button" title={`Create with ${t.name}`} aria-label={`Create image for day ${r.day} with ${t.name}`} onClick={() => void openInTool(t, buildRowImagePrompt(r, aspect, slidesEach))} className="transition hover:scale-110"><ToolLogo tool={t} /></button>
                      ))}
                    </div>
                  )}
                  <Button size="icon" variant="ghost" aria-label={`Remove day ${r.day}`} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}><X className="h-4 w-4" /></Button>
                </div>
                {expanded === r.id && multi && !rowHasPdf(r) && !uploadingImages && (
                  <div className="mt-3"><RowSlides day={r.day} urls={r.imageUrls || []} shape={SHAPE_FOR[aspect]} onBusy={setRowBusy}
                    onChange={(urls) => setRows((rs) => rs.map((x) => x.id === r.id ? { ...x, imageUrls: urls.length ? urls : undefined } : x))} /></div>
                )}
                {expanded === r.id && (
                  <textarea rows={8} value={r.content} onChange={(e) => setRows((rs) => rs.map((x) => x.id === r.id ? { ...x, content: e.target.value } : x))}
                    className={cn(input, 'mt-3 text-sm leading-relaxed')} aria-label={`Post text for day ${r.day}`} />
                )}
              </li>
            ))}
          </ul>
          <input ref={rowImageRef} type="file" multiple={multi} accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" className="hidden" onChange={(e) => void uploadRowImages(Array.from(e.target.files || []))} />

          <div className="flex justify-between border-t border-border pt-5">
            <Button variant="ghost" disabled={rowBusy} onClick={() => setStep(1)}><ArrowLeft className="h-4 w-4" /> Back</Button>
            <Button size="lg" disabled={!!uploadingImages || rowBusy} onClick={() => setStep(3)}>{rowBusy ? 'Preparing pictures…' : withImage ? 'Next: schedule' : multi ? 'Skip pictures' : 'Skip images'} <ArrowRight className="h-4 w-4" /></Button>
          </div>
        </>}

        {/* 4. SCHEDULE */}
        {step === 3 && <>
          <div>
            <h3 className="text-lg font-bold text-foreground">When should they go out?</h3>
            <p className="mt-1 text-sm text-muted-foreground">{rows.length} posts{last ? `, from ${dates[0].toLocaleDateString()} to ${last.toLocaleDateString()}` : ''}.</p>
          </div>
          {multi && (
            <div className="space-y-3 rounded-2xl border border-border p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-foreground">Post to</p>
                  <p className="text-xs text-muted-foreground">Every post in this plan goes to the platforms you pick.</p>
                </div>
                <div className="inline-flex rounded-xl border border-border bg-card p-1" role="radiogroup" aria-label="Timing">
                  {([['same', 'My times below'], ['suggested', 'Suggested per platform']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="radio" aria-checked={timing === id} onClick={() => setTiming(id)}
                      className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold transition', timing === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {platformsState.error
                ? <p role="alert" className="text-sm text-rose-700">{platformsState.error} <button type="button" className="font-semibold underline" onClick={() => void platformsState.reload()}>Try again</button></p>
                : <PlatformPicker platforms={platformsState.platforms} selected={targets} issues={pickerIssues} blocked={blocked} loading={platformsState.loading} onToggle={toggleTarget} onConnect={setConnecting} />}
              {Object.entries(problems).map(([id, p]) => (
                <p key={id} className="text-xs text-rose-700">{PLATFORM_META[id as PlatformId].name}: {p!.count} post{p!.count === 1 ? '' : 's'} can’t go there. {p!.reason}</p>
              ))}
              {timing === 'suggested' && targets.length > 0 && (
                <ul className="space-y-0.5">
                  {targets.map((id) => (
                    <li key={id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <PlatformLogo platform={id} size={14} title="" />
                      <b className="text-foreground">{PLATFORM_META[id].name}</b> {suggested[id] ? <>at {suggested[id]!.hhmm} each day (suggested). {suggested[id]!.reason}</> : 'uses your times below'}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="text-sm font-medium text-foreground">Start on
              <input type="date" value={startDate} min={tomorrow()} onChange={(e) => setStartDate(e.target.value)} className={cn(input, 'mt-1.5')} />
            </label>
            <div className="text-sm font-medium text-foreground">Time{times.length > 1 ? 's' : ''} each day
              <div className="mt-1.5 flex gap-2">
                {times.map((t, i) => (
                  <input key={i} type="time" value={t} onChange={(e) => setTimes((ts) => ts.map((x, j) => j === i ? e.target.value : x))} className={input} aria-label={`Post time ${i + 1}`} />
                ))}
              </div>
              <div className="mt-1 flex gap-2 text-xs">
                {times.length < 3 && <button type="button" onClick={() => setTimes((ts) => [...ts, '17:00'])} className="font-semibold text-primary">+ Add a time</button>}
                {times.length > 1 && <button type="button" onClick={() => setTimes((ts) => ts.slice(0, -1))} className="text-muted-foreground">Remove</button>}
              </div>
            </div>
            <label className="flex items-center gap-2 self-center pt-5 text-sm text-foreground">
              <input type="checkbox" checked={skipWeekends} onChange={(e) => setSkipWeekends(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" /> Skip weekends
            </label>
          </div>
          <ul className="max-h-[320px] divide-y divide-border overflow-y-auto rounded-2xl border border-border">
            {rows.map((r, i) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="w-40 shrink-0 tabular-nums text-muted-foreground">{dates[i]?.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{r.title}</span>
                {multi && targets.length > 0 && (
                  <span className="hidden shrink-0 items-center gap-1 sm:flex">
                    {bulkTargets(dates[i] || new Date(), targets, timing, suggestedHHMM, connectionIds).map((t) => (
                      <span key={t.platform} className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground" title={`${PLATFORM_META[t.platform].name} at ${timeOfDay(t.scheduledTime)}`}>
                        <PlatformLogo platform={t.platform} size={12} title="" />{timing === 'suggested' ? timeOfDay(t.scheduledTime) : ''}
                      </span>
                    ))}
                  </span>
                )}
                {!!r.imageUrls?.length && <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary" aria-label={rowHasPdf(r) ? 'PDF' : `${r.imageUrls.length} picture${r.imageUrls.length === 1 ? '' : 's'}`}><ImagePlus className="h-4 w-4" />{r.imageUrls.length > 1 ? r.imageUrls.length : ''}</span>}
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between border-t border-border pt-5">
            <Button variant="ghost" onClick={() => setStep(2)}><ArrowLeft className="h-4 w-4" /> Back</Button>
            <Button size="lg" loading={saving} disabled={saving || (multi && (!targets.length || Object.keys(problems).length > 0))} onClick={() => void schedule()}>
              <CalendarCheck className="h-4 w-4" /> {accountWorkspace ? `Submit ${rows.length} posts for approval`
                : uploadingImages ? `Getting pictures ${uploadingImages.done}/${uploadingImages.total}…`
                : progress ? `Scheduling ${progress.done}/${progress.total}…`
                : `Schedule ${rows.length} posts${multi && targets.length > 1 ? ` on ${targets.length} platforms` : ''}`}
            </Button>
          </div>
        </>}
      </div>
      {multi && (
        <ConnectDrawer platform={connecting ? platformInfo.get(connecting) || null : null} onClose={() => setConnecting(null)}
          onConnected={async (c) => { setConnecting(null); showToast(`${PLATFORM_META[c.platform].name} connected.`, 'success'); await platformsState.reload(); setTargets((ts) => ts.includes(c.platform) ? ts : [...ts, c.platform]); }} />
      )}
      <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground"><Sparkles className="h-3.5 w-3.5" /> Posts publish automatically at their time. You can edit or delete any of them in Calendar.</p>
    </section>
  );
}
