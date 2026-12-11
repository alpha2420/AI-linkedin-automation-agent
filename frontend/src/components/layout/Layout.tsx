import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import ToastContainer from '../ToastContainer';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { canOpenPage, getNavDescription, getNavItem, getNavTitle } from './navConfig';
import { Spinner } from '../ui/Spinner';
import { HelpAssistant } from '../help/HelpAssistant';

export interface LayoutProps {
  activeView: string;
  onNavigate: (id: string) => void;
  user: any;
  token: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogout: () => void;
  onUserUpdated?: (patch: { name: string }) => void;
  autopilotEnabled: boolean;
  loading?: boolean;
  children: ReactNode;
}

export function Layout({
  activeView,
  onNavigate,
  user,
  token,
  theme,
  onToggleTheme,
  onLogout,
  onUserUpdated,
  autopilotEnabled,
  loading,
  children,
}: LayoutProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // h-screen + flex-1/min-h-0: fills the viewport on its own, and shrinks to the remaining
  // height when App renders a bar (e.g. an impersonation banner) above it in a flex column.
  return (
    <div className="app-canvas h-screen min-h-0 flex-1 flex text-foreground overflow-hidden font-inter relative transition-colors duration-300">
      <ToastContainer />
      <HelpAssistant onNavigate={onNavigate} />

      <Sidebar
        activeView={activeView}
        onNavigate={onNavigate}
        user={user}
        token={token}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onLogout={onLogout}
        onUserUpdated={onUserUpdated}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <main className="flex-1 flex flex-col min-w-0 min-h-0">
        <Header
          title={getNavTitle(activeView)}
          description={getNavDescription(activeView)}
          icon={getNavItem(activeView)?.icon}
          autopilotEnabled={autopilotEnabled}
          onOpenMenu={() => setMobileNavOpen(true)}
          onOpenCopilot={canOpenPage(user, 'settings') ? () => onNavigate('settings/automation') : undefined}
        />

        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {loading ? (
            <div className="h-96 flex flex-col justify-center items-center gap-4 text-xs text-muted-foreground">
              <Spinner size="lg" />
              <span>Loading your workspace…</span>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={activeView}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
              >
                {children}
              </motion.div>
            </AnimatePresence>
          )}
        </div>
        </div>
      </main>
    </div>
  );
}
