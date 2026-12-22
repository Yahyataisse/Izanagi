import {useEffect, useState} from 'react';
import {ExternalLink, Mic, PhoneCall, Plus, RefreshCw, Send, Trash2} from 'lucide-react';
import type {EmailStatus, Lang, McpServer, PageId, TelegramLogEntry, TelegramStatus, WhatsappStatus} from '../types';
import {api, formatTime} from '../lib/api';
import {getCopy} from '../i18n';
import {AutoReplyPanel} from '../components/AutoReplyPanel';

interface IntegrationsPageProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
  onNavigate?: (page: PageId) => void;
}

export function IntegrationsPage({lang, wsEvent, onNavigate}: IntegrationsPageProps) {
  const t = getCopy(lang);
  const [tab, setTab] = useState<'telegram' | 'whatsapp' | 'email' | 'autoreply' | 'mcp' | 'telephony'>('telegram');
  const [tg, setTg] = useState<TelegramStatus | null>(null);
  const [tgLogs, setTgLogs] = useState<TelegramLogEntry[]>([]);
  const [confirmClearTgLogs, setConfirmClearTgLogs] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [wa, setWa] = useState<WhatsappStatus | null>(null);
  const [waToken, setWaToken] = useState('');
  const [em, setEm] = useState<EmailStatus | null>(null);
  const [emPass, setEmPass] = useState('');
  const [emWebhookSecret, setEmWebhookSecret] = useState('');
  const [emTestTo, setEmTestTo] = useState('');
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [newMcp, setNewMcp] = useState({name: '', transport: 'http', endpoint: ''});
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const loadTgLogs = async () => {
    try {
      const res = await api<{logs: TelegramLogEntry[]}>('/api/telegram/logs');
      setTgLogs(res.logs || []);
    } catch {
      // ignore
    }
  };

  const loadAll = async () => {
    const [tgRes, waRes, emRes, mcpRes, logsRes] = await Promise.all([
      api<TelegramStatus>('/api/telegram'),
      api<WhatsappStatus>('/api/whatsapp'),
      api<EmailStatus>('/api/email'),
      api<{servers: McpServer[]}>('/api/mcp'),
      api<{logs: TelegramLogEntry[]}>('/api/telegram/logs'),
    ]);
    setTg(tgRes);
    setWa(waRes);
    setEm(emRes);
    setMcpServers(mcpRes.servers);
    setTgLogs(logsRes.logs || []);
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!wsEvent) return;
    if (wsEvent.event === 'telegram:status') {
      setTg(wsEvent.payload as TelegramStatus);
    } else if (wsEvent.event === 'telegram:log') {
      const entry = wsEvent.payload as TelegramLogEntry;
      setTgLogs((prev) => (prev.some((l) => l.id === entry.id) ? prev : [entry, ...prev].slice(0, 80)));
    }
  }, [wsEvent]);

  const saveToken = async () => {
    setErr('');
    setNotice('');
    try {
      const res = await api<{botUsername: string; status: TelegramStatus}>('/api/telegram/token', {
        method: 'POST',
        body: JSON.stringify({token: botToken}),
      });
      setBotToken('');
      setTg(res.status);
      setNotice(`Connected to @${res.botUsername}. Send the pairing code to your bot on Telegram.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to validate token.');
    }
  };

  const togglePolling = async (enabled: boolean) => {
    setErr('');
    try {
      const status = await api<TelegramStatus>('/api/telegram/polling', {
        method: 'POST',
        body: JSON.stringify({enabled}),
      });
      setTg(status);
      setNotice(enabled ? 'Long polling started (no public IP required).' : 'Long polling stopped.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Polling failed.');
    }
  };

  const regenCode = async () => {
    await api('/api/telegram/pairing-code', {method: 'POST'});
    loadAll();
  };

  const unpair = async (id: string) => {
    const status = await api<TelegramStatus>(`/api/telegram/paired/${id}`, {method: 'DELETE'});
    setTg(status);
  };

  const sendTgTest = async (urgent: boolean) => {
    setErr('');
    try {
      await api('/api/telegram/test', {
        method: 'POST',
        body: JSON.stringify({urgent, message: urgent ? 'Urgent check-in requested via "call me" fallback.' : 'Izanagi Telegram control is connected.'}),
      });
      setNotice(urgent ? 'Urgent alert sent to paired users.' : 'Test message sent.');
      loadTgLogs();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Test failed.');
    }
  };

  const toggleVoiceReply = async () => {
    if (!tg) return;
    setErr('');
    try {
      const next = await api<TelegramStatus>('/api/telegram/voice-reply', {
        method: 'POST',
        body: JSON.stringify({enabled: !tg.voiceReplyEnabled}),
      });
      setTg(next);
      setNotice(
        next.voiceReplyEnabled
          ? 'Voice-note replies enabled (uses local Piper TTS when Voice service is running).'
          : 'Voice-note replies disabled.'
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to update voice-reply setting.');
    }
  };

  const clearLogs = async () => {
    await api('/api/telegram/logs', {method: 'DELETE'});
    setTgLogs([]);
    setConfirmClearTgLogs(false);
  };

  const deleteSingleTgLog = async (id: string) => {
    await api(`/api/telegram/logs/${encodeURIComponent(id)}`, {method: 'DELETE'});
    setTgLogs((prev) => prev.filter((l) => l.id !== id));
  };

  const saveWhatsapp = async () => {
    if (!wa) return;
    setErr('');
    const next = await api<WhatsappStatus>('/api/whatsapp', {
      method: 'PUT',
      body: JSON.stringify({...wa, accessToken: waToken || undefined}),
    });
    setWa(next);
    setWaToken('');
    setNotice('WhatsApp Cloud API configuration saved.');
  };

  const syncTgCommands = async () => {
    setErr('');
    const res = await api<{ok: boolean}>('/api/telegram/sync-commands', {method: 'POST'});
    setNotice(
      res.ok
        ? lang === 'ar'
          ? 'تم تسجيل قائمة أوامر (/) في تلغرام بنجاح.'
          : 'Registered native / commands menu with Telegram.'
        : lang === 'ar'
          ? 'تعذر تحديث قائمة الأوامر — تأكد من حفظ التوكن.'
          : 'Unable to sync commands — make sure a bot token is saved.'
    );
  };

  const saveEmail = async () => {
    if (!em) return;
    setErr('');
    setNotice('');
    try {
      const next = await api<EmailStatus>('/api/email', {
        method: 'PUT',
        body: JSON.stringify({
          ...em,
          smtpPass: emPass || undefined,
          webhookSecret: emWebhookSecret || undefined,
        }),
      });
      setEm(next);
      setEmPass('');
      setEmWebhookSecret('');
      setNotice(lang === 'ar' ? 'تم حفظ إعدادات البريد الإلكتروني (SMTP).' : 'Email SMTP configuration saved.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to save email settings.');
    }
  };

  const testEmail = async () => {
    if (!emTestTo.trim()) return;
    setErr('');
    setNotice('');
    try {
      const res = await api<{detail: string}>('/api/email/test', {
        method: 'POST',
        body: JSON.stringify({to: emTestTo.trim()}),
      });
      setNotice(res.detail);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Test email failed.');
    }
  };

  const testWhatsapp = async () => {
    setErr('');
    try {
      const res = await api<{detail: string}>('/api/whatsapp/test', {method: 'POST', body: JSON.stringify({message: 'Izanagi task notification test.'})});
      setNotice(res.detail);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'WhatsApp send failed.');
    }
  };

  const addMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMcp.name.trim() || !newMcp.endpoint.trim()) return;
    await api('/api/mcp', {method: 'POST', body: JSON.stringify(newMcp)});
    setNewMcp({name: '', transport: 'http', endpoint: ''});
    loadAll();
  };

  const deleteMcp = async (id: string) => {
    await api(`/api/mcp/${id}`, {method: 'DELETE'});
    loadAll();
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.integrations.title}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.integrations.subtitle}</p>
        </div>

        {/* Segmented tabs */}
        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-200/70 dark:bg-[#10161b] p-1 border border-slate-200 dark:border-[#1e2933]">
          {(['telegram', 'whatsapp', 'email', 'autoreply', 'mcp', 'telephony'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setNotice('');
                setErr('');
              }}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === k
                  ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {k === 'telegram'
                ? t.integrations.telegramTab
                : k === 'whatsapp'
                  ? t.integrations.whatsappTab
                  : k === 'email'
                    ? lang === 'ar' ? 'الإيميل (SMTP)' : 'Email'
                    : k === 'autoreply'
                      ? lang === 'ar' ? 'الرد التلقائي' : 'Auto-Reply'
                      : k === 'mcp'
                        ? t.integrations.mcpTab
                        : t.integrations.telephonyTab}
            </button>
          ))}
        </div>

        {notice && <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">{notice}</div>}
        {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">{err}</div>}

        {tab === 'telegram' && tg && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Telegram Bot Control (Long Polling)</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Uses official <code className="font-mono">getUpdates</code> long polling — no public IP or webhook required.
                  </p>
                </div>
                <span className={`text-xs font-medium ${tg.pollingActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'}`}>
                  {tg.pollingActive ? 'Polling active' : 'Polling stopped'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={tg.hasToken ? `Saved (@${tg.botUsername}) — paste to replace token` : 'Paste @BotFather token (encrypted at rest)'}
                  className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
                <button type="button" onClick={saveToken} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0">
                  {t.actions.save}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => togglePolling(!tg.pollingActive)}
                  disabled={!tg.hasToken}
                  className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#172027] disabled:opacity-40"
                >
                  {tg.pollingActive ? 'Stop Long Polling' : 'Start Long Polling'}
                </button>
                <button
                  type="button"
                  onClick={() => sendTgTest(false)}
                  disabled={tg.pairedUsers.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" /> Test Message
                </button>
                <button
                  type="button"
                  onClick={() => sendTgTest(true)}
                  disabled={tg.pairedUsers.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3.5 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 disabled:opacity-40"
                >
                  <PhoneCall className="h-3.5 w-3.5" /> Urgent "Call Me" Alert
                </button>
                <button
                  type="button"
                  onClick={toggleVoiceReply}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors ${
                    tg.voiceReplyEnabled
                      ? 'border-teal-600/50 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-[#1e2933] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#172027]'
                  }`}
                >
                  <Mic className="h-3.5 w-3.5" />
                  <span>Voice-Note Replies: {tg.voiceReplyEnabled ? 'On' : 'Off'}</span>
                </button>
                <button
                  type="button"
                  onClick={syncTgCommands}
                  disabled={!tg.hasToken}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'تحديث أوامر /' : 'Sync / Commands'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                {lang === 'ar'
                  ? 'الرسائل العادية تتحدث مباشرة مع النموذج النشط بسجل محادثة متكامل؛ قائمة الأوامر تظهر فقط عند كتابة الرمز / في تلغرام.'
                  : 'Plain messages chat directly with the active model (with persistent history); controls and menus appear only when you type / in Telegram.'}
              </p>
              {tg.lastPollError && <p className="text-xs text-rose-600 dark:text-rose-400 font-mono">{tg.lastPollError}</p>}
            </section>

            <section className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">One-Time Pairing Code</h3>
                  <button type="button" onClick={regenCode} className="inline-flex items-center gap-1 text-xs text-teal-700 dark:text-teal-400">
                    <RefreshCw className="h-3 w-3" /> Regenerate
                  </button>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] py-4 text-center font-mono text-3xl font-semibold tracking-[0.25em] text-slate-900 dark:text-slate-100 tabular-nums">
                  {tg.pairingCode || '------'}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Open your bot in Telegram and send this 6-digit code. Only paired Telegram user IDs can control Izanagi.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Paired Users ({tg.pairedUsers.length})</h3>
                <div className="divide-y divide-slate-100 dark:divide-[#172027]">
                  {tg.pairedUsers.length === 0 && (
                    <p className="py-4 text-xs text-slate-400">No paired accounts yet.</p>
                  )}
                  {tg.pairedUsers.map((u) => (
                    <div key={u.telegram_user_id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {u.first_name || u.username || u.telegram_user_id}
                        </div>
                        <div className="font-mono text-[11px] text-slate-400">
                          ID {u.telegram_user_id} · {formatTime(u.paired_at)}
                        </div>
                      </div>
                      <button type="button" onClick={() => unpair(u.telegram_user_id)} className="text-slate-400 hover:text-rose-500">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Live Telegram Activity Log */}
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Live Message Log ({tgLogs.length})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Streams inbound phone messages and outbound bot replies, approvals, and alerts in real time.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={loadTgLogs}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
                  >
                    <RefreshCw className="h-3 w-3" /> {lang === 'ar' ? 'تحديث' : 'Refresh'}
                  </button>
                  {confirmClearTgLogs ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={clearLogs}
                        className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1.5 text-xs font-semibold text-white"
                      >
                        {lang === 'ar' ? 'تأكيد مسح الكل' : 'Confirm clear'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearTgLogs(false)}
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-500"
                      >
                        {t.actions.cancel}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearTgLogs(true)}
                      disabled={tgLogs.length === 0}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-rose-600 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" /> {lang === 'ar' ? 'مسح الكل' : 'Clear all'}
                    </button>
                  )}
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#172027] max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10]">
                {tgLogs.length === 0 && (
                  <p className="p-4 text-center text-xs text-slate-400">
                    No Telegram activity logged yet. Pair a bot or send a test alert above to see live events.
                  </p>
                )}
                {tgLogs.map((entry) => (
                  <div key={entry.id} className="px-3.5 py-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono min-w-0 truncate">
                        <span
                          className={
                            entry.direction === 'in'
                              ? 'font-semibold text-teal-700 dark:text-teal-400'
                              : 'font-semibold text-slate-700 dark:text-slate-200'
                          }
                        >
                          {entry.direction === 'in' ? 'IN' : 'OUT'}
                        </span>
                        {' · '}
                        {entry.sender}
                        {' · '}
                        {entry.kind}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="tabular-nums">{formatTime(entry.created_at)}</span>
                        <button
                          type="button"
                          onClick={() => deleteSingleTgLog(entry.id)}
                          className="text-slate-400 hover:text-rose-500 transition-colors"
                          aria-label={t.actions.delete}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-slate-800 dark:text-slate-100 leading-relaxed">
                      {entry.text}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === 'whatsapp' && wa && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">WhatsApp Business Cloud API</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Respects Meta messaging rules: free-form messages only inside the 24-hour customer service window; approved templates outside it.
                </p>
              </div>
              <span className={`text-xs font-medium ${wa.windowOpen ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                {wa.windowOpen ? `24h window open (${wa.windowRemainingHours}h left)` : '24h window closed — template required'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={wa.phoneNumberId} onChange={(e) => setWa({...wa, phoneNumberId: e.target.value})} placeholder="Meta Phone Number ID" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.recipientPhone} onChange={(e) => setWa({...wa, recipientPhone: e.target.value})} placeholder="Recipient phone (E.164 digits)" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.approvedTemplateName} onChange={(e) => setWa({...wa, approvedTemplateName: e.target.value})} placeholder="Approved template name" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={waToken} onChange={(e) => setWaToken(e.target.value)} placeholder={wa.hasToken ? 'Token saved (paste to replace)' : 'Permanent Cloud API access token'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.webhookVerifyToken} onChange={(e) => setWa({...wa, webhookVerifyToken: e.target.value})} placeholder="Meta Webhook Verify Token (for /api/webhooks/whatsapp)" className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Inbound webhook: <code className="font-mono">/api/webhooks/whatsapp</code>
              </p>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('whatsapp')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-700 dark:text-teal-300 hover:bg-teal-500/20"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'فتح صفحة ردود واتساب الكاملة' : 'Open WhatsApp Replies Page'}</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={wa.enabled} onChange={(e) => setWa({...wa, enabled: e.target.checked})} />
                <span>Enable WhatsApp integration & replies</span>
              </label>
              <div className="flex gap-2">
                <button type="button" onClick={testWhatsapp} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium">{t.actions.test}</button>
                <button type="button" onClick={saveWhatsapp} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white">{t.actions.save}</button>
              </div>
            </div>
          </section>
        )}

        {tab === 'email' && em && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'ar' ? 'إعدادات البريد الإلكتروني (SMTP)' : 'Email SMTP Configuration'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'أضف بيانات SMTP لإرسال ردود تلقائية أو معتمدة على الإيميل (مثل Gmail App Password أو أي خادم SMTP).'
                  : 'Connect any SMTP server (e.g. Gmail App Password, Outlook, or custom host) to send template, model, or agent email replies.'}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={em.senderName} onChange={(e) => setEm({...em, senderName: e.target.value})} placeholder={lang === 'ar' ? 'اسم المرسل' : 'Sender name'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <input type="email" value={em.fromEmail} onChange={(e) => setEm({...em, fromEmail: e.target.value})} placeholder="you@gmail.com" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={em.smtpHost} onChange={(e) => setEm({...em, smtpHost: e.target.value})} placeholder="smtp.gmail.com" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <div className="flex gap-2">
                <input type="number" value={em.smtpPort} onChange={(e) => setEm({...em, smtpPort: Number(e.target.value)})} placeholder="587" className="w-28 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100" />
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={em.smtpSecure} onChange={(e) => setEm({...em, smtpSecure: e.target.checked})} />
                  <span>SSL/TLS (465)</span>
                </label>
              </div>
              <input value={em.smtpUser} onChange={(e) => setEm({...em, smtpUser: e.target.value})} placeholder="SMTP username" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={emPass} onChange={(e) => setEmPass(e.target.value)} placeholder={em.hasSmtpPass ? 'Password saved (paste to replace)' : 'SMTP password / App Password'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={emWebhookSecret} onChange={(e) => setEmWebhookSecret(e.target.value)} placeholder={em.hasWebhookSecret ? 'Webhook secret saved (paste to replace)' : 'Optional inbound webhook secret (x-webhook-secret)'} className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Inbound email webhook: <code className="font-mono">POST /api/webhooks/email</code> ({'{from, subject, text}'})
              </p>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('email')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-700 dark:text-teal-300 hover:bg-teal-500/20"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'فتح صفحة ردود الإيميل الكاملة' : 'Open Email Replies Page'}</span>
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={em.enabled} onChange={(e) => setEm({...em, enabled: e.target.checked})} />
                <span>{lang === 'ar' ? 'تفعيل إرسال البريد الإلكتروني' : 'Enable Email SMTP'}</span>
              </label>
              <button type="button" onClick={saveEmail} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white">
                {t.actions.save}
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 border-t border-slate-100 dark:border-[#172027] pt-3">
              <input type="email" value={emTestTo} onChange={(e) => setEmTestTo(e.target.value)} placeholder={lang === 'ar' ? 'أرسل إيميل اختبار إلى...' : 'Send test email to...'} className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100" />
              <button type="button" onClick={testEmail} disabled={!emTestTo.trim()} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium disabled:opacity-40">
                {t.actions.test}
              </button>
            </div>
          </section>
        )}

        {tab === 'autoreply' && (
          <div className="space-y-4">
            {onNavigate && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('whatsapp')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-teal-500/50"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                  <span>{lang === 'ar' ? 'صفحة واتساب المخصّصة' : 'Dedicated WhatsApp Page'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('email')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-teal-500/50"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                  <span>{lang === 'ar' ? 'صفحة الإيميل المخصّصة' : 'Dedicated Email Page'}</span>
                </button>
              </div>
            )}
            <AutoReplyPanel lang={lang} wsEvent={wsEvent} />
          </div>
        )}

        {tab === 'mcp' && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">MCP Server Plugins</h2>
            <form onSubmit={addMcp} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input value={newMcp.name} onChange={(e) => setNewMcp({...newMcp, name: e.target.value})} placeholder="Server name" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
              <select value={newMcp.transport} onChange={(e) => setNewMcp({...newMcp, transport: e.target.value})} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100">
                <option value="http">HTTP / SSE</option>
                <option value="stdio">stdio (Docker)</option>
              </select>
              <input value={newMcp.endpoint} onChange={(e) => setNewMcp({...newMcp, endpoint: e.target.value})} placeholder="http://localhost:8099/mcp" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100" />
              <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white">
                <Plus className="h-3.5 w-3.5" /> Add MCP
              </button>
            </form>
            <div className="divide-y divide-slate-100 dark:divide-[#172027]">
              {mcpServers.length === 0 && <p className="py-4 text-xs text-slate-400">No MCP plugin servers registered.</p>}
              {mcpServers.map((s) => (
                <div key={s.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{s.name}</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="font-mono text-slate-500">{s.transport} · {s.endpoint}</span>
                  </div>
                  <button type="button" onClick={() => deleteMcp(s.id)} className="text-slate-400 hover:text-rose-500">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'telephony' && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Telephony Plugin Boundary</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Telegram bots cannot place native phone calls. Inside Izanagi, saying <strong>&ldquo;call me&rdquo;</strong> triggers an urgent priority Telegram alert (with voice-note reply in Docker Compose deployments). Real PSTN calling is isolated as an optional external telephony plugin.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
