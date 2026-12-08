import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { FieldError, platformsApi } from './platformsApi';
import { checkField, normalizeTelegramChat, type FieldCheck } from './connectGuides';
import { PLATFORM_META, type Connection, type CredentialField, type PlatformInfo } from './platformModel';

const inputCls = 'w-full rounded-xl border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:ring-4';

/** One input with its help text, a live format check, and the server's error when it names this field. */
function CheckedInput({ id, field, value, onChange, check, serverError, reveal, onToggleReveal }: {
  id: string;
  field: Pick<CredentialField, 'label' | 'secret' | 'help'>;
  value: string;
  onChange: (v: string) => void;
  check: FieldCheck;
  serverError?: string;
  reveal?: boolean;
  onToggleReveal?: () => void;
}) {
  const problem = serverError || check.message;
  const good = !problem && check.ok;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="flex items-center gap-1 text-xs font-semibold text-muted-foreground">
        {field.secret && <Lock className="h-3 w-3" aria-hidden />} {field.label}
      </label>
      <div className="relative">
        <input id={id} type={field.secret && !reveal ? 'password' : 'text'} autoComplete="off" spellCheck={false}
          value={value} onChange={(e) => onChange(e.target.value)}
          aria-invalid={problem ? true : undefined} aria-describedby={`${id}-help${problem ? ` ${id}-err` : ''}`}
          className={cn(inputCls, (field.secret || good) && 'pr-16',
            problem ? 'border-rose-400 focus:ring-rose-100' : good ? 'border-success/50 focus:ring-success/10' : 'border-border focus:border-primary/60 focus:ring-primary/10')} />
        <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {good && <CheckCircle2 className="h-4 w-4 text-success" aria-label="Looks right" />}
          {field.secret && onToggleReveal && (
            <button type="button" onClick={onToggleReveal} aria-label={reveal ? `Hide ${field.label}` : `Show ${field.label}`}
              className="rounded p-1 text-muted-foreground hover:text-foreground">
              {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          )}
        </span>
      </div>
      {field.help && <p id={`${id}-help`} className="text-[11px] text-muted-foreground">{field.help}</p>}
      {problem && (
        <p id={`${id}-err`} role={serverError ? 'alert' : undefined} className={cn('flex items-start gap-1 text-xs font-medium', serverError ? 'text-rose-700' : 'text-amber-700')}>
          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /> {problem}
        </p>
      )}
    </div>
  );
}

function SubmitRow({ busy, disabled, label, busyLabel, onCancel, note = 'Checked before saving. Stored encrypted; never shown again.' }: { busy: boolean; disabled: boolean; label: string; busyLabel: string; onCancel: () => void; note?: string }) {
  return (
    <div className="flex flex-col-reverse gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" /> {note}</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={busy} disabled={busy || disabled}>{busy ? busyLabel : label}</Button>
      </div>
    </div>
  );
}

/** Pasted keys (own Telegram bot, Discord webhook, advanced Meta/X keys), each checked as it is typed. */
export function PasteForm({ platform, onConnected, onCancel }: { platform: PlatformInfo; onConnected: (c: Connection) => void; onCancel: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const name = PLATFORM_META[platform.id].name;
  const checks = Object.fromEntries(platform.credentialFields.map((f) => [f.key, checkField(platform.id, f.key, values[f.key] || '')]));
  const ready = platform.credentialFields.every((f) => checks[f.key].ok);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) { setError({ message: 'Fill in every field so each one shows a green tick.' }); return; }
    setSaving(true);
    setError(null);
    try {
      const fields = Object.fromEntries(platform.credentialFields.map((f) => [f.key, checks[f.key].normalized || (values[f.key] || '').trim()]));
      onConnected(await platformsApi.connect(platform.id, fields));
    } catch (err: any) {
      setError({ message: err?.message || `Could not connect ${name}.`, field: err instanceof FieldError ? err.field : undefined });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
      {platform.credentialFields.map((f) => (
        <CheckedInput key={f.key} id={`cred-${platform.id}-${f.key}`} field={f} value={values[f.key] || ''}
          onChange={(v) => { setValues((s) => ({ ...s, [f.key]: v })); if (error?.field === f.key) setError(null); }}
          check={checks[f.key]} serverError={error?.field === f.key ? error.message : undefined}
          reveal={reveal[f.key]} onToggleReveal={() => setReveal((r) => ({ ...r, [f.key]: !r[f.key] }))} />
      ))}
      {error && !error.field && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error.message}</p>}
      <SubmitRow busy={saving} disabled={!ready} label="Test and connect" busyLabel="Testing…" onCancel={onCancel} />
    </form>
  );
}

/** Telegram with the admin's shared bot: the person only types their channel. */
export function SharedBotForm({ botUsername, onConnected, onCancel }: { botUsername: string; onConnected: (c: Connection) => void; onCancel: () => void }) {
  const [chat, setChat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const check = normalizeTelegramChat(chat);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!check.ok || !check.normalized) { setError(check.message || 'Type your channel first.'); return; }
    setSaving(true);
    setError(null);
    try {
      onConnected(await platformsApi.connectSharedBot(check.normalized));
    } catch (err: any) {
      setError(err?.message || `Could not reach the channel. Is @${botUsername.replace(/^@/, '')} an admin there with "Post messages" on?`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
      <CheckedInput id="tg-shared-chat" field={{ label: 'Your channel', secret: false, help: 'e.g. @go4updates or t.me/go4updates. Private: the id that starts with -100.' }}
        value={chat} onChange={(v) => { setChat(v); setError(null); }} check={check} serverError={error || undefined} />
      <SubmitRow busy={saving} disabled={!check.ok} label="Check and connect" busyLabel="Checking…" onCancel={onCancel} note="We check the bot can post there. No password or token needed from you." />
    </form>
  );
}
