import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, Info, KeyRound, Settings2, UserRoundCog } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { PlatformLogo } from './PlatformLogo';
import { GuideSteps } from './GuideSteps';
import { AccessGate } from './AccessGate';
import { isAccessPlatform } from './accessGuide';
import { PasteForm, SharedBotForm } from './ConnectForms';
import { platformsApi } from './platformsApi';
import { connectPlan, userGuide, type ConnectMode } from './connectGuides';
import { PLATFORM_META, type Connection, type PlatformAccess, type PlatformId, type PlatformInfo } from './platformModel';

const MODE_LABEL: Record<ConnectMode, string> = { oauth: 'Sign in', shared_bot: 'Use our bot', paste: 'Use my own keys' };

/**
 * Connect one platform the easiest available way: a one-click sign-in, our shared Telegram bot,
 * or guided pasted keys. When nothing is usable yet, it says who can fix that instead of showing
 * a button that fails.
 */
export function ConnectDrawer({ platform, isAdmin = false, onOpenAdmin, onClose, onConnected, onAccessChange }: {
  platform: PlatformInfo | null;
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
  onClose: () => void;
  onConnected: (c: Connection) => void;
  /** The invitation step moved on (Facebook, Instagram), so the page behind can show it. */
  onAccessChange?: (platform: PlatformId, access: PlatformAccess | null) => void;
}) {
  const plan = platform ? connectPlan(platform) : null;
  const [mode, setMode] = useState<ConnectMode | null>(plan?.primary ?? null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setMode(platform ? connectPlan(platform).primary : null);
    setAdvancedOpen(false);
  }, [platform?.id]);

  if (!platform || !plan) return null;
  const name = PLATFORM_META[platform.id].name;
  const modes = plan.primary ? [plan.primary, ...plan.advanced] : [];
  // Telegram's two equal choices are tabs; other platforms tuck pasted keys under "Advanced".
  const tabbed = platform.id === 'TELEGRAM' && modes.length > 1;
  const current = mode && modes.includes(mode) ? mode : plan.primary;

  return (
    <Modal open onClose={onClose} size="md" title={<span className="flex items-center gap-2"><PlatformLogo platform={platform.id} size={26} title="" /> Connect {name}</span>}>
      <div className="space-y-5">
        {!current ? (
          <NotAvailable name={name} isAdmin={isAdmin} onOpenAdmin={onOpenAdmin} onClose={onClose} />
        ) : platform.access && current === 'oauth' && isAccessPlatform(platform.id) ? (
          <AccessGate key={platform.id} platform={platform.id} initial={platform.access} onChange={(a) => onAccessChange?.(platform.id, a)}>
            <ModeBody platform={platform} mode="oauth" onConnected={onConnected} onClose={onClose} />
          </AccessGate>
        ) : (
          <>
            {plan.needsAdminSetup && current === 'paste' && (
              <AdminHint name={name} isAdmin={isAdmin} onOpenAdmin={onOpenAdmin} />
            )}

            {tabbed && (
              <div role="tablist" aria-label="How to connect Telegram" className="flex rounded-xl bg-muted p-1">
                {modes.map((m) => (
                  <button key={m} type="button" role="tab" aria-selected={current === m} onClick={() => setMode(m)}
                    className={cn('flex-1 rounded-lg px-3 py-2 text-sm font-semibold transition', current === m ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                    {m === 'shared_bot' ? 'Use our bot (easiest)' : 'Use my own bot'}
                  </button>
                ))}
              </div>
            )}

            <ModeBody platform={platform} mode={current} onConnected={onConnected} onClose={onClose} />

            {!tabbed && plan.advanced.length > 0 && current === plan.primary && (
              <div className="rounded-2xl border border-dashed border-border">
                <button type="button" onClick={() => setAdvancedOpen((o) => !o)} aria-expanded={advancedOpen}
                  className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-semibold text-muted-foreground hover:text-foreground">
                  <span className="flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" /> Advanced: {MODE_LABEL[plan.advanced[0]].toLowerCase()}</span>
                  <ChevronDown className={cn('h-4 w-4 transition', advancedOpen && 'rotate-180')} />
                </button>
                {advancedOpen && (
                  <div className="border-t border-border p-4">
                    <ModeBody platform={platform} mode={plan.advanced[0]} onConnected={onConnected} onClose={onClose} />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function ModeBody({ platform, mode, onConnected, onClose }: { platform: PlatformInfo; mode: ConnectMode; onConnected: (c: Connection) => void; onClose: () => void }) {
  const name = PLATFORM_META[platform.id].name;
  const [verifyCode, setVerifyCode] = useState<string | null>(null);
  useEffect(() => {
    if (mode !== 'shared_bot') return;
    let live = true;
    platformsApi.telegramSharedCode().then((d) => { if (live) setVerifyCode(d.code); }).catch(() => {});
    return () => { live = false; };
  }, [mode]);
  const guide = userGuide(platform.id, mode, { botUsername: platform.sharedBotUsername, verifyCode });
  return (
    <div className="space-y-5">
      {guide.before.length > 0 && (
        <section aria-label="Before you start" className="rounded-2xl border border-highlight/40 bg-highlight-soft/50 p-4">
          <p className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-highlight-foreground"><Info className="h-3.5 w-3.5" /> Before you start</p>
          <GuideSteps steps={guide.before} compact />
        </section>
      )}

      {mode === 'oauth' ? (
        <div className="space-y-4">
          <a href={platformsApi.oauthStartUrl(platform.id)}
            className="flex w-full items-center justify-center gap-3 rounded-2xl px-5 py-4 text-base font-bold text-white shadow-md transition hover:brightness-110 focus:outline-none focus:ring-4 focus:ring-primary/30"
            style={{ background: platform.id === 'INSTAGRAM' ? 'linear-gradient(90deg,#F58529,#DD2A7B,#8134AF)' : PLATFORM_META[platform.id].color }}>
            <span className="rounded-lg bg-white p-1"><PlatformLogo platform={platform.id} size={22} title="" /></span>
            Connect {name} <ArrowRight className="h-5 w-5" aria-hidden />
          </a>
          {guide.promise && <p className="text-center text-xs text-muted-foreground">{guide.promise}</p>}
          <section aria-label="What happens next" className="rounded-2xl bg-muted/40 p-4">
            <p className="mb-3 text-xs font-bold uppercase tracking-wide text-muted-foreground">What happens</p>
            <GuideSteps steps={guide.steps} compact />
          </section>
        </div>
      ) : (
        <>
          <section aria-label={`How to connect ${name}`} className="rounded-2xl bg-muted/40 p-4">
            <GuideSteps steps={guide.steps} />
          </section>
          {mode === 'shared_bot' && platform.sharedBotUsername
            ? <SharedBotForm botUsername={platform.sharedBotUsername} onConnected={onConnected} onCancel={onClose} />
            : <PasteForm platform={platform} onConnected={onConnected} onCancel={onClose} />}
        </>
      )}
    </div>
  );
}

function NotAvailable({ name, isAdmin, onOpenAdmin, onClose }: { name: string; isAdmin: boolean; onOpenAdmin?: () => void; onClose: () => void }) {
  return (
    <div className="space-y-4 text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-highlight-soft text-highlight-foreground"><Settings2 className="h-6 w-6" /></span>
      <div>
        <p className="font-semibold text-foreground">{name} isn’t available yet</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {isAdmin
            ? `${name} needs a one-time setup for everyone on this app. It takes about 10 minutes.`
            : `${name} needs a one-time setup by your admin. Ask them to set it up in Admin Console → Platform apps; then this button works for everyone.`}
        </p>
      </div>
      <div className="flex justify-center gap-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        {isAdmin && onOpenAdmin && <Button onClick={onOpenAdmin}><UserRoundCog className="h-4 w-4" /> Set up {name} for everyone</Button>}
      </div>
    </div>
  );
}

function AdminHint({ name, isAdmin, onOpenAdmin }: { name: string; isAdmin: boolean; onOpenAdmin?: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-3 text-xs text-muted-foreground sm:flex-row sm:items-center">
      <Info className="h-4 w-4 shrink-0 text-primary" aria-hidden />
      <p className="flex-1">
        <span className="font-semibold text-foreground">One-click {name} connect isn’t set up yet.</span>{' '}
        {isAdmin ? 'Set it up once and everyone just clicks Connect.' : 'Ask your admin to set it up, or use your own keys below.'}
      </p>
      {isAdmin && onOpenAdmin && <Button size="sm" variant="secondary" onClick={onOpenAdmin}>Set up</Button>}
    </div>
  );
}
