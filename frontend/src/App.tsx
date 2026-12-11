import { apiRequest, setUnauthorizedHandler } from './lib/apiClient';
import { onCopilotChange } from './lib/copilot';
import { usePolling } from './hooks/usePolling';
import { showToast } from './toast';
import { useState, useEffect, useRef } from 'react';
import AuthView from './views/AuthView';
import DashboardView from './views/DashboardView';
import AnalyticsView from './views/AnalyticsView';
import InboxView from './views/InboxView';
import ContentView from './views/ContentView';
import { isConnectReturn } from './views/posts/platforms/connectGuides';
import SettingsView from './views/SettingsView';
import ConnectionsView from './views/ConnectionsView';
import AdminAccountsView from './views/AdminAccountsView';
import { TeamView } from './views/TeamView';
import { Layout } from './components/layout/Layout';
import { canOpenPage, resolveNavTarget } from './components/layout/navConfig';
import { ImpersonationBanner, returnToAdmin } from './components/layout/ImpersonationBanner';

export default function App() {
  // No longer read from/written to localStorage — the JWT lived there readable by any script
  // on the page (an XSS-exposed token store). Auth now rides an httpOnly session cookie the
  // backend sets on login (see backend/src/services/authCookies.ts); this in-memory copy only
  // exists for the couple of browser-API flows that can't send a cookie-derived value
  // themselves (WebSocket connection URLs, the LinkedIn OAuth "Connect" link) and for the
  // Authorization-header fetches scattered across views that haven't been migrated to the
  // cookie-only apiClient yet — it's intentionally never persisted.
  const [token, setToken] = useState<string | null>(null);
  // Distinguishes "haven't checked for an existing session cookie yet" from "checked, no
  // session" — without it, a page refresh would flash the login screen for a moment even for an
  // already-logged-in user, before the cookie-backed session check below resolves.
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<any>(null);
  // Returning from "log in as user" lands on #admin/users, so open the Admin Console directly.
  // A platform sign-in (Instagram, X, …) returns to "#content?platforms=…": open Posts → Platforms.
  const [activeView, setActiveView] = useState(() => (window.location.hash.startsWith('#admin') ? 'admin-accounts'
    : window.location.hash === '#team' ? 'team'
    : isConnectReturn(window.location.hash, window.location.search) ? 'content' : 'dashboard'));
  // Optional sub-page, e.g. navigate('settings/linkedin') opens Settings on the LinkedIn tab.
  const [viewTab, setViewTab] = useState<string | undefined>();
  // Bumped on every navigation so a repeat link to the same tab still switches to it.
  const [navNonce, setNavNonce] = useState(0);
  const navigate = (target: string) => {
    const { view, tab } = resolveNavTarget(target);
    setActiveView(view);
    setViewTab(tab);
    setNavNonce((n) => n + 1);
  };

  // Dashboard state variables loaded from backend
  const [memory, setMemory] = useState<any>(null);
  const [posts, setPosts] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any>(null);
  const [recentLogs, setRecentLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [autopilotEnabled, setAutopilotEnabled] = useState(false);

  // No toast on failure here — this polls every 5s, and a background status check is exactly
  // the kind of failure a user shouldn't get repeatedly interrupted by (a genuinely user-
  // initiated action failing, below, is a different story).
  const fetchAutopilotStatus = async () => {
    if (!token) return;
    try {
      const data = await apiRequest<{ enabled: boolean }>('/api/automation/autopilot/status');
      setAutopilotEnabled(data.enabled);
    } catch (e) {
      console.error(e);
    }
  };

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme');
    return (saved as 'light' | 'dark') || 'light';
  });

  useEffect(() => {
    localStorage.setItem('theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  usePolling(fetchAutopilotStatus, 5000, !!token);
  useEffect(() => onCopilotChange(setAutopilotEnabled), []);

  // Runs once on mount: the httpOnly session cookie (if any) already authenticates this
  // browser — /refresh reads it server-side (see backend routes/auth.ts) and, if valid, mints
  // a fresh token for the in-memory uses described above. A failure here just means "no
  // existing session," not an error to surface.
  useEffect(() => {
    (async () => {
      try {
        // A cookie-only refresh no longer returns the bearer token (keeping it out of reach of
        // page scripts); a 200 itself means the cookie session is valid. Every request, the
        // WebSocket and the VNC view authenticate with that cookie, so the value below only
        // marks "signed in" for the UI.
        const data = await apiRequest<{ token?: string }>('/api/auth/refresh', { method: 'POST', auth: false });
        setToken(data.token || 'cookie-session');
      } catch {
        // No valid session cookie — fall through to the login screen below.
      } finally {
        setAuthChecked(true);
      }
    })();
  }, []);

  const handleAuthSuccess = (newToken: string, newUser: any) => {
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = (force = false) => {
    // "Sign out" while viewing as a customer just goes back to the admin account.
    if (!force && user?.impersonatedBy) {
      void returnToAdmin().then((ok) => { if (!ok) handleLogout(true); });
      return;
    }
    apiRequest('/api/auth/logout', { method: 'POST', auth: false }).catch(() => {});
    setToken(null);
    setUser(null);
    setActiveView('dashboard');
  };

  // Any authenticated API call that comes back 401 (expired/revoked session) logs the user out
  // here, centrally — a ref keeps the registered handler pointing at the latest closure.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const impersonatingRef = useRef(false);
  impersonatingRef.current = !!user?.impersonatedBy;
  const logoutRef = useRef(handleLogout);
  logoutRef.current = handleLogout;
  useEffect(() => {
    return setUnauthorizedHandler(() => {
      if (!tokenRef.current) return;
      tokenRef.current = null;
      if (impersonatingRef.current) {
        // The one-hour "log in as user" session ran out: go back to the admin account if its
        // own session is still valid, otherwise fall through to a normal sign-out.
        showToast('The “log in as user” session ended. Returning to your admin account…', 'info');
        void returnToAdmin().then((ok) => { if (!ok) logoutRef.current(true); });
        return;
      }
      showToast('Your session has expired — please sign in again.', 'error');
      logoutRef.current();
    });
  }, []);

  // Fetch initial data
  const fetchData = async () => {
    if (!token) return;
    setLoading(true);

    try {
      // 1. Fetch user detail — a failure here (including a 401, via UnauthorizedError) means
      // the session isn't actually valid despite the in-memory token, so log out rather than
      // press on with a dashboard that has no user to render.
      try {
        const meData = await apiRequest<any>('/api/auth/me');
        setUser(meData);
        setMemory(meData.aiMemory);
      } catch {
        handleLogout(true);
        return;
      }

      // 2. Fetch posts
      try {
        setPosts(await apiRequest<any[]>('/api/scheduler'));
      } catch (e) {
        console.error(e);
      }

      // 3. Fetch analytics
      try {
        setAnalytics(await apiRequest<any>('/api/analytics'));
      } catch (e) {
        console.error(e);
      }

      // 4. Fetch activity logs
      // Combine message history and comment history into one chronological array
      let logs: any[] = [];
      try {
        const inboxData = await apiRequest<any[]>('/api/inbox/history');
        inboxData.forEach((i: any) => logs.push({ ...i, actionType: `inbox_${i.replyCategory.toLowerCase()}`, details: JSON.stringify({ senderName: i.senderName }) }));
      } catch (e) {
        console.error(e);
      }
      try {
        const commData = await apiRequest<any[]>('/api/comments/history');
        commData.forEach((c: any) => logs.push({ ...c, actionType: `comment_${c.sentiment.toLowerCase()}`, details: JSON.stringify({ commenterName: c.commenterName }) }));
      } catch (e) {
        console.error(e);
      }

      // Sort logs by newest first
      logs.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setRecentLogs(logs.slice(0, 15));

    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      fetchData();
    }
  }, [token]);

  // Callback to refresh scheduled list
  const refreshScheduledPosts = async () => {
    try {
      setPosts(await apiRequest<any[]>('/api/scheduler'));
    } catch (e: any) {
      console.error(e);
      showToast('Could not refresh scheduled posts: ' + e.message, 'error');
    }
  };

  const handleDeletePost = async (id: string) => {
    try {
      await apiRequest(`/api/scheduler/${id}`, { method: 'DELETE' });
      setPosts(prev => prev.filter(p => p.id !== id));
    } catch (e: any) {
      console.error(e);
      showToast('Could not delete post: ' + e.message, 'error');
    }
  };

  const handlePublishNow = async (post: any) => {
    try {
      const data = await apiRequest<{ message?: string }>(`/api/linkedin/publish/publish/${post.id}`, { method: 'POST' });
      showToast(data.message || 'Published to LinkedIn!', 'success');
      refreshScheduledPosts();
    } catch (e: any) {
      console.error(e);
      showToast('Failed to publish: ' + e.message, 'error');
    }
  };

  if (!authChecked) {
    return <div className="min-h-screen bg-background" />;
  }

  if (!token) {
    return <AuthView onAuthSuccess={handleAuthSuccess} />;
  }

  // A page an admin turned off for this user (or an admin page for a non-admin) falls back to Home.
  const shownView = canOpenPage(user, activeView) ? activeView : 'dashboard';
  const layout = (
    <Layout
      activeView={shownView}
      onNavigate={navigate}
      user={user}
      token={token}
      theme={theme}
      onToggleTheme={() => setTheme((p) => (p === 'light' ? 'dark' : 'light'))}
      onLogout={() => handleLogout()}
      onUserUpdated={(patch) => setUser((prev: any) => (prev ? { ...prev, ...patch } : prev))}
      autopilotEnabled={autopilotEnabled}
      loading={loading}
    >
      {shownView === 'dashboard' && (
        <DashboardView
          analytics={analytics}
          memory={memory}
          recentActivity={recentLogs}
          onNavigate={navigate}
          user={user}
          token={token}
        />
      )}
      {shownView === 'inbox' && <InboxView token={token} onNavigate={navigate} />}
      {shownView === 'connections' && <ConnectionsView token={token} onNavigate={navigate} />}
      {shownView === 'content' && (
        <ContentView token={token} onPostScheduled={refreshScheduledPosts} persona={{ ...(memory || {}), name: user?.name }}
          isAdmin={!!user?.isAdmin}
          onOpenAdminPlatforms={() => { window.location.hash = '#admin/platforms'; setActiveView('admin-accounts'); }} />
      )}
      {shownView === 'settings' && (
        <SettingsView
          token={token}
          user={user}
          memory={memory}
          onSaveMemory={(updatedMemory) => setMemory(updatedMemory)}
          initialTab={viewTab}
          navNonce={navNonce}
          onNavigate={navigate}
        />
      )}
      {shownView === 'analytics' && <AnalyticsView analytics={analytics} onNavigate={navigate} />}
      {shownView === 'admin-accounts' && <AdminAccountsView token={token} />}
      {shownView === 'team' && <TeamView viewingAs={!!user?.impersonatedBy} />}
    </Layout>
  );

  if (!user?.impersonatedBy) return layout;
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <ImpersonationBanner user={user} admin={user.impersonatedBy} />
      {layout}
    </div>
  );
}
