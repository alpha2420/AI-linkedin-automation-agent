import React, { useState } from 'react';
import { apiRequest } from '../lib/apiClient';
import { BrandMark, LogoMark } from '../components/brand/Logo';
import { Mail, Lock, User, ArrowRight, UserPlus, MessageSquare, ShieldCheck, Bot } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';

interface AuthViewProps {
  onAuthSuccess: (token: string, user: any) => void;
}

const features = [
  { icon: UserPlus, title: 'AI-personalized outreach', text: 'Connection notes and follow-ups written per-prospect, not a copy-pasted template.' },
  { icon: ShieldCheck, title: 'Real acceptance tracking', text: 'Status only changes when LinkedIn actually shows a real acceptance — never simulated.' },
  { icon: MessageSquare, title: 'Autonomous inbox replies', text: 'Your inbox gets AI-drafted, auto-sent replies on a schedule you control.' },
  { icon: Bot, title: 'Runs through your own session', text: "Executes in a dedicated browser you log into once — it's your account, your IP." },
];

export default function AuthView({ onAuthSuccess }: AuthViewProps) {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSent, setForgotSent] = useState('');
  const [forgotBusy, setForgotBusy] = useState(false);

  const openForgot = () => { setForgotEmail(email.includes('@') ? email : ''); setForgotSent(''); setForgotOpen(true); };
  const sendForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotBusy(true);
    try {
      const r = await apiRequest<{ message: string }>('/api/auth/forgot-password', { method: 'POST', body: { email: forgotEmail }, auth: false });
      setForgotSent(r?.message || 'Your administrator has been asked to reset your password.');
    } catch (err: any) {
      setForgotSent('');
      setError(err?.message || 'Could not send the request.');
      setForgotOpen(false);
    } finally { setForgotBusy(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    // Accept a plain username on login (not just an email) by mapping known short
    // usernames to their real backing account email before hitting the API — the
    // database itself still requires a real email, only the login UI is relaxed.
    const USERNAME_ALIASES: Record<string, string> = {
      claude: 'claude@go4database.com',
    };
    const loginEmail = USERNAME_ALIASES[email.trim().toLowerCase()] || email;

    const path = isLogin ? '/api/auth/login' : '/api/auth/signup';
    const body = isLogin ? { email: loginEmail, password } : { email, password, name };

    try {
      // auth:false — a wrong password/existing-email response is a normal 401/400 here, not
      // "your session expired" (there is no session yet). The backend also sets the httpOnly
      // session cookie on this response; `data.token` below is only kept around in memory for
      // the couple of browser-API flows that can't rely on a cookie (WebSocket URLs, the
      // LinkedIn OAuth link) — it's never persisted to localStorage.
      const data = await apiRequest<{ token: string; user: any }>(path, { method: 'POST', body, auth: false });
      onAuthSuccess(data.token, data.user);
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please check if backend is running.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-background transition-colors duration-300">
      {/* Left panel — brand / marketing (hidden on small screens). Kept as the app's one
          intentional full-bleed gradient hero — a standalone brand moment, not a routine
          content surface. */}
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden bg-gradient-to-br from-teal-700 via-teal-800 to-teal-950 flex-col justify-between p-12 xl:p-16">
        <div className="absolute top-0 right-0 w-[28rem] h-[28rem] bg-white/10 rounded-full blur-[120px] pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-[24rem] h-[24rem] bg-teal-300/15 rounded-full blur-[100px] pointer-events-none" />

        <div className="relative z-10">
          <BrandMark inverted size={44} />

          <h1 className="text-3xl xl:text-4xl font-outfit font-extrabold tracking-tight text-white mt-12 leading-tight max-w-md">
            Run real LinkedIn outreach, on autopilot — from your own account.
          </h1>
          <p className="text-teal-50/85 text-sm font-light mt-4 max-w-md leading-relaxed">
            Upload leads, let AI write personalized notes and follow-ups, and track what actually happens on LinkedIn — not vanity numbers.
          </p>
        </div>

        <div className="relative z-10 space-y-5 mt-12">
          {features.map((f) => (
            <div key={f.title} className="flex items-start gap-3.5">
              <div className="w-9 h-9 shrink-0 rounded-lg bg-white/10 border border-white/20 flex items-center justify-center text-white">
                <f.icon className="w-4.5 h-4.5" />
              </div>
              <div>
                <h3 className="text-white text-sm font-semibold font-outfit">{f.title}</h3>
                <p className="text-teal-50/75 text-xs font-light mt-0.5 leading-relaxed">{f.text}</p>
              </div>
            </div>
          ))}
        </div>

        <p className="relative z-10 text-teal-50/60 text-[11px] font-light mt-12">
          Automates your own LinkedIn account through your own browser session — subject to LinkedIn's Terms of Service.
        </p>
      </div>

      {/* Right panel — auth form */}
      <div className="flex-1 flex items-center justify-center px-4 py-12 relative overflow-hidden">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-primary/5 rounded-full blur-[120px] animate-pulse-slow lg:hidden" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-info/5 rounded-full blur-[120px] animate-pulse-slow lg:hidden" />

        <div className="w-full max-w-md z-10">
          {/* Logo/Header — shown only when the brand panel is hidden (mobile) */}
          <div className="text-center mb-8 lg:hidden">
            <LogoMark size={56} className="mx-auto mb-4 drop-shadow" />
            <h1 className="text-3xl font-outfit font-extrabold tracking-tight text-foreground">
              Go4 <span className="text-gradient">Reach</span>
            </h1>
            <p className="text-muted-foreground mt-2 text-sm font-light">
              LinkedIn outreach, follow-ups and replies in one place.
            </p>
          </div>

          {/* Card */}
          <Card padding="lg" className="shadow-lg shadow-primary/5">
            <h2 className="text-xl font-semibold text-foreground font-outfit">
              {isLogin ? 'Welcome back' : 'Create your account'}
            </h2>
            <p className="text-sm text-muted-foreground mt-1 mb-6">
              {isLogin ? 'Sign in to manage your LinkedIn outreach.' : 'It takes less than a minute.'}
            </p>

            <form onSubmit={handleSubmit} className="space-y-5">
              {!isLogin && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-muted-foreground">Full Name</label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 rounded-lg text-sm text-foreground bg-card outline-none border border-border focus:border-primary/60 focus:ring-4 focus:ring-primary/10"
                      placeholder="John Doe"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground">{isLogin ? 'Email' : 'Email address'}</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <input
                    type={isLogin ? 'text' : 'email'}
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full pl-10 pr-4 py-2.5 rounded-lg text-sm text-foreground bg-card outline-none border border-border focus:border-primary/60 focus:ring-4 focus:ring-primary/10"
                    placeholder="you@company.com"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between items-center">
                  <label className="text-xs font-semibold text-muted-foreground">Password</label>
                  {isLogin && <button type="button" onClick={openForgot} className="text-xs font-semibold text-accent hover:underline">Forgot password?</button>}
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <input
                    type="password"
                    required
                    minLength={isLogin ? undefined : 12}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-10 pr-4 py-2.5 rounded-lg text-sm text-foreground bg-card outline-none border border-border focus:border-primary/60 focus:ring-4 focus:ring-primary/10"
                    placeholder="••••••••"
                  />
                </div>
                {!isLogin && <p className="text-xs text-muted-foreground">Use at least 12 characters.</p>}
              </div>

              {error && (
                <p className="text-xs text-danger font-medium bg-danger/10 border border-danger/20 rounded-lg p-3 text-center">
                  {error}
                </p>
              )}

              <Button type="submit" variant="primary" size="lg" loading={loading} className="w-full">
                <span>{isLogin ? 'Sign In' : 'Get Started'}</span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </Button>
            </form>

            {forgotOpen && (
              <div className="mt-4 rounded-2xl border border-border bg-muted/30 p-4">
                {forgotSent ? (
                  <div className="space-y-2 text-sm">
                    <p className="font-semibold text-foreground">Request sent</p>
                    <p className="text-muted-foreground">{forgotSent} They’ll share a new password with you, usually the same day.</p>
                    <button type="button" onClick={() => setForgotOpen(false)} className="text-xs font-semibold text-accent hover:underline">Back to sign in</button>
                  </div>
                ) : (
                  <form onSubmit={sendForgot} className="space-y-3">
                    <div>
                      <p className="text-sm font-semibold text-foreground">Reset your password</p>
                      <p className="text-xs text-muted-foreground">Enter the email you sign in with. We’ll ask your administrator to set a new password for you.</p>
                    </div>
                    <input type="email" required value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} placeholder="you@company.com"
                      className="w-full px-4 py-2.5 rounded-lg text-sm text-foreground bg-card outline-none border border-border focus:border-primary/60 focus:ring-4 focus:ring-primary/10" />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="secondary" size="sm" onClick={() => setForgotOpen(false)}>Cancel</Button>
                      <Button type="submit" size="sm" loading={forgotBusy}>Request reset</Button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Toggle Screen */}
            <div className="mt-6 pt-6 border-t border-border text-center">
              <button
                onClick={() => setIsLogin(!isLogin)}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {isLogin ? "Don't have an account? " : "Already have an account? "}
                <span className="text-accent font-semibold">{isLogin ? 'Sign up' : 'Log in'}</span>
              </button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
