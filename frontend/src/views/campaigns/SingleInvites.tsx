import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, ExternalLink, Link2, Pencil, Plus, RotateCcw, Search, Send, Trash2, Upload, UserPlus, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { apiRequest } from '../../lib/apiClient';
import { useInFlight } from '../../hooks/useInFlight';
import { showToast } from '../../toast';
import { cn } from '../../lib/cn';
import { INVITE_NOTE_LIMIT, canEdit, countByTab, isProfileUrl, isSending, parsePeople, shortDate, tabOf, type ConnectionDraft, type InviteTab } from './inviteModel';

export type { ConnectionDraft } from './inviteModel';
export { parsePeople } from './inviteModel';

const field = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition focus:border-primary/60 focus:ring-4 focus:ring-primary/10';
const label = 'text-xs font-semibold text-muted-foreground';
const AVATAR_TONES = ['bg-teal-100 text-teal-700', 'bg-sky-100 text-sky-700', 'bg-violet-100 text-violet-700', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-700'];
const POLL_MS = 5000;

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

function tone(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

/**
 * Invite one person, or paste a short list, without building a campaign. AI writes each note;
 * every invite is reviewed (and can be edited) before it is sent with one click.
 */
export function SingleInvites({ token }: { token: string }) {
  const [drafts, setDrafts] = useState<ConnectionDraft[]>([]);
  const [usage, setUsage] = useState({ used: 0, limit: 15 });
  const [mode, setMode] = useState<'list' | 'one'>('list');
  const [tab, setTab] = useState<InviteTab>('ready');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; message: string; linkedinUrl: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<ConnectionDraft | null>(null);
  const busy = useInFlight();

  const [paste, setPaste] = useState('');
  const [importing, setImporting] = useState(false);
  const [name, setName] = useState('');
  const [profile, setProfile] = useState('');
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    try {
      const data = await apiRequest<{ drafts: ConnectionDraft[]; count24h?: number; dailyLimit?: number }>('/api/linkedin/connections');
      setDrafts(data.drafts);
      setUsage({ used: data.count24h ?? 0, limit: data.dailyLimit ?? 15 });
    } catch (e) {
      console.error(e);
    }
  };
  useEffect(() => { void load(); }, [token]);

  // While anything is being sent, refresh so it moves to Sent / Needs attention on its own.
  const anySending = drafts.some(isSending);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!anySending) return;
    const t = setInterval(() => void loadRef.current(), POLL_MS);
    return () => clearInterval(t);
  }, [anySending]);

  const people = useMemo(() => parsePeople(paste), [paste]);
  const left = Math.max(0, usage.limit - usage.used);
  const counts = countByTab(drafts);
  const list = drafts
    .filter((d) => tabOf(d.status) === tab)
    .filter((d) => !query.trim() || `${d.name} ${d.title || ''} ${d.company || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const profileOk = !profile.trim() || isProfileUrl(profile);

  const importList = async () => {
    if (!people.length) return;
    setImporting(true);
    try {
      await apiRequest('/api/linkedin/connections/bulk-import', { method: 'POST', body: { prospects: people }, timeoutMs: 90_000 });
      showToast(`${people.length} ${people.length === 1 ? 'invite' : 'invites'} ready to review.`, 'success');
      setPaste('');
      setTab('ready');
      void load();
    } catch (e: any) {
      showToast(e?.message || 'Could not add the list.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const createOne = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !profileOk) return;
    setCreating(true);
    try {
      await apiRequest('/api/linkedin/connections/draft', { method: 'POST', body: { name, title, company, linkedinUrl: profile, customCriteria: note }, timeoutMs: 60_000 });
      showToast(`Invite for ${name} is ready to review.`, 'success');
      setName(''); setProfile(''); setTitle(''); setCompany(''); setNote('');
      setTab('ready');
      void load();
    } catch (err: any) {
      showToast(err?.message || 'Could not create the invite.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const patch = async (d: ConnectionDraft, body: Record<string, unknown>, done: string) => busy.run(d.id, async () => {
    try {
      await apiRequest(`/api/linkedin/connections/status/${d.id}`, { method: 'PATCH', body });
      showToast(done, 'success');
      await load();
      return true;
    } catch (e: any) {
      showToast(e?.message || 'Could not update the invite.', 'error');
      return false;
    }
  });

  const saveEdit = async (d: ConnectionDraft) => {
    if (!editing) return;
    const ok = await patch(d, { message: editing.message, linkedinUrl: editing.linkedinUrl.trim() || null }, 'Invite updated.');
    if (ok) setEditing(null);
  };

  const remove = async (d: ConnectionDraft) => busy.run(d.id, async () => {
    try {
      await apiRequest(`/api/linkedin/connections/draft/${d.id}`, { method: 'DELETE' });
      setDrafts((prev) => prev.filter((x) => x.id !== d.id));
      showToast('Invite removed.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not remove the invite.', 'error');
    } finally {
      setConfirmRemove(null);
    }
  });

  const send = (d: ConnectionDraft) => busy.run(d.id, async () => {
    try {
      await apiRequest(`/api/automation/send-connect/${d.id}`, { method: 'POST' });
      showToast(`Sending the invite to ${d.name}. It moves to Sent once LinkedIn confirms.`, 'success');
      await load();
    } catch (e: any) {
      showToast(e?.message || 'Could not send the invite.', 'error');
    }
  });

  const tabs: Array<[InviteTab, string, typeof Clock, string]> = [
    ['ready', 'To send', Clock, 'text-amber-600'],
    ['attention', 'Needs attention', AlertTriangle, 'text-rose-600'],
    ['sent', 'Sent', Send, 'text-sky-600'],
    ['accepted', 'Accepted', CheckCircle2, 'text-teal-600'],
  ];

  const empty = {
    ready: ['No invites waiting', 'Add people on the left. Their invites appear here to check and send.'],
    attention: ['Nothing needs attention', 'If an invite can’t be sent, it shows here with the reason and a way to fix it.'],
    sent: ['Nothing sent yet', 'Invites you send show here while they wait to be accepted.'],
    accepted: ['No accepted invites yet', 'When someone accepts, mark it in the Sent tab and it moves here.'],
  }[tab];

  return (
    <div className="grid gap-5 xl:grid-cols-[380px_1fr]">
      {/* Add people */}
      <div className="space-y-4 self-start rounded-2xl border border-border bg-card p-5 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-highlight-soft text-highlight-foreground"><UserPlus className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-foreground">Add people</h2>
            <p className="text-xs text-muted-foreground">AI writes a short personal note for each one.</p>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">Today</span>
            <span className={cn('tabular-nums', left === 0 ? 'font-semibold text-rose-600' : 'text-muted-foreground')}>{usage.used} of {usage.limit} used · {left} left</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full transition-all', left === 0 ? 'bg-rose-500' : usage.used / usage.limit > 0.7 ? 'bg-highlight' : 'bg-primary')}
              style={{ width: `${Math.min(100, (usage.used / Math.max(1, usage.limit)) * 100)}%` }} />
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">A daily limit keeps your LinkedIn account safe.</p>
        </div>

        <div className="flex rounded-xl bg-muted p-1 text-sm">
          {([['list', 'Paste a list', Upload], ['one', 'One person', Plus]] as const).map(([v, l, Icon]) => (
            <button key={v} type="button" onClick={() => setMode(v)}
              className={cn('flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition', mode === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
              <Icon className="h-4 w-4" /> {l}
            </button>
          ))}
        </div>

        {mode === 'list' ? (
          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className={label}>One per line: Name, Job title, Company, Profile link</span>
              <textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} className={cn(field, 'resize-y font-mono text-xs leading-relaxed')}
                placeholder={'Sarah Jenkins, VP Sales, Cloudtech, linkedin.com/in/sarahj\nJohn Doe, Recruiter, TalentCorp'} />
            </label>
            <div className="flex items-center justify-between text-xs">
              <span className={people.length > left ? 'font-semibold text-rose-600' : people.length ? 'font-semibold text-primary' : 'text-muted-foreground'}>
                {!people.length ? 'Paste names to begin' : people.length > left ? `${people.length} people, but only ${left} left today` : `${people.length} ${people.length === 1 ? 'person' : 'people'} · ${people.filter((p) => p.linkedinUrl).length} with a profile link`}
              </span>
              {paste && <button type="button" onClick={() => setPaste('')} className="text-muted-foreground hover:text-foreground">Clear</button>}
            </div>
            <Button className="w-full" loading={importing} disabled={!people.length || people.length > left} onClick={() => void importList()}>
              <Upload className="h-4 w-4" /> {importing ? 'Writing notes…' : `Add ${people.length || ''} ${people.length === 1 ? 'person' : 'people'}`}
            </Button>
            <p className="rounded-xl bg-highlight-soft/60 px-3 py-2 text-[11px] leading-relaxed text-highlight-foreground">
              <b>Tip:</b> add the profile link. Without it we search LinkedIn by name, and common names can’t be matched safely.
            </p>
          </div>
        ) : (
          <form onSubmit={createOne} className="space-y-3">
            <label className="block space-y-1.5"><span className={label}>Full name *</span>
              <input required value={name} onChange={(e) => setName(e.target.value)} className={field} placeholder="Sarah Jenkins" /></label>
            <label className="block space-y-1.5"><span className={label}>LinkedIn profile link <span className="font-normal">(recommended)</span></span>
              <input value={profile} onChange={(e) => setProfile(e.target.value)} className={cn(field, !profileOk && 'border-rose-400')} placeholder="linkedin.com/in/sarahjenkins" />
              {!profileOk && <span className="text-[11px] text-rose-600">Use a personal profile link (linkedin.com/in/…).</span>}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5"><span className={label}>Job title</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} className={field} placeholder="VP of Growth" /></label>
              <label className="block space-y-1.5"><span className={label}>Company</span>
                <input value={company} onChange={(e) => setCompany(e.target.value)} className={field} placeholder="Cloudtech" /></label>
            </div>
            <label className="block space-y-1.5"><span className={label}>What should the note mention? <span className="font-normal">(optional)</span></span>
              <input value={note} onChange={(e) => setNote(e.target.value)} className={field} placeholder="We both spoke at SaaS Summit" /></label>
            <Button type="submit" className="w-full" loading={creating} disabled={left === 0 || !profileOk}><Plus className="h-4 w-4" /> {creating ? 'Writing note…' : 'Create invite'}</Button>
          </form>
        )}
      </div>

      {/* Invites */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="grid grid-cols-2 border-b border-border sm:grid-cols-4">
          {tabs.map(([v, l, Icon, cls]) => (
            <button key={v} type="button" onClick={() => { setTab(v); setEditing(null); }}
              className={cn('relative flex items-center justify-center gap-2 px-3 py-4 text-sm font-semibold transition', tab === v ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
              <Icon className={cn('h-4 w-4', cls)} /> {l}
              <span className={cn('rounded-full px-2 py-0.5 text-xs tabular-nums',
                v === 'attention' && counts.attention > 0 ? 'bg-rose-100 text-rose-700' : tab === v ? 'bg-primary/10 text-primary' : 'bg-muted')}>{counts[v]}</span>
              {tab === v && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-primary" />}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-5 py-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people…" aria-label="Search people"
              className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-8 text-sm outline-none focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
            {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"><X className="h-4 w-4" /></button>}
          </div>
          {anySending && <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-700 ring-1 ring-sky-200"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" /> Sending</span>}
        </div>

        {list.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-highlight-soft text-highlight-foreground ring-1 ring-highlight/40"><UserPlus className="h-6 w-6" /></span>
            <p className="mt-4 font-semibold text-foreground">{query ? 'No one matches' : empty[0]}</p>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{query ? 'Try another name.' : empty[1]}</p>
          </div>
        ) : (
          <ul className="max-h-[640px] divide-y divide-border overflow-y-auto">
            {list.map((d) => {
              const open = expanded === d.id;
              const sending = isSending(d);
              const isBusy = busy.isBusy(d.id);
              const edit = editing?.id === d.id ? editing : null;
              const editUrlOk = !edit || !edit.linkedinUrl.trim() || isProfileUrl(edit.linkedinUrl);
              return (
                <li key={d.id} className="px-5 py-4 transition hover:bg-muted/30">
                  <div className="flex items-center gap-3">
                    <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold', tone(d.name))}>{initials(d.name)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-foreground">
                        {d.name}
                        {d.linkedinUrl && <a href={d.linkedinUrl} target="_blank" rel="noreferrer" title="Open LinkedIn profile" className="text-muted-foreground hover:text-primary"><ExternalLink className="h-3.5 w-3.5" /></a>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[d.title, d.company].filter(Boolean).join(' · ') || 'LinkedIn member'}
                        {tab === 'ready' && !d.linkedinUrl && <span className="ml-1.5 text-amber-700">· found by name</span>}
                        {tab === 'sent' && d.sentAt && <span className="ml-1.5">· sent {shortDate(d.sentAt)}</span>}
                        {tab === 'accepted' && d.acceptedAt && <span className="ml-1.5">· {shortDate(d.acceptedAt)}</span>}
                      </p>
                    </div>

                    {tab === 'ready' && (sending ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" /> Sending…</span>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Button size="sm" loading={isBusy && !edit} disabled={!!edit} onClick={() => send(d)}><Send className="h-3.5 w-3.5" /> Send</Button>
                        <IconBtn label={`Edit invite for ${d.name}`} onClick={() => setEditing({ id: d.id, message: d.message, linkedinUrl: d.linkedinUrl || '' })} disabled={isBusy}><Pencil className="h-4 w-4" /></IconBtn>
                        <IconBtn label={`Remove invite for ${d.name}`} danger onClick={() => setConfirmRemove(d)} disabled={isBusy}><Trash2 className="h-4 w-4" /></IconBtn>
                      </div>
                    ))}

                    {tab === 'attention' && (d.status === 'FAILED' ? (
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="secondary" loading={isBusy && !edit} disabled={!!edit} onClick={() => send(d)}><RotateCcw className="h-3.5 w-3.5" /> Try again</Button>
                        <IconBtn label={`Edit invite for ${d.name}`} onClick={() => setEditing({ id: d.id, message: d.message, linkedinUrl: d.linkedinUrl || '' })} disabled={isBusy}><Pencil className="h-4 w-4" /></IconBtn>
                        <IconBtn label={`Remove invite for ${d.name}`} danger onClick={() => setConfirmRemove(d)} disabled={isBusy}><Trash2 className="h-4 w-4" /></IconBtn>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Button size="sm" loading={isBusy} onClick={() => void patch(d, { status: 'SENT' }, 'Marked as sent.')}>It’s pending</Button>
                        <Button size="sm" variant="secondary" disabled={isBusy} onClick={() => void patch(d, { status: 'FAILED' }, 'Marked as not sent.')}>Not sent</Button>
                      </div>
                    ))}

                    {tab === 'sent' && (
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200">Waiting</span>
                        <Button size="sm" variant="secondary" loading={isBusy} onClick={() => void patch(d, { status: 'ACCEPTED' }, `${d.name} marked as accepted.`)}><CheckCircle2 className="h-3.5 w-3.5" /> Accepted</Button>
                      </div>
                    )}

                    {tab === 'accepted' && <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-700 ring-1 ring-inset ring-teal-200">Connected</span>}
                  </div>

                  {tab === 'attention' && (
                    <div className={cn('mt-3 flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed',
                      d.status === 'FAILED' ? 'bg-rose-50 text-rose-800 ring-1 ring-inset ring-rose-200' : 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200')}>
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{d.status === 'FAILED'
                        ? (d.failureReason || 'The invite could not be sent.')
                        : <>Send was clicked, but LinkedIn didn’t confirm it. {d.linkedinUrl ? <a href={d.linkedinUrl} target="_blank" rel="noreferrer" className="font-semibold underline">Open their profile</a> : 'Open their profile'} and check whether it shows <b>Pending</b>.</>}</span>
                    </div>
                  )}

                  {edit ? (
                    <div className="mt-3 space-y-2.5 rounded-xl border border-primary/30 bg-primary/[0.03] p-3">
                      <label className="block space-y-1">
                        <span className="flex justify-between"><span className={label}>Note</span>
                          <span className={cn('text-[11px] tabular-nums', edit.message.trim().length > INVITE_NOTE_LIMIT ? 'font-semibold text-rose-600' : 'text-muted-foreground')}>{edit.message.trim().length} / {INVITE_NOTE_LIMIT}</span></span>
                        <textarea rows={3} autoFocus value={edit.message} onChange={(e) => setEditing({ ...edit, message: e.target.value })}
                          className={cn(field, 'resize-y text-xs leading-relaxed', edit.message.trim().length > INVITE_NOTE_LIMIT && 'border-rose-400')} placeholder="Leave empty to send without a note" />
                      </label>
                      <label className="block space-y-1">
                        <span className={cn(label, 'flex items-center gap-1')}><Link2 className="h-3 w-3" /> Profile link</span>
                        <input value={edit.linkedinUrl} onChange={(e) => setEditing({ ...edit, linkedinUrl: e.target.value })} className={cn(field, 'text-xs', !editUrlOk && 'border-rose-400')} placeholder="linkedin.com/in/…" />
                      </label>
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
                        <Button size="sm" loading={isBusy} disabled={edit.message.trim().length > INVITE_NOTE_LIMIT || !editUrlOk} onClick={() => void saveEdit(d)}>Save</Button>
                      </div>
                    </div>
                  ) : d.message ? (
                    <button type="button" onClick={() => setExpanded(open ? null : d.id)} className="mt-3 flex w-full items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-left text-xs leading-relaxed text-foreground/80 transition hover:border-highlight">
                      <span className={cn('flex-1', !open && 'line-clamp-2')}>{d.message}</span>
                      {d.message.length > INVITE_NOTE_LIMIT && canEdit(d) && <span className="shrink-0 rounded bg-rose-100 px-1.5 text-[10px] font-semibold text-rose-700">too long</span>}
                      <ChevronDown className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition', open && 'rotate-180')} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={!!confirmRemove}
        title="Remove this invite?"
        message={confirmRemove ? `The invite for ${confirmRemove.name} will be deleted. Nothing is sent on LinkedIn.` : ''}
        confirmLabel="Remove"
        danger
        busy={!!confirmRemove && busy.isBusy(confirmRemove.id)}
        onConfirm={() => confirmRemove && void remove(confirmRemove)}
        onClose={() => setConfirmRemove(null)}
      />
    </div>
  );
}

function IconBtn({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label.split(' for ')[0]} disabled={disabled} onClick={onClick}
      className={cn('flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition disabled:opacity-40',
        danger ? 'hover:bg-rose-50 hover:text-rose-600' : 'hover:bg-muted hover:text-foreground')}>
      {children}
    </button>
  );
}
