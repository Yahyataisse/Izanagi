import {useEffect, useState} from 'react';
import {Play, Plus, Trash2} from 'lucide-react';
import type {Agent, Lang, ScheduledTask, TaskTemplate} from '../types';
import {api, formatTime} from '../lib/api';
import {decodeModelChoice, encodeModelChoice, fetchModelChoices, type ModelChoice} from '../lib/models';
import {getCopy} from '../i18n';

export function TasksPage({lang, onNavigateAgents}: {lang: Lang; onNavigateAgents: () => void}) {
  const t = getCopy(lang);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [modelChoices, setModelChoices] = useState<ModelChoice[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({name: '', prompt: '', intervalMinutes: 60, targetId: 'agent-coordinator'});
  const [feedback, setFeedback] = useState('');

  const load = async () => {
    const [res, agRes, choices] = await Promise.all([
      api<{tasks: ScheduledTask[]; templates: TaskTemplate[]}>('/api/tasks'),
      api<{agents: Agent[]}>('/api/agents'),
      fetchModelChoices(),
    ]);
    setTasks(res.tasks);
    setTemplates(res.templates);
    setAgents(agRes.agents);
    setModelChoices(choices);
    if (agRes.agents[0]) {
      setForm((f) => (f.targetId && agRes.agents.some((a) => a.id === f.targetId) ? f : {...f, targetId: agRes.agents[0].id}));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const updateAgentModel = async (agentId: string, encoded: string) => {
    const {providerId, modelId} = decodeModelChoice(encoded);
    const res = await api<{agent: Agent}>(`/api/agents/${agentId}`, {
      method: 'PATCH',
      body: JSON.stringify({providerId, modelId}),
    });
    setAgents((prev) => prev.map((a) => (a.id === agentId ? res.agent : a)));
    setFeedback(`${res.agent.name} → ${modelId}`);
  };

  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.prompt.trim()) return;
    await api('/api/tasks', {method: 'POST', body: JSON.stringify(form)});
    setForm({name: '', prompt: '', intervalMinutes: 60, targetId: agents[0]?.id || 'agent-coordinator'});
    setShowNew(false);
    setFeedback('Scheduled task saved.');
    load();
  };

  const toggleTask = async (id: string, enabled: boolean) => {
    await api(`/api/tasks/${id}`, {method: 'PATCH', body: JSON.stringify({enabled})});
    load();
  };

  const runNow = async (id: string) => {
    await api(`/api/tasks/${id}/run-now`, {method: 'POST'});
    setFeedback('Task launched on coordinator agent.');
    onNavigateAgents();
  };

  const deleteTask = async (id: string) => {
    await api(`/api/tasks/${id}`, {method: 'DELETE'});
    load();
  };

  const applyTemplate = (tpl: TaskTemplate) => {
    setForm({name: tpl.name, prompt: tpl.prompt, intervalMinutes: 1440, targetId: agents[0]?.id || 'agent-coordinator'});
    setShowNew(true);
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.tasks.title}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.tasks.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t.tasks.createTask}</span>
          </button>
        </div>

        {feedback && <div className="text-xs text-teal-700 dark:text-teal-400">{feedback}</div>}

        {showNew && (
          <form onSubmit={createTask} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} placeholder="Task name" className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <label className="text-xs text-slate-500 flex items-center gap-2">
                <span>Every (min)</span>
                <input type="number" min={1} max={10080} value={form.intervalMinutes} onChange={(e) => setForm({...form, intervalMinutes: Number(e.target.value)})} className="w-24 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-sm tabular-nums text-slate-900 dark:text-slate-100" />
              </label>
            </div>
            <label className="block text-xs text-slate-500 space-y-1">
              <span>{lang === 'ar' ? 'الوكيل المنفّذ' : 'Assigned Agent'}</span>
              <select
                value={form.targetId}
                onChange={(e) => setForm({...form, targetId: e.target.value})}
                className="w-full sm:w-auto rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} — {a.role} ({a.model_id})
                  </option>
                ))}
              </select>
            </label>
            <textarea value={form.prompt} onChange={(e) => setForm({...form, prompt: e.target.value})} rows={3} placeholder="Prompt / instructions for the agent..." className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNew(false)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs">{t.actions.cancel}</button>
              <button type="submit" className="rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white">{t.actions.save}</button>
            </div>
          </form>
        )}

        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.tasks.scheduled}</h2>
          <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027]">
            {tasks.length === 0 && (
              <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No scheduled jobs yet. Create one above or start from a template below.
              </p>
            )}
            {tasks.map((tsk) => {
              const targetAgent = agents.find((a) => a.id === (tsk.target_id || 'agent-coordinator'));
              const val = targetAgent ? encodeModelChoice(targetAgent.provider_id, targetAgent.model_id) : '';
              const hasVal = val ? modelChoices.some((c) => encodeModelChoice(c.providerId, c.modelId) === val) : true;
              return (
                <div key={tsk.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{tsk.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{tsk.prompt}</div>
                    <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {targetAgent ? `${targetAgent.name} · ` : ''}
                      {tsk.schedule_expr} · Last: {formatTime(tsk.last_run_at)} · Next: {formatTime(tsk.next_run_at)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {targetAgent && (
                      <select
                        value={val}
                        onChange={(e) => updateAgentModel(targetAgent.id, e.target.value)}
                        className="rounded-md border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2 py-1 text-[11px] font-mono text-slate-800 dark:text-slate-200"
                      >
                        {!hasVal && <option value={val}>{targetAgent.model_id}</option>}
                        {modelChoices.map((c) => (
                          <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleTask(tsk.id, !tsk.enabled)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                        tsk.enabled
                          ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-[#1e2933] text-slate-400'
                      }`}
                    >
                      {tsk.enabled ? 'Enabled' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      onClick={() => runNow(tsk.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"
                    >
                      <Play className="h-3 w-3" /> {t.actions.runNow}
                    </button>
                    <button type="button" onClick={() => deleteTask(tsk.id)} className="text-slate-400 hover:text-rose-500">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.tasks.templates}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {templates.map((tpl) => (
              <div key={tpl.id} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">{tpl.category}</div>
                  <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{tpl.name}</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{tpl.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="self-start rounded-md border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"
                >
                  {t.tasks.useTemplate}
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
