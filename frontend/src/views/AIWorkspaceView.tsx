import { useEffect, useMemo, useRef, useState } from 'react';
import { Save, Sparkles, Undo2, CheckCircle2, BookOpen } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { showToast } from '../toast';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';
import {
  KNOWLEDGE_MAX, PROFILE_SECTIONS, changedKeys, cleanProfile, completeness, profileError, toProfile,
  type Profile, type ProfileField,
} from './settings/profileModel';

interface AIWorkspaceViewProps {
  memory: Record<string, unknown> | null;
  token: string;
  onSave: (updatedMemory: any) => void;
}

const inputClass = 'w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition placeholder:text-muted-foreground/60 focus:border-primary/50 focus:ring-2 focus:ring-primary/15';

function Field({ field, value, onChange }: { field: ProfileField; value: string; onChange: (v: string) => void }) {
  const id = `profile-${field.key}`;
  return (
    <div className={cn('space-y-1.5', field.wide && 'sm:col-span-2')}>
      <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        {field.label}
        {field.core && !value.trim() && <span className="h-1.5 w-1.5 rounded-full bg-highlight" title="Recommended" />}
      </label>
      {field.rows ? (
        <textarea id={id} rows={field.rows} value={value} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} className={cn(inputClass, 'resize-y leading-relaxed')} />
      ) : (
        <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} className={inputClass} />
      )}
      {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
    </div>
  );
}

export default function AIWorkspaceView({ memory, onSave }: AIWorkspaceViewProps) {
  // Compare by content: the parent may pass a fresh object on every render, which must not
  // wipe what the user is typing.
  const memoryKey = JSON.stringify(toProfile(memory));
  const saved = useMemo(() => toProfile(memory), [memoryKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [form, setForm] = useState<Profile>(saved);
  const [saving, setSaving] = useState(false);
  const [facts, setFacts] = useState<string[] | null>(null);
  const [digesting, setDigesting] = useState(false);
  const lastSaved = useRef(memoryKey);

  useEffect(() => {
    // Only adopt new server data when the user has nothing unsaved.
    setForm((cur) => (changedKeys(toProfile(JSON.parse(lastSaved.current)), cur).length ? cur : saved));
    lastSaved.current = memoryKey;
  }, [memoryKey, saved]);

  const dirty = changedKeys(saved, form).length > 0;
  const score = completeness(form);
  const problem = profileError(form);
  const set = (key: keyof Profile) => (v: string) => setForm((f) => ({ ...f, [key]: v }));

  const save = async () => {
    if (problem) { showToast(problem, 'error'); return; }
    setSaving(true);
    try {
      const clean = cleanProfile(form);
      const data = await apiRequest<any>('/api/memory', { method: 'PUT', body: clean });
      setForm(toProfile(data));
      onSave(data);
      showToast('Saved. New drafts will use this.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Could not save.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const digest = async () => {
    if (!form.knowledgeBase.trim()) return;
    setDigesting(true);
    try {
      const r = await apiRequest<{ facts: string[] }>('/api/memory/digest', { method: 'POST', body: { knowledgeBase: form.knowledgeBase }, timeoutMs: 70_000 });
      setFacts(Array.isArray(r.facts) ? r.facts : []);
    } catch (e: any) {
      showToast(e?.message || 'Could not read your notes.', 'error');
    } finally {
      setDigesting(false);
    }
  };

  return (
    <div className="space-y-6 pb-24">
      {/* How well the AI knows you */}
      <Card padding="lg" className="rounded-2xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-bold text-foreground">How well the AI knows you</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {score.percent === 100
                ? 'Everything important is filled in. Drafts will sound like you.'
                : `Fill in ${score.missing.slice(0, 2).map((f) => f.label.toLowerCase()).join(' and ')}${score.missing.length > 2 ? ' and a few more' : ''} for better drafts. Fields with a yellow dot matter most.`}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="h-2.5 w-40 overflow-hidden rounded-full bg-muted">
              <div className={cn('h-full rounded-full transition-all', score.percent === 100 ? 'bg-success' : 'bg-highlight')} style={{ width: `${score.percent}%` }} />
            </div>
            <span className="w-10 text-right font-outfit text-lg font-bold tabular-nums text-foreground">{score.percent}%</span>
          </div>
        </div>
      </Card>

      {PROFILE_SECTIONS.map((section) => (
        <Card key={section.id} padding="lg" className="rounded-2xl">
          <div className="mb-5">
            <h2 className="text-base font-bold text-foreground">{section.title}</h2>
            <p className="text-sm text-muted-foreground">{section.description}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {section.fields.map((f) => <Field key={f.key} field={f} value={form[f.key]} onChange={set(f.key)} />)}
          </div>
        </Card>
      ))}

      <Card padding="lg" className="rounded-2xl">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-foreground"><BookOpen className="h-4 w-4 text-primary" /> Background notes</h2>
            <p className="text-sm text-muted-foreground">Paste your story, case studies, pricing rules or FAQs. The AI reads this before writing.</p>
          </div>
          <Button variant="secondary" size="sm" onClick={digest} loading={digesting} disabled={!form.knowledgeBase.trim()}>
            {!digesting && <Sparkles className="h-4 w-4" />} Check what the AI learns
          </Button>
        </div>
        <textarea
          rows={10}
          value={form.knowledgeBase}
          onChange={(e) => set('knowledgeBase')(e.target.value)}
          placeholder="e.g. We started in 2019. We have cleaned 20M+ contacts for 300 companies. Our sample is always free…"
          className={cn(inputClass, 'resize-y font-normal leading-relaxed')}
        />
        <p className={cn('mt-1.5 text-right text-xs', form.knowledgeBase.length > KNOWLEDGE_MAX ? 'text-danger' : 'text-muted-foreground')}>
          {form.knowledgeBase.length.toLocaleString()} / {KNOWLEDGE_MAX.toLocaleString()}
        </p>
        {facts && (
          <div className="mt-3 rounded-xl border border-highlight/50 bg-highlight-soft/50 p-4">
            <p className="mb-2 text-sm font-semibold text-foreground">Key facts the AI picked up</p>
            {facts.length ? (
              <ul className="space-y-1.5">
                {facts.map((f, i) => (
                  <li key={i} className="flex gap-2 text-sm text-foreground"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />{f}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing specific found. Add concrete facts: numbers, clients, what makes you different.</p>
            )}
          </div>
        )}
      </Card>

      {/* Save bar: appears only while there is something to save */}
      {dirty && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-highlight/60 bg-card px-5 py-3 shadow-lg">
          <p className="text-sm">
            {problem ? <span className="text-danger">{problem}</span> : <span className="font-medium text-foreground">You have unsaved changes.</span>}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setForm(saved)}><Undo2 className="h-4 w-4" /> Discard</Button>
            <Button size="sm" onClick={save} loading={saving} disabled={!!problem}>
              {!saving && <Save className="h-4 w-4" />} Save changes
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
