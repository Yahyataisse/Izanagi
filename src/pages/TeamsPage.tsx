import {useEffect, useState} from 'react';
import {Pause, Play, Plus, RotateCcw, Square, Trash2} from 'lucide-react';
import type {ActiveRunInfo, Agent, Lang, Team, TeamMessage} from '../types';
import {api, formatTime} from '../lib/api';
import {decodeModelChoice, encodeModelChoice, fetchModelChoices, type ModelChoice} from '../lib/models';
import {getCopy} from '../i18n';
import {MarkdownRenderer} from '../components/MarkdownRenderer';

interface TeamsPageProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
}

export function TeamsPage({lang, wsEvent}: TeamsPageProps) {
  const t = getCopy(lang);
  const [teams, setTeams] = useState<Team[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [modelChoices, setModelChoices] = useState<ModelChoice[]>([]);
  const [activeTeam, setActiveTeam] = useState<Team | null>(null);
  const [activeRuns, setActiveRuns] = useState<ActiveRunInfo[]>([]);
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [topic, setTopic] = useState('');
  const [subTab, setSubTab] = useState<'session' | 'members'>('session');
  const [showNew, setShowNew] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [form, setForm] = useState({name: '', description: '', maxTurns: 6, maxSeconds: 180, memoryQueueEnabled: true, memberIds: [] as string[]});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadActiveRuns = async () => {
    try {
      const res = await api<{active: ActiveRunInfo[]}>('/api/agent-runs/active');
      setActiveRuns(res.active || []);
    } catch {
      // ignore
    }
  };

  const load = async () => {
    const [tm, ag, choices, act] = await Promise.all([
      api<{teams: Team[]}>('/api/teams'),
      api<{agents: Agent[]}>('/api/agents'),
      fetchModelChoices(),
      api<{active: ActiveRunInfo[]}>('/api/agent-runs/active').catch(() => ({active: []})),
    ]);
    setTeams(tm.teams);
    setAgents(ag.agents);
    setModelChoices(choices);
    setActiveRuns(act.active || []);
    if (!activeTeam && tm.teams[0]) {
      setActiveTeam(tm.teams[0]);
      const msgs = await api<{messages: TeamMessage[]}>(`/api/teams/${tm.teams[0].id}/messages`);
      setMessages(msgs.messages);
    }
  };

  const updateMemberModel = async (agentId: string, encoded: string) => {
    const {providerId, modelId} = decodeModelChoice(encoded);
    setError('');
    try {
      const res = await api<{agent: Agent}>(`/api/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({providerId, modelId}),
      });
      setAgents((prev) => prev.map((a) => (a.id === agentId ? res.agent : a)));
      setNotice(lang === 'ar' ? `تم تحديث نموذج ${res.agent.name} إلى ${modelId}` : `Updated ${res.agent.name} → ${modelId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update member model.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!wsEvent) return;
    if (wsEvent.event === 'team:message') {
      const m = wsEvent.payload as TeamMessage;
      if (activeTeam?.id === m.team_id) {
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      }
    } else if (wsEvent.event === 'team:error') {
      const err = wsEvent.payload as {error: string};
      setError(err.error);
      loadActiveRuns();
    } else if (
      wsEvent.event === 'team:run_created' ||
      wsEvent.event === 'team:run_updated' ||
      wsEvent.event === 'agent:run_created' ||
      wsEvent.event === 'agent:run_updated'
    ) {
      loadActiveRuns();
    }
  }, [wsEvent, activeTeam]);

  const selectTeam = async (tm: Team) => {
    setActiveTeam(tm);
    setConfirmClear(false);
    setError('');
    const msgs = await api<{messages: TeamMessage[]}>(`/api/teams/${tm.id}/messages`);
    setMessages(msgs.messages);
  };

  const launch = async (stopExistingFirst = false) => {
    if (!activeTeam || !topic.trim()) return;
    setError('');
    setNotice('');
    try {
      if (stopExistingFirst) {
        await api(`/api/teams/${activeTeam.id}/stop`, {method: 'POST'});
      }
      await api(`/api/teams/${activeTeam.id}/run`, {
        method: 'POST',
        body: JSON.stringify({topic: topic.trim()}),
      });
      setTopic('');
      setSubTab('session');
      await loadActiveRuns();
      setNotice(lang === 'ar' ? 'تم تشغيل جلسة الفريق.' : 'Team session started.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch team.');
    }
  };

  const stopTeam = async (teamId: string) => {
    setError('');
    await api(`/api/teams/${teamId}/stop`, {method: 'POST'});
    await loadActiveRuns();
    setNotice(lang === 'ar' ? 'تم إيقاف جلسة الفريق.' : 'Team session stopped.');
  };

  const stopAllRuns = async () => {
    setError('');
    await api('/api/agent-runs/stop-all', {method: 'POST'});
    await loadActiveRuns();
    setNotice(lang === 'ar' ? 'تم إيقاف جميع العمليات النشطة.' : 'Stopped all active runs.');
  };

  const controlRun = async (runId: string, action: 'pause' | 'resume' | 'stop') => {
    await api(`/api/agent-runs/${runId}/control`, {
      method: 'POST',
      body: JSON.stringify({action}),
    });
    await loadActiveRuns();
  };

  const clearTranscript = async () => {
    if (!activeTeam) return;
    await api(`/api/teams/${activeTeam.id}/messages`, {method: 'DELETE'});
    setMessages([]);
    setConfirmClear(false);
    setNotice(lang === 'ar' ? 'تم مسح سجل الحوار.' : 'Transcript cleared.');
  };

  const createTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || form.memberIds.length === 0) return;
    await api('/api/teams', {method: 'POST', body: JSON.stringify(form)});
    setShowNew(false);
    setForm({name: '', description: '', maxTurns: 6, maxSeconds: 180, memoryQueueEnabled: true, memberIds: []});
    load();
  };

  const deleteTeam = async (id: string) => {
    await api(`/api/teams/${id}`, {method: 'DELETE'});
    if (activeTeam?.id === id) setActiveTeam(null);
    load();
  };

  const activeTeamRuns = activeTeam ? activeRuns.filter((r) => r.teamId === activeTeam.id) : [];

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.teams.title}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.teams.subtitle}</p>
          </div>
          <div className="flex items-center gap-2">
            {activeRuns.length > 0 && (
              <button
                type="button"
                onClick={stopAllRuns}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                <span>{lang === 'ar' ? `إيقاف الكل (${activeRuns.length})` : `Stop All (${activeRuns.length})`}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.teams.newTeam}</span>
            </button>
          </div>
        </div>

        {/* Live Active Runs Bar */}
        {activeRuns.length > 0 && (
          <section className="rounded-xl border border-teal-600/30 bg-teal-600/5 dark:bg-teal-500/10 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-teal-800 dark:text-teal-200">
              {lang === 'ar' ? `عمليات نشطة الآن (${activeRuns.length})` : `Active Runs (${activeRuns.length})`}
            </div>
            <div className="divide-y divide-teal-600/15">
              {activeRuns.map((r) => (
                <div key={r.runId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-mono font-semibold text-teal-700 dark:text-teal-300 uppercase me-2">{r.kind}</span>
                    <span className="text-slate-900 dark:text-slate-100">{r.goal}</span>
                    {r.paused && <span className="ms-2 text-amber-700 dark:text-amber-300 font-medium">· {lang === 'ar' ? 'متوقف مؤقتاً' : 'paused'}</span>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => controlRun(r.runId, r.paused ? 'resume' : 'pause')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2a3946] bg-white dark:bg-[#10161b] px-2.5 py-1 text-[11px] font-medium"
                    >
                      {r.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                      <span>{r.paused ? t.actions.resume : t.actions.pause}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => controlRun(r.runId, 'stop')}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300"
                    >
                      <Square className="h-3 w-3" />
                      <span>{t.actions.stop}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {showNew && (
          <form onSubmit={createTeam} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} placeholder={lang === 'ar' ? 'اسم الفريق' : 'Team name'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <input value={form.description} onChange={(e) => setForm({...form, description: e.target.value})} placeholder={lang === 'ar' ? 'وصف مختصر' : 'Short description'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <label className="text-xs text-slate-500 space-y-1">
                <span>{lang === 'ar' ? 'أقصى عدد دورات' : 'Max Turns'}</span>
                <input type="number" min={2} max={20} value={form.maxTurns} onChange={(e) => setForm({...form, maxTurns: Number(e.target.value)})} className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-1.5 text-sm tabular-nums text-slate-900 dark:text-slate-100" />
              </label>
              <label className="text-xs text-slate-500 space-y-1">
                <span>{lang === 'ar' ? 'أقصى مدة (ثانية)' : 'Max Seconds'}</span>
                <input type="number" min={30} max={600} value={form.maxSeconds} onChange={(e) => setForm({...form, maxSeconds: Number(e.target.value)})} className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-1.5 text-sm tabular-nums text-slate-900 dark:text-slate-100" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      memberIds: f.memberIds.includes(a.id) ? f.memberIds.filter((x) => x !== a.id) : [...f.memberIds, a.id],
                    }))
                  }
                  className={`rounded-md border px-2.5 py-1 text-xs ${
                    form.memberIds.includes(a.id)
                      ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                      : 'border-slate-200 dark:border-[#1e2933] text-slate-500'
                  }`}
                >
                  {a.name} ({a.role})
                </button>
              ))}
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={form.memoryQueueEnabled} onChange={(e) => setForm({...form, memoryQueueEnabled: e.target.checked})} />
              <span>{lang === 'ar' ? 'تشغيل الأعضاء بالتتابع عند محدودية الذاكرة' : 'Queue agents sequentially when memory cannot hold multiple models'}</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNew(false)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs">{t.actions.cancel}</button>
              <button type="submit" className="rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white">{t.actions.save}</button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Team List */}
          <div className="lg:col-span-4 space-y-2.5">
            {teams.map((tm) => {
              const runningCount = activeRuns.filter((r) => r.teamId === tm.id).length;
              return (
                <div
                  key={tm.id}
                  onClick={() => selectTeam(tm)}
                  className={`cursor-pointer rounded-xl border p-4 transition-colors ${
                    activeTeam?.id === tm.id
                      ? 'border-teal-600/70 bg-white dark:bg-[#10161b]'
                      : 'border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{tm.name}</div>
                      {runningCount > 0 && (
                        <div className="mt-0.5 text-[11px] font-medium text-teal-700 dark:text-teal-400">
                          {lang === 'ar' ? 'يعمل الآن' : 'Running'}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {runningCount > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            stopTeam(tm.id);
                          }}
                          className="rounded-md border border-rose-500/40 bg-rose-500/10 p-1 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
                          title={lang === 'ar' ? 'إيقاف الفريق' : 'Stop team'}
                        >
                          <Square className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteTeam(tm.id);
                        }}
                        className="p-1 text-slate-400 hover:text-rose-500"
                        title={lang === 'ar' ? 'حذف الفريق' : 'Delete team'}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tm.description}</p>
                  <div className="mt-2 text-[11px] font-mono text-slate-400 tabular-nums">
                    {(JSON.parse(tm.member_ids_json || '[]') as string[]).length} agents · {tm.max_turns} turns · {tm.max_seconds}s cap
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Workspace */}
          <div className="lg:col-span-8 space-y-4">
            {/* Launcher Bar */}
            <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && topic.trim()) launch(false);
                  }}
                  placeholder={t.teams.topicPlaceholder}
                  className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                {activeTeamRuns.length > 0 && activeTeam ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => stopTeam(activeTeam.id)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-3.5 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300 whitespace-nowrap"
                    >
                      <Square className="h-3.5 w-3.5" />
                      <span>{t.actions.stop}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => launch(true)}
                      disabled={!topic.trim()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>{lang === 'ar' ? 'إيقاف وبدء جديد' : 'Stop & Start New'}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => launch(false)}
                    disabled={!activeTeam || !topic.trim()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{t.teams.launch}</span>
                  </button>
                )}
              </div>
              {notice && <p className="text-xs text-teal-700 dark:text-teal-400">{notice}</p>}
              {error && <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</div>}
            </div>

            {/* Clean Sub-Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex gap-1 rounded-lg bg-slate-200/70 dark:bg-[#10161b] p-1 border border-slate-200 dark:border-[#1e2933]">
                <button
                  type="button"
                  onClick={() => setSubTab('session')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                    subTab === 'session'
                      ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t.teams.transcript} ({messages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('members')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                    subTab === 'members'
                      ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {lang === 'ar' ? 'الأعضاء والنماذج' : 'Members & Models'}
                </button>
              </div>
              {subTab === 'session' && messages.length > 0 && (
                confirmClear ? (
                  <div className="inline-flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={clearTranscript}
                      className="rounded-md bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-white font-medium"
                    >
                      {lang === 'ar' ? 'تأكيد المسح' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-slate-500"
                    >
                      {t.actions.cancel}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-rose-600 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{lang === 'ar' ? 'مسح السجل' : 'Clear transcript'}</span>
                  </button>
                )
              )}
            </div>

            {subTab === 'members' && activeTeam && (
              <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-2.5">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {lang === 'ar' ? `نماذج أعضاء فريق ${activeTeam.name}` : `Member Models · ${activeTeam.name}`}
                </div>
                <div className="divide-y divide-slate-100 dark:divide-[#172027]">
                  {(JSON.parse(activeTeam.member_ids_json || '[]') as string[])
                    .map((mid) => agents.find((a) => a.id === mid))
                    .filter((a): a is Agent => Boolean(a))
                    .map((member) => {
                      const val = encodeModelChoice(member.provider_id, member.model_id);
                      const hasVal = modelChoices.some((c) => encodeModelChoice(c.providerId, c.modelId) === val);
                      return (
                        <div key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">{member.name}</span>
                            <span className="mx-2 text-slate-400">·</span>
                            <span className="text-slate-500">{member.role}</span>
                          </div>
                          <select
                            value={val}
                            onChange={(e) => updateMemberModel(member.id, e.target.value)}
                            className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                          >
                            {!hasVal && <option value={val}>{member.model_id} ({member.provider_id})</option>}
                            {modelChoices.map((c) => (
                              <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {subTab === 'session' && (
              <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027]">
                {messages.length === 0 && (
                  <p className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    {lang === 'ar'
                      ? 'اكتب موضوعاً أو مهمة بالأعلى واضغط بدء لمتابعة حوار الفريق دورة بدورة.'
                      : 'Start a session above to watch the coordinator and team members collaborate turn by turn.'}
                  </p>
                )}
                {messages.map((m) => (
                  <div key={m.id} className="p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{m.agent_name}</span>
                        <span className="mx-2 text-slate-400">·</span>
                        <span className="text-slate-500">{m.role}</span>
                        <span className="mx-2 text-slate-400">·</span>
                        <span className="font-mono text-[11px] text-teal-700 dark:text-teal-400">{m.model_id}</span>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums">{formatTime(m.created_at)}</span>
                    </div>
                    {m.queued_reason && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-400">{m.queued_reason}</div>
                    )}
                    <MarkdownRenderer content={m.content} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
