import { useState } from 'react';
import { AlertTriangle, Check, CircleAlert, GalleryHorizontal, LayoutGrid, Sparkles, Undo2 } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { showToast } from '../../../toast';
import { PlatformPreview } from './PlatformPreview';
import { SuggestedTimes } from './SuggestedTimes';
import { platformsApi } from './platformsApi';
import { PLATFORM_META, charLimit, countChars, type MediaType, type PlatformInfo, type SuggestedTime, type TargetDraft, type ValidationIssue } from './platformModel';

const field = 'w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';

/** Characters used against the limit, as a bar that turns amber near and red past the limit. */
export function CharMeter({ used, limit }: { used: number; limit: number }) {
  const pct = Math.min(100, (used / limit) * 100);
  const over = used > limit;
  const near = !over && used > limit * 0.9;
  return (
    <div className="flex items-center gap-2" aria-label={`${used} of ${limit} characters`}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-all', over ? 'bg-rose-500' : near ? 'bg-amber-500' : 'bg-primary/60')} style={{ width: `${pct}%` }} />
      </div>
      <span data-testid="char-count" className={cn('text-xs tabular-nums', over ? 'font-semibold text-rose-600' : near ? 'text-amber-700' : 'text-muted-foreground')}>
        {used.toLocaleString()} / {limit.toLocaleString()}
      </span>
    </div>
  );
}

/** Per-platform panel: preview, own text (optional), AI adapt, problems, and the time. */
export function TargetCard({ draft, info, content, mediaType, images = [], aspect, videoUrl, issues, mode, suggestions, suggestionsLoading, suggestionsError, authorName, onChange }: {
  draft: TargetDraft;
  info: PlatformInfo;
  content: string;
  mediaType: MediaType;
  images?: string[];
  aspect?: number | null;
  videoUrl?: string | null;
  issues: ValidationIssue[];
  mode: 'now' | 'schedule' | 'draft';
  suggestions?: SuggestedTime[];
  suggestionsLoading?: boolean;
  suggestionsError?: string | null;
  authorName: string;
  onChange: (next: TargetDraft) => void;
}) {
  const [proposal, setProposal] = useState<string | null>(null);
  const [adapting, setAdapting] = useState(false);
  const name = PLATFORM_META[draft.platform].name;
  const text = draft.contentOverride ?? content;
  const limit = charLimit(draft.platform, info.capabilities, mediaType);
  const connection = info.connections.find((c) => c.id === draft.connectionId) || info.connections[0];

  const adapt = async () => {
    if (!text.trim()) { showToast('Write the post first.', 'error'); return; }
    setAdapting(true);
    try {
      const res = await platformsApi.rewrite(text, draft.platform, mediaType);
      setProposal(res.text);
    } catch (e: any) {
      showToast(e?.message || `Could not adapt the text for ${name}.`, 'error');
    } finally {
      setAdapting(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0 space-y-4">
        {info.connections.length > 1 && (
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-muted-foreground">Post to</span>
            <select className={field} value={draft.connectionId || ''} onChange={(e) => onChange({ ...draft, connectionId: e.target.value })}>
              {info.connections.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-muted-foreground">
              {draft.contentOverride === null ? `Same text as the post` : `Text for ${name} only`}
            </span>
            <div className="flex items-center gap-1">
              {draft.contentOverride === null ? (
                <button type="button" onClick={() => onChange({ ...draft, contentOverride: content })} className="rounded-lg px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/10">
                  Edit for {name}
                </button>
              ) : (
                <button type="button" onClick={() => { onChange({ ...draft, contentOverride: null }); setProposal(null); }} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground">
                  <Undo2 className="h-3 w-3" /> Use the post text
                </button>
              )}
              <Button size="sm" variant="secondary" loading={adapting} onClick={() => void adapt()} aria-label={`Adapt the text for ${name} with AI`}>
                <Sparkles className="h-3.5 w-3.5" /> Adapt for {name}
              </Button>
            </div>
          </div>
          {draft.contentOverride !== null && (
            <textarea aria-label={`Text for ${name}`} className={cn(field, 'min-h-[140px] resize-y leading-relaxed')} value={draft.contentOverride}
              onChange={(e) => onChange({ ...draft, contentOverride: e.target.value })} />
          )}
          <CharMeter used={countChars(text, draft.platform)} limit={limit} />
        </div>

        {draft.platform === 'LINKEDIN' && mediaType === 'IMAGE' && images.length > 1 && (
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-semibold text-muted-foreground">How LinkedIn shows your {images.length} pictures</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {([['SLIDES', GalleryHorizontal, 'Swipeable slides', 'People swipe through them one by one'], ['GRID', LayoutGrid, 'Photo grid', 'All pictures together, like an album']] as const).map(([id, Icon, label, hint]) => {
                const on = (draft.mediaLayout ?? 'SLIDES') === id;
                return (
                  <label key={id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition focus-within:ring-4 focus-within:ring-primary/10', on ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border hover:border-primary/40')}>
                    <input type="radio" name="linkedin-layout" className="sr-only" checked={on} onChange={() => onChange({ ...draft, mediaLayout: id })} />
                    <Icon className={cn('h-5 w-5 shrink-0', on ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                    <span className="min-w-0"><span className="block text-sm font-semibold text-foreground">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {proposal !== null && (
          <div className="space-y-2 rounded-xl border border-highlight/50 bg-highlight-soft/60 p-3" role="region" aria-label={`AI version for ${name}`}>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-highlight-foreground"><Sparkles className="h-3.5 w-3.5" /> AI version for {name}. Review it before using.</p>
            <p className="whitespace-pre-wrap text-sm text-foreground">{proposal}</p>
            <div className="flex items-center gap-2">
              <span className="flex-1 text-xs tabular-nums text-muted-foreground">{countChars(proposal, draft.platform)} / {limit}</span>
              <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>Discard</Button>
              <Button size="sm" onClick={() => { onChange({ ...draft, contentOverride: proposal }); setProposal(null); }}><Check className="h-3.5 w-3.5" /> Use this</Button>
            </div>
          </div>
        )}

        {issues.length > 0 && (
          <ul className="space-y-1" aria-label={`${name} checks`}>
            {issues.map((i) => (
              <li key={i.code} className={cn('flex items-start gap-1.5 text-xs', i.level === 'error' ? 'text-rose-700' : 'text-amber-800')}>
                {i.level === 'error' ? <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-label="Problem" /> : <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-label="Warning" />}
                {i.message}
              </li>
            ))}
          </ul>
        )}

        {mode === 'schedule' && (
          <div className="space-y-2 rounded-xl bg-muted/40 p-3">
            <label className="flex flex-wrap items-center gap-2 text-xs font-semibold text-muted-foreground">
              Publish on {name} at
              <input type="datetime-local" className={cn(field, 'w-auto py-1.5')} value={draft.time} onChange={(e) => onChange({ ...draft, time: e.target.value })} aria-label={`${name} publish time`} />
            </label>
            <SuggestedTimes times={suggestions} value={draft.time} loading={suggestionsLoading} error={suggestionsError} onPick={(t) => onChange({ ...draft, time: t })} />
          </div>
        )}
      </div>

      <div>
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Preview · approximate</p>
        <PlatformPreview platform={draft.platform} caps={info.capabilities} text={text} images={mediaType === 'IMAGE' ? images : []} aspect={aspect} layout={draft.mediaLayout} videoUrl={mediaType === 'VIDEO' ? videoUrl : null} name={authorName} account={connection?.label} />
      </div>
    </div>
  );
}
