import {useEffect, useState} from 'react';
import {Check, Pencil, Plus, RefreshCw, Send, Trash2, X} from 'lucide-react';
import type {Agent, AutoReplyRule, Lang, ReplyLogEntry} from '../types';
import {api, formatTime} from '../lib/api';
import {decodeModelChoice, encodeModelChoice, fetchModelChoices, type ModelChoice} from '../lib/models';

interface AutoReplyPanelProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
  channelFilter?: 'whatsapp' | 'email';
}

const PLACEHOLDERS = ['{{sender}}', '{{message}}', '{{subject}}', '{{date}}'];

export function AutoReplyPanel({lang, wsEvent, channelFilter}: AutoReplyPanelProps) {
  const ar = lang === 'ar';
  const defaultChannel: 'whatsapp' | 'email' = channelFilter || 'whatsapp';
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [logs, setLogs] = useState<ReplyLogEntry[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [modelChoices, setModelChoices] = useState<ModelChoice[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [form, setForm] = useState({
    channel: defaultChannel,
    name: '',
    matchKeyword: '',
    replyMode: 'template' as 'template' | 'model' | 'agent',
    templateText: ar
      ? 'مرحباً {{sender}}، تم استلام رسالتك وسيتم الرد عليك قريباً.'
      : 'Hello {{sender}}, we received your message and will follow up shortly.',
    providerId: 'ollama',
    modelId: '',
    agentId: '',
    requireApproval: true,
    enabled: true,
  });
  const [sim, setSim] = useState({
    channel: defaultChannel,
    sender: defaultChannel === 'email' ? 'client@example.com' : '212600000000',
    subject: '',
    text: ar ? 'السلام عليكم، كم سعر الخدمة؟' : 'Hello, can you share pricing details?',
    sendLive: false,
  });
  const [simBusy, setSimBusy] = useState(false);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const loadAll = async () => {
    try {
      const logUrl = channelFilter ? `/api/auto-reply/logs?channel=${channelFilter}` : '/api/auto-reply/logs';
      const [rRes, lRes, aRes, choices] = await Promise.all([
        api<{rules: AutoReplyRule[]}>('/api/auto-reply/rules'),
        api<{logs: ReplyLogEntry[]}>(logUrl),
        api<{agents: Agent[]}>('/api/agents'),
        fetchModelChoices(),
      ]);
      const nextRules = (rRes.rules || []).filter((r) => !channelFilter || r.channel === channelFilter);
      setRules(nextRules);
      setLogs((lRes.logs || []).filter((l) => !channelFilter || l.channel === channelFilter));
      setAgents(aRes.agents || []);
      setModelChoices(choices);
      setForm((prev) => ({
        ...prev,
        channel: channelFilter || prev.channel,
        providerId: prev.modelId ? prev.providerId : choices[0]?.providerId || 'ollama',
        modelId: prev.modelId || choices[0]?.modelId || '',
        agentId: prev.agentId || aRes.agents[0]?.id || '',
      }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to load auto-reply data.');
    }
  };

  useEffect(() => {
    loadAll();
  }, [channelFilter]);

  useEffect(() => {
    if (!wsEvent) return;
    if (wsEvent.event === 'autoreply:rules') {
      const incoming = wsEvent.payload as AutoReplyRule[];
      setRules(incoming.filter((r) => !channelFilter || r.channel === channelFilter));
    } else if (wsEvent.event === 'autoreply:log') {
      const entry = wsEvent.payload as ReplyLogEntry;
      if (channelFilter && entry.channel !== channelFilter) return;
      setLogs((prev) => {
        const idx = prev.findIndex((x) => x.id === entry.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = entry;
          return copy;
        }
        return [entry, ...prev].slice(0, 80);
      });
    }
  }, [wsEvent, channelFilter]);

  const resetForm = () => {
    setEditingId(null);
    setForm({
      channel: defaultChannel,
      name: '',
      matchKeyword: '',
      replyMode: 'template',
      templateText: ar
        ? 'مرحباً {{sender}}، تم استلام رسالتك وسيتم الرد عليك قريباً.'
        : 'Hello {{sender}}, we received your message and will follow up shortly.',
      providerId: modelChoices[0]?.providerId || 'ollama',
      modelId: modelChoices[0]?.modelId || '',
      agentId: agents[0]?.id || '',
      requireApproval: true,
      enabled: true,
    });
  };

  const saveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setErr('');
    setNotice('');
    try {
      const path = editingId ? `/api/auto-reply/rules/${editingId}` : '/api/auto-reply/rules';
      await api(path, {
        method: editingId ? 'PUT' : 'POST',
        body: JSON.stringify(form),
      });
      setNotice(ar ? 'تم حفظ قاعدة الرد بنجاح.' : 'Auto-reply rule saved.');
      resetForm();
      await loadAll();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Unable to save rule.');
    }
  };

  const editRule = (rule: AutoReplyRule) => {
    setEditingId(rule.id);
    setForm({
      channel: rule.channel,
      name: rule.name,
      matchKeyword: rule.match_keyword,
      replyMode: rule.reply_mode,
      templateText: rule.template_text,
      providerId: rule.provider_id || 'ollama',
      modelId: rule.model_id || modelChoices[0]?.modelId || '',
      agentId: rule.agent_id || agents[0]?.id || '',
      requireApproval: rule.require_approval !== 0,
      enabled: rule.enabled !== 0,
    });
    setNotice('');
    setErr('');
  };

  const toggleRule = async (rule: AutoReplyRule) => {
    await api(`/api/auto-reply/rules/${rule.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        channel: rule.channel,
        name: rule.name,
        matchKeyword: rule.match_keyword,
        replyMode: rule.reply_mode,
        templateText: rule.template_text,
        providerId: rule.provider_id,
        modelId: rule.model_id,
        agentId: rule.agent_id,
        requireApproval: rule.require_approval !== 0,
        enabled: rule.enabled === 0,
      }),
    });
    loadAll();
  };

  const deleteRule = async (id: string) => {
    await api(`/api/auto-reply/rules/${id}`, {method: 'DELETE'});
    if (editingId === id) resetForm();
    loadAll();
  };

  const runSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sim.text.trim()) return;
    setSimBusy(true);
    setErr('');
    setNotice('');
    try {
      const res = await api<{log: ReplyLogEntry}>('/api/auto-reply/simulate', {
        method: 'POST',
        body: JSON.stringify(sim),
      });
      setNotice(
        res.log.status === 'failed'
          ? res.log.error_text || (ar ? 'فشل توليد الرد.' : 'Reply failed.')
          : ar
            ? `تم إنشاء الرد (${res.log.status}).`
            : `Reply generated (${res.log.status}).`
      );
      await loadAll();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Simulation failed.');
    } finally {
      setSimBusy(false);
    }
  };

  const approveLog = async (entry: ReplyLogEntry) => {
    setErr('');
    setNotice('');
    try {
      const text = draftEdits[entry.id] ?? entry.reply_text;
      await api(`/api/auto-reply/logs/${entry.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({replyText: text}),
      });
      setNotice(ar ? 'تم اعتماد وإرسال الرد.' : 'Reply approved and sent.');
      await loadAll();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Send failed.');
    }
  };

  const rejectLog = async (id: string) => {
    await api(`/api/auto-reply/logs/${id}/reject`, {method: 'POST'});
    await loadAll();
  };

  const deleteLogEntry = async (id: string) => {
    await api(`/api/auto-reply/logs/${id}`, {method: 'DELETE'});
    setLogs((prev) => prev.filter((l) => l.id !== id));
  };

  const clearLogs = async () => {
    const url = channelFilter ? `/api/auto-reply/logs?channel=${channelFilter}` : '/api/auto-reply/logs';
    await api(url, {method: 'DELETE'});
    setLogs([]);
    setConfirmClearLogs(false);
  };

  return (
    <div className="space-y-6">
      {notice && <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">{notice}</div>}
      {err && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">{err}</div>}

      {/* Rule Builder */}
      <form onSubmit={saveRule} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {editingId
                ? ar ? 'تعديل قاعدة الرد التلقائي' : 'Edit Auto-Reply Rule'
                : ar ? 'إنشاء قاعدة رد (واتساب / إيميل)' : 'WhatsApp & Email Reply Rule'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {ar
                ? 'اختر الرد باستخدام قالب يملأه المسؤول، أو نموذج مثبّت، أو وكيل مخصّص.'
                : 'Reply using an admin-filled template, an installed model, or a specific agent.'}
            </p>
          </div>
          {editingId && (
            <button type="button" onClick={resetForm} className="text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-200">
              {ar ? 'إلغاء التعديل' : 'Cancel edit'}
            </button>
          )}
        </div>

        <div className={`grid grid-cols-1 gap-3 ${channelFilter ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          <input
            value={form.name}
            onChange={(e) => setForm({...form, name: e.target.value})}
            placeholder={ar ? 'اسم القاعدة (مثل: رد الأسعار)' : 'Rule name (e.g. Pricing Reply)'}
            required
            className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          />
          {!channelFilter && (
            <select
              value={form.channel}
              onChange={(e) => setForm({...form, channel: e.target.value as 'whatsapp' | 'email'})}
              className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email (SMTP)</option>
            </select>
          )}
          <input
            value={form.matchKeyword}
            onChange={(e) => setForm({...form, matchKeyword: e.target.value})}
            placeholder={ar ? 'كلمات مفتاحية (فارغ = كل الرسائل)' : 'Keywords (empty = all messages)'}
            className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          />
        </div>

        {/* Reply Mode Segmented Control */}
        <div className="space-y-2">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            {ar ? 'طريقة الرد' : 'Reply Method'}
          </span>
          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-200/70 dark:bg-[#090d10] p-1 border border-slate-200 dark:border-[#1e2933]">
            {([
              {id: 'template' as const, label: ar ? 'قالب جاهز (Template)' : 'Template'},
              {id: 'model' as const, label: ar ? 'نموذج ذكاء اصطناعي' : 'Model'},
              {id: 'agent' as const, label: ar ? 'وكيل مخصّص' : 'Agent'},
            ]).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setForm({...form, replyMode: m.id})}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  form.replyMode === m.id
                    ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {form.replyMode === 'template' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500">{ar ? 'المتغيرات:' : 'Placeholders:'}</span>
              {PLACEHOLDERS.map((ph) => (
                <button
                  key={ph}
                  type="button"
                  onClick={() => setForm({...form, templateText: `${form.templateText} ${ph}`.trim()})}
                  className="rounded border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2 py-0.5 font-mono text-[11px] text-teal-700 dark:text-teal-400 hover:border-teal-500/50"
                >
                  {ph}
                </button>
              ))}
            </div>
            <textarea
              value={form.templateText}
              onChange={(e) => setForm({...form, templateText: e.target.value})}
              rows={3}
              placeholder={ar ? 'اكتب نص القالب...' : 'Write your reply template...'}
              className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            />
          </div>
        )}

        {form.replyMode === 'model' && (
          <div className="space-y-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              {ar ? 'اختر النموذج الذي سيرد على الرسائل' : 'Select the installed model to draft replies'}
            </label>
            {modelChoices.length > 0 ? (
              <select
                value={encodeModelChoice(form.providerId, form.modelId)}
                onChange={(e) => {
                  const {providerId, modelId} = decodeModelChoice(e.target.value);
                  setForm({...form, providerId, modelId});
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
              >
                {modelChoices.map((c) => (
                  <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                    {c.label}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {ar ? 'لا توجد نماذج مثبّتة حالياً — حمّل نموذجاً من صفحة النماذج أولاً.' : 'No installed models found — download one in Models first.'}
              </p>
            )}
          </div>
        )}

        {form.replyMode === 'agent' && (
          <div className="space-y-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              {ar ? 'اختر الوكيل الذي سيتولى الرد' : 'Select the agent responsible for replying'}
            </label>
            <select
              value={form.agentId}
              onChange={(e) => setForm({...form, agentId: e.target.value})}
              className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} — {a.role} ({a.model_id})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.requireApproval}
                onChange={(e) => setForm({...form, requireApproval: e.target.checked})}
                className="accent-teal-600"
              />
              <span>{ar ? 'طلب موافقتي قبل الإرسال الفعلي' : 'Hold for my approval before sending'}</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({...form, enabled: e.target.checked})}
                className="accent-teal-600"
              />
              <span>{ar ? 'مفعّلة' : 'Enabled'}</span>
            </label>
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{editingId ? (ar ? 'حفظ التعديل' : 'Update Rule') : (ar ? 'إضافة القاعدة' : 'Save Rule')}</span>
          </button>
        </div>
      </form>

      {/* Saved Rules */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {ar ? `القواعد المحفوظة (${rules.length})` : `Configured Rules (${rules.length})`}
        </h3>
        <div className="divide-y divide-slate-100 dark:divide-[#172027]">
          {rules.length === 0 && (
            <p className="py-4 text-xs text-slate-400">
              {ar ? 'لا توجد قواعد رد بعد. أنشئ قاعدة بالأعلى للبدء.' : 'No auto-reply rules yet. Create one above to get started.'}
            </p>
          )}
          {rules.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{r.name}</span>
                  <span className="font-mono text-[11px] uppercase text-teal-700 dark:text-teal-400">{r.channel}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {r.reply_mode === 'template'
                      ? ar ? 'قالب' : 'Template'
                      : r.reply_mode === 'model'
                        ? `${r.provider_id}/${r.model_id}`
                        : agents.find((a) => a.id === r.agent_id)?.name || r.agent_id}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">
                  {r.match_keyword ? `${ar ? 'كلمات' : 'Keywords'}: ${r.match_keyword}` : ar ? 'كل الرسائل الواردة' : 'Matches all inbound messages'}
                  {' · '}
                  {r.require_approval ? (ar ? 'بموافقة المسؤول' : 'Approval required') : ar ? 'إرسال تلقائي مباشر' : 'Auto-send enabled'}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleRule(r)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                    r.enabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-[#1e2933] text-slate-500'
                  }`}
                >
                  {r.enabled ? (ar ? 'مفعّلة' : 'On') : ar ? 'موقفة' : 'Off'}
                </button>
                <button type="button" onClick={() => editRule(r)} className="p-1.5 text-slate-400 hover:text-teal-600 dark:hover:text-teal-400" title="Edit">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => deleteRule(r.id)} className="p-1.5 text-slate-400 hover:text-rose-500" title="Delete">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live Inbound Simulator */}
      <form onSubmit={runSimulation} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {ar ? 'تجربة / محاكاة رسالة واردة' : 'Test / Simulate Inbound Message'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {ar ? 'اختبر رد القالب أو النموذج أو الوكيل قبل تفعيله فعلياً.' : 'Preview how your template, model, or agent answers before turning on live delivery.'}
          </p>
        </div>
        <div className={`grid grid-cols-1 gap-2 ${channelFilter === 'email' ? 'sm:grid-cols-2' : channelFilter === 'whatsapp' ? 'sm:grid-cols-1' : 'sm:grid-cols-3'}`}>
          {!channelFilter && (
            <select
              value={sim.channel}
              onChange={(e) => {
                const ch = e.target.value as 'whatsapp' | 'email';
                setSim({...sim, channel: ch, sender: ch === 'email' ? 'client@example.com' : '212600000000'});
              }}
              className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </select>
          )}
          <input
            value={sim.sender}
            onChange={(e) => setSim({...sim, sender: e.target.value})}
            placeholder={sim.channel === 'email' ? 'client@example.com' : '212600000000'}
            className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
          />
          {sim.channel === 'email' && (
            <input
              value={sim.subject}
              onChange={(e) => setSim({...sim, subject: e.target.value})}
              placeholder={ar ? 'عنوان الإيميل' : 'Email subject'}
              className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            />
          )}
        </div>
        <textarea
          value={sim.text}
          onChange={(e) => setSim({...sim, text: e.target.value})}
          rows={2}
          className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={sim.sendLive}
              onChange={(e) => setSim({...sim, sendLive: e.target.checked})}
              className="accent-teal-600"
            />
            <span>{ar ? 'إرسال فعلي عبر القناة عند عدم اشتراط الموافقة' : 'Send live if rule allows auto-send'}</span>
          </label>
          <button
            type="submit"
            disabled={simBusy || !sim.text.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-4 py-2 text-xs font-semibold text-white"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{simBusy ? '...' : ar ? 'توليد الرد' : 'Generate Reply'}</span>
          </button>
        </div>
      </form>

      {/* Reply Queue & Activity Log */}
      <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {ar ? `سجل وطابور الردود (${logs.length})` : `Reply Queue & Log (${logs.length})`}
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200"
            >
              <RefreshCw className="h-3 w-3" /> {ar ? 'تحديث' : 'Refresh'}
            </button>
            {confirmClearLogs ? (
              <div className="inline-flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={clearLogs}
                  className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1.5 font-medium text-white"
                >
                  {ar ? 'تأكيد المسح' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearLogs(false)}
                  className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-slate-500"
                >
                  {ar ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearLogs(true)}
                disabled={logs.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-rose-600 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" /> {ar ? 'مسح الكل' : 'Clear All'}
              </button>
            )}
          </div>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-[#172027] max-h-96 overflow-y-auto">
          {logs.length === 0 && (
            <p className="py-6 text-center text-xs text-slate-400">
              {ar ? 'لا توجد ردود مسجّلة بعد.' : 'No replies logged yet.'}
            </p>
          )}
          {logs.map((entry) => {
            const canApprove = entry.status === 'pending_approval' || entry.status === 'draft';
            return (
              <div key={entry.id} className="py-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-mono break-all">
                    <span className="font-semibold uppercase text-teal-700 dark:text-teal-400">{entry.channel}</span>
                    {' · '}
                    {entry.sender}
                    {' · '}
                    {entry.target_label}
                    {' · '}
                    <span className={entry.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : entry.status === 'sent' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}>
                      {entry.status}
                    </span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="tabular-nums">{formatTime(entry.created_at)}</span>
                    <button
                      type="button"
                      onClick={() => deleteLogEntry(entry.id)}
                      className="p-1 text-slate-400 hover:text-rose-500"
                      title={ar ? 'حذف السجل' : 'Delete log'}
                      aria-label="Delete reply log"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] p-2.5 text-slate-700 dark:text-slate-300">
                  {entry.subject && <div className="font-semibold mb-1">{entry.subject}</div>}
                  <p className="whitespace-pre-wrap break-words">{entry.inbound_text}</p>
                </div>
                {entry.error_text && <p className="text-rose-600 dark:text-rose-400">{entry.error_text}</p>}
                {entry.reply_text && (
                  canApprove ? (
                    <textarea
                      value={draftEdits[entry.id] ?? entry.reply_text}
                      onChange={(e) => setDraftEdits({...draftEdits, [entry.id]: e.target.value})}
                      rows={3}
                      className="w-full rounded-lg border border-teal-500/30 bg-white dark:bg-[#10161b] p-2.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                  ) : (
                    <p className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 dark:border-[#1e2933] p-2.5 text-slate-900 dark:text-slate-100">
                      {entry.reply_text}
                    </p>
                  )
                )}
                {canApprove && entry.reply_text && (
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => rejectLog(entry.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-[11px] text-slate-600 dark:text-slate-300"
                    >
                      <X className="h-3 w-3" /> {ar ? 'رفض' : 'Reject'}
                    </button>
                    <button
                      type="button"
                      onClick={() => approveLog(entry)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 px-3 py-1 text-[11px] font-semibold text-white"
                    >
                      <Check className="h-3 w-3" /> {ar ? 'اعتماد وإرسال' : 'Approve & Send'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
