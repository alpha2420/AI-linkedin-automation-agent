import { Check, Link2, Monitor, RotateCcw, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { focusRing, tone } from './format';
import type { InboxThread, Reply } from './types';
import { RelativeTime } from './ui';

const reviewLabel = (status: string) => status === 'PENDING' ? 'NEEDS REVIEW' : 'REVIEWED';
const deleteLocked = (reply: Reply) => ['APPROVED', 'PROCESSING'].includes(reply.status);

export function ThreadListItem({ thread, selected, onSelect, showAccount = true }: {
  thread: InboxThread; selected: boolean; onSelect: () => void; showAccount?: boolean;
}) {
  const reply = thread.latest;
  const meta = [showAccount ? reply.account?.name || 'Legacy account' : null, reply.replyCategory, reply.qualificationStatus, `${thread.records.length} ${thread.records.length === 1 ? 'record' : 'records'}`].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn('w-full rounded-lg border p-3 text-left transition-colors', focusRing, selected ? 'border-accent bg-accent/5' : 'border-border hover:bg-muted/50')}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="truncate font-semibold text-foreground">{reply.senderName}</p>
        <Badge status={tone(reply.crmReviewStatus)} size="xs">{reviewLabel(reply.crmReviewStatus)}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{meta.join(' · ')}</p>
      <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{reply.conversationText}</p>
      <RelativeTime value={reply.createdAt} className="mt-2 block text-[11px] text-muted-foreground" />
    </button>
  );
}

export function ConversationHistory({ thread }: { thread: InboxThread }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold text-muted-foreground">Chat history</p>
        <span className="text-xs text-muted-foreground">{thread.records.length} saved {thread.records.length === 1 ? 'record' : 'records'}</span>
      </div>
      <div className="mt-2 max-h-[38rem] space-y-3 overflow-auto pr-1">
        {[...thread.records].reverse().map((record) => (
          <article key={record.id} className="rounded-lg border border-border bg-muted/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                <Badge status={tone(record.status)} size="xs">{record.status}</Badge>
                <Badge status={tone(record.qualificationStatus)} size="xs">{record.qualificationStatus}</Badge>
              </div>
              <RelativeTime value={record.createdAt} className="text-[11px] text-muted-foreground" />
            </div>
            <p className="mt-3 text-xs font-semibold text-muted-foreground">Conversation</p>
            <pre className="mt-1 whitespace-pre-wrap font-sans text-sm leading-6 text-foreground">{record.conversationText}</pre>
            <p className="mt-3 text-xs font-semibold text-muted-foreground">AI reply content</p>
            <p className="mt-1 whitespace-pre-wrap rounded-md bg-accent/5 p-3 text-sm leading-6 text-foreground">{record.suggestedText}</p>
          </article>
        ))}
      </div>
    </div>
  );
}

export function ReplyStatusBadges({ reply }: { reply: Reply }) {
  return <>
    <Badge status={tone(reply.crmReviewStatus)}>{reviewLabel(reply.crmReviewStatus)}</Badge>
    <Badge status={tone(reply.status)}>{reply.status}</Badge>
    <Badge status={tone(reply.qualificationStatus)}>{reply.qualificationStatus}</Badge>
  </>;
}

export function ReplyActions({ reply, isBusy, onReview, onDelete }: {
  reply: Reply;
  isBusy: (key: string) => boolean;
  onReview: (reply: Reply, status: 'PENDING' | 'REVIEWED') => void;
  onDelete: (reply: Reply) => void;
}) {
  const locked = deleteLocked(reply);
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" loading={isBusy(`reply:${reply.id}:REVIEWED`)} onClick={() => onReview(reply, 'REVIEWED')}><Check className="h-3.5 w-3.5" /> Mark reviewed</Button>
      <Button size="sm" variant="secondary" loading={isBusy(`reply:${reply.id}:PENDING`)} onClick={() => onReview(reply, 'PENDING')}><RotateCcw className="h-3.5 w-3.5" /> Reopen</Button>
      <Button
        size="sm"
        variant="destructive"
        title={locked ? 'Wait for the queued reply to finish before deleting its CRM record.' : undefined}
        disabled={locked}
        loading={isBusy(`reply:${reply.id}:delete`)}
        onClick={() => onDelete(reply)}
      >
        <Trash2 className="h-3.5 w-3.5" /> Delete record
      </Button>
    </div>
  );
}

export function ReplyLinks({ reply, linkLabel, onOpenBrowser }: { reply: Reply; linkLabel: string; onOpenBrowser?: () => void }) {
  if (!reply.linkedinUrl && !onOpenBrowser) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {reply.linkedinUrl && (
        <a href={reply.linkedinUrl} target="_blank" rel="noreferrer" className={cn('inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground hover:bg-muted', focusRing)}>
          <Link2 className="h-4 w-4" /> {linkLabel}
        </a>
      )}
      {onOpenBrowser && <Button size="sm" variant="secondary" onClick={onOpenBrowser}><Monitor className="h-3.5 w-3.5" /> Open live account browser</Button>}
    </div>
  );
}
