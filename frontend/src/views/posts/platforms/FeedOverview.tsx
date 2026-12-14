import { CheckCircle2, CircleAlert, Clock, Pencil, Sparkles, Undo2 } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { PlatformPreview } from './PlatformPreview';
import { PLATFORM_META, shortWhen, type PlatformId, type PlatformInfo, type TargetDraft, type ValidationIssue } from './platformModel';

/** The post as it will look in every chosen feed, side by side, with what still needs attention. */
export function FeedOverview({ drafts, info, content, images, aspect, videoUrl, issues, mode, authorName, adapting, onAdaptAll, onResetText, onEdit }: {
  drafts: TargetDraft[];
  info: Map<PlatformId, PlatformInfo>;
  content: string;
  images: string[];
  aspect: number | null;
  videoUrl: string | null;
  issues: Partial<Record<PlatformId, ValidationIssue[]>>;
  mode: 'now' | 'schedule';
  authorName: string;
  adapting: boolean;
  onAdaptAll: () => void;
  onResetText: () => void;
  onEdit: (id: PlatformId) => void;
}) {
  const adapted = drafts.filter((d) => d.contentOverride !== null).length;
  const waiting = drafts.some((d) => d.contentOverride === null && d.platform !== 'LINKEDIN');
  return (
    <div className="space-y-4">
      {(waiting || adapted > 0) && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-highlight/50 bg-highlight-soft/60 p-3">
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-sm font-semibold text-foreground">One post, the right words for each feed</p>
            <p className="text-xs text-muted-foreground">AI keeps your message and changes the length, tone and hashtags to suit each platform. Check the result below before you post.</p>
          </div>
          {adapted > 0 && <Button size="sm" variant="ghost" onClick={onResetText}><Undo2 className="h-3.5 w-3.5" /> Same text everywhere</Button>}
          {waiting && <Button size="sm" loading={adapting} onClick={onAdaptAll}><Sparkles className="h-3.5 w-3.5" /> {adapting ? 'Adapting…' : 'Adapt text for every feed'}</Button>}
        </div>
      )}
      <ul className="grid items-start gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="How it looks in each feed">
        {drafts.map((d) => {
          const p = info.get(d.platform);
          if (!p) return null;
          const name = PLATFORM_META[d.platform].name;
          const problem = issues[d.platform]?.find((i) => i.level === 'error');
          const account = (p.connections.find((c) => c.id === d.connectionId) || p.connections[0])?.label;
          return (
            <li key={d.platform} className="min-w-0 space-y-2">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="font-semibold text-foreground">{name}</span>
                {d.contentOverride !== null && <span className="rounded-full bg-highlight-soft px-1.5 py-px text-[10px] font-bold text-highlight-foreground ring-1 ring-highlight/40">Own text</span>}
                <button type="button" onClick={() => onEdit(d.platform)} className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-primary hover:bg-primary/10" aria-label={`Edit for ${name}`}><Pencil className="h-3 w-3" /> Edit</button>
              </div>
              <PlatformPreview platform={d.platform} caps={p.capabilities} text={d.contentOverride ?? content} images={images} aspect={aspect} layout={d.mediaLayout} videoUrl={videoUrl} name={authorName} account={account} />
              {problem
                ? <p className="flex items-start gap-1.5 text-xs font-medium text-rose-700"><CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /> {problem.message}</p>
                : <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden /> Ready
                    {mode === 'schedule' && <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden /> {d.time ? shortWhen(d.time) : 'pick a time'}</span>}
                  </p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
