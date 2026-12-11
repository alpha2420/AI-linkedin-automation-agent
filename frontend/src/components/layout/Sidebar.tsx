import { useState } from 'react';
import { LogOut, Sun, Moon, X } from 'lucide-react';
import { AccountPanel, roleOf } from './AccountPanel';
import { canOpenPage, navGroups, navItems } from './navConfig';
import { cn } from '../../lib/cn';
import { BrandMark } from '../brand/Logo';

export { BrandMark };

export interface SidebarProps {
  activeView: string;
  onNavigate: (id: string) => void;
  user: any;
  token: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogout: () => void;
  /** Your own name changed in the account panel. */
  onUserUpdated?: (patch: { name: string }) => void;
  /** Mobile drawer state; on md+ screens the sidebar is always shown. */
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export function Sidebar({ activeView, onNavigate, user, theme, onToggleTheme, onLogout, onUserUpdated, mobileOpen, onCloseMobile }: SidebarProps) {
  const [accountOpen, setAccountOpen] = useState(false);
  const visible = navItems.filter((item) => canOpenPage(user, item.id));
  const go = (id: string) => {
    onNavigate(id);
    onCloseMobile?.();
  };

  return (
    <>
      {mobileOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 backdrop-blur-sm md:hidden" onClick={onCloseMobile} aria-hidden="true" />
      )}
      <aside
        className={cn(
          'sidebar-surface bg-card w-64 flex flex-col shrink-0 z-40 overflow-hidden',
          'fixed inset-y-2 left-2 rounded-3xl border border-border/80 shadow-[0_10px_40px_-12px_hsl(176_30%_20%/0.18)]',
          'transition-transform duration-200 md:static md:my-3 md:ml-3 md:translate-x-0',
          mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-[110%]'
        )}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 shrink-0">
          <BrandMark />
          <button
            type="button"
            onClick={onCloseMobile}
            className="md:hidden rounded-xl p-1.5 text-muted-foreground hover:bg-muted"
            aria-label="Close menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="mx-5 h-px bg-gradient-to-r from-transparent via-border to-transparent" aria-hidden />

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Main">
          {navGroups.map((group) => {
            const items = visible.filter((item) => item.group === group);
            if (!items.length) return null;
            return (
              <div key={group}>
                <p className="px-3 mb-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">{group}</p>
                <div className="space-y-1">
                  {items.map((item) => {
                    const active = activeView === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => go(item.id)}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'group w-full flex items-center gap-3 rounded-2xl px-2 py-1.5 text-sm transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                          active
                            ? 'bg-primary/10 text-primary font-semibold shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.12)]'
                            : 'font-medium text-muted-foreground hover:bg-muted/80 hover:text-foreground'
                        )}
                      >
                        <span className={cn(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors',
                          active ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-card/70 ring-1 ring-border/70 group-hover:ring-border'
                        )}>
                          <item.icon className="w-4 h-4" />
                        </span>
                        <span className="flex-1 text-left">{item.name}</span>
                        {active && <span className="mr-1.5 h-1.5 w-1.5 rounded-full bg-highlight" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="p-3 shrink-0">
          <div className="relative flex items-center gap-2.5 rounded-2xl border border-border/70 bg-card/80 p-2.5 shadow-sm">
            <div className="min-w-0 flex-1">
              <button type="button" onClick={() => setAccountOpen(true)} aria-label="Open your account"
                className="peer/acct flex w-full min-w-0 items-center gap-2.5 rounded-xl text-left transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                <span className="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-br from-highlight-soft to-primary/15 text-primary flex items-center justify-center font-outfit font-bold text-sm">
                  {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-foreground truncate">{user?.name || 'User'}</span>
                  <span className="block text-[11px] text-muted-foreground truncate">{user?.email || ''}</span>
                </span>
              </button>
              {/* Hover card: the full name and email, which the sidebar has to cut short. */}
              <div role="tooltip" className="pointer-events-none invisible absolute inset-x-0 bottom-full z-40 mb-2 translate-y-1 rounded-2xl border border-border bg-card p-3 opacity-0 shadow-xl transition-all duration-150 peer-hover/acct:visible peer-hover/acct:translate-y-0 peer-hover/acct:opacity-100 peer-focus-visible/acct:visible peer-focus-visible/acct:opacity-100">
                <p className="break-words text-sm font-bold text-foreground">{user?.name || 'User'}</p>
                <p className="break-all text-xs text-muted-foreground">{user?.email}</p>
                <div className="mt-2 flex items-center justify-between">
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">{roleOf(user)}</span>
                  <span className="text-[11px] font-semibold text-primary">Click to manage</span>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'light' ? 'Dark theme' : 'Light theme'}
              aria-label="Toggle Light/Dark Theme"
              className="rounded-xl p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign Out"
              className="rounded-xl p-2 text-muted-foreground hover:bg-danger/10 hover:text-danger"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>
      <AccountPanel open={accountOpen} user={user} onClose={() => setAccountOpen(false)}
        onNameChanged={(name) => onUserUpdated?.({ name })} onSignedOut={onLogout} />
    </>
  );
}
