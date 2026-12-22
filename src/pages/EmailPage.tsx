import {useEffect, useState} from 'react';
import {Mail, Settings2, Sparkles} from 'lucide-react';
import type {EmailStatus, Lang} from '../types';
import {api} from '../lib/api';
import {getCopy} from '../i18n';
import {AutoReplyPanel} from '../components/AutoReplyPanel';

interface EmailPageProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
}

export function EmailPage({lang, wsEvent}: EmailPageProps) {
  const ar = lang === 'ar';
  const t = getCopy(lang);
  const [tab, setTab] = useState<'replies' | 'settings'>('replies');
  const [em, setEm] = useState<EmailStatus | null>(null);
  const [emPass, setEmPass] = useState('');
  const [emWebhookSecret, setEmWebhookSecret] = useState('');
  const [emTestTo, setEmTestTo] = useState('');
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const loadStatus = async () => {
    try {
      const res = await api<EmailStatus>('/api/email');
      setEm(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to load email configuration.');
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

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
      setNotice(ar ? 'تم حفظ إعدادات البريد الإلكتروني (SMTP) بنجاح.' : 'Email SMTP configuration saved.');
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

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <Mail className="h-5 w-5 text-teal-600 dark:text-teal-400 shrink-0" />
              <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
                {ar ? 'إدارة ردود الإيميل (SMTP)' : 'Email Replies Studio'}
              </h1>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {ar
                ? 'أدر ردود البريد الإلكتروني عبر قوالب جاهزة أو نموذج مثبّت أو وكيل مخصّص مع طابور مراجعة وموافقة قبل الإرسال.'
                : 'Manage SMTP email auto-replies using admin templates, installed models, or assigned agents with human-in-the-loop approval.'}
            </p>
          </div>
          {em && (
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span className={em.enabled ? 'text-emerald-700 dark:text-emerald-400 font-medium' : ''}>
                {em.enabled ? (ar ? 'مفعّل' : 'Enabled') : ar ? 'غير مفعّل' : 'Disabled'}
              </span>
              {em.smtpHost && (
                <>
                  <span className="mx-2">·</span>
                  <span className="font-mono">{em.smtpHost}:{em.smtpPort}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-200/70 dark:bg-[#10161b] p-1 border border-slate-200 dark:border-[#1e2933]">
          <button
            type="button"
            onClick={() => {
              setTab('replies');
              setNotice('');
              setErr('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'replies'
                ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{ar ? 'القواعد وطابور الردود' : 'Rules & Reply Queue'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('settings');
              setNotice('');
              setErr('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'settings'
                ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span>{ar ? 'إعدادات SMTP والاختبار' : 'SMTP Settings & Test'}</span>
          </button>
        </div>

        {notice && <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">{notice}</div>}
        {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">{err}</div>}

        {tab === 'replies' && <AutoReplyPanel lang={lang} wsEvent={wsEvent} channelFilter="email" />}

        {tab === 'settings' && em && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {ar ? 'إعدادات البريد الإلكتروني (SMTP)' : 'SMTP Configuration'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {ar
                  ? 'اتصل بـ Gmail App Password أو Outlook أو أي خادم SMTP لإرسال الردود التلقائية أو المعتمدة.'
                  : 'Connect Gmail App Password, Outlook, or any custom SMTP host (SSL/TLS port 465 or STARTTLS port 587).'}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={em.senderName} onChange={(e) => setEm({...em, senderName: e.target.value})} placeholder={ar ? 'اسم المرسل' : 'Sender name'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <input type="email" value={em.fromEmail} onChange={(e) => setEm({...em, fromEmail: e.target.value})} placeholder="you@gmail.com" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={em.smtpHost} onChange={(e) => setEm({...em, smtpHost: e.target.value})} placeholder="smtp.gmail.com" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <div className="flex flex-wrap items-center gap-2">
                <input type="number" value={em.smtpPort} onChange={(e) => setEm({...em, smtpPort: Number(e.target.value)})} placeholder="587" className="w-28 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100" />
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={em.smtpSecure} onChange={(e) => setEm({...em, smtpSecure: e.target.checked})} className="accent-teal-600" />
                  <span>SSL/TLS (465)</span>
                </label>
              </div>
              <input value={em.smtpUser} onChange={(e) => setEm({...em, smtpUser: e.target.value})} placeholder="SMTP username" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={emPass} onChange={(e) => setEmPass(e.target.value)} placeholder={em.hasSmtpPass ? 'Password saved (paste to replace)' : 'SMTP password / App Password'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={emWebhookSecret} onChange={(e) => setEmWebhookSecret(e.target.value)} placeholder={em.hasWebhookSecret ? 'Webhook secret saved (paste to replace)' : 'Optional inbound webhook secret (x-webhook-secret)'} className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {ar ? 'نقطة استقبال الإيميلات:' : 'Inbound webhook:'} <code className="font-mono">POST /api/webhooks/email</code> ({'{from, subject, text}'})
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input type="checkbox" checked={em.enabled} onChange={(e) => setEm({...em, enabled: e.target.checked})} className="accent-teal-600" />
                <span>{ar ? 'تفعيل إرسال البريد الإلكتروني' : 'Enable Email SMTP'}</span>
              </label>
              <button type="button" onClick={saveEmail} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white">
                {t.actions.save}
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 border-t border-slate-100 dark:border-[#172027] pt-3">
              <input type="email" value={emTestTo} onChange={(e) => setEmTestTo(e.target.value)} placeholder={ar ? 'أرسل إيميل اختبار إلى...' : 'Send test email to...'} className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100" />
              <button type="button" onClick={testEmail} disabled={!emTestTo.trim()} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium disabled:opacity-40">
                {t.actions.test}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
