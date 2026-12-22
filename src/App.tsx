import {useCallback, useEffect, useState} from 'react';
import {
  Bot,
  CalendarClock,
  Command,
  Cpu,
  Download,
  Globe,
  Lock,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  Moon,
  Plug,
  Search,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type {ApprovalItem, BootstrapState, Lang, PageId, ProviderInfo, Theme} from './types';
import {api, openIzanagiSocket, setAuthToken, setUnauthorizedHandler} from './lib/api';
import {getCopy} from './i18n';
import {IzanagiLogo} from './components/IzanagiLogo';
import {OfflineBanner, PWAInstallButton} from './components/PWAInstallButton';
import {SetupWizard} from './components/SetupWizard';
import {ChatPage} from './pages/ChatPage';
import {ModelsPage} from './pages/ModelsPage';
import {AgentsPage} from './pages/AgentsPage';
import {TeamsPage} from './pages/TeamsPage';
import {TasksPage} from './pages/TasksPage';
import {IntegrationsPage} from './pages/IntegrationsPage';
import {WhatsappPage} from './pages/WhatsappPage';
import {EmailPage} from './pages/EmailPage';
import {SettingsPage} from './pages/SettingsPage';

export default function App() {
  const [page, setPage] = useState<PageId>('chat');
  const [lang, setLang] = useState<Lang>('en');
  const [theme, setTheme] = useState<Theme>('dark');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [boot, setBoot] = useState<BootstrapState | null>(null);
  const [bootReady, setBootReady] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [lockedOut, setLockedOut] = useState(false);
  const [loginPass, setLoginPass] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [loginErr, setLoginErr] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [wsEvent, setWsEvent] = useState<{event: string; payload: unknown; seq: number} | null>(null);

  const t = getCopy(lang);

  const applyTheme = useCallback((next: Theme) => {
    setTheme(next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    try {
      localStorage.setItem('izanagi_theme', next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const applyLang = useCallback((next: Lang) => {
    setLang(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('izanagi_lang', next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      const res = await api<{providers: ProviderInfo[]}>('/api/providers');
      setProviders(res.providers);
    } catch {
      // ignore if locked
    }
  }, []);

  const loadPendingApprovals = useCallback(async () => {
    try {
      const res = await api<{approvals: ApprovalItem[]}>('/api/approvals');
      setPendingApprovals((res.approvals || []).filter((a) => a.status === 'pending').length);
    } catch {
      // ignore if locked
    }
  }, []);

  const bootstrap = useCallback(async () => {
    try {
      const b = await api<BootstrapState>('/api/bootstrap');
      setBoot(b);
      const savedLang = (() => {
        try { return localStorage.getItem('izanagi_lang'); } catch { return null; }
      })();
      const savedTheme = (() => {
        try { return localStorage.getItem('izanagi_theme'); } catch { return null; }
      })();
      applyLang((savedLang === 'ar' || savedLang === 'en' ? savedLang : b.language) as Lang);
      applyTheme((savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : b.theme) as Theme);
      if (b.lockEnabled && !b.authenticated) {
        setLockedOut(true);
      } else {
        setLockedOut(false);
        setShowWizard(!b.onboardingCompleted);
        await Promise.all([loadProviders(), loadPendingApprovals()]);
      }
    } catch {
      // keep safe fallback UI
    } finally {
      setBootReady(true);
    }
  }, [applyLang, applyTheme, loadPendingApprovals, loadProviders]);

  useEffect(() => {
    setUnauthorizedHandler(() => setLockedOut(true));
    bootstrap();
    let seq = 0;
    const closeWs = openIzanagiSocket((event, payload) => {
      seq += 1;
      setWsEvent({event, payload, seq});
    });
    return closeWs;
  }, [bootstrap]);

  useEffect(() => {
    if (!wsEvent) return;
    if (wsEvent.event === 'approval:requested' || wsEvent.event === 'approval:updated') {
      loadPendingApprovals();
    }
  }, [wsEvent, loadPendingApprovals]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        setPaletteQuery('');
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr('');
    try {
      const res = await api<{token: string}>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({password: loginPass, rememberMe}),
      });
      setAuthToken(res.token);
      setLoginPass('');
      setLockedOut(false);
      await Promise.all([loadProviders(), loadPendingApprovals()]);
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : 'Invalid password.');
    }
  };

  const handleLock = async () => {
    await api('/api/auth/logout', {method: 'POST'}).catch(() => {});
    setAuthToken('');
    setLockedOut(true);
  };

  const navItems: Array<{id: PageId; label: string; icon: React.ReactNode}> = [
    {id: 'chat', label: t.nav.chat, icon: <MessageSquare className="h-4 w-4" />},
    {id: 'agents', label: t.nav.agents, icon: <Bot className="h-4 w-4" />},
    {id: 'teams', label: t.nav.teams, icon: <Users className="h-4 w-4" />},
    {id: 'tasks', label: t.nav.tasks, icon: <CalendarClock className="h-4 w-4" />},
    {id: 'models', label: t.nav.models, icon: <Cpu className="h-4 w-4" />},
    {id: 'whatsapp', label: t.nav.whatsapp, icon: <MessageCircle className="h-4 w-4" />},
    {id: 'email', label: t.nav.email, icon: <Mail className="h-4 w-4" />},
    {id: 'integrations', label: t.nav.integrations, icon: <Plug className="h-4 w-4" />},
    {id: 'settings', label: t.nav.settings, icon: <Settings className="h-4 w-4" />},
  ];

  // Wait for bootstrap auth state before mounting pages that call protected APIs
  if (!bootReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d10]">
        <div className="flex items-center gap-3 text-slate-600 dark:text-slate-300">
          <IzanagiLogo className="h-8 w-8" />
          <span className="text-base font-semibold tracking-tight">{t.brand}</span>
        </div>
      </div>
    );
  }

  // Workspace Lock Gate (optional)
  if (lockedOut) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d10] p-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-6 space-y-4">
          <div className="flex items-center gap-3">
            <IzanagiLogo className="h-9 w-9" />
            <div>
              <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.brand}</h1>
              <p className="text-xs text-slate-500">Workspace is locked</p>
            </div>
          </div>
          <input
            type="password"
            value={loginPass}
            onChange={(e) => setLoginPass(e.target.value)}
            placeholder={lang === 'ar' ? 'أدخل كلمة مرور المسؤول' : 'Enter workspace password'}
            className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
          />
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="accent-teal-600"
            />
            <span>{lang === 'ar' ? 'حفظ تسجيل الدخول لمدة 30 يوماً' : 'Keep me signed in (30 days)'}</span>
          </label>
          {loginErr && <p className="text-xs text-rose-600 dark:text-rose-400">{loginErr}</p>}
          <button type="submit" className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 py-2 text-sm font-semibold text-white">
            <Lock className="h-4 w-4" />
            <span>{t.actions.signIn}</span>
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-slate-50 dark:bg-[#090d10] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-e border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b]">
        <div className="flex h-14 items-center gap-2.5 px-4 border-b border-slate-200 dark:border-[#1e2933]">
          <IzanagiLogo className="h-7 w-7 shrink-0" />
          <span className="text-base font-bold tracking-tight whitespace-nowrap shrink-0">{t.brand}</span>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setPage(item.id)}
              className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                page === item.id
                  ? 'bg-slate-100 dark:bg-[#172027] text-teal-700 dark:text-teal-400'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-[#141c22] hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'agents' && pendingApprovals > 0 && (
                <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                  {pendingApprovals}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="border-t border-slate-200 dark:border-[#1e2933] p-3 space-y-2">
          <a
            href="/api/repo-bundle/download"
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
            <span>{t.actions.downloadRepo}</span>
          </a>
          <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
            <a href="https://github.com/Yahyataisse" target="_blank" rel="noopener noreferrer" className="hover:text-teal-600 dark:hover:text-teal-400 truncate">
              kyro dev yahya
            </a>
            <span>MIT</span>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative z-50 flex w-64 flex-col bg-white dark:bg-[#10161b] border-e border-slate-200 dark:border-[#1e2933] h-full">
            <div className="flex h-14 items-center justify-between px-4 border-b border-slate-200 dark:border-[#1e2933]">
              <div className="flex items-center gap-2">
                <IzanagiLogo className="h-7 w-7" />
                <span className="font-bold">{t.brand}</span>
              </div>
              <button type="button" onClick={() => setMobileOpen(false)} className="p-1 text-slate-500">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPage(item.id);
                    setMobileOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm font-medium ${
                    page === item.id
                      ? 'bg-slate-100 dark:bg-[#172027] text-teal-700 dark:text-teal-400'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'agents' && pendingApprovals > 0 && (
                    <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                      {pendingApprovals}
                    </span>
                  )}
                </button>
              ))}
            </nav>
            <div className="border-t border-slate-200 dark:border-[#1e2933] p-3">
              <a
                href="/api/repo-bundle/download"
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                <span>{t.actions.downloadRepo}</span>
              </a>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-4">
          <div className="flex items-center gap-3 min-w-0">
            <button type="button" onClick={() => setMobileOpen(true)} className="md:hidden p-1.5 text-slate-600 dark:text-slate-300" aria-label="Menu">
              <Menu className="h-5 w-5" />
            </button>
            <div className="text-sm font-medium text-slate-500 dark:text-slate-400 truncate">
              <span className="text-slate-900 dark:text-slate-100 font-semibold">{t.nav[page]}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPaletteOpen(true);
                setPaletteQuery('');
              }}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#172027] whitespace-nowrap shrink-0"
              title="Command Palette (Ctrl/Cmd + K)"
            >
              <Command className="h-3 w-3" />
              <span className="font-mono text-[11px]">K</span>
            </button>
            <PWAInstallButton label={t.actions.installApp} />
            <button
              type="button"
              onClick={() => applyLang(lang === 'en' ? 'ar' : 'en')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027] whitespace-nowrap shrink-0"
              aria-label="Toggle language"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{lang === 'en' ? 'العربية' : 'EN'}</span>
            </button>
            <button
              type="button"
              onClick={() => applyTheme(theme === 'dark' ? 'light' : 'dark')}
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#1e2933] p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            {boot?.lockEnabled && (
              <button
                type="button"
                onClick={handleLock}
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#1e2933] p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
                title={t.actions.lock}
              >
                <Lock className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {page === 'chat' && <ChatPage lang={lang} providers={providers} onNavigate={setPage} />}
          {page === 'models' && <ModelsPage lang={lang} />}
          {page === 'agents' && <AgentsPage lang={lang} wsEvent={wsEvent} />}
          {page === 'teams' && <TeamsPage lang={lang} wsEvent={wsEvent} />}
          {page === 'tasks' && <TasksPage lang={lang} onNavigateAgents={() => setPage('agents')} />}
          {page === 'whatsapp' && <WhatsappPage lang={lang} wsEvent={wsEvent} />}
          {page === 'email' && <EmailPage lang={lang} wsEvent={wsEvent} />}
          {page === 'integrations' && <IntegrationsPage lang={lang} wsEvent={wsEvent} onNavigate={setPage} />}
          {page === 'settings' && (
            <SettingsPage
              lang={lang}
              theme={theme}
              lockEnabled={Boolean(boot?.lockEnabled)}
              providers={providers}
              onChangeLang={applyLang}
              onChangeTheme={applyTheme}
              onRefreshProviders={loadProviders}
              onLockChanged={(enabled) => setBoot((b) => (b ? {...b, lockEnabled: enabled} : b))}
              onOpenWizard={() => setShowWizard(true)}
            />
          )}
        </main>
      </div>

      {showWizard && (
        <SetupWizard
          lang={lang}
          theme={theme}
          onChangeLang={applyLang}
          onChangeTheme={applyTheme}
          onComplete={(token, lockEnabled) => {
            if (token) setAuthToken(token);
            setBoot((b) => (b ? {...b, onboardingCompleted: true, lockEnabled: Boolean(lockEnabled)} : b));
            setShowWizard(false);
            loadProviders();
          }}
        />
      )}

      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-20"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-slate-100 dark:border-[#172027] px-3.5 py-2.5">
              <Search className="h-4 w-4 text-slate-400 shrink-0" />
              <input
                autoFocus
                type="text"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder={lang === 'ar' ? 'انتقل إلى صفحة أو نفّذ إجراء...' : 'Jump to a page or run an action...'}
                className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="text-[11px] font-mono text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                ESC
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto p-2 space-y-0.5 text-sm">
              {[
                ...navItems.map((item) => ({
                  id: `nav-${item.id}`,
                  label: item.label,
                  hint: lang === 'ar' ? 'انتقال' : 'Go to',
                  action: () => {
                    setPage(item.id);
                    setPaletteOpen(false);
                  },
                })),
                {
                  id: 'act-theme',
                  label: theme === 'dark' ? (lang === 'ar' ? 'التبديل إلى الوضع الفاتح' : 'Switch to Light Mode') : (lang === 'ar' ? 'التبديل إلى الوضع الداكن' : 'Switch to Dark Mode'),
                  hint: 'Theme',
                  action: () => {
                    applyTheme(theme === 'dark' ? 'light' : 'dark');
                    setPaletteOpen(false);
                  },
                },
                {
                  id: 'act-lang',
                  label: lang === 'en' ? 'Switch to Arabic (RTL)' : 'Switch to English (LTR)',
                  hint: 'Language',
                  action: () => {
                    applyLang(lang === 'en' ? 'ar' : 'en');
                    setPaletteOpen(false);
                  },
                },
                {
                  id: 'act-wizard',
                  label: lang === 'ar' ? 'فتح معالج الإعداد' : 'Open Setup Wizard',
                  hint: 'Onboarding',
                  action: () => {
                    setShowWizard(true);
                    setPaletteOpen(false);
                  },
                },
                {
                  id: 'act-zip',
                  label: t.actions.downloadRepo,
                  hint: 'ZIP',
                  action: () => {
                    window.location.href = '/api/repo-bundle/download';
                    setPaletteOpen(false);
                  },
                },
              ]
                .filter((c) => !paletteQuery.trim() || c.label.toLowerCase().includes(paletteQuery.trim().toLowerCase()))
                .map((cmd) => (
                  <button
                    key={cmd.id}
                    type="button"
                    onClick={cmd.action}
                    className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#172027]"
                  >
                    <span className="truncate">{cmd.label}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">{cmd.hint}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      <OfflineBanner message={t.offline} />
    </div>
  );
}
