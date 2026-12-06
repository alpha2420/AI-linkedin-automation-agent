import { useEffect, useState } from 'react';
import { ChevronDown, Sliders } from 'lucide-react';
import { apiRequest } from '../../lib/apiClient';
import { showToast } from '../../toast';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Daily limit and allowed days for automatic posting, folded away until needed. */
export function PostingRules({ schedulerBase }: { schedulerBase: string }) {
  const [open, setOpen] = useState(false);
  const [perDay, setPerDay] = useState(3);
  const [frequency, setFrequency] = useState('daily');
  const [weekDays, setWeekDays] = useState<number[]>([1, 3, 5]);
  const [monthDay, setMonthDay] = useState(1);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiRequest<any>(`${schedulerBase}/config`).then((d) => {
      setPerDay(d.postsPerDay ?? 3);
      setFrequency(d.postingFrequency || 'daily');
      setWeekDays(d.allowedWeekDays ? String(d.allowedWeekDays).split(',').map((x: string) => parseInt(x, 10)).filter((x: number) => !isNaN(x)) : [1, 3, 5]);
      setMonthDay(d.allowedMonthDay ?? 1);
    }).catch(() => {});
  }, [schedulerBase]);

  const save = async () => {
    setSaving(true);
    try {
      await apiRequest(`${schedulerBase}/config`, { method: 'POST', body: { postsPerDay: perDay, postingFrequency: frequency, allowedWeekDays: weekDays.join(','), allowedMonthDay: monthDay } });
      showToast('Posting rules saved.', 'success');
    } catch (e: any) {
      showToast(e.message || 'Could not save the posting rules.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const summary = `${perDay} a day max · ${frequency === 'daily' ? 'any day' : frequency === 'weekly' ? weekDays.map((d) => DAYS[d]).join(', ') || 'no days' : `day ${monthDay} of the month`}`;

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-3 p-4 text-left">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-600"><Sliders className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">Posting rules</span>
          <span className="block truncate text-xs text-muted-foreground">{summary}</span>
        </span>
        <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-border p-4">
          <label className="block space-y-1.5">
            <span className="flex justify-between text-xs font-semibold text-muted-foreground">Most posts per day <b className="text-foreground">{perDay}</b></span>
            <input type="range" min={1} max={10} value={perDay} onChange={(e) => setPerDay(Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" />
          </label>
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-muted-foreground">Post on</span>
            <div className="flex rounded-lg bg-muted p-0.5 text-xs">
              {[['daily', 'Any day'], ['weekly', 'Some weekdays'], ['monthly', 'Once a month']].map(([v, l]) => (
                <button key={v} type="button" onClick={() => setFrequency(v)} className={cn('flex-1 rounded-md py-1.5 transition', frequency === v ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-muted-foreground')}>{l}</button>
              ))}
            </div>
          </div>
          {frequency === 'weekly' && (
            <div className="flex gap-1">
              {DAYS.map((l, d) => (
                <button key={l} type="button" onClick={() => setWeekDays((p) => p.includes(d) ? p.filter((x) => x !== d) : [...p, d].sort())}
                  className={cn('flex-1 rounded-lg py-1.5 text-[11px] font-semibold ring-1 transition', weekDays.includes(d) ? 'bg-primary/10 text-primary ring-primary/30' : 'text-muted-foreground ring-border')}>{l}</button>
              ))}
            </div>
          )}
          {frequency === 'monthly' && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">Day of the month
              <input type="number" min={1} max={31} value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))} className="w-16 rounded-lg border border-border bg-background px-2 py-1 text-sm text-foreground" />
            </label>
          )}
          <Button size="sm" className="w-full" loading={saving} onClick={() => void save()}>Save rules</Button>
        </div>
      )}
    </div>
  );
}
