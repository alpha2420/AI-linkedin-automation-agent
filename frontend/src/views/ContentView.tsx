import { apiRequest } from '../lib/apiClient';
import { PostStudio } from './posts/PostStudio';
import { BulkPlanner } from './posts/BulkPlanner';
import { PostLibrary } from './posts/PostLibrary';
import { isConnectReturn } from './posts/platforms/connectGuides';
import { CalendarBoard } from './posts/CalendarBoard';
import { PostEditor } from './posts/PostEditor';
import type { PostActions } from './posts/PostBits';
import { canDelete, whenLabel, type Post } from './posts/postModel';
import { ConnectionsView } from './posts/platforms/ConnectionsView';
import { platformsApi } from './posts/platforms/platformsApi';
import { PLATFORM_META, postPlatforms, rescheduleTargets } from './posts/platforms/platformModel';
import type { Persona } from './posts/prompts';
import { showToast } from '../toast';
import { useState, useEffect } from 'react';
import { Tabs } from '../components/ui/Tabs';
import { CalendarDays, FileText, LayoutList, PenLine, Plug } from 'lucide-react';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

interface ContentViewProps {
  token: string | null;
  onPostScheduled: () => void;
  /** When present, this is the full calendar for one managed LinkedIn account. */
  accountWorkspace?: { accountId: string; accountName: string };
  /** Settings → About you, so prompts and the preview use the user's name and voice. */
  persona?: Persona;
  /** Admins see "set up for everyone" shortcuts on the Platforms tab. */
  isAdmin?: boolean;
  /** Opens Admin Console → Platform apps. */
  onOpenAdminPlatforms?: () => void;
}

export default function ContentView({ token, onPostScheduled, accountWorkspace, persona, isAdmin = false, onOpenAdminPlatforms }: ContentViewProps) {
  const schedulerBase = accountWorkspace
    ? `/api/admin/accounts/${accountWorkspace.accountId}/workspace/publishing`
    : '/api/scheduler';
  const generatorEndpoint = accountWorkspace ? `${schedulerBase}/generate` : '/api/posts/generate';
  // Tabs: 'studio' (Creator Studio), 'drafts' (Drafts Library), 'calendar' (Publishing Calendar), 'archive' (Post Archive)
  const [activeTab, setActiveTab] = useState<'studio' | 'drafts' | 'calendar' | 'archive' | 'platforms'>(() => (!accountWorkspace && isConnectReturn(window.location.hash, window.location.search) ? 'platforms' : 'studio'));

  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'publish'; posts: Post[] } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [postAction, setPostAction] = useState('');

  // Posts state loaded inside component
  const [posts, setPosts] = useState<Post[]>([]);

  // PDF upload states
  const [createMode, setCreateMode] = useState<'single' | 'bulk'>('single');


  // Fetch posts list
  const fetchPostsList = async () => {
    if (!token) return;
    try {
      const data = await apiRequest<Post[]>(schedulerBase);
      setPosts(data);
    } catch (e) {
      console.error('Error fetching posts:', e);
    }
  };

  useEffect(() => {
    fetchPostsList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, schedulerBase]);

  const workspace = !!accountWorkspace;

  // While any destination is publishing or due now (e.g. just retried), refresh every 5 s (at most 2 minutes) so chips turn Live/Failed.
  const publishing = !workspace && posts.some((p) => p.targets?.some((t) => t.status === 'PROCESSING' || (t.status === 'SCHEDULED' && new Date(t.scheduledTime).getTime() <= Date.now() + 60_000)));
  useEffect(() => {
    if (!publishing) return;
    const started = Date.now();
    const iv = setInterval(() => { if (Date.now() - started > 120_000) clearInterval(iv); else void fetchPostsList(); }, 5000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishing]);

  // Reads views / reactions / comments of recent posts back from LinkedIn (read-only), then reloads.
  const refreshStats = async () => {
    const { jobId } = await apiRequest<{ jobId: string }>('/api/scheduler/stats/refresh', { method: 'POST' });
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      const job = (await apiRequest<any[]>('/api/automation/jobs').catch(() => [])).find((j) => j.id === jobId);
      if (!job || !['COMPLETED', 'FAILED'].includes(job.status)) continue;
      if (job.status === 'FAILED') throw new Error(job.error || 'Could not read the numbers from LinkedIn.');
      await fetchPostsList();
      let updated = 0;
      try { updated = JSON.parse(job.result)?.updated ?? 0; } catch { /* keep 0 */ }
      showToast(updated ? `Numbers updated for ${updated} post${updated === 1 ? '' : 's'}.` : 'No published posts from this app were found on your LinkedIn profile yet.', updated ? 'success' : 'info');
      return;
    }
    showToast('Still reading LinkedIn. The numbers will appear in a minute or two.', 'info');
  };
  const editing = posts.find((p) => p.id === editingId) || null;

  /** Deletes after the confirm dialog: one post with DELETE, several with one bulk request. */
  const deletePosts = async (list: Post[]) => {
    const ids = list.filter((p) => canDelete(p, workspace)).map((p) => p.id);
    if (!ids.length) { showToast('Published or publishing posts can’t be deleted here.', 'error'); return; }
    let deleted = ids.length;
    if (ids.length === 1) {
      await apiRequest(`${schedulerBase}/${ids[0]}`, { method: 'DELETE' });
    } else {
      const res = await apiRequest<{ deleted: number }>(`${schedulerBase}/bulk-delete`, { method: 'POST', body: { ids } });
      deleted = res.deleted;
    }
    const gone = new Set(ids);
    setPosts((prev) => prev.filter((p) => !gone.has(p.id)));
    if (editingId && gone.has(editingId)) setEditingId(null);
    showToast(deleted === 1 ? 'Post deleted.' : `${deleted} posts deleted.`, 'success');
    if (deleted < ids.length) void fetchPostsList();
    onPostScheduled();
  };

  const handlePublishNow = async (post: Post) => {
    if (workspace && post.status === 'PROCESSING') { showToast('This account post is already being published.', 'error'); return; }
    if (workspace && (post.reviewStatus || 'APPROVED') !== 'APPROVED') { showToast('Approve this account post before publishing it.', 'error'); return; }
    if (!workspace && post.targets?.length) {
      // Multi-platform: every destination publishes on its own; status chips update as they finish.
      const res = await platformsApi.publishNow(post.id);
      showToast(`Publishing to ${res.targets.map((t) => PLATFORM_META[t.platform].name).join(', ')}…`, 'success');
    } else {
      const endpoint = workspace ? `${schedulerBase}/${post.id}/publish` : `/api/linkedin/publish/publish/${post.id}`;
      const data = await apiRequest<{ message?: string }>(endpoint, { method: 'POST' });
      showToast(data.message || 'Published to LinkedIn!', 'success');
    }
    setEditingId(null);
    void fetchPostsList();
    onPostScheduled();
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'delete') await deletePosts(confirm.posts);
      else await handlePublishNow(confirm.posts[0]);
      setConfirm(null);
    } catch (e: any) {
      showToast(e?.message || (confirm.kind === 'delete' ? 'Could not delete.' : 'Could not publish.'), 'error');
    } finally {
      setConfirmBusy(false);
    }
  };

  const actions: PostActions = {
    open: (post) => setEditingId(post.id),
    remove: (list) => setConfirm({ kind: 'delete', posts: list }),
    publish: (post) => setConfirm({ kind: 'publish', posts: [post] }),
    reschedule: async (post, when) => {
      if (when.getTime() < Date.now() + 60_000) { showToast('Move it to a time in the future.', 'error'); return; }
      const previous = post.scheduledTime;
      setPosts((prev) => prev.map((p) => (p.id === post.id ? { ...p, scheduledTime: when.toISOString() } : p)));
      try {
        await apiRequest(`${schedulerBase}/${post.id}`, { method: 'PUT', body: {
          scheduledTime: when.toISOString(),
          ...(post.status === 'DRAFT' ? {} : { status: 'SCHEDULED' }),
          ...(!workspace && post.targets?.length ? { targets: rescheduleTargets(post.targets, previous, when) } : {}),
        } });
        showToast(workspace ? `Moved to ${whenLabel(when.toISOString())}. It needs approval again.` : `Moved to ${whenLabel(when.toISOString())}.`, 'success');
        void fetchPostsList();
        onPostScheduled();
      } catch (e: any) {
        setPosts((prev) => prev.map((p) => (p.id === post.id ? { ...p, scheduledTime: previous } : p)));
        showToast(e?.message || 'Could not move the post.', 'error');
      }
    },
  };

  const handleReviewPost = async (post: Post, decision: 'APPROVE' | 'REJECT') => {
    if (!token || !accountWorkspace) return;
    if (decision === 'REJECT' && !window.confirm(`Send “${post.title}” back to drafts?`)) return;
    setPostAction(`review:${post.id}`);
    try {
      const data = await apiRequest<{ message?: string }>(`${schedulerBase}/${post.id}/review`, {
        method: 'POST',
        body: { decision }
      });
      showToast(data.message || (decision === 'APPROVE' ? 'Post approved and scheduled.' : 'Post returned to drafts.'), 'success');
      await fetchPostsList();
      setEditingId(null);
      onPostScheduled();
    } catch (e: any) {
      showToast(e?.message || 'Could not update the post review.', 'error');
    } finally {
      setPostAction('');
    }
  };

  const handleRetryPost = async (post: Post) => {
    if (!token || !accountWorkspace) return;
    setPostAction(`retry:${post.id}`);
    try {
      const data = await apiRequest<{ message?: string }>(`${schedulerBase}/${post.id}/retry`, { method: 'POST' });
      showToast(data.message || 'Post retry queued.', 'success');
      await fetchPostsList();
      setEditingId(null);
      onPostScheduled();
    } catch (e: any) {
      showToast(e?.message || 'Could not retry this post.', 'error');
    } finally {
      setPostAction('');
    }
  };

  const drafts = posts.filter(p => p.status === 'DRAFT');
  const scheduled = posts.filter(p => p.status === 'SCHEDULED');
  const pendingReview = posts.filter(p => accountWorkspace && p.reviewStatus === 'PENDING');

  return (
    <div className="space-y-6">
      {accountWorkspace && (
        <div className="rounded-xl border border-accent/25 bg-accent/5 px-4 py-3">
          <p className="text-sm font-semibold text-foreground">Publishing for {accountWorkspace.accountName}</p>
          <p className="mt-1 text-xs text-muted-foreground">Drafts, PDF uploads, calendar entries, and posting settings on this page belong only to this managed account. Scheduled content requires approval before it can publish.</p>
        </div>
      )}

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onChange={(v) => setActiveTab(v as typeof activeTab)}
        items={[
          { value: 'studio', label: 'Create a post', icon: <PenLine /> },
          { value: 'drafts', icon: <FileText />, label: accountWorkspace ? `Drafts (${drafts.length}${pendingReview.length ? ` · ${pendingReview.length} to approve` : ''})` : `Drafts (${drafts.length})` },
          { value: 'calendar', icon: <CalendarDays />, label: scheduled.length ? `Calendar (${scheduled.length} upcoming)` : 'Calendar' },
          { value: 'archive', label: `All posts (${posts.length})`, icon: <LayoutList /> },
          ...(workspace ? [] : [{ value: 'platforms', label: 'Platforms', icon: <Plug /> }]),
        ]}
      />

      {/* Create tab: one post, or a whole month at once */}
      {activeTab === 'studio' && (
        <div className="space-y-6">
          <div className="inline-flex rounded-xl border border-border bg-card p-1 shadow-sm" role="tablist" aria-label="What do you want to create?">
            {([['single', 'One post'], ['bulk', 'Many posts at once']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={createMode === id} onClick={() => setCreateMode(id)}
                className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${createMode === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                {label}
              </button>
            ))}
          </div>
          {createMode === 'single' ? (
            <PostStudio
              token={token}
              generatorEndpoint={generatorEndpoint}
              schedulerBase={schedulerBase}
              accountWorkspace={accountWorkspace}
              persona={persona}
              onSaved={() => { fetchPostsList(); onPostScheduled(); }}
            />
          ) : (
            <BulkPlanner
              token={token}
              schedulerBase={schedulerBase}
              accountWorkspace={accountWorkspace}
              persona={persona}
              onDone={() => { fetchPostsList(); onPostScheduled(); setActiveTab('calendar'); }}
              onClose={() => setCreateMode('single')}
            />
          )}
        </div>
      )}

      {activeTab === 'drafts' && (
        <PostLibrary posts={posts} mode="drafts" workspace={workspace} actions={actions} onCreate={() => setActiveTab('studio')} />
      )}

      {activeTab === 'calendar' && (
        <CalendarBoard posts={posts} workspace={workspace} actions={actions} schedulerBase={schedulerBase} onCreate={() => setActiveTab('studio')} />
      )}

      {activeTab === 'archive' && (
        <PostLibrary posts={posts} mode="all" workspace={workspace} actions={actions} onCreate={() => setActiveTab('studio')} onRefreshStats={workspace ? undefined : refreshStats} />
      )}

      {activeTab === 'platforms' && !workspace && <ConnectionsView isAdmin={isAdmin} onOpenAdmin={isAdmin ? onOpenAdminPlatforms : undefined} />}

      <PostEditor
        post={editing}
        workspace={workspace}
        persona={persona}
        schedulerBase={schedulerBase}
        busy={postAction}
        onClose={() => setEditingId(null)}
        onSaved={() => { void fetchPostsList(); onPostScheduled(); }}
        onPublish={(p) => actions.publish(p)}
        onDelete={(p) => actions.remove([p])}
        onReview={workspace ? (p, d) => void handleReviewPost(p, d) : undefined}
        onRetry={workspace ? (p) => void handleRetryPost(p) : undefined}
      />

      <ConfirmDialog
        open={!!confirm}
        busy={confirmBusy}
        danger={confirm?.kind === 'delete'}
        title={confirm?.kind === 'publish' ? 'Publish this post now?' : confirm && confirm.posts.length > 1 ? `Delete ${confirm.posts.length} posts?` : 'Delete this post?'}
        message={confirm?.kind === 'publish'
          ? <>“{confirm.posts[0]?.title}” will be posted to {!workspace && confirm.posts[0]?.targets?.length ? postPlatforms(confirm.posts[0]).map((id) => PLATFORM_META[id].name).join(', ') : 'LinkedIn'} right away.</>
          : confirm && confirm.posts.length > 1 ? 'They’ll be removed from your drafts and calendar. This can’t be undone.' : <>“{confirm?.posts[0]?.title}” will be removed. This can’t be undone.</>}
        confirmLabel={confirm?.kind === 'publish' ? 'Publish now' : confirm && confirm.posts.length > 1 ? `Delete ${confirm.posts.length}` : 'Delete'}
        onClose={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
      />
    </div>
  );
}
