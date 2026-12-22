import {useEffect, useState} from 'react';
import {
  AlertTriangle,
  Check,
  FolderOpen,
  Globe,
  Hand,
  MousePointerClick,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {ActiveRunInfo, Agent, AgentRun, AgentStep, ApprovalItem, BrowserStatus, Lang} from '../types';
import {api, formatBytes, formatTime} from '../lib/api';
import {decodeModelChoice, encodeModelChoice, fetchModelChoices, type ModelChoice} from '../lib/models';
import {getCopy} from '../i18n';

interface AgentsPageProps {
  lang: Lang;
  wsEvent: {event: string; payload: unknown; seq: number} | null;
}

const TOOL_OPTIONS = ['files', 'sandbox', 'web_search', 'browser', 'rag', 'scheduler'];

function parseTools(toolsJson: string): string[] {
  try {
    const parsed = JSON.parse(toolsJson);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

interface EditingAgentDraft {
  id: string;
  name: string;
  role: string;
  systemPrompt: string;
  providerId: string;
  modelId: string;
  tools: string[];
  requireApproval: boolean;
  useCustomModel: boolean;
}

export function AgentsPage({lang, wsEvent}: AgentsPageProps) {
  const t = getCopy(lang);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [modelChoices, setModelChoices] = useState<ModelChoice[]>([]);
  const [bulkModel, setBulkModel] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [activeRuns, setActiveRuns] = useState<ActiveRunInfo[]>([]);
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [workspaceFiles, setWorkspaceFiles] = useState<Array<{path: string; size: number; isDir: boolean}>>([]);
  const [goal, setGoal] = useState('');
  const [subTab, setSubTab] = useState<'trace' | 'agents' | 'browser'>('trace');
  const [showNewAgent, setShowNewAgent] = useState(false);
  const [newAgentCustomModel, setNewAgentCustomModel] = useState(false);
  const [newAgent, setNewAgent] = useState({
    name: '',
    role: '',
    systemPrompt: '',
    providerId: 'ollama',
    modelId: '',
    tools: ['files', 'browser'],
    requireApproval: true,
  });
  const [editingAgent, setEditingAgent] = useState<EditingAgentDraft | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [confirmDeleteAgentId, setConfirmDeleteAgentId] = useState<string | null>(null);
  const [confirmClearRuns, setConfirmClearRuns] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [error, setError] = useState('');
  const [modelNotice, setModelNotice] = useState('');

  // Interactive Browser Control state (Playwright microservice + safe HTTP fallback)
  const [browserStatus, setBrowserStatus] = useState<BrowserStatus | null>(null);
  const [browserUrl, setBrowserUrl] = useState('https://example.com');
  const [browserSelector, setBrowserSelector] = useState('');
  const [browserFillValue, setBrowserFillValue] = useState('');
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserError, setBrowserError] = useState('');
  const [browserSnapshot, setBrowserSnapshot] = useState<{
    url: string;
    title: string;
    text: string;
    screenshot_b64: string;
    mode: string;
  } | null>(null);

  const loadBrowserStatus = async () => {
    try {
      const s = await api<BrowserStatus>('/api/browser/status');
      setBrowserStatus(s);
    } catch {
      setBrowserStatus({playwrightConnected: false, mode: 'http-fallback'});
    }
  };

  const loadData = async () => {
    try {
      const [aRes, rRes, apRes, fRes, choices] = await Promise.all([
        api<{agents: Agent[]}>('/api/agents'),
        api<{runs: AgentRun[]; active?: ActiveRunInfo[]}>('/api/agent-runs'),
        api<{approvals: ApprovalItem[]}>('/api/approvals'),
        api<{files: Array<{path: string; size: number; isDir: boolean}>}>('/api/workspace/files'),
        fetchModelChoices(),
      ]);
      setAgents(aRes.agents);
      setModelChoices(choices);
      if (choices[0]) {
        const firstVal = encodeModelChoice(choices[0].providerId, choices[0].modelId);
        setBulkModel((prev) => prev || firstVal);
        setNewAgent((na) => (na.modelId ? na : {...na, providerId: choices[0].providerId, modelId: choices[0].modelId}));
      }
      if (!selectedAgentId && aRes.agents[0]) setSelectedAgentId(aRes.agents[0].id);
      setRuns(rRes.runs);
      setActiveRuns(rRes.active || []);
      setApprovals(apRes.approvals);
      setWorkspaceFiles(fRes.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load agent data.');
    }
  };

  const updateAgentModel = async (agentId: string, encoded: string) => {
    const {providerId, modelId} = decodeModelChoice(encoded);
    setError('');
    try {
      const res = await api<{agent: Agent}>(`/api/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({providerId, modelId}),
      });
      setAgents((prev) => prev.map((a) => (a.id === agentId ? res.agent : a)));
      setModelNotice(`${res.agent.name} → ${modelId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update agent model.');
    }
  };

  const applyModelToAll = async () => {
    if (!bulkModel) return;
    const {providerId, modelId} = decodeModelChoice(bulkModel);
    setError('');
    try {
      const res = await api<{agents: Agent[]}>('/api/agents/set-model', {
        method: 'POST',
        body: JSON.stringify({providerId, modelId}),
      });
      setAgents(res.agents);
      setModelNotice(`All agents updated to ${modelId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply model to all agents.');
    }
  };

  useEffect(() => {
    loadData();
    loadBrowserStatus();
  }, []);

  useEffect(() => {
    if (!editingAgent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingAgent(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingAgent]);

  useEffect(() => {
    if (!wsEvent) return;
    if (wsEvent.event === 'agent:step') {
      const step = wsEvent.payload as AgentStep;
      if (activeRun?.id === step.run_id) {
        setSteps((prev) => (prev.some((s) => s.id === step.id) ? prev : [...prev, step]));
      }
    } else if (
      wsEvent.event === 'agent:run_created' ||
      wsEvent.event === 'agent:run_updated' ||
      wsEvent.event === 'team:run_created' ||
      wsEvent.event === 'team:run_updated' ||
      wsEvent.event === 'approval:requested' ||
      wsEvent.event === 'approval:updated' ||
      wsEvent.event === 'agent:takeover'
    ) {
      loadData();
    }
  }, [wsEvent]);

  const selectRun = async (run: AgentRun) => {
    setActiveRun(run);
    setSubTab('trace');
    const res = await api<{steps: AgentStep[]}>(`/api/agent-runs/${run.id}/steps`);
    setSteps(res.steps);
  };

  const startRun = async (stopExistingFirst = false) => {
    if (!selectedAgentId || !goal.trim()) return;
    setError('');
    try {
      if (stopExistingFirst) {
        await api('/api/agent-runs/stop-all', {method: 'POST'});
      }
      const nextGoal = goal.trim();
      const res = await api<{runId: string}>('/api/agent-runs', {
        method: 'POST',
        body: JSON.stringify({agentId: selectedAgentId, goal: nextGoal}),
      });
      setGoal('');
      setSubTab('trace');
      await loadData();
      const sRes = await api<{steps: AgentStep[]}>(`/api/agent-runs/${res.runId}/steps`);
      setActiveRun({
        id: res.runId,
        agent_id: selectedAgentId,
        team_id: null,
        goal: nextGoal,
        status: 'running',
        source: 'web',
        summary: '',
        current_url: '',
        takeover_active: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      setSteps(sRes.steps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start run.');
    }
  };

  const controlRun = async (action: 'pause' | 'resume' | 'stop' | 'takeover' | 'handback') => {
    if (!activeRun) return;
    await api(`/api/agent-runs/${activeRun.id}/control`, {
      method: 'POST',
      body: JSON.stringify({action}),
    });
    loadData();
    if (action === 'takeover' || action === 'handback') {
      setActiveRun((r) => (r ? {...r, takeover_active: action === 'takeover' ? 1 : 0} : r));
    }
  };

  const controlRunById = async (runId: string, action: 'pause' | 'resume' | 'stop') => {
    await api(`/api/agent-runs/${runId}/control`, {
      method: 'POST',
      body: JSON.stringify({action}),
    });
    loadData();
  };

  const stopAllRuns = async () => {
    await api('/api/agent-runs/stop-all', {method: 'POST'});
    loadData();
  };

  const decideApproval = async (id: string, decision: 'approved' | 'rejected') => {
    await api(`/api/approvals/${id}/decide`, {method: 'POST', body: JSON.stringify({decision})});
    loadData();
  };

  const deleteRun = async (runId: string) => {
    try {
      await api(`/api/agent-runs/${encodeURIComponent(runId)}`, {method: 'DELETE'});
      setRuns((prev) => prev.filter((r) => r.id !== runId));
      if (activeRun?.id === runId) {
        setActiveRun(null);
        setSteps([]);
      }
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete run.');
    }
  };

  const clearRecentRuns = async () => {
    try {
      await api('/api/agent-runs', {method: 'DELETE'});
      setConfirmClearRuns(false);
      await loadData();
      if (activeRun && !['running', 'paused', 'waiting_approval'].includes(activeRun.status)) {
        setActiveRun(null);
        setSteps([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear recent runs.');
    }
  };

  const createAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgent.name.trim() || !newAgent.role.trim()) return;
    const fallback = modelChoices[0];
    const providerId = newAgent.modelId ? newAgent.providerId : fallback?.providerId || 'ollama';
    const modelId = newAgent.modelId.trim() || fallback?.modelId || '';
    if (!modelId) {
      setError(
        lang === 'ar'
          ? 'لا يوجد نموذج مثبّت. حمّل نموذجاً من صفحة النماذج أولاً أو فعّل الإدخال المخصّص.'
          : 'No installed model available. Download a model in Models first or enable custom ID.'
      );
      return;
    }
    setError('');
    try {
      await api('/api/agents', {
        method: 'POST',
        body: JSON.stringify({...newAgent, providerId, modelId}),
      });
      setNewAgent({
        name: '',
        role: '',
        systemPrompt: '',
        providerId: fallback?.providerId || 'ollama',
        modelId: fallback?.modelId || '',
        tools: ['files', 'browser'],
        requireApproval: true,
      });
      setNewAgentCustomModel(false);
      setShowNewAgent(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create agent.');
    }
  };

  const openEditAgent = (agent: Agent) => {
    setEditingAgent({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      systemPrompt: agent.system_prompt || '',
      providerId: agent.provider_id,
      modelId: agent.model_id,
      tools: parseTools(agent.tools_json),
      requireApproval: agent.require_approval !== 0,
      useCustomModel: modelChoices.length === 0,
    });
    setError('');
  };

  const saveAgentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAgent || !editingAgent.name.trim() || !editingAgent.role.trim()) return;
    if (!editingAgent.modelId.trim()) {
      setError(lang === 'ar' ? 'اختر نموذجاً للوكيل.' : 'Please select a model for the agent.');
      return;
    }
    setEditSaving(true);
    setError('');
    try {
      const res = await api<{agent: Agent}>(`/api/agents/${editingAgent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editingAgent.name.trim(),
          role: editingAgent.role.trim(),
          systemPrompt: editingAgent.systemPrompt,
          providerId: editingAgent.providerId.trim() || 'ollama',
          modelId: editingAgent.modelId.trim(),
          tools: editingAgent.tools,
          requireApproval: editingAgent.requireApproval,
        }),
      });
      setAgents((prev) => prev.map((a) => (a.id === editingAgent.id ? res.agent : a)));
      setModelNotice(
        lang === 'ar'
          ? `تم تحديث ${res.agent.name} (${res.agent.model_id})`
          : `Updated ${res.agent.name} (${res.agent.model_id})`
      );
      setEditingAgent(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save agent changes.');
    } finally {
      setEditSaving(false);
    }
  };

  const deleteAgent = async (id: string) => {
    setError('');
    try {
      await api(`/api/agents/${id}`, {method: 'DELETE'});
      setAgents((prev) => {
        const next = prev.filter((a) => a.id !== id);
        if (selectedAgentId === id) setSelectedAgentId(next[0]?.id || '');
        return next;
      });
      if (editingAgent?.id === id) setEditingAgent(null);
      setConfirmDeleteAgentId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete agent.');
    }
  };

  const createWorkspaceFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFilePath.trim()) return;
    try {
      await api('/api/workspace/files', {method: 'POST', body: JSON.stringify({path: newFilePath.trim(), content: newFileContent})});
      setNewFilePath('');
      setNewFileContent('');
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save file.');
    }
  };

  const deleteWorkspaceFile = async (p: string) => {
    await api(`/api/workspace/files?path=${encodeURIComponent(p)}`, {method: 'DELETE'});
    loadData();
  };

  const browserNavigate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!browserUrl.trim()) return;
    setBrowserBusy(true);
    setBrowserError('');
    try {
      const data = await api<{url: string; title: string; text: string; screenshot_b64: string; mode: string}>(
        '/api/browser/navigate',
        {method: 'POST', body: JSON.stringify({url: browserUrl.trim()})}
      );
      setBrowserSnapshot(data);
      if (data.url) setBrowserUrl(data.url);
    } catch (err) {
      setBrowserError(err instanceof Error ? err.message : 'Navigation failed.');
    } finally {
      setBrowserBusy(false);
    }
  };

  const browserClick = async () => {
    if (!browserSelector.trim()) return;
    setBrowserBusy(true);
    setBrowserError('');
    try {
      const data = await api<{url: string; title: string; text: string; screenshot_b64: string; mode: string}>(
        '/api/browser/click',
        {method: 'POST', body: JSON.stringify({url: browserSnapshot?.url || browserUrl.trim(), selector: browserSelector.trim()})}
      );
      setBrowserSnapshot(data);
    } catch (err) {
      setBrowserError(err instanceof Error ? err.message : 'Click failed.');
    } finally {
      setBrowserBusy(false);
    }
  };

  const browserFill = async () => {
    if (!browserSelector.trim()) return;
    setBrowserBusy(true);
    setBrowserError('');
    try {
      const data = await api<{url: string; title: string; text: string; screenshot_b64: string; mode: string}>(
        '/api/browser/fill',
        {
          method: 'POST',
          body: JSON.stringify({
            url: browserSnapshot?.url || browserUrl.trim(),
            selector: browserSelector.trim(),
            value: browserFillValue,
          }),
        }
      );
      setBrowserSnapshot(data);
    } catch (err) {
      setBrowserError(err instanceof Error ? err.message : 'Fill failed.');
    } finally {
      setBrowserBusy(false);
    }
  };

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.agents.title}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.agents.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewAgent((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t.agents.newAgent}</span>
          </button>
        </div>

        {showNewAgent && (
          <form onSubmit={createAgent} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'ar' ? 'إنشاء وكيل جديد' : 'Create New Agent'}
              </h2>
              <button
                type="button"
                onClick={() => setShowNewAgent(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label={t.actions.cancel}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input value={newAgent.name} onChange={(e) => setNewAgent({...newAgent, name: e.target.value})} placeholder={lang === 'ar' ? 'اسم الوكيل' : 'Agent name'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
              <input value={newAgent.role} onChange={(e) => setNewAgent({...newAgent, role: e.target.value})} placeholder={lang === 'ar' ? 'الدور (مثل: محلل بيانات)' : 'Role (e.g. Data Analyst)'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {lang === 'ar' ? 'النموذج المثبّت المرتبط بالوكيل' : 'Installed model for this agent'}
                </label>
                {modelChoices.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAgentCustomModel}
                      onChange={(e) => setNewAgentCustomModel(e.target.checked)}
                      className="rounded border-slate-300 dark:border-[#2a3946] accent-teal-600"
                    />
                    <span>{lang === 'ar' ? 'إدخال معرّف نموذج مخصّص' : 'Enter custom model ID'}</span>
                  </label>
                )}
              </div>
              {modelChoices.length > 0 && !newAgentCustomModel ? (
                <select
                  value={encodeModelChoice(newAgent.providerId, newAgent.modelId)}
                  onChange={(e) => {
                    const {providerId, modelId} = decodeModelChoice(e.target.value);
                    setNewAgent({...newAgent, providerId, modelId});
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
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input value={newAgent.providerId} onChange={(e) => setNewAgent({...newAgent, providerId: e.target.value})} placeholder="Provider ID (ollama / google)" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
                  <input value={newAgent.modelId} onChange={(e) => setNewAgent({...newAgent, modelId: e.target.value})} placeholder={lang === 'ar' ? 'معرّف النموذج (مثل qwen2.5:1.5b)' : 'Model ID (e.g. qwen2.5:1.5b)'} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100" />
                </div>
              )}
            </div>
            <textarea value={newAgent.systemPrompt} onChange={(e) => setNewAgent({...newAgent, systemPrompt: e.target.value})} rows={2} placeholder={lang === 'ar' ? 'تعليمات النظام للوكيل...' : 'System instructions...'} className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                {TOOL_OPTIONS.map((tool) => (
                  <button
                    key={tool}
                    type="button"
                    onClick={() =>
                      setNewAgent((a) => ({
                        ...a,
                        tools: a.tools.includes(tool) ? a.tools.filter((x) => x !== tool) : [...a.tools, tool],
                      }))
                    }
                    className={`rounded-md border px-2.5 py-1 text-xs font-mono ${
                      newAgent.tools.includes(tool)
                        ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-[#1e2933] text-slate-500'
                    }`}
                  >
                    {tool}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newAgent.requireApproval}
                  onChange={(e) => setNewAgent({...newAgent, requireApproval: e.target.checked})}
                  className="rounded border-slate-300 dark:border-[#2a3946] accent-teal-600"
                />
                <span>{lang === 'ar' ? 'طلب موافقة قبل الإجراءات الخطرة' : 'Require approval for risky actions'}</span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewAgent(false)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs">{t.actions.cancel}</button>
              <button type="submit" className="rounded-lg bg-teal-600 hover:bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white">{t.actions.save}</button>
            </div>
          </form>
        )}

        {/* Pending Approvals Banner */}
        {pendingApprovals.length > 0 && (
          <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
              <ShieldAlert className="h-4 w-4" />
              <span>{t.agents.approvalsTitle} ({pendingApprovals.length})</span>
            </div>
            {pendingApprovals.map((ap) => (
              <div key={ap.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-500/20 pt-3">
                <div className="text-xs text-slate-900 dark:text-slate-100">
                  <div className="font-medium">{ap.title}</div>
                  <div className="text-slate-600 dark:text-slate-400">
                    {ap.action_type} · Risk: {ap.risk_level} · {formatTime(ap.created_at)}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => decideApproval(ap.id, 'approved')}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{t.actions.approve}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => decideApproval(ap.id, 'rejected')}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>{t.actions.reject}</span>
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Live Active Runs Strip */}
        {activeRuns.length > 0 && (
          <section className="rounded-xl border border-teal-600/30 bg-teal-600/5 dark:bg-teal-500/10 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-teal-800 dark:text-teal-200">
                {lang === 'ar' ? `عمليات نشطة الآن (${activeRuns.length})` : `Active Runs (${activeRuns.length})`}
              </span>
              <button
                type="button"
                onClick={stopAllRuns}
                className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300"
              >
                <Square className="h-3 w-3" />
                <span>{lang === 'ar' ? 'إيقاف الكل' : 'Stop All'}</span>
              </button>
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
                      onClick={() => controlRunById(r.runId, r.paused ? 'resume' : 'pause')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2a3946] bg-white dark:bg-[#10161b] px-2.5 py-1 text-[11px] font-medium"
                    >
                      {r.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                      <span>{r.paused ? t.actions.resume : t.actions.pause}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => controlRunById(r.runId, 'stop')}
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

        {/* Quick Run Launcher */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} — {a.role} ({a.model_id})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && goal.trim()) startRun(false);
              }}
              placeholder={t.agents.runGoalPlaceholder}
              className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
            />
            <div className="flex items-center gap-2 shrink-0">
              {activeRuns.length > 0 && (
                <button
                  type="button"
                  onClick={() => startRun(true)}
                  disabled={!goal.trim()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'إيقاف وبدء جديد' : 'Stop & Start New'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => startRun(false)}
                disabled={!goal.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{t.agents.startRun}</span>
              </button>
            </div>
          </div>
          {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        </section>

        {/* Clean Segmented Tabs */}
        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-200/70 dark:bg-[#10161b] p-1 border border-slate-200 dark:border-[#1e2933]">
          {([
            {id: 'trace' as const, label: lang === 'ar' ? 'التنفيذ والسجل' : 'Run Trace'},
            {id: 'agents' as const, label: lang === 'ar' ? `الوكلاء والنماذج (${agents.length})` : `Agents & Models (${agents.length})`},
            {id: 'browser' as const, label: lang === 'ar' ? 'المتصفح ومساحة العمل' : 'Browser & Workspace'},
          ]).map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setSubTab(tb.id)}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                subTab === tb.id
                  ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {tb.label}
            </button>
          ))}
        </div>

        {/* Agent Model Assignment */}
        {subTab === 'agents' && (
        <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'ar' ? 'الوكلاء والنماذج المخصّصة' : 'Agents & Assigned Models'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'ar'
                  ? 'اختر نموذجاً محمّلاً لكل وكيل أو طبّق نموذجاً واحداً على جميع الوكلاء.'
                  : 'Pick any downloaded model per agent or apply one model to all agents.'}
              </p>
            </div>
            {modelChoices.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bulkModel}
                  onChange={(e) => setBulkModel(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                >
                  {modelChoices.map((c) => (
                    <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={applyModelToAll}
                  className="rounded-lg border border-teal-600/50 bg-teal-600/10 hover:bg-teal-600/20 px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-200 whitespace-nowrap"
                >
                  {lang === 'ar' ? 'تطبيق على الكل' : 'Apply to all'}
                </button>
              </div>
            )}
          </div>
          {modelNotice && <p className="text-xs text-teal-700 dark:text-teal-400 font-mono">{modelNotice}</p>}
          <div className="divide-y divide-slate-100 dark:divide-[#172027]">
            {agents.map((a) => {
              const currentVal = encodeModelChoice(a.provider_id, a.model_id);
              const hasCurrent = modelChoices.some((c) => encodeModelChoice(c.providerId, c.modelId) === currentVal);
              const isMissing = modelChoices.length > 0 && !hasCurrent;
              const isConfirmingDelete = confirmDeleteAgentId === a.id;
              return (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-2.5 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{a.name}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500 dark:text-slate-400">{a.role}</span>
                      {isMissing && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          <span>{lang === 'ar' ? 'غير مثبّت' : 'Not installed'}</span>
                        </span>
                      )}
                    </div>
                    {a.system_prompt && (
                      <p className="truncate max-w-md text-[11px] text-slate-400 dark:text-slate-500">
                        {a.system_prompt}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {isMissing && (
                      <button
                        type="button"
                        onClick={() => updateAgentModel(a.id, encodeModelChoice(modelChoices[0].providerId, modelChoices[0].modelId))}
                        className="rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 whitespace-nowrap"
                        title={lang === 'ar' ? `تحويل إلى ${modelChoices[0].modelId}` : `Switch to ${modelChoices[0].modelId}`}
                      >
                        {lang === 'ar' ? 'إصلاح' : 'Fix'}
                      </button>
                    )}
                    <select
                      value={currentVal}
                      onChange={(e) => updateAgentModel(a.id, e.target.value)}
                      aria-label={`Model for ${a.name}`}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 ${
                        isMissing
                          ? 'border-amber-500/50 bg-amber-500/5 dark:bg-amber-500/10'
                          : 'border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10]'
                      }`}
                    >
                      {!hasCurrent && (
                        <option value={currentVal}>
                          {a.model_id} ({a.provider_id}{isMissing ? ` · ${lang === 'ar' ? 'غير مثبّت' : 'missing'}` : ''})
                        </option>
                      )}
                      {modelChoices.map((c) => (
                        <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => openEditAgent(a)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] hover:bg-slate-100 dark:hover:bg-[#172027] px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200"
                      title={lang === 'ar' ? 'تعديل الوكيل' : 'Edit agent'}
                      aria-label={`Edit ${a.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{lang === 'ar' ? 'تعديل' : 'Edit'}</span>
                    </button>
                    {isConfirmingDelete ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => deleteAgent(a.id)}
                          className="rounded-lg bg-rose-600 hover:bg-rose-700 p-1.5 text-white"
                          title={lang === 'ar' ? 'تأكيد الحذف' : 'Confirm delete'}
                          aria-label={`Confirm delete ${a.name}`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAgentId(null)}
                          className="rounded-lg border border-slate-200 dark:border-[#1e2933] p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-[#172027]"
                          title={t.actions.cancel}
                          aria-label="Cancel delete"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteAgentId(a.id)}
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] hover:border-rose-500/40 hover:bg-rose-500/10 p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                        title={lang === 'ar' ? 'حذف الوكيل' : 'Delete agent'}
                        aria-label={`Delete ${a.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        )}

        {/* Run Trace tab */}
        {subTab === 'trace' && (
        <div className="space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.agents.stepsTitle}</h2>
              {activeRun && (
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => controlRun('pause')} className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs hover:bg-slate-100 dark:hover:bg-[#172027]">
                    <Pause className="h-3 w-3" /> {t.actions.pause}
                  </button>
                  <button type="button" onClick={() => controlRun('resume')} className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs hover:bg-slate-100 dark:hover:bg-[#172027]">
                    <Play className="h-3 w-3" /> {t.actions.resume}
                  </button>
                  <button type="button" onClick={() => controlRun('stop')} className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-500/10">
                    <Square className="h-3 w-3" /> {t.actions.stop}
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027]">
              {steps.length === 0 && (
                <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Launch a run above or pick a recent run below to inspect every Plan → Act → Observe step live.
                </p>
              )}
              {steps.map((s) => (
                <div key={s.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-semibold text-teal-700 dark:text-teal-400">
                      #{s.step_index + 1} · {s.phase} · {s.tool_name}
                    </span>
                    <span className="tabular-nums">
                      {s.untrusted ? 'untrusted data · ' : ''}
                      {formatTime(s.created_at)}
                    </span>
                  </div>
                  <pre className="whitespace-pre-wrap break-words text-xs font-mono text-slate-700 dark:text-slate-200 leading-relaxed max-h-48 overflow-y-auto">
                    {s.output_text}
                  </pre>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {lang === 'ar' ? `العمليات الأخيرة (${runs.length})` : `Recent Runs (${runs.length})`}
                </h3>
                {runs.length > 0 && (
                  confirmClearRuns ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={clearRecentRuns}
                        className="rounded-md bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white"
                      >
                        {lang === 'ar' ? 'تأكيد مسح السجل' : 'Confirm clear'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearRuns(false)}
                        className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2 py-1 text-[11px] text-slate-500"
                      >
                        {t.actions.cancel}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearRuns(true)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-[11px] text-slate-500 hover:text-rose-600 hover:border-rose-500/40 transition-colors"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{lang === 'ar' ? 'مسح الكل' : 'Clear all'}</span>
                    </button>
                  )
                )}
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027]">
                {runs.length === 0 && (
                  <p className="p-4 text-xs text-slate-400">
                    {lang === 'ar' ? 'لا توجد عمليات مسجّلة بعد.' : 'No runs recorded yet.'}
                  </p>
                )}
                {runs.slice(0, 12).map((r) => (
                  <div
                    key={r.id}
                    className={`group flex items-center justify-between gap-2 px-4 py-2.5 text-xs hover:bg-slate-50 dark:hover:bg-[#141c22] ${
                      activeRun?.id === r.id ? 'bg-slate-100 dark:bg-[#172027]' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectRun(r)}
                      className="flex min-w-0 flex-1 items-center justify-between gap-3 text-start"
                    >
                      <span className="truncate font-medium text-slate-900 dark:text-slate-100">{r.goal}</span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500">{r.status} · {r.source}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteRun(r.id)}
                      className="shrink-0 p-1 text-slate-400 hover:text-rose-500 transition-colors"
                      aria-label={t.actions.delete}
                      title={t.actions.delete}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        )}

        {/* Browser & Workspace tab */}
        {subTab === 'browser' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Browser Control & Takeover */}
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  <Globe className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                  <span>{t.agents.browserTitle}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={loadBrowserStatus}
                    className="p-1 text-slate-400 hover:text-teal-600 dark:hover:text-teal-400"
                    title="Refresh browser service status"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  {activeRun && (
                    <button
                      type="button"
                      onClick={() => controlRun(activeRun.takeover_active ? 'handback' : 'takeover')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
                    >
                      <Hand className="h-3 w-3" />
                      <span>{activeRun.takeover_active ? t.actions.handBack : t.actions.takeOver}</span>
                    </button>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                {browserStatus?.playwrightConnected
                  ? 'Playwright Chromium connected · live PNG screenshots, click, and fill enabled.'
                  : 'HTTP extract fallback active — run docker compose --profile browser up -d locally for screenshots, click & fill.'}
              </p>

              <form onSubmit={browserNavigate} className="flex gap-2">
                <input
                  type="url"
                  value={browserUrl}
                  onChange={(e) => setBrowserUrl(e.target.value)}
                  placeholder="https://example.com"
                  className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
                <button
                  type="submit"
                  disabled={browserBusy || !browserUrl.trim()}
                  className="rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0"
                >
                  {browserBusy ? '...' : 'Navigate'}
                </button>
              </form>

              <div className="space-y-2 border-t border-slate-100 dark:border-[#172027] pt-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={browserSelector}
                    onChange={(e) => setBrowserSelector(e.target.value)}
                    placeholder="CSS selector (e.g. a, button, input[name=q])"
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={browserClick}
                    disabled={browserBusy || !browserSelector.trim()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027] disabled:opacity-40 shrink-0"
                  >
                    <MousePointerClick className="h-3.5 w-3.5" />
                    <span>Click</span>
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={browserFillValue}
                    onChange={(e) => setBrowserFillValue(e.target.value)}
                    placeholder="Value to type into selector..."
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={browserFill}
                    disabled={browserBusy || !browserSelector.trim()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027] disabled:opacity-40 shrink-0"
                  >
                    <Type className="h-3.5 w-3.5" />
                    <span>Fill</span>
                  </button>
                </div>
              </div>

              {browserError && (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-700 dark:text-rose-300">
                  {browserError}
                </p>
              )}

              {browserSnapshot ? (
                <div className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] overflow-hidden">
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-200 dark:border-[#1e2933] text-[11px] text-slate-500">
                    <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                      {browserSnapshot.title || browserSnapshot.url}
                    </span>
                    <span className="font-mono shrink-0">{browserSnapshot.mode}</span>
                  </div>
                  {browserSnapshot.screenshot_b64 && (
                    <img
                      src={`data:image/png;base64,${browserSnapshot.screenshot_b64}`}
                      alt={`Screenshot of ${browserSnapshot.url}`}
                      className="w-full max-h-56 object-cover object-top border-b border-slate-200 dark:border-[#1e2933]"
                    />
                  )}
                  <pre className="p-3 text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words max-h-36 overflow-y-auto leading-relaxed">
                    {browserSnapshot.text || 'No readable text extracted.'}
                  </pre>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] p-3 text-xs text-slate-500 dark:text-slate-400">
                  {activeRun?.takeover_active
                    ? 'Agent paused — you have manual browser control.'
                    : activeRun?.current_url
                      ? `Last URL: ${activeRun.current_url}`
                      : 'Enter a public URL above and click Navigate to inspect the page live.'}
                </div>
              )}
            </section>

            {/* Confined Workspace Files */}
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <FolderOpen className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <span>{t.agents.workspaceTitle}</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#172027] max-h-40 overflow-y-auto">
                {workspaceFiles.map((f) => (
                  <div key={f.path} className="flex items-center justify-between py-2 text-xs">
                    <span className="font-mono truncate text-slate-700 dark:text-slate-300">{f.path}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-slate-400 tabular-nums">{formatBytes(f.size)}</span>
                      {!f.isDir && (
                        <button type="button" onClick={() => deleteWorkspaceFile(f.path)} className="text-slate-400 hover:text-rose-500">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <form onSubmit={createWorkspaceFile} className="space-y-2 border-t border-slate-100 dark:border-[#172027] pt-3">
                <input value={newFilePath} onChange={(e) => setNewFilePath(e.target.value)} placeholder="notes/summary.txt" className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100" />
                <textarea value={newFileContent} onChange={(e) => setNewFileContent(e.target.value)} rows={2} placeholder="File contents..." className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100" />
                <button type="submit" className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] py-1.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-500/10">
                  Save to Isolated Workspace
                </button>
              </form>
            </section>
          </div>
        )}
      </div>

      {/* Edit Agent Modal */}
      {editingAgent && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setEditingAgent(null)}
        >
          <form
            onSubmit={saveAgentEdit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#172027] pb-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'ar' ? `تعديل الوكيل: ${editingAgent.name}` : `Edit Agent: ${editingAgent.name}`}
              </h2>
              <button
                type="button"
                onClick={() => setEditingAgent(null)}
                className="rounded-md p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label={t.actions.cancel}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {lang === 'ar' ? 'الاسم' : 'Name'}
                </span>
                <input
                  value={editingAgent.name}
                  onChange={(e) => setEditingAgent({...editingAgent, name: e.target.value})}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {lang === 'ar' ? 'الدور' : 'Role'}
                </span>
                <input
                  value={editingAgent.role}
                  onChange={(e) => setEditingAgent({...editingAgent, role: e.target.value})}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {lang === 'ar' ? 'النموذج المرتبط' : 'Assigned Model'}
                </span>
                {modelChoices.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editingAgent.useCustomModel}
                      onChange={(e) => setEditingAgent({...editingAgent, useCustomModel: e.target.checked})}
                      className="rounded border-slate-300 dark:border-[#2a3946] accent-teal-600"
                    />
                    <span>{lang === 'ar' ? 'معرّف مخصّص' : 'Custom ID'}</span>
                  </label>
                )}
              </div>
              {modelChoices.length > 0 && !editingAgent.useCustomModel ? (
                <>
                  <select
                    value={encodeModelChoice(editingAgent.providerId, editingAgent.modelId)}
                    onChange={(e) => {
                      const {providerId, modelId} = decodeModelChoice(e.target.value);
                      setEditingAgent({...editingAgent, providerId, modelId});
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
                  >
                    {!modelChoices.some(
                      (c) =>
                        encodeModelChoice(c.providerId, c.modelId) ===
                        encodeModelChoice(editingAgent.providerId, editingAgent.modelId)
                    ) && (
                      <option value={encodeModelChoice(editingAgent.providerId, editingAgent.modelId)}>
                        {editingAgent.modelId} ({editingAgent.providerId} · {lang === 'ar' ? 'غير مثبّت' : 'not installed'})
                      </option>
                    )}
                    {modelChoices.map((c) => (
                      <option key={encodeModelChoice(c.providerId, c.modelId)} value={encodeModelChoice(c.providerId, c.modelId)}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  {!modelChoices.some(
                    (c) =>
                      encodeModelChoice(c.providerId, c.modelId) ===
                      encodeModelChoice(editingAgent.providerId, editingAgent.modelId)
                  ) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-700 dark:text-amber-300">
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>
                          {lang === 'ar'
                            ? 'هذا النموذج غير مثبّت حالياً — اختر نموذجاً من القائمة.'
                            : 'This model is not currently installed — pick one from the list.'}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingAgent({
                            ...editingAgent,
                            providerId: modelChoices[0].providerId,
                            modelId: modelChoices[0].modelId,
                          })
                        }
                        className="font-medium underline underline-offset-2"
                      >
                        {lang === 'ar' ? `استخدم ${modelChoices[0].modelId}` : `Use ${modelChoices[0].modelId}`}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={editingAgent.providerId}
                    onChange={(e) => setEditingAgent({...editingAgent, providerId: e.target.value})}
                    placeholder="Provider ID (ollama / google)"
                    className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
                  />
                  <input
                    value={editingAgent.modelId}
                    onChange={(e) => setEditingAgent({...editingAgent, modelId: e.target.value})}
                    placeholder="Model ID (e.g. qwen2.5:1.5b)"
                    className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {lang === 'ar' ? 'تعليمات النظام (System Prompt)' : 'System Prompt'}
              </span>
              <textarea
                value={editingAgent.systemPrompt}
                onChange={(e) => setEditingAgent({...editingAgent, systemPrompt: e.target.value})}
                rows={4}
                className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </label>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {lang === 'ar' ? 'الأدوات المسموح بها' : 'Allowed Tools'}
              </span>
              <div className="flex flex-wrap gap-2">
                {TOOL_OPTIONS.map((tool) => {
                  const active = editingAgent.tools.includes(tool);
                  return (
                    <button
                      key={tool}
                      type="button"
                      onClick={() =>
                        setEditingAgent({
                          ...editingAgent,
                          tools: active ? editingAgent.tools.filter((x) => x !== tool) : [...editingAgent.tools, tool],
                        })
                      }
                      className={`rounded-md border px-2.5 py-1 text-xs font-mono ${
                        active
                          ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                          : 'border-slate-200 dark:border-[#1e2933] text-slate-500'
                      }`}
                    >
                      {tool}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={editingAgent.requireApproval}
                onChange={(e) => setEditingAgent({...editingAgent, requireApproval: e.target.checked})}
                className="rounded border-slate-300 dark:border-[#2a3946] accent-teal-600"
              />
              <span>
                {lang === 'ar'
                  ? 'طلب موافقة صريحة قبل الإجراءات الحساسة أو الخطرة'
                  : 'Require explicit approval before risky actions'}
              </span>
            </label>

            {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

            <div className="flex items-center justify-between gap-2 border-t border-slate-100 dark:border-[#172027] pt-3">
              {confirmDeleteAgentId === editingAgent.id ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => deleteAgent(editingAgent.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{lang === 'ar' ? 'تأكيد الحذف' : 'Confirm delete'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAgentId(null)}
                    className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-500"
                  >
                    {t.actions.cancel}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteAgentId(editingAgent.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 hover:bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'حذف' : 'Delete'}</span>
                </button>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingAgent(null)}
                  className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3.5 py-1.5 text-xs"
                >
                  {t.actions.cancel}
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 px-4 py-1.5 text-xs font-semibold text-white"
                >
                  {editSaving ? '...' : t.actions.save}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
