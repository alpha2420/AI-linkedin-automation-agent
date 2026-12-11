import { Globe, Play, Settings2 } from 'lucide-react';
import { Button } from './ui/Button';
import { useBrowserAutomationStatus } from '../hooks/useBrowserAutomationStatus';
import { cn } from '../lib/cn';

export type LinkedInState = 'connected' | 'signin' | 'off';

export function linkedInState(status: { status: string; loggedIn: boolean }): LinkedInState {
  if (status.status !== 'RUNNING') return 'off';
  return status.loggedIn ? 'connected' : 'signin';
}

const COPY: Record<LinkedInState, { title: string; detail: string; dot: string; tone: string }> = {
  connected: { title: 'LinkedIn connected', detail: 'Campaigns, invites and replies can run.', dot: 'bg-teal-500', tone: 'border-teal-200 bg-teal-50/70' },
  signin: { title: 'Sign in to LinkedIn', detail: 'The browser is open but not signed in.', dot: 'bg-amber-500 animate-pulse', tone: 'border-amber-200 bg-amber-50/80' },
  off: { title: 'LinkedIn browser is off', detail: 'Start it so campaigns, invites and replies can run.', dot: 'bg-slate-400', tone: 'border-border bg-card' },
};

/**
 * The one LinkedIn status used across the app (Home, Inbox, Campaigns). Everything about the
 * connection (live window, sign-in, sign-out, proxy) is managed in Settings → LinkedIn account;
 * this bar only shows the state, offers Start, and links there.
 */
export function LinkedInStatusBar({ token, onManage, compact, browser: shared }: {
  token: string;
  onManage?: () => void;
  compact?: boolean;
  /** Pass the page's own useBrowserAutomationStatus result to avoid a second poll. */
  browser?: ReturnType<typeof useBrowserAutomationStatus>;
}) {
  const own = useBrowserAutomationStatus(shared ? null : token);
  const browser = shared ?? own;
  const state = linkedInState(browser.status);
  const c = COPY[state];

  if (compact) {
    return (
      <div className={cn('space-y-2 rounded-xl border p-3', c.tone)}>
        <div className="flex items-center gap-2">
          <span className={cn('h-2 w-2 shrink-0 rounded-full', c.dot)} />
          <span className="flex-1 text-xs font-semibold text-foreground">{c.title}</span>
        </div>
        <div className="flex gap-2">
          {state === 'off' && <Button size="sm" className="flex-1" loading={browser.loading} onClick={browser.launch}><Play className="h-3.5 w-3.5" /> Start</Button>}
          {onManage && <Button size="sm" variant="secondary" className="flex-1" onClick={onManage}><Settings2 className="h-3.5 w-3.5" /> {state === 'signin' ? 'Sign in' : 'Manage'}</Button>}
        </div>
        {browser.error && <p role="alert" className="text-[11px] text-rose-600">{browser.error}</p>}
      </div>
    );
  }

  return (
    <div className={cn('flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 shadow-sm', c.tone)}>
      <span className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-[#0A66C2] text-white">
        <Globe className="h-4 w-4" />
        <span className={cn('absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full ring-2 ring-card', c.dot)} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{c.title}</p>
        <p className="text-xs text-muted-foreground">{browser.error || c.detail}</p>
      </div>
      {state === 'off' && <Button size="sm" loading={browser.loading} onClick={browser.launch}><Play className="h-3.5 w-3.5" /> Start browser</Button>}
      {onManage && <Button size="sm" variant={state === 'signin' ? 'primary' : 'secondary'} onClick={onManage}><Settings2 className="h-3.5 w-3.5" /> {state === 'signin' ? 'Sign in now' : 'Manage'}</Button>}
    </div>
  );
}
