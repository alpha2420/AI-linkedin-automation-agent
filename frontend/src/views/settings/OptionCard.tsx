import type { ReactNode } from 'react';

/** One occasional setting under "More options": icon, title, one line of help, then its content. */
export function OptionCard({ icon, title, description, badge, children }: { icon: ReactNode; title: string; description: string; badge?: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-4 rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-teal-800" aria-hidden>{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-bold text-foreground">{title}</h3>
            {badge}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}
