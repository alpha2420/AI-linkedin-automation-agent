import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, Bot, CheckCircle2, Copy, ExternalLink, Inbox, MessageSquare, MessagesSquare,
  Play, Plus, RotateCcw, Search, Send, Settings2, SlidersHorizontal, Sparkles, Star, Trash2, UserSearch, X,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { announceCopilot, onCopilotChange } from '../lib/copilot';
import { showToast } from '../toast';
import { cn } from '../lib/cn';
import { Button } from '../components/ui/Button';
import { Toggle } from '../components/ui/Toggle';
import { Modal } from '../components/ui/Modal';
import { linkedInState } from '../components/LinkedInStatusBar';
import { useBrowserAutomationStatus } from '../hooks/useBrowserAutomationStatus';
import { useInFlight } from '../hooks/useInFlight';
import { latestReplyPerConversation } from '../lib/inboxGrouping';
import {
  CATEGORIES, CATEGORY_TONE, DRAFT_STATUS, LEAD_STATUS, QUALITY, THREAD_STATES,
  COMMENT_KIND_FILTERS, KIND_BADGE, MESSAGE_KIND_FILTERS,
  canApproveLead, commentDraftKind, initials, isOutbound, isReengage, isSentDraft, lastMessage, matchesCommentKind, matchesDraftFilter, matchesLeadFilter, matchesMessageKind,
  needsReply, parseConversation, quietSinceLabel, sendBlocker, statusBadge, timeAgo, withSenderBreaks,
  type CommentSuggestion, type DraftFilter, type InboxTab, type KindFilter, type Prospect, type SuggestedReply,
} from './inbox/inboxModel';

const NOTE_LIMIT = 200;
const field = 'w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
const label = 'text-xs font-semibold text-muted-foreground';
const AVATAR_TONES = ['bg-teal-100 text-teal-700', 'bg-sky-100 text-sky-700', 'bg-violet-100 text-violet-700', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-700'];

function tone(name: string) {
  let h = 0;
  for (const ch of name || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

function Avatar({ name, size = 'md' }: { name: string | null; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={cn('flex shrink-0 items-center justify-center rounded-full font-bold', tone(name || '?'),
      size === 'sm' ? 'h-8 w-8 text-[11px]' : size === 'lg' ? 'h-11 w-11 text-sm' : 'h-9 w-9 text-xs')}>{initials(name)}</span>
  );
}

function Pill({ meta }: { meta?: { label: string; cls: string } }) {
  if (!meta) return null;
  return <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset', meta.cls)}>{meta.label}</span>;
}

interface InboxViewProps {
  token: string | null;
  /** Opens another page, e.g. 'settings/linkedin' to finish connecting LinkedIn. */
  onNavigate?: (target: string) => void;
}

/**
 * Inbox: LinkedIn messages and post comments with AI reply drafts, plus leads found from people
 * who engaged with your posts. Invites live in Campaigns → Single invites, and the LinkedIn
 * connection itself in Settings → LinkedIn account.
 */
export default function InboxView({ token, onNavigate }: InboxViewProps) {
  const [tab, setTab] = useState<InboxTab>('messages');
  const [filter, setFilter] = useState<DraftFilter>('todo');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');

  const [replies, setReplies] = useState<SuggestedReply[]>([]);
  const [comments, setComments] = useState<CommentSuggestion[]>([]);
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [loaded, setLoaded] = useState(false);

  const [busy, setBusy] = useState<string>('');
  const sending = useInFlight();
  const browser = useBrowserAutomationStatus(token);
  const linkedInReady = browser.status.status === 'RUNNING' && browser.status.loggedIn;

  const [autonomousMode, setAutonomousMode] = useState(false);
  const [autonomousStatus, setAutonomousStatus] = useState('IDLE');
  const userToggledRef = useRef(false);
  const [logs, setLogs] = useState<{ time: string; level: string; message: string }[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);

  const [prospecting, setProspecting] = useState({ enabled: false, sourcePostUrl: '', dailyLimit: 10, followUpDelayDays: 2 });
  const [savingProspecting, setSavingProspecting] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [compose, setCompose] = useState({ name: '', link: '', text: '' });
  const [composing, setComposing] = useState(false);

  // ── Loading ────────────────────────────────────────────────────────────────────────────
  const loadReplies = async () => { try { setReplies(await apiRequest<SuggestedReply[]>('/api/inbox/history')); } catch (e) { console.error(e); } };
  const loadComments = async () => { try { setComments(await apiRequest<CommentSuggestion[]>('/api/comments/history')); } catch (e) { console.error(e); } };
  const loadProspects = async () => { try { setProspects(await apiRequest<Prospect[]>('/api/prospects')); } catch (e) { console.error(e); } };
  const loadProspecting = async () => {
    try {
      const d = await apiRequest<any>('/api/prospects/config');
      setProspecting({ enabled: !!d.prospectingEnabled, sourcePostUrl: d.prospectingSourcePostUrl || '', dailyLimit: d.prospectingDailyLimit || 10, followUpDelayDays: d.prospectingFollowUpDelayDays ?? 2 });
    } catch (e) { console.error(e); }
  };
  const loadAutopilot = async () => {
    try {
      const d = await apiRequest<any>('/api/automation/autopilot/status');
      if (!userToggledRef.current) setAutonomousMode(!!d.enabled);
      setAutonomousStatus(d.status);
    } catch (e) { console.error(e); }
  };
  const loadLogs = async () => { try { setLogs(await apiRequest<any[]>('/api/automation/logs')); } catch (e) { console.error(e); } };

  useEffect(() => {
    if (!token) return;
    void Promise.all([loadReplies(), loadComments(), loadProspects(), loadProspecting(), loadAutopilot(), loadLogs()]).finally(() => setLoaded(true));
    const t = setInterval(() => { void loadAutopilot(); void loadLogs(); }, 4500);
    // New drafts arrive from the auto-reply sweep: refresh the lists now and then.
    const lists = setInterval(() => { void loadReplies(); void loadComments(); void loadProspects(); }, 30_000);
    return () => { clearInterval(t); clearInterval(lists); };
  }, [token]);

  useEffect(() => { if (showLogs) logEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [logs, showLogs]);

  // ── Lists ──────────────────────────────────────────────────────────────────────────────
  const q = query.trim().toLowerCase();
  const threads = useMemo(() => latestReplyPerConversation(replies), [replies]);
  const messageList = threads.filter((r) => matchesDraftFilter(r.status, filter, 'message')
    && matchesMessageKind(r, kindFilter)
    && (category === 'ALL' || r.replyCategory === category)
    && (!q || `${r.senderName} ${r.company || ''} ${r.industry || ''} ${r.conversationText}`.toLowerCase().includes(q)));
  const commentList = comments.filter((c) => matchesDraftFilter(c.status, filter, commentDraftKind(c))
    && matchesCommentKind(c, kindFilter)
    && (!q || `${c.commenterName} ${c.company || ''} ${c.commentText}`.toLowerCase().includes(q)));
  const leadList = prospects.filter((p) => matchesLeadFilter(p.status, filter)
    && (!q || `${p.name || ''} ${p.currentTitle || ''} ${p.currentCompany || ''}`.toLowerCase().includes(q)));

  const counts = {
    messages: threads.filter((r) => needsReply(r.status, 'message')).length,
    comments: comments.filter((c) => needsReply(c.status, commentDraftKind(c))).length,
    leads: prospects.filter((p) => p.status === 'QUALIFIED' || p.status === 'DISCOVERED').length,
  };
  // Autopilot drafts waiting for you, shown on the kind chips.
  const kindCounts = {
    reengage: threads.filter((r) => isReengage(r) && needsReply(r.status, 'message')).length,
    mine: comments.filter((c) => !isOutbound(c) && needsReply(c.status)).length,
    others: comments.filter((c) => isOutbound(c) && needsReply(c.status, 'message')).length,
  };

  const reply = tab === 'messages' ? replies.find((r) => r.id === selectedId) || null : null;
  const comment = tab === 'comments' ? comments.find((c) => c.id === selectedId) || null : null;
  const lead = tab === 'leads' ? prospects.find((p) => p.id === selectedId) || null : null;

  // Reset the editor only when a different item is opened (not on every refresh).
  useEffect(() => {
    setEditText(reply?.suggestedText ?? comment?.suggestedReply ?? lead?.connectMessage ?? '');
  }, [selectedId, tab]);
  useEffect(() => { if (reply) threadEndRef.current?.scrollIntoView({ behavior: 'auto' }); }, [reply?.id]);

  const switchTab = (t: InboxTab) => { setTab(t); setSelectedId(null); setFilter('todo'); setCategory('ALL'); setKindFilter('all'); };

  // ── Actions ────────────────────────────────────────────────────────────────────────────
  const pollJob = async (jobId: string, attempts = 20, everyMs = 3000) => {
    for (let i = 0; i < attempts; i++) {
      await new Promise((r) => setTimeout(r, everyMs));
      try {
        const job = (await apiRequest<any[]>('/api/automation/jobs')).find((j) => j.id === jobId);
        if (job && (job.status === 'COMPLETED' || job.status === 'FAILED')) return job;
      } catch (e) { console.error(e); }
    }
    return null;
  };

  const [syncingComments, setSyncingComments] = useState(false);
  const syncComments = async () => {
    setSyncingComments(true);
    try {
      const { jobId } = await apiRequest<{ jobId: string }>('/api/comments/sync', { method: 'POST' });
      showToast('Checking your recent posts for new comments…', 'info');
      const job = await pollJob(jobId, 60, 5000);
      await loadComments();
      if (!job) showToast('Still checking. New comments will appear here when done.', 'info');
      else if (job.status === 'FAILED') showToast(`Comment check failed: ${job.error || 'unknown error'}`, 'error');
      else {
        let added = 0;
        try { added = JSON.parse(job.result || '{}').added || 0; } catch { /* result is optional */ }
        showToast(added ? `${added} new comment${added === 1 ? '' : 's'} with AI drafts.` : 'No new comments on your recent posts.', 'success');
      }
    } catch (e: any) {
      showToast(e?.message || 'Could not check for comments.', 'error');
    } finally { setSyncingComments(false); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(editText); showToast('Reply copied. Paste it on LinkedIn.', 'success'); }
    catch { showToast('Could not copy. Select the text and copy it yourself.', 'error'); }
  };

  const patchReply = async (id: string, body: Record<string, unknown>) => {
    const updated = await apiRequest<SuggestedReply>(`/api/inbox/status/${id}`, { method: 'PATCH', body });
    setReplies((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    return updated;
  };

  const sendMessage = (r: SuggestedReply) => sending.run(`reply:${r.id}`, async () => {
    try {
      const { jobId } = await apiRequest<{ jobId: string }>(`/api/automation/send-reply/${r.id}`, { method: 'POST', body: { replyText: editText } });
      showToast(`Sending to ${r.senderName}…`, 'info');
      void loadReplies();
      const job = await pollJob(jobId);
      await loadReplies();
      if (job?.status === 'FAILED') showToast(`Not sent: ${job.error || 'unknown error'}`, 'error');
      else if (job?.status === 'COMPLETED') showToast(`Reply sent to ${r.senderName}.`, 'success');
      else showToast('Still sending. It will show as Sent when done.', 'info');
    } catch (e: any) {
      showToast(e?.message || 'Could not send the reply.', 'error');
    }
  });

  const sendComment = (c: CommentSuggestion) => sending.run(`comment:${c.id}`, async () => {
    try {
      if (c.status === 'APPROVED') await apiRequest(`/api/comments/status/${c.id}`, { method: 'PATCH', body: { status: 'PENDING' } });
      const { jobId } = await apiRequest<{ jobId: string }>(`/api/automation/send-comment-reply/${c.id}`, { method: 'POST', body: { replyText: editText } });
      showToast(`Replying to ${c.commenterName}…`, 'info');
      void loadComments();
      const job = await pollJob(jobId);
      await loadComments();
      if (job?.status === 'FAILED') showToast(`Not sent: ${job.error || 'unknown error'}`, 'error');
      else if (job?.status === 'COMPLETED') showToast('Comment reply posted.', 'success');
      else showToast('Still sending. It will show as Sent when done.', 'info');
    } catch (e: any) {
      showToast(e?.message || 'Could not send the reply.', 'error');
    }
  });

  /**
   * Autopilot's comment on someone else's post: approving it queues the post (SEND_OUTBOUND_COMMENT
   * on the server). Poll the job when the server returns its id, otherwise trust the list refresh.
   */
  const sendOutbound = (c: CommentSuggestion) => sending.run(`comment:${c.id}`, async () => {
    try {
      const res = await apiRequest<{ jobId?: string } | null>(`/api/comments/status/${c.id}`, { method: 'PATCH', body: { status: 'APPROVED', suggestedReply: editText } });
      showToast(`Posting your comment on ${c.commenterName}’s post…`, 'info');
      void loadComments();
      if (!res?.jobId) return;
      const job = await pollJob(res.jobId);
      await loadComments();
      if (job?.status === 'FAILED') showToast(`Not posted: ${job.error || 'unknown error'}`, 'error');
      else if (job?.status === 'COMPLETED') showToast('Comment posted.', 'success');
      else showToast('Still posting. It will show as Sent when done.', 'info');
    } catch (e: any) {
      showToast(e?.message || 'Could not post the comment.', 'error');
    }
  });

  const dismiss = async (kind: 'reply' | 'comment', id: string, restore = false) => {
    setBusy(`dismiss:${id}`);
    try {
      const path = kind === 'reply' ? `/api/inbox/status/${id}` : `/api/comments/status/${id}`;
      await apiRequest(path, { method: 'PATCH', body: { status: restore ? 'PENDING' : 'REJECTED' } });
      if (kind === 'reply') await loadReplies(); else await loadComments();
      if (!restore) setSelectedId(null);
      showToast(restore ? 'Restored.' : 'Dismissed.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not update it.', 'error');
    } finally { setBusy(''); }
  };

  const saveDraftText = async () => {
    if (!reply && !comment) return;
    setBusy('save');
    try {
      if (reply) await patchReply(reply.id, { suggestedText: editText });
      else if (comment) {
        // This endpoint needs a status: keep the current one (a FAILED draft goes back to PENDING).
        await apiRequest(`/api/comments/status/${comment.id}`, { method: 'PATCH', body: { status: comment.status === 'FAILED' ? 'PENDING' : comment.status, suggestedReply: editText } });
        await loadComments();
      }
      showToast('Draft saved.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not save the draft.', 'error');
    } finally { setBusy(''); }
  };

  const analyze = async (r: SuggestedReply) => {
    setBusy('analyze');
    try {
      const updated = await apiRequest<SuggestedReply>(`/api/inbox/thread/${r.id}/summarize`, { method: 'POST', timeoutMs: 90_000 });
      setReplies((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    } catch (e: any) {
      showToast(e?.message || 'Could not analyze the conversation.', 'error');
    } finally { setBusy(''); }
  };

  const updateThread = async (r: SuggestedReply, body: Partial<SuggestedReply>) => {
    try { await patchReply(r.id, body); } catch (e: any) { showToast(e?.message || 'Could not update.', 'error'); }
  };

  const approveLead = async (p: Prospect) => {
    setBusy(`lead:${p.id}`);
    try {
      const d = await apiRequest<{ message?: string }>(`/api/prospects/${p.id}/approve`, { method: 'POST', body: { connectMessage: editText } });
      showToast(d.message || 'Invite queued.', 'success');
      await loadProspects();
    } catch (e: any) {
      showToast(e?.message || 'Could not send the invite.', 'error');
    } finally { setBusy(''); }
  };

  const skipLead = async (p: Prospect) => {
    setBusy(`lead:${p.id}`);
    try {
      await apiRequest(`/api/prospects/${p.id}/reject`, { method: 'POST' });
      await loadProspects();
      setSelectedId(null);
      showToast('Lead skipped.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not skip the lead.', 'error');
    } finally { setBusy(''); }
  };

  const saveProspecting = async () => {
    setSavingProspecting(true);
    try {
      await apiRequest('/api/prospects/config', { method: 'POST', body: {
        prospectingEnabled: prospecting.enabled, prospectingSourcePostUrl: prospecting.sourcePostUrl,
        prospectingDailyLimit: prospecting.dailyLimit, prospectingFollowUpDelayDays: prospecting.followUpDelayDays,
      } });
      showToast('Lead finder settings saved.', 'success');
      return true;
    } catch (e: any) {
      showToast(e?.message || 'Could not save.', 'error');
      return false;
    } finally { setSavingProspecting(false); }
  };

  useEffect(() => onCopilotChange(setAutonomousMode), []);

  const toggleAutoReply = async () => {
    const target = !autonomousMode;
    userToggledRef.current = true;
    setAutonomousMode(target);
    try {
      const d = await apiRequest<any>('/api/automation/autopilot/toggle', { method: 'POST', body: { enabled: target } });
      setAutonomousMode(!!d.status.enabled);
      setAutonomousStatus(d.status.status);
      announceCopilot(!!d.status.enabled);
      showToast(target ? 'Co-Pilot is on.' : 'Co-Pilot is off.', 'success');
    } catch (e: any) {
      setAutonomousMode(!target);
      showToast(e?.message || 'Could not change Co-Pilot.', 'error');
    } finally { userToggledRef.current = false; }
  };

  const submitCompose = async (e: React.FormEvent) => {
    e.preventDefault();
    setComposing(true);
    try {
      if (tab === 'comments') {
        const d = await apiRequest<CommentSuggestion>('/api/comments/suggest', { method: 'POST', body: { commenterName: compose.name, commentText: compose.text, postUrl: compose.link || null }, timeoutMs: 90_000 });
        await loadComments();
        setSelectedId(d.id);
      } else {
        const d = await apiRequest<SuggestedReply>('/api/inbox/suggest', { method: 'POST', body: { senderName: compose.name, conversationText: compose.text, linkedinUrl: compose.link || null }, timeoutMs: 90_000 });
        await loadReplies();
        setSelectedId(d.id);
      }
      setFilter('todo');
      setComposeOpen(false);
      setCompose({ name: '', link: '', text: '' });
      showToast('AI reply drafted.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not draft a reply.', 'error');
    } finally { setComposing(false); }
  };

  // ── Render helpers ─────────────────────────────────────────────────────────────────────
  const tabs: Array<[InboxTab, string, typeof MessageSquare]> = [
    ['messages', 'Messages', MessageSquare],
    ['comments', 'Comments', MessagesSquare],
    ['leads', 'Leads', UserSearch],
  ];
  const filters: Array<[DraftFilter, string]> = tab === 'leads'
    ? [['todo', 'To review'], ['sent', 'Invited'], ['all', 'All']]
    : [['todo', 'To reply'], ['sent', 'Sent'], ['all', 'All']];
  const listLength = tab === 'messages' ? messageList.length : tab === 'comments' ? commentList.length : leadList.length;

  const composer = (kind: 'message' | 'comment', status: string, hasLink: boolean, id: string, onSend: () => void, outbound = false) => {
    // An outbound comment follows message rules for APPROVED (= posting now).
    const statusKind = outbound ? 'message' : kind;
    const blocker = sendBlocker({ linkedInReady, hasLink, status, text: editText, kind: statusKind, outbound });
    const sent = isSentDraft(status, statusKind);
    const original = kind === 'message' ? reply?.suggestedText : comment?.suggestedReply;
    const needsBrowser = !sent && hasLink && !linkedInReady && status !== 'REJECTED';
    return (
      <div className="shrink-0 border-t border-border bg-card px-5 py-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Sparkles className="h-3.5 w-3.5 text-highlight-foreground" /> {sent ? (outbound ? 'Your comment' : 'Your reply') : 'AI draft · edit before sending'}
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">{editText.length} characters</span>
        </div>
        <textarea rows={3} value={editText} readOnly={sent} onChange={(e) => setEditText(e.target.value)}
          className={cn(field, 'min-h-[84px] resize-y leading-relaxed', sent && 'bg-muted/50 text-muted-foreground')} placeholder={outbound ? 'Write your comment…' : 'Write your reply…'} />
        {needsBrowser && (
          <div className="mt-2 flex items-center gap-2 rounded-xl bg-highlight-soft/70 px-3 py-2 text-xs text-foreground">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-highlight" />
            <span className="flex-1">{browser.status.status === 'RUNNING' ? 'Sign in to LinkedIn to send from here.' : 'Start the LinkedIn browser to send from here.'}</span>
            {browser.status.status === 'RUNNING'
              ? onNavigate && <button type="button" onClick={() => onNavigate('settings/linkedin')} className="font-semibold text-primary hover:underline">Sign in</button>
              : <button type="button" disabled={browser.loading} onClick={browser.launch} className="font-semibold text-primary hover:underline disabled:opacity-50">{browser.loading ? 'Starting…' : 'Start browser'}</button>}
          </div>
        )}
        {!needsBrowser && blocker && !sent && <p className="mt-2 text-xs text-muted-foreground">{blocker}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {status === 'REJECTED' ? (
            <Button size="sm" variant="secondary" loading={busy === `dismiss:${id}`} onClick={() => void dismiss(kind === 'message' ? 'reply' : 'comment', id, true)}><RotateCcw className="h-3.5 w-3.5" /> Restore</Button>
          ) : !sent && (
            <Button size="sm" variant="ghost" className="text-muted-foreground hover:bg-rose-50 hover:text-rose-600" loading={busy === `dismiss:${id}`} onClick={() => void dismiss(kind === 'message' ? 'reply' : 'comment', id)}><Trash2 className="h-3.5 w-3.5" /> Dismiss</Button>
          )}
          <span className="flex-1" />
          {!sent && editText !== (original ?? '') && <Button size="sm" variant="ghost" loading={busy === 'save'} onClick={() => void saveDraftText()}>Save draft</Button>}
          <Button size="sm" variant="secondary" disabled={!editText.trim()} onClick={() => void copy()}><Copy className="h-3.5 w-3.5" /> Copy</Button>
          {!sent && <Button size="sm" disabled={!!blocker} loading={sending.isBusy(`${kind === 'message' ? 'reply' : 'comment'}:${id}`)} onClick={onSend}><Send className="h-3.5 w-3.5" /> {outbound ? 'Post comment' : 'Send on LinkedIn'}</Button>}
        </div>
      </div>
    );
  };

  const liState = linkedInState(browser.status);
  const LI = {
    connected: { dot: 'bg-teal-500', text: 'LinkedIn connected' },
    signin: { dot: 'bg-amber-500 animate-pulse', text: 'Sign in to LinkedIn' },
    off: { dot: 'bg-slate-400', text: 'LinkedIn is off' },
  }[liState];
  const chip = 'inline-flex h-9 items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm shadow-sm';

  // ── Render ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl border border-border bg-card p-1 shadow-sm" role="tablist" aria-label="Inbox sections">
          {tabs.map(([v, l, Icon]) => (
            <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => switchTab(v)}
              className={cn('inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition', tab === v ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
              <Icon className="h-4 w-4" /> {l}
              {counts[v] > 0 && <span className={cn('rounded-full px-1.5 text-xs tabular-nums', tab === v ? 'bg-white/20' : 'bg-highlight-soft text-highlight-foreground')}>{counts[v]}</span>}
            </button>
          ))}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* LinkedIn: one status, one action */}
          <span className={chip}>
            <span className={cn('h-2 w-2 rounded-full', LI.dot)} />
            <span className="font-medium text-foreground">{LI.text}</span>
            {liState === 'off' && (
              <button type="button" disabled={browser.loading} onClick={browser.launch} className="inline-flex items-center gap-1 font-semibold text-primary hover:underline disabled:opacity-50">
                <Play className="h-3.5 w-3.5" /> {browser.loading ? 'Starting…' : 'Start'}
              </button>
            )}
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('settings/linkedin')} title="LinkedIn settings" aria-label="LinkedIn settings" className="text-muted-foreground hover:text-foreground">
                <Settings2 className="h-4 w-4" />
              </button>
            )}
          </span>

          {/* Co-Pilot: the same switch as Home and Settings */}
          <span className={chip} title={browser.status.status !== 'RUNNING' && !autonomousMode ? 'Start the LinkedIn browser first' : 'Checks new messages and drafts replies'}>
            <Bot className={cn('h-4 w-4', autonomousMode ? 'text-primary' : 'text-muted-foreground')} />
            <span className="font-medium text-foreground">
              Co-Pilot{autonomousMode && autonomousStatus === 'SWEEPING' && <span className="ml-1 font-normal text-muted-foreground">checking…</span>}
            </span>
            <Toggle checked={autonomousMode} onChange={() => void toggleAutoReply()} disabled={!autonomousMode && browser.status.status !== 'RUNNING'} size="sm" label="Toggle Co-Pilot" />
          </span>

          {tab === 'leads' && (
            <Button size="sm" variant="secondary" className="h-9" onClick={() => setFinderOpen(true)}>
              <SlidersHorizontal className="h-4 w-4" /> Lead finder {prospecting.enabled ? 'on' : 'off'}
            </Button>
          )}
          <Button size="sm" variant="secondary" className="h-9 px-2.5" onClick={() => setShowLogs(true)} title="Activity log" aria-label="Activity log">
            <Activity className="h-4 w-4" />
            {logs.some((l) => l.level === 'ERROR') && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />}
          </Button>
          {tab === 'comments' && (
            <Button size="sm" variant="secondary" className="h-9" loading={syncingComments} disabled={!linkedInReady}
              title={linkedInReady ? 'Read new comments on your 3 latest posts' : 'Start LinkedIn and sign in first'} onClick={() => void syncComments()}>
              {!syncingComments && <RotateCcw className="h-4 w-4" />} Check for new comments
            </Button>
          )}
          {tab !== 'leads' && <Button size="sm" className="h-9" onClick={() => setComposeOpen(true)}><Plus className="h-4 w-4" /> Paste {tab === 'messages' ? 'conversation' : 'comment'}</Button>}
        </div>
      </div>
      {browser.error && <p role="alert" className="text-xs text-rose-600">{browser.error}</p>}

      <div className="grid gap-4 lg:h-[calc(100vh-12rem)] lg:min-h-[600px] lg:grid-cols-[340px_minmax(0,1fr)]">
        {/* List */}
        <section className="flex min-h-[420px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="shrink-0 space-y-2.5 border-b border-border p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label="Search"
                className="h-9 w-full rounded-lg border border-border bg-background pl-9 pr-8 text-sm outline-none focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
              {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"><X className="h-4 w-4" /></button>}
            </div>
            <div className="flex items-center gap-1.5">
              {filters.map(([v, l]) => (
                <button key={v} type="button" onClick={() => setFilter(v)}
                  className={cn('rounded-full px-3 py-1 text-xs font-semibold transition', filter === v ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground')}>{l}</button>
              ))}
              {tab === 'messages' && (
                <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category"
                  className="ml-auto h-7 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none">
                  <option value="ALL">All types</option>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c === 'Job Opportunity' ? 'Jobs' : c}</option>)}
                </select>
              )}
            </div>
            {tab !== 'leads' && (
              <div role="group" aria-label={tab === 'messages' ? 'Message type' : 'Comment type'} className="flex flex-wrap items-center gap-1.5">
                {(tab === 'messages' ? MESSAGE_KIND_FILTERS : COMMENT_KIND_FILTERS).map(([v, l]) => {
                  const n = v === 'all' ? 0 : kindCounts[v];
                  return (
                    <button key={v} type="button" aria-pressed={kindFilter === v} onClick={() => setKindFilter(v)}
                      className={cn('inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset transition',
                        kindFilter === v ? 'bg-primary/10 text-primary ring-primary/30' : 'text-muted-foreground ring-border hover:text-foreground')}>
                      {l}{n > 0 && <span className="rounded-full bg-highlight px-1.5 text-[10px] tabular-nums text-highlight-foreground">{n}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {listLength === 0 ? (
              <div className="flex flex-col items-center px-6 py-14 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-highlight-soft text-highlight-foreground"><Inbox className="h-5 w-5" /></span>
                <p className="mt-3 text-sm font-semibold text-foreground">{!loaded ? 'Loading…' : q ? 'No matches' : filter === 'todo' ? 'All caught up' : 'Nothing here yet'}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {q ? 'Try another search.' : tab === 'leads'
                    ? (prospecting.enabled ? 'New leads appear as people react to your post.' : 'Turn on the lead finder at the top.')
                    : tab === 'comments'
                      ? 'Co-Pilot reads comments on your latest posts every 2 hours. Or click “Check for new comments”.'
                      : autonomousMode ? 'Co-Pilot checks LinkedIn and drafts replies here.' : 'Turn on Co-Pilot, or paste a conversation.'}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {tab === 'messages' && messageList.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => setSelectedId(r.id)}
                      className={cn('flex w-full gap-3 px-3 py-3 text-left transition', selectedId === r.id ? 'bg-primary/[0.06] shadow-[inset_3px_0_0] shadow-primary' : 'hover:bg-muted/40')}>
                      <Avatar name={r.senderName} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={cn('flex-1 truncate text-sm', needsReply(r.status, 'message') ? 'font-bold text-foreground' : 'font-medium text-foreground/80')}>{r.senderName}</span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(r.createdAt)}</span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{lastMessage(r.conversationText) || r.conversationText}</span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold', CATEGORY_TONE[r.replyCategory] || 'bg-muted text-muted-foreground')}>{r.replyCategory === 'Job Opportunity' ? 'Job' : r.replyCategory}</span>
                          {isReengage(r) && <Pill meta={KIND_BADGE.REENGAGE} />}
                          <Pill meta={statusBadge(r.status, 'message')} />
                          {r.conversationStatus === 'FOLLOW_UP_REQUIRED' && <span className="text-[10px] font-semibold text-amber-700">Follow up</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
                {tab === 'comments' && commentList.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setSelectedId(c.id)}
                      className={cn('flex w-full gap-3 px-3 py-3 text-left transition', selectedId === c.id ? 'bg-primary/[0.06] shadow-[inset_3px_0_0] shadow-primary' : 'hover:bg-muted/40')}>
                      <Avatar name={c.commenterName} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={cn('flex-1 truncate text-sm', needsReply(c.status, commentDraftKind(c)) ? 'font-bold' : 'font-medium text-foreground/80')}>{c.commenterName}</span>
                          {c.isHighValue && <Star className="h-3.5 w-3.5 shrink-0 fill-highlight text-highlight" aria-label="High value" />}
                          <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(c.createdAt)}</span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{isOutbound(c) ? (c.suggestedReply || c.commentText) : `“${c.commentText}”`}</span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {isOutbound(c) ? <Pill meta={KIND_BADGE.OUTBOUND} /> : <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold', c.sentiment === 'Positive' ? 'bg-teal-50 text-teal-700' : c.sentiment === 'Question' ? 'bg-amber-50 text-amber-800' : c.sentiment === 'Negative' ? 'bg-rose-50 text-rose-700' : 'bg-muted text-muted-foreground')}>{c.sentiment}</span>}
                          <Pill meta={statusBadge(c.status, commentDraftKind(c))} />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
                {tab === 'leads' && leadList.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setSelectedId(p.id)}
                      className={cn('flex w-full gap-3 px-3 py-3 text-left transition', selectedId === p.id ? 'bg-primary/[0.06] shadow-[inset_3px_0_0] shadow-primary' : 'hover:bg-muted/40')}>
                      <Avatar name={p.name} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="flex-1 truncate text-sm font-semibold text-foreground">{p.name || 'Unknown'}</span>
                          <Pill meta={LEAD_STATUS[p.status]} />
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{[p.currentTitle || p.headline, p.currentCompany].filter(Boolean).join(' · ') || 'LinkedIn member'}</span>
                        {p.qualificationReason && <span className="mt-1 block truncate text-[11px] text-muted-foreground/80">{p.qualificationReason}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Detail */}
        <section className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          {reply ? (
            <>
              <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-3 border-b border-border px-5 py-3.5">
                <div className="flex min-w-[220px] flex-1 items-center gap-3">
                  <Avatar name={reply.senderName} size="lg" />
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-base font-bold text-foreground">{reply.senderName}</p>
                      {reply.linkedinUrl && <a href={reply.linkedinUrl} target="_blank" rel="noreferrer" title="Open on LinkedIn" aria-label="Open on LinkedIn" className="shrink-0 text-muted-foreground hover:text-primary"><ExternalLink className="h-4 w-4" /></a>}
                      {isReengage(reply) && <Pill meta={KIND_BADGE.REENGAGE} />}
                      <Pill meta={statusBadge(reply.status, 'message')} />
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {[reply.replyCategory === 'Job Opportunity' ? 'Job' : reply.replyCategory, reply.company, reply.industry].filter(Boolean).join(' · ')}
                    </p>
                    {isReengage(reply) && (
                      <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
                        {quietSinceLabel(reply.lastActivityAt) && <span>{quietSinceLabel(reply.lastActivityAt)}</span>}
                        {reply.personProfileUrl && <a href={reply.personProfileUrl} target="_blank" rel="noreferrer" className="font-semibold text-primary hover:underline">View profile</a>}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">Lead
                    <select value={reply.qualificationStatus} onChange={(e) => void updateThread(reply, { qualificationStatus: e.target.value })} aria-label="Lead quality"
                      className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-semibold text-foreground outline-none focus:border-primary/60">
                      {QUALITY.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">Stage
                    <select value={reply.conversationStatus} onChange={(e) => void updateThread(reply, { conversationStatus: e.target.value })} aria-label="Conversation stage"
                      className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-semibold text-foreground outline-none focus:border-primary/60">
                      {THREAD_STATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </label>
                </div>
              </header>

              {reply.summary ? (
                <div className="flex shrink-0 items-start gap-3 border-b border-border bg-highlight-soft/40 px-5 py-3 text-xs leading-relaxed">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-highlight-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-foreground">{reply.summary}</p>
                    {reply.followUpAction && <p className="mt-1 text-muted-foreground"><b className="text-foreground">Next step:</b> {reply.followUpAction}</p>}
                  </div>
                  <button type="button" disabled={busy === 'analyze'} onClick={() => void analyze(reply)} className="shrink-0 font-semibold text-primary hover:underline disabled:opacity-50">{busy === 'analyze' ? 'Updating…' : 'Refresh'}</button>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-2 text-xs text-muted-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-highlight-foreground" />
                  <span className="flex-1 truncate">Want a summary and the best next step?</span>
                  <button type="button" disabled={busy === 'analyze'} onClick={() => void analyze(reply)} className="shrink-0 font-semibold text-primary hover:underline disabled:opacity-50">{busy === 'analyze' ? 'Analyzing…' : 'Analyze conversation'}</button>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-y-auto bg-muted/20 px-5 py-4">
                {withSenderBreaks(parseConversation(reply.conversationText)).map((m) => {
                  const theirs = !m.sender || m.sender.toLowerCase() === reply.senderName.toLowerCase();
                  return (
                    <div key={m.key} className={cn('flex max-w-[75%] flex-col', theirs ? 'items-start' : 'ml-auto items-end', m.showSender ? 'mt-4 first:mt-0' : 'mt-1')}>
                      {m.showSender && <span className="mb-1 px-1 text-[11px] font-semibold text-muted-foreground">{theirs ? (m.sender || reply.senderName) : 'You'}</span>}
                      <div className={cn('whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-sm leading-relaxed', theirs ? 'border border-border bg-card text-foreground' : 'bg-primary text-primary-foreground')}>{m.text}</div>
                    </div>
                  );
                })}
                <div ref={threadEndRef} />
              </div>

              {isReengage(reply) && reply.status !== 'REPLIED' && (
                <p className="shrink-0 border-t border-border bg-violet-50/60 px-5 py-2 text-[11px] leading-relaxed text-violet-900">
                  Autopilot wrote this to restart a quiet conversation. It is only sent when you click Send. If they write first, it is not sent.
                </p>
              )}
              {composer('message', reply.status, !!reply.linkedinUrl, reply.id, () => void sendMessage(reply))}
            </>
          ) : comment ? (
            <>
              <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
                <Avatar name={comment.commenterName} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-2 text-base font-bold text-foreground">
                    <span className="truncate">{comment.commenterName}</span>
                    {comment.isHighValue && <span className="inline-flex items-center gap-1 rounded-full bg-highlight-soft px-2 py-0.5 text-[10px] font-semibold text-highlight-foreground"><Star className="h-3 w-3 fill-highlight text-highlight" /> High value</span>}
                    {isOutbound(comment) && <Pill meta={KIND_BADGE.OUTBOUND} />}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{[comment.role, comment.company].filter(Boolean).join(' at ') || (isOutbound(comment) ? 'Post author' : 'Commented on your post')}</p>
                </div>
                <Pill meta={statusBadge(comment.status, commentDraftKind(comment))} />
                {comment.postUrl && <a href={comment.postUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"><ExternalLink className="h-3.5 w-3.5" /> Open post</a>}
              </header>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-muted/20 p-5">
                <div className="max-w-xl rounded-2xl rounded-tl-sm border border-border bg-card p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{isOutbound(comment) ? `${comment.commenterName}’s post` : `Their comment · ${comment.sentiment}`}</p>
                  <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{comment.commentText}</p>
                </div>
                {comment.explanation && (
                  <div className="flex max-w-xl gap-2 rounded-xl bg-highlight-soft/50 p-3 text-xs leading-relaxed text-foreground">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-highlight-foreground" /> {isOutbound(comment) ? <span><b>Why this post:</b> {comment.explanation}</span> : comment.explanation}
                  </div>
                )}
              </div>
              {composer('comment', comment.status, !!comment.postUrl, comment.id, () => void (isOutbound(comment) ? sendOutbound(comment) : sendComment(comment)), isOutbound(comment))}
            </>
          ) : lead ? (
            <>
              <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
                <Avatar name={lead.name} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-2 text-base font-bold text-foreground">
                    <span className="truncate">{lead.name || 'Unknown'}</span>
                    <a href={lead.linkedinUrl} target="_blank" rel="noreferrer" title="Open LinkedIn profile" className="shrink-0 text-muted-foreground hover:text-primary"><ExternalLink className="h-4 w-4" /></a>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{[lead.headline || lead.currentTitle, lead.currentCompany].filter(Boolean).join(' · ') || 'LinkedIn member'}</p>
                </div>
                <Pill meta={LEAD_STATUS[lead.status]} />
              </header>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-muted/20 p-5">
                <div className={cn('rounded-xl p-3.5 text-sm ring-1 ring-inset', lead.qualification === 'QUALIFIED' ? 'bg-teal-50 text-teal-900 ring-teal-200' : lead.qualification === 'UNQUALIFIED' ? 'bg-slate-50 text-slate-700 ring-slate-200' : 'bg-card text-foreground ring-border')}>
                  <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide"><Sparkles className="h-3.5 w-3.5" /> AI check: {lead.qualification === 'QUALIFIED' ? 'good fit' : lead.qualification === 'UNQUALIFIED' ? 'not a fit' : 'pending'}</p>
                  <p className="mt-1 leading-relaxed">{lead.qualificationReason || 'Not checked yet.'}</p>
                </div>
                {(lead.status === 'FAILED' || lead.status === 'BLOCKED') && lead.errorMessage && (
                  <p className="flex gap-2 rounded-xl bg-rose-50 p-3 text-xs text-rose-800 ring-1 ring-inset ring-rose-200"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {lead.errorMessage}</p>
                )}
                {lead.status === 'MEETING_OFFERED' && <p className="rounded-xl bg-teal-50 p-3 text-xs font-semibold text-teal-800">A meeting or call was offered in their reply.</p>}
                {lead.aboutText && (
                  <div className="rounded-xl border border-border bg-card p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">About</p>
                    <p className="mt-1 line-clamp-6 text-sm leading-relaxed text-foreground">{lead.aboutText}</p>
                  </div>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>Found {timeAgo(lead.discoveredAt)} ago</span>
                  {lead.sourcePostUrl && <a href={lead.sourcePostUrl} target="_blank" rel="noreferrer" className="font-semibold text-primary hover:underline">The post they reacted to</a>}
                  {lead.sentAt && <span>Invited {new Date(lead.sentAt).toLocaleDateString()}</span>}
                  {lead.followUpSentAt && <span>Follow-up sent {new Date(lead.followUpSentAt).toLocaleDateString()}</span>}
                  {lead.crmSyncStatus !== 'NOT_SYNCED' && <span className={lead.crmSyncStatus === 'SYNCED' ? 'text-teal-700' : lead.crmSyncStatus === 'FAILED' ? 'text-rose-600' : ''}>CRM: {lead.crmSyncStatus.toLowerCase().replace('_', ' ')}</span>}
                </div>
                {lead.followUpMessage && <p className="rounded-xl border border-border bg-card p-3 text-xs italic text-foreground">“{lead.followUpMessage}”</p>}
              </div>
              <div className="shrink-0 space-y-2 border-t border-border bg-card p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">Invite note</span>
                  <span className={cn('text-[11px] tabular-nums', editText.length > NOTE_LIMIT ? 'font-semibold text-rose-600' : 'text-muted-foreground')}>{editText.length} / {NOTE_LIMIT}</span>
                </div>
                <textarea rows={3} value={editText} readOnly={!canApproveLead(lead.status)} onChange={(e) => setEditText(e.target.value)}
                  className={cn(field, 'resize-none leading-relaxed', editText.length > NOTE_LIMIT && 'border-rose-400', !canApproveLead(lead.status) && 'bg-muted/50 text-muted-foreground')} placeholder="Leave empty to send without a note" />
                {canApproveLead(lead.status) && (
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="ghost" className="text-muted-foreground hover:bg-rose-50 hover:text-rose-600" disabled={busy === `lead:${lead.id}`} onClick={() => void skipLead(lead)}><X className="h-3.5 w-3.5" /> Skip</Button>
                    <span className="flex-1 text-[11px] text-muted-foreground">{!linkedInReady ? 'Start LinkedIn and sign in to send.' : editText.length > NOTE_LIMIT ? `Shorten the note to ${NOTE_LIMIT} characters.` : ''}</span>
                    <Button size="sm" disabled={!linkedInReady || editText.length > NOTE_LIMIT} loading={busy === `lead:${lead.id}`} onClick={() => void approveLead(lead)}><Send className="h-3.5 w-3.5" /> Send invite</Button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-highlight-soft text-highlight-foreground ring-1 ring-highlight/40">
                {tab === 'leads' ? <UserSearch className="h-7 w-7" /> : <MessageSquare className="h-7 w-7" />}
              </span>
              <p className="mt-4 text-base font-semibold text-foreground">
                {tab === 'leads' ? 'Pick a lead to review' : `Pick a ${tab === 'messages' ? 'conversation' : 'comment'}`}
              </p>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                {tab === 'leads' ? 'Check the AI’s verdict, edit the note, then send the invite or skip.' : 'Read it, check the AI draft, then send it on LinkedIn or copy it.'}
              </p>
              <div className="mt-6 grid w-full max-w-md grid-cols-3 gap-3">
                {([['To reply', counts.messages, 'messages'], ['Comments', counts.comments, 'comments'], ['New leads', counts.leads, 'leads']] as const).map(([l, n, t]) => (
                  <button key={l} type="button" onClick={() => switchTab(t)} className="rounded-xl border border-border bg-background p-3 text-left transition hover:border-primary/40">
                    <p className="text-xl font-bold tabular-nums text-foreground">{n}</p>
                    <p className="text-xs text-muted-foreground">{l}</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

      </div>

      <Modal open={finderOpen} onClose={() => setFinderOpen(false)} size="md" title="Lead finder">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3 rounded-xl bg-muted/50 p-3">
            <p className="text-sm text-muted-foreground">Finds people who reacted to your post and checks if they fit. Nothing is sent without you.</p>
            <Toggle checked={prospecting.enabled} onChange={(v) => setProspecting({ ...prospecting, enabled: v })} label="Toggle lead finder" />
          </div>
          <label className="block space-y-1"><span className={label}>Your post link</span>
            <input value={prospecting.sourcePostUrl} onChange={(e) => setProspecting({ ...prospecting, sourcePostUrl: e.target.value })} className={field} placeholder="https://www.linkedin.com/feed/update/…" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1"><span className={label}>Leads per day</span>
              <input type="number" min={1} max={50} value={prospecting.dailyLimit} onChange={(e) => setProspecting({ ...prospecting, dailyLimit: Number(e.target.value) })} className={field} /></label>
            <label className="block space-y-1"><span className={label}>Follow up after (days)</span>
              <input type="number" min={0} max={30} value={prospecting.followUpDelayDays} onChange={(e) => setProspecting({ ...prospecting, followUpDelayDays: Number(e.target.value) })} className={field} /></label>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setFinderOpen(false)}>Cancel</Button>
            <Button loading={savingProspecting} onClick={() => void saveProspecting().then((ok) => { if (ok) setFinderOpen(false); })}><CheckCircle2 className="h-4 w-4" /> Save</Button>
          </div>
        </div>
      </Modal>

      <Modal open={showLogs} onClose={() => setShowLogs(false)} size="lg" title="Activity">
        <div className="max-h-[60vh] space-y-1 overflow-y-auto rounded-xl bg-muted/40 px-3 py-2 font-mono text-[11px]">
          {logs.length === 0 ? <p className="py-6 text-center text-muted-foreground">No activity yet.</p> : logs.slice(-120).map((l, i) => (
            <p key={i} className="leading-snug">
              <span className="text-muted-foreground">{new Date(l.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>{' '}
              <span className={l.level === 'ERROR' ? 'font-semibold text-rose-600' : l.level === 'WARN' ? 'text-amber-700' : 'text-foreground/80'}>{l.message}</span>
            </p>
          ))}
          <div ref={logEndRef} />
        </div>
      </Modal>

      <Modal open={composeOpen} onClose={() => setComposeOpen(false)} size="md" title={tab === 'comments' ? 'Draft a reply to a comment' : 'Draft a reply to a conversation'}>
        <form onSubmit={submitCompose} className="space-y-3">
          <label className="block space-y-1"><span className={label}>{tab === 'comments' ? 'Who commented' : 'Who you’re talking to'} *</span>
            <input required value={compose.name} onChange={(e) => setCompose({ ...compose, name: e.target.value })} className={field} placeholder="Asha Rao" /></label>
          <label className="block space-y-1"><span className={label}>{tab === 'comments' ? 'Post link' : 'Conversation link'} <span className="font-normal">(needed to send from here)</span></span>
            <input type="url" value={compose.link} onChange={(e) => setCompose({ ...compose, link: e.target.value })} className={field}
              placeholder={tab === 'comments' ? 'https://www.linkedin.com/feed/update/…' : 'https://www.linkedin.com/messaging/thread/…'} /></label>
          <label className="block space-y-1"><span className={label}>{tab === 'comments' ? 'Their comment' : 'The conversation'} *</span>
            <textarea required rows={6} value={compose.text} onChange={(e) => setCompose({ ...compose, text: e.target.value })} className={cn(field, 'resize-y leading-relaxed')}
              placeholder={tab === 'comments' ? 'Paste the comment…' : 'Asha: Loved your post on data quality!\nMe: Thanks! What are you working on?'} /></label>
          {tab !== 'comments' && <p className="text-[11px] text-muted-foreground">One message per line, starting with the name: “Asha: …”.</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={() => setComposeOpen(false)}>Cancel</Button>
            <Button type="submit" loading={composing}><Sparkles className="h-4 w-4" /> Draft reply</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
