import { useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { MAX_CHIPS, addChips } from '../engagementModel';

/** A list of short phrases as removable chips. Enter, comma or paste adds; Backspace on empty removes the last. */
export function ChipInput({ id, label, hint, values, onChange, placeholder, suggestions = [], error }: {
  id: string;
  label: string;
  hint?: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  error?: string;
}) {
  const [text, setText] = useState('');
  const full = values.length >= MAX_CHIPS;

  const commit = (raw = text) => {
    if (!raw.trim()) return;
    onChange(addChips(values, raw));
    setText('');
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commit(); }
    else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
  };

  const hintId = `${id}-hint`;
  const errId = `${id}-error`;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-muted-foreground">{label}</label>
      <div className={cn('flex flex-wrap items-center gap-1.5 rounded-xl border bg-background px-2 py-1.5 transition focus-within:ring-4',
        error ? 'border-rose-300 focus-within:ring-rose-100' : 'border-border focus-within:border-primary/60 focus-within:ring-primary/10')}>
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs font-medium text-primary">
            {v}
            <button type="button" onClick={() => onChange(values.filter((x) => x !== v))} aria-label={`Remove ${v}`}
              className="rounded-full p-0.5 hover:bg-primary/15"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <input id={id} value={text} disabled={full} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={() => commit()}
          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\n,;]/.test(t)) { e.preventDefault(); commit(t); } }}
          placeholder={full ? `Up to ${MAX_CHIPS}` : values.length ? 'Add another…' : placeholder}
          aria-describedby={[hint && hintId, error && errId].filter(Boolean).join(' ') || undefined}
          aria-invalid={!!error}
          className="h-7 min-w-[8rem] flex-1 bg-transparent px-1 text-sm text-foreground outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed" />
      </div>
      {suggestions.length > 0 && !full && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">From About you:</span>
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => onChange(addChips(values, s))}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-primary/35 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/5">
              <Plus className="h-3 w-3" /> {s}
            </button>
          ))}
        </div>
      )}
      {hint && <p id={hintId} className="text-[11px] text-muted-foreground">{hint}</p>}
      {error && <p id={errId} role="alert" className="text-[11px] font-medium text-rose-600">{error}</p>}
    </div>
  );
}
