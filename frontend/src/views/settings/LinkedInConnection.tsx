import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MotionConfig } from 'framer-motion';
import { Check, Globe, Link2, LogOut, Play, RotateCcw, Send, Square } from 'lucide-react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Badge, type BadgeStatus } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { BrowserLiveView } from '../../components/BrowserLiveView';
import { useBrowserAutomationStatus } from '../../hooks/useBrowserAutomationStatus';
import { apiRequest } from '../../lib/apiClient';
import { cn } from '../../lib/cn';
import { showToast } from '../../toast';
import { API_BASE_URL } from '../../config';
import { HealthCheckCard } from './HealthCheckCard';
import { OptionCard } from './OptionCard';
import { ProxyCard } from './ProxyCard';

type Phase = 'off' | 'starting' | 'sign-in' | 'unverified' | 'connected' | 'error';

/** `step` is the one to do now (4 = all done). */
const PHASES: Record<Phase, { badge: string; status: BadgeStatus; tone: string; step: number; help: string }> = {
  off: { badge: 'Not started', status: 'neutral', tone: '', step: 1, help: '' },
  starting: { badge: 'Starting', status: 'info', tone: 'text-sky-800', step: 1, help: 'Opening your browser. This can take up to a minute.' },
  'sign-in': { badge: 'Sign in needed', status: 'warning', tone: 'bg-highlight-soft text-highlight-foreground', step: 2, help: 'Sign in below. If LinkedIn asks for a security check, complete it there too.' },
  unverified: { badge: 'Browser running', status: 'info', tone: 'text-sky-800', step: 2, help: 'Sign in below if LinkedIn asks. If you can see your feed, you’re signed in.' },
  connected: { badge: 'Connected', status: 'success', tone: 'text-emerald-800', step: 4, help: 'Campaigns, invites, replies and posts can now use your account. You can leave this page.' },
  error: { badge: 'Needs attention', status: 'danger', tone: 'text-rose-700', step: 1, help: '' },
};

const STEPS = ['Start the browser', 'Sign in to LinkedIn', 'You’re ready'];

function Steps({ current }: { current: number }) {
  return (
    <ol className="grid gap-3 sm:grid-cols-3">
      {STEPS.map((title, i) => {
        const n = i + 1;
        const done = n < current;
        const now = n === current;
        return (
          <li key={title} aria-current={now ? 'step' : undefined}
            className={cn('flex items-center gap-3 rounded-2xl border p-3 transition-colors duration-300 motion-reduce:transition-none',
              now ? 'border-primary/30 bg-primary/[0.06]' : done ? 'border-transparent bg-success/[0.07]' : 'border-transparent bg-muted/60')}>
            <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold',
              done ? 'bg-success/15 text-emerald-800' : now ? 'bg-[hsl(175_84%_27%)] text-white' : 'bg-card text-muted-foreground')}>
              {done ? <Check className="h-4 w-4" aria-hidden /> : n}
            </span>
            <span className={cn('text-sm font-semibold', done || now ? 'text-foreground' : 'text-muted-foreground')}>
              {title}{done && <span className="sr-only"> (completed)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** What the window shows before the browser runs. */
function WindowPlaceholder({ starting, retry }: { starting: boolean; retry: boolean }) {
  return (
    <div className="flex min-h-[300px] flex-col items-center justify-center bg-gradient-to-b from-card to-primary/[0.05] px-6 py-10 text-center">
      <svg viewBox="0 0 240 140" className="w-52" fill="none" aria-hidden>
        <path d="M62 88 120 52l58 36" stroke="hsl(var(--primary) / 0.35)" strokeWidth="2" strokeDasharray="4 6" strokeLinecap="round" />
        {[[46, 96, 18], [194, 96, 18], [120, 48, 28]].map(([x, y, r]) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${r / 28})`}>
            <circle r="28" fill="hsl(var(--card))" stroke="hsl(var(--primary) / 0.3)" strokeWidth="2" />
            <circle cy="-6" r="8" fill="hsl(var(--primary) / 0.75)" />
            <path d="M-14 15a14 11 0 0 1 28 0Z" fill="hsl(var(--primary) / 0.75)" />
          </g>
        ))}
        <circle cx="141" cy="28" r="6" fill="hsl(var(--highlight))" stroke="hsl(var(--card))" strokeWidth="3" />
      </svg>
      <h4 className="mt-4 font-outfit text-lg font-bold text-foreground">{starting ? 'Opening your browser' : 'Your LinkedIn window opens here'}</h4>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted-foreground">
        {starting ? 'This can take up to a minute.' : `Press ${retry ? 'Try again' : 'Start browser'}, then sign in as you normally would.`}
      </p>
    </div>
  );
}

function BrowserWindow({ busy, actions, children }: { busy: boolean; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-primary/15 bg-card">
      <div className="flex min-h-12 items-center gap-3 border-b border-border bg-muted/60 px-4 py-2">
        <span className="hidden gap-1.5 sm:flex" aria-hidden>
          {[0, 1, 2].map((i) => <i key={i} className="h-2.5 w-2.5 rounded-full bg-primary/20" />)}
        </span>
        <span className={cn('items-center gap-2 whitespace-nowrap rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground', actions ? 'hidden sm:flex' : 'flex')}>
          {busy ? <Spinner size="sm" className="text-current" /> : <Globe className="h-3 w-3" aria-hidden />} LinkedIn browser
        </span>
        {actions && <span className="ml-auto flex gap-2">{actions}</span>}
      </div>
      {children}
    </div>
  );
}

/** The one place to manage LinkedIn: browser, sign-in, sign-out (switch account), proxy. */
export function LinkedInConnection({ token, user }: { token: string; user: any }) {
  const browser = useBrowserAutomationStatus(token);
  const { status, loggedIn, loginCheckAvailable } = browser.status;
  const running = status === 'RUNNING';
  const signedIn = running && loggedIn;
  const [restarting, setRestarting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const windowRef = useRef<HTMLDivElement>(null);
  const showWindowNext = useRef(false);

  const starting = !running && (browser.loading || restarting);
  const phase: Phase = starting ? 'starting'
    : signedIn ? 'connected'
    : running ? (loginCheckAvailable === false ? 'unverified' : 'sign-in')
    : browser.error || status === 'ERROR' ? 'error' : 'off';
  const view = PHASES[phase];

  // After the user starts the browser, bring the sign-in window into view (focus stays put).
  useEffect(() => {
    if (!running || !showWindowNext.current) return;
    showWindowNext.current = false;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    windowRef.current?.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'nearest' });
  }, [running]);

  const start = () => { showWindowNext.current = true; void browser.launch(); };

  const restart = async () => {
    setRestarting(true);
    try { await browser.close(); await browser.launch(); } finally { setRestarting(false); }
  };

  const reset = async () => {
    setResetting(true);
    try {
      const data = await apiRequest<{ message: string }>('/api/automation/reset-session', { method: 'POST', timeoutMs: 100_000 });
      showToast(data.message, 'success');
      await browser.refetch();
    } catch (err: any) {
      showToast(err?.message || 'Could not sign out.', 'error');
    } finally { setResetting(false); setConfirmReset(false); }
  };

  const problem = browser.error || (phase === 'error' ? 'We couldn’t read the browser’s status. Try starting it again.' : '');

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-6">
        <section aria-label="Connect your LinkedIn" className="space-y-5 rounded-3xl border border-primary/15 bg-card p-5 shadow-[0_16px_40px_-28px_hsl(var(--primary)/0.5)] sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-outfit text-xl font-bold tracking-tight text-foreground">Connect your LinkedIn</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Sign in once in the window below. We keep your session saved for next time.</p>
            </div>
            <span role="status"><Badge size="md" status={view.status} className={view.tone}>{view.badge}</Badge></span>
          </div>

          <Steps current={view.step} />

          {problem && !starting && (
            <div role="alert" className="rounded-2xl bg-danger/10 p-4 text-sm text-rose-800">
              <p className="font-semibold">That didn’t work. Please try again.</p>
              <p className="mt-1">{problem}</p>
            </div>
          )}

          {!running ? (
            <Button size="lg" disabled={starting} onClick={start} className="w-full rounded-xl bg-[hsl(175_84%_27%)] hover:bg-[hsl(175_84%_23%)] sm:w-auto">
              {starting ? <><Spinner size="sm" className="text-current" /> Starting…</>
                : phase === 'error' ? <><RotateCcw className="h-4 w-4" /> Try again</>
                : <><Play className="h-4 w-4" /> Start browser</>}
            </Button>
          ) : (
            <p className={cn('rounded-2xl p-4 text-sm leading-relaxed', signedIn ? 'bg-success/[0.07] text-foreground' : 'bg-muted/60 text-foreground')}>
              {signedIn && <b>You’re connected. </b>}{view.help}
            </p>
          )}

          {running && <a href="#linkedin-more-options" onClick={(e) => { e.preventDefault(); document.getElementById('linkedin-more-options')?.focus(); }} className="sr-only focus:not-sr-only focus:text-sm focus:font-semibold focus:text-teal-800">Skip past the live window</a>}

          <div ref={windowRef} role="region" aria-label="Live LinkedIn browser" className="scroll-mt-4 scroll-mb-4">
            <BrowserWindow busy={starting} actions={running && (
              <>
                <Button variant="secondary" size="sm" className="rounded-xl" loading={restarting} disabled={browser.loading && !restarting} onClick={() => void restart()}>
                  <RotateCcw className="h-3.5 w-3.5" /> Restart
                </Button>
                <Button variant="ghost" size="sm" className="rounded-xl" loading={browser.loading && !restarting} disabled={restarting} onClick={browser.close}>
                  <Square className="h-3.5 w-3.5" /> Stop browser
                </Button>
              </>
            )}>
              {running ? (
                <div className="overflow-x-auto">
                  <div className="aspect-[16/10] max-h-[75vh] w-full min-w-[640px] [&>div]:h-full [&>div]:rounded-none [&>div]:border-0">
                    <BrowserLiveView token={token} active={running} size="lg" />
                  </div>
                </div>
              ) : <WindowPlaceholder starting={starting} retry={phase === 'error'} />}
            </BrowserWindow>
            {running && <p className="mt-2 text-xs text-muted-foreground sm:hidden">Easier on a computer. On a phone, swipe sideways to see the whole window.</p>}
          </div>
        </section>

        <h2 id="linkedin-more-options" tabIndex={-1} className="pt-2 font-outfit text-lg font-bold tracking-tight text-foreground outline-none">More options</h2>

        <div className="grid gap-6 lg:grid-cols-2">
          <HealthCheckCard signedIn={!!signedIn} />
          <div className="space-y-6">
            <ProxyCard running={running} onRestart={restart} restarting={restarting} />
            <PublishingCard user={user} />
          </div>
        </div>

        <section aria-label="Switch or remove account" className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-5 shadow-sm sm:flex-row sm:items-center sm:p-6">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground" aria-hidden><LogOut className="h-[18px] w-[18px]" /></span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-foreground">Switch or remove account</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Signs out and deletes the saved session. Running campaigns are paused. Your campaigns, invites and drafts are kept.</p>
          </div>
          <Button size="sm" variant="secondary" className="rounded-xl text-rose-700 hover:border-rose-200 hover:bg-rose-50" onClick={() => setConfirmReset(true)}>Sign out</Button>
        </section>

        <ConfirmDialog
          open={confirmReset}
          title="Sign out of LinkedIn?"
          danger
          busy={resetting}
          confirmLabel="Sign out and delete session"
          message="The browser closes and its saved LinkedIn session is deleted from our server. Running campaigns are paused. Your campaigns, invites and drafts are kept. Sign in again any time, with this or another LinkedIn account."
          onConfirm={() => void reset()}
          onClose={() => setConfirmReset(false)}
        />
      </div>
    </MotionConfig>
  );
}

function PublishingCard({ user }: { user: any }) {
  const testMode = !!user?.linkedinSandbox;
  const connected = !!user?.linkedinConnected && !testMode;
  return (
    <OptionCard icon={<Send className="h-[18px] w-[18px]" />} title="Publish posts"
      description="Optional. Lets Posts publish through LinkedIn’s official API. This is separate from signing in above."
      badge={connected ? <Badge status="success" className="text-emerald-800">Connected</Badge>
        : testMode ? <Badge status="warning" className="bg-highlight-soft text-highlight-foreground">Test mode</Badge> : null}>
      {testMode ? (
        <p className="rounded-2xl bg-muted/50 p-4 text-xs leading-relaxed text-muted-foreground">Posts are saved but not published automatically yet, because the server has no LinkedIn API keys.</p>
      ) : !connected ? (
        <a href={API_BASE_URL + '/api/linkedin/auth/login'} target="_blank" rel="noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-semibold text-foreground shadow-sm outline-none transition-colors hover:border-primary/30 hover:bg-muted focus-visible:ring-4 focus-visible:ring-primary/20">
          <Link2 className="h-3.5 w-3.5" aria-hidden /> Connect publishing
        </a>
      ) : null}
    </OptionCard>
  );
}
