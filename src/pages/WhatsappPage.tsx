import {useEffect, useState} from 'react';
import {MessageCircle, Settings2, Sparkles} from 'lucide-react';
import type {Lang, WhatsappStatus} from '../types';
import {api} from '../lib/api';
import {getCopy} from '../i18n';
import {AutoReplyPanel} from '../components/AutoReplyPanel';

interface WhatsappPageProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
}

export function WhatsappPage({lang, wsEvent}: WhatsappPageProps) {
  const ar = lang === 'ar';
  const t = getCopy(lang);
  const [tab, setTab] = useState<'replies' | 'settings'>('replies');
  const [wa, setWa] = useState<WhatsappStatus | null>(null);
  const [waToken, setWaToken] = useState('');
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const loadStatus = async () => {
    try {
      const res = await api<WhatsappStatus>('/api/whatsapp');
      setWa(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to load WhatsApp configuration.');
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const saveWhatsapp = async () => {
    if (!wa) return;
    setErr('');
    setNotice('');
    try {
      const next = await api<WhatsappStatus>('/api/whatsapp', {
        method: 'PUT',
        body: JSON.stringify({...wa, accessToken: waToken || undefined}),
      });
      setWa(next);
      setWaToken('');
      setNotice(ar ? 'تم حفظ إعدادات واتساب بنجاح.' : 'WhatsApp Cloud API configuration saved.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to save WhatsApp settings.');
    }
  };

  const testWhatsapp = async () => {
    setErr('');
    setNotice('');
    try {
      const res = await api<{detail: string}>('/api/whatsapp/test', {
        method: 'POST',
        body: JSON.stringify({message: 'Izanagi WhatsApp connection test.'}),
      });
      setNotice(res.detail);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'WhatsApp test send failed.');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <MessageCircle className="h-5 w-5 text-teal-600 dark:text-teal-400 shrink-0" />
              <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
                {ar ? 'إدارة ردود واتساب' : 'WhatsApp Replies Studio'}
              </h1>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {ar
                ? 'أنشئ قوالب ردود جاهزة أو عيّن نموذجاً أو وكيلاً للرد على رسائل واتساب الواردة مع طابور مراجعة وموافقة.'
                : 'Manage WhatsApp Business auto-replies using admin templates, installed models, or assigned agents with approval controls.'}
            </p>
          </div>
          {wa && (
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span className={wa.enabled ? 'text-emerald-700 dark:text-emerald-400 font-medium' : ''}>
                {wa.enabled ? (ar ? 'مفعّل' : 'Enabled') : ar ? 'غير مفعّل' : 'Disabled'}
              </span>
              <span className="mx-2">·</span>
              <span className={wa.windowOpen ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}>
                {wa.windowOpen
                  ? ar
                    ? `نافذة 24 ساعة مفتوحة (${wa.windowRemainingHours}س)`
                    : `24h window open (${wa.windowRemainingHours}h left)`
                  : ar
                    ? 'قالب معتمد مطلوب خارج نافذة 24 ساعة'
                    : 'Template required outside 24h window'}
              </span>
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
            <span>{ar ? 'إعدادات Cloud API' : 'Cloud API Settings'}</span>
          </button>
        </div>

        {notice && <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">{notice}</div>}
        {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">{err}</div>}

        {tab === 'replies' && <AutoReplyPanel lang={lang} wsEvent={wsEvent} channelFilter="whatsapp" />}

        {tab === 'settings' && wa && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">WhatsApp Business Cloud API</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {ar
                  ? 'أدخل بيانات Meta Cloud API ورمز التحقق من Webhook لاستقبال رسائل واتساب والرد عليها.'
                  : 'Connect your Meta Cloud API credentials and webhook verify token for live WhatsApp delivery.'}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={wa.phoneNumberId} onChange={(e) => setWa({...wa, phoneNumberId: e.target.value})} placeholder="Meta Phone Number ID" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.recipientPhone} onChange={(e) => setWa({...wa, recipientPhone: e.target.value})} placeholder="Default recipient phone (E.164)" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.approvedTemplateName} onChange={(e) => setWa({...wa, approvedTemplateName: e.target.value})} placeholder="Approved template name" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.approvedTemplateLang} onChange={(e) => setWa({...wa, approvedTemplateLang: e.target.value})} placeholder="Template language (e.g. en_US)" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input type="password" value={waToken} onChange={(e) => setWaToken(e.target.value)} placeholder={wa.hasToken ? 'Access token saved (paste to replace)' : 'Permanent Cloud API access token'} className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
              <input value={wa.webhookVerifyToken} onChange={(e) => setWa({...wa, webhookVerifyToken: e.target.value})} placeholder="Webhook Verify Token (GET/POST /api/webhooks/whatsapp)" className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input type="checkbox" checked={wa.enabled} onChange={(e) => setWa({...wa, enabled: e.target.checked})} className="accent-teal-600" />
                <span>{ar ? 'تفعيل تكامل والرد على واتساب' : 'Enable WhatsApp integration & replies'}</span>
              </label>
              <div className="flex gap-2">
                <button type="button" onClick={testWhatsapp} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-2 text-xs font-medium">
                  {t.actions.test}
                </button>
                <button type="button" onClick={saveWhatsapp} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white">
                  {t.actions.save}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
