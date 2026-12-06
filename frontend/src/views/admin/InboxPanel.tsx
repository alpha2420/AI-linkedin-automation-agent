import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Inbox, Search } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { useAdmin } from './adminContext';
import { groupInboxThreads, inputClass } from './format';
import { ReplyActions, ReplyLinks, ReplyStatusBadges, ThreadListItem } from './InboxThreads';
import type { Reply } from './types';
import { useInboxActions } from './useInboxActions';
import { InlineError, Panel, RelativeTime, SectionHeader, SkeletonRows, StatCard } from './ui';

const PAGE_SIZE = 250;

export function InboxPanel() {
  const { accountScope, accountsData, openLiveBrowser, navigate } = useAdmin();
  const [replies, setReplies] = useState<Reply[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [applied, setApplied] = useState({ search: '', status: 'ALL' });
  const [selectedReply, setSelectedReply] = useState<Reply | null>(null);
  const requestId = useRef(0);

  const query = (filters: { search: string; status: string }, offset: number) =>
    `/api/admin/inbox?accountId=${encodeURIComponent(accountScope)}&reviewStatus=${encodeURIComponent(filters.status)}&q=${encodeURIComponent(filters.search)}&offset=${offset}`;

  // The inbox is deliberately not auto-refreshed: a background reload would reshuffle the list
  // while an operator is reading a conversation. Apply or Refresh reloads it.
  const load = useCallback(async (filters = applied) => {
    const current = ++requestId.current;
    setLoading(true);
    try {
      const rows = await apiRequest<Reply[]>(query(filters, 0));
      if (current !== requestId.current) return;
      setReplies(rows); setHasMore(rows.length === PAGE_SIZE); setError('');
    } catch (cause: any) {
      if (current === requestId.current) setError(cause.message || 'Could not load the inbox.');
    } finally { if (current === requestId.current) setLoading(false); }
  }, [accountScope, applied]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setSelectedReply(null); void load(); }, [accountScope]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    if (loadingMore || !hasMore || !replies) return;
    setLoadingMore(true);
    try {
      const rows = await apiRequest<Reply[]>(query(applied, replies.length));
      setReplies((current) => [...(current || []), ...rows]);
      setHasMore(rows.length === PAGE_SIZE);
    } catch (cause: any) { showToast(cause.message || 'Could not load older conversations.', 'error'); }
    finally { setLoadingMore(false); }
  };

  const apply = (event?: React.FormEvent) => {
    event?.preventDefault();
    const next = { search, status };
    setApplied(next);
    void load(next);
  };

  const { updateReview, deleteRecord, isBusy } = useInboxActions({
    onReviewed: (reply, crmReviewStatus) => {
      setSelectedReply((current) => current?.id === reply.id ? { ...current, crmReviewStatus } : current);
      setReplies((current) => current?.map((item) => item.id === reply.id ? { ...item, crmReviewStatus } : item) || null);
    },
    onDeleted: (reply) => {
      setSelectedReply((current) => current?.id === reply.id ? null : current);
      setReplies((current) => current?.filter((item) => item.id !== reply.id) || null);
    }
  });

  const threads = useMemo(() => groupInboxThreads(replies || []), [replies]);
  const selectedThread = selectedReply ? threads.find((thread) => thread.records.some((reply) => reply.id === selectedReply.id)) || null : null;
  const relatedAccount = selectedReply ? accountsData.accounts.find((account) => account.id === selectedReply.account?.id) : undefined;
  const filtered = applied.search || applied.status !== 'ALL';

  return (
    <div className="space-y-5">
      <Panel>
        <SectionHeader
          icon={<Inbox className="h-5 w-5" />}
          title="Inbox CRM"
          description="Review conversations, AI drafts, and the account that handled each chat."
          actions={<p className="max-w-sm text-xs leading-5 text-muted-foreground">Changing a CRM review status or deleting a record never sends, edits, or deletes anything on LinkedIn.</p>}
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <StatCard label="Loaded chats" value={threads.length} detail="Distinct profiles in loaded records" />
          <StatCard label="Needs review" value={threads.filter((thread) => thread.latest.crmReviewStatus === 'PENDING').length} detail="Loaded contact records" />
          <StatCard label="Reviewed" value={threads.filter((thread) => thread.latest.crmReviewStatus === 'REVIEWED').length} detail="Loaded contact records" />
        </div>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-[.9fr_1.1fr]">
        <Panel>
          <div className="flex flex-col gap-3 border-b border-border pb-4">
            <div>
              <h3 className="font-bold text-foreground">Conversation list</h3>
              <p className="mt-1 text-xs text-muted-foreground">Select a record to see the full conversation and its response.</p>
            </div>
            <form onSubmit={apply} role="search" aria-label="Filter conversations" className="flex flex-wrap gap-2">
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Search sender or message</span>
                <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search sender or message" className={`${inputClass} w-full pl-8`} />
              </label>
              <select aria-label="Review status" value={status} onChange={(event) => setStatus(event.target.value)} className={inputClass}>
                <option value="ALL">All statuses</option>
                <option value="PENDING">Needs review</option>
                <option value="REVIEWED">Reviewed</option>
              </select>
              <Button size="sm" type="submit" variant="secondary" loading={loading}>Apply</Button>
            </form>
          </div>
          <div className="mt-4 max-h-[66vh] space-y-2 overflow-auto pr-1">
            {error && <InlineError title="Could not load the inbox" message={error} onRetry={() => void load()} retrying={loading} />}
            {!replies && !error && <SkeletonRows rows={4} label="Loading conversations" />}
            {threads.map((thread) => <ThreadListItem key={thread.key} thread={thread} selected={selectedThread?.key === thread.key} onSelect={() => setSelectedReply(thread.latest)} />)}
            {replies && !threads.length && (filtered
              ? <EmptyState title="No conversations match these filters" description="Clear the search or show all statuses." />
              : <EmptyState title="No saved conversations yet" description="Turn on chat automation for an account to start saving conversations here." action={<Button size="sm" variant="secondary" onClick={() => navigate('accounts')}>Open accounts</Button>} />)}
            {hasMore && <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>Load older conversations</Button>}
          </div>
        </Panel>

        <Panel>
          {selectedReply ? <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><h3 className="text-lg font-bold text-foreground">{selectedReply.senderName}</h3><ReplyStatusBadges reply={selectedReply} /></div>
                <p className="mt-1 text-sm text-muted-foreground">{selectedReply.account?.name || 'Legacy account'} · {selectedReply.user.email} · <RelativeTime value={selectedReply.createdAt} /></p>
              </div>
              <ReplyActions reply={selectedReply} isBusy={isBusy} onReview={(reply, next) => void updateReview(reply, next)} onDelete={(reply) => void deleteRecord(reply)} />
            </div>
            <div className="mt-5 grid gap-4">
              <div>
                <p className="text-xs font-semibold text-muted-foreground">Conversation</p>
                <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-4 font-sans text-sm leading-6 text-foreground">{selectedReply.conversationText}</pre>
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground">AI reply content</p>
                <p className="mt-2 whitespace-pre-wrap rounded-lg bg-accent/5 p-4 text-sm leading-6 text-foreground">{selectedReply.suggestedText}</p>
              </div>
              {(selectedReply.summary || selectedReply.followUpAction) && (
                <div className="grid gap-3 rounded-lg border border-border p-4 text-sm">
                  <p><b>Summary:</b> {selectedReply.summary || '—'}</p>
                  <p><b>Follow-up:</b> {selectedReply.followUpAction || '—'}</p>
                </div>
              )}
              <ReplyLinks
                reply={selectedReply}
                linkLabel="Open LinkedIn conversation"
                onOpenBrowser={relatedAccount?.browser.status === 'RUNNING' ? () => openLiveBrowser(relatedAccount) : undefined}
              />
            </div>
          </> : <div className="flex min-h-80 items-center justify-center text-center text-sm text-muted-foreground">Select a conversation to see its history, reply, account, and CRM review actions.</div>}
        </Panel>
      </div>
    </div>
  );
}
