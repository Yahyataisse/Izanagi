import {useEffect, useState} from 'react';
import {Download, FileCode2, Lock, Plus, Search, Trash2, Upload} from 'lucide-react';
import type {AuditLog, Lang, MemoryItem, ProviderInfo, RagDocument, RepoBundleFile, Theme} from '../types';
import {api, formatBytes, formatTime} from '../lib/api';
import {getCopy} from '../i18n';
import {PWAInstallButton} from '../components/PWAInstallButton';

interface SettingsPageProps {
  lang: Lang;
  theme: Theme;
  lockEnabled: boolean;
  providers: ProviderInfo[];
  onChangeLang: (l: Lang) => void;
  onChangeTheme: (th: Theme) => void;
  onRefreshProviders: () => void;
  onLockChanged: (enabled: boolean) => void;
  onOpenWizard: () => void;
}

export function SettingsPage({
  lang,
  theme,
  lockEnabled,
  providers,
  onChangeLang,
  onChangeTheme,
  onRefreshProviders,
  onLockChanged,
  onOpenWizard,
}: SettingsPageProps) {
  const t = getCopy(lang);
  const [tab, setTab] = useState<'general' | 'providers' | 'memory' | 'rag' | 'security' | 'repo'>('providers');
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [newMem, setNewMem] = useState({key: '', content: ''});
  const [docs, setDocs] = useState<RagDocument[]>([]);
  const [ragQuery, setRagQuery] = useState('');
  const [ragHits, setRagHits] = useState<Array<{documentName: string; chunkIndex: number; content: string; score: number}>>([]);
  const [docForm, setDocForm] = useState({name: '', content: ''});
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [bundleFiles, setBundleFiles] = useState<RepoBundleFile[]>([]);
  const [previewFile, setPreviewFile] = useState<RepoBundleFile | null>(null);
  const [provEdits, setProvEdits] = useState<Record<string, {baseUrl: string; apiKey: string; defaultModel: string}>>({});
  const [provStatus, setProvStatus] = useState<Record<string, string>>({});
  const [newPassword, setNewPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmClearMemories, setConfirmClearMemories] = useState(false);
  const [confirmClearDocs, setConfirmClearDocs] = useState(false);
  const [confirmClearAudit, setConfirmClearAudit] = useState(false);

  useEffect(() => {
    const edits: Record<string, {baseUrl: string; apiKey: string; defaultModel: string}> = {};
    providers.forEach((p) => {
      edits[p.id] = {baseUrl: p.baseUrl, apiKey: '', defaultModel: p.defaultModel};
    });
    setProvEdits(edits);
  }, [providers]);

  const loadTab = async (active: typeof tab) => {
    if (active === 'memory') {
      const res = await api<{memories: MemoryItem[]}>('/api/memories');
      setMemories(res.memories);
    } else if (active === 'rag') {
      const res = await api<{documents: RagDocument[]}>('/api/rag/documents');
      setDocs(res.documents);
    } else if (active === 'security') {
      const res = await api<{logs: AuditLog[]}>('/api/audit');
      setLogs(res.logs);
    } else if (active === 'repo') {
      const res = await api<{files: RepoBundleFile[]}>('/api/repo-bundle/files');
      setBundleFiles(res.files);
      if (!previewFile && res.files[0]) setPreviewFile(res.files[0]);
    }
  };

  useEffect(() => {
    loadTab(tab);
  }, [tab]);

  const saveProvider = async (p: ProviderInfo, enabled?: boolean) => {
    const ed = provEdits[p.id] || {baseUrl: p.baseUrl, apiKey: '', defaultModel: p.defaultModel};
    await api(`/api/providers/${p.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        baseUrl: p.type === 'google' ? undefined : ed.baseUrl,
        apiKey: p.type === 'google' ? undefined : ed.apiKey || undefined,
        defaultModel: ed.defaultModel,
        enabled: enabled !== undefined ? enabled : p.enabled,
      }),
    });
    setProvStatus((prev) => ({...prev, [p.id]: 'Saved.'}));
    onRefreshProviders();
  };

  const testProvider = async (id: string) => {
    setProvStatus((prev) => ({...prev, [id]: 'Testing...'}));
    const res = await api<{ok: boolean; message: string}>(`/api/providers/${id}/test`, {method: 'POST'});
    setProvStatus((prev) => ({...prev, [id]: res.message}));
  };

  const addMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMem.key.trim() || !newMem.content.trim()) return;
    await api('/api/memories', {method: 'POST', body: JSON.stringify(newMem)});
    setNewMem({key: '', content: ''});
    loadTab('memory');
  };

  const deleteMemory = async (id: string) => {
    await api(`/api/memories/${id}`, {method: 'DELETE'});
    loadTab('memory');
  };

  const clearAllMemories = async () => {
    await api('/api/memories', {method: 'DELETE'});
    setMemories([]);
    setConfirmClearMemories(false);
    setNotice(lang === 'ar' ? 'تم مسح جميع الذكريات.' : 'All long-term memories cleared.');
  };

  const clearAllDocs = async () => {
    await api('/api/rag/documents', {method: 'DELETE'});
    setDocs([]);
    setRagHits([]);
    setConfirmClearDocs(false);
    setNotice(lang === 'ar' ? 'تم مسح جميع المستندات المفهرسة.' : 'All indexed RAG documents cleared.');
  };

  const deleteAuditLog = async (id: string) => {
    await api(`/api/audit/${encodeURIComponent(id)}`, {method: 'DELETE'});
    setLogs((prev) => prev.filter((l) => l.id !== id));
  };

  const clearAllAuditLogs = async () => {
    await api('/api/audit', {method: 'DELETE'});
    setLogs([]);
    setConfirmClearAudit(false);
    setNotice(lang === 'ar' ? 'تم مسح سجل التدقيق.' : 'Audit log cleared.');
  };

  const indexDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docForm.name.trim() || !docForm.content.trim()) return;
    await api('/api/rag/documents', {method: 'POST', body: JSON.stringify({...docForm, mimeType: 'text/plain'})});
    setDocForm({name: '', content: ''});
    setNotice('Document chunked and indexed locally in SQLite.');
    loadTab('rag');
  };

  const handleUploadText = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      await api('/api/rag/documents', {
        method: 'POST',
        body: JSON.stringify({name: f.name, mimeType: f.type || 'text/plain', content: String(reader.result || '')}),
      });
      setNotice(`Indexed "${f.name}" locally.`);
      loadTab('rag');
    };
    reader.readAsText(f);
  };

  const searchRag = async () => {
    if (!ragQuery.trim()) return;
    const res = await api<{results: typeof ragHits}>(`/api/rag/search?q=${encodeURIComponent(ragQuery.trim())}`);
    setRagHits(res.results);
  };

  const updateLock = async (disableLock = false) => {
    const res = await api<{lockEnabled: boolean}>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(disableLock ? {disableLock: true} : {newPassword}),
    });
    setNewPassword('');
    onLockChanged(res.lockEnabled);
    setNotice(disableLock ? 'Workspace lock disabled.' : 'Workspace password updated.');
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.settings.title}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.settings.subtitle}</p>
          </div>
          <a
            href="/api/repo-bundle/download"
            className="inline-flex items-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t.actions.downloadRepo}</span>
          </a>
        </div>

        {/* Segmented tabs */}
        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-200/70 dark:bg-[#10161b] p-1 border border-slate-200 dark:border-[#1e2933]">
          {(['general', 'providers', 'memory', 'rag', 'security', 'repo'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setNotice('');
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === k
                  ? 'bg-white dark:bg-[#172027] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t.settings.tabs[k]}
            </button>
          ))}
        </div>

        {notice && <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2 text-xs text-teal-800 dark:text-teal-200">{notice}</div>}

        {tab === 'general' && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Language &amp; Direction</div>
                  <div className="text-xs text-slate-500">Switch between English (LTR) and Arabic (RTL).</div>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => onChangeLang('en')} className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${lang === 'en' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>English (LTR)</button>
                  <button type="button" onClick={() => onChangeLang('ar')} className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${lang === 'ar' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>العربية (RTL)</button>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 dark:border-[#172027] pt-5">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Appearance</div>
                  <div className="text-xs text-slate-500">Minimalist Obsidian (dark) or Alabaster (light) studio theme.</div>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => onChangeTheme('dark')} className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${theme === 'dark' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>Obsidian (Dark)</button>
                  <button type="button" onClick={() => onChangeTheme('light')} className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${theme === 'light' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>Alabaster (Light)</button>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 dark:border-[#172027] pt-5">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Setup Wizard &amp; PWA</div>
                  <div className="text-xs text-slate-500">Re-run first-time setup or install Izanagi as a desktop/mobile app.</div>
                </div>
                <div className="flex items-center gap-2">
                  <PWAInstallButton label={t.actions.installApp} />
                  <button type="button" onClick={onOpenWizard} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-[#172027]">
                    Launch Setup Wizard
                  </button>
                </div>
              </div>
            </section>

            {/* Brand Showcase & GitHub Assets */}
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {lang === 'ar' ? 'صور المشروع والهوية البصرية' : 'Brand Assets & Social Showcase'}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {lang === 'ar'
                      ? 'صممها وطورها kyro dev yahya — جاهزة للنشر على GitHub ومنصات التواصل الاجتماعي.'
                      : 'Built by kyro dev yahya — ready for GitHub README, OpenGraph previews, and social posts.'}
                  </p>
                </div>
                <span className="text-xs font-mono text-teal-700 dark:text-teal-400">
                  by kyro dev yahya · MIT
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {[
                  {
                    src: '/images/izanagi-banner.jpg',
                    file: 'izanagi-banner.jpg',
                    title: lang === 'ar' ? 'بانر المشروع (GitHub)' : 'Hero Banner',
                  },
                  {
                    src: '/images/izanagi-social.jpg',
                    file: 'izanagi-social.jpg',
                    title: lang === 'ar' ? 'لقطة ترويجية للمنشورات' : 'Social Showcase Shot',
                  },
                  {
                    src: '/images/izanagi-architecture.jpg',
                    file: 'izanagi-architecture.jpg',
                    title: lang === 'ar' ? 'تصميم المعمارية' : 'Architecture Visual',
                  },
                ].map((asset) => (
                  <div
                    key={asset.file}
                    className="overflow-hidden rounded-xl border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] flex flex-col"
                  >
                    <div className="aspect-video w-full overflow-hidden bg-slate-900">
                      <img
                        src={asset.src}
                        alt={asset.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{asset.title}</span>
                      <a
                        href={asset.src}
                        download={asset.file}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-2.5 py-1 text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:border-teal-500/50 shrink-0"
                      >
                        <Download className="h-3 w-3" />
                        <span>{lang === 'ar' ? 'تحميل' : 'Save'}</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === 'providers' && (
          <div className="space-y-4">
            {providers.map((p) => {
              const ed = provEdits[p.id] || {baseUrl: p.baseUrl, apiKey: '', defaultModel: p.defaultModel};
              return (
                <section key={p.id} className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                      <div className="text-xs text-slate-400">
                        {p.isLocal ? 'Local runtime' : 'Optional cloud provider (off by default)'} · {p.type}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => saveProvider(p, !p.enabled)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        p.enabled
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-[#1e2933] text-slate-500'
                      }`}
                    >
                      {p.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  {p.type === 'google' ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-center">
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Managed server-side via environment secret ({p.envKeyConfigured ? 'configured' : 'not set in Settings > Secrets'}).
                      </div>
                      <select
                        value={ed.defaultModel}
                        onChange={(e) => setProvEdits((prev) => ({...prev, [p.id]: {...ed, defaultModel: e.target.value}}))}
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      >
                        <option value="gemini-helium">gemini-helium</option>
                        <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                        <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                      </select>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <input
                        value={ed.baseUrl}
                        onChange={(e) => setProvEdits((prev) => ({...prev, [p.id]: {...ed, baseUrl: e.target.value}}))}
                        placeholder="http://localhost:11434"
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                      <input
                        value={ed.defaultModel}
                        onChange={(e) => setProvEdits((prev) => ({...prev, [p.id]: {...ed, defaultModel: e.target.value}}))}
                        placeholder="Default model ID"
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                      <input
                        type="password"
                        value={ed.apiKey}
                        onChange={(e) => setProvEdits((prev) => ({...prev, [p.id]: {...ed, apiKey: e.target.value}}))}
                        placeholder={p.hasApiKey ? `Saved (${p.maskedApiKey})` : p.isLocal ? 'Optional API key' : 'API key (encrypted at rest)'}
                        className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-500 font-mono">{provStatus[p.id] || ''}</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => testProvider(p.id)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-[#172027]">
                        {t.actions.test}
                      </button>
                      <button type="button" onClick={() => saveProvider(p)} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white">
                        {t.actions.save}
                      </button>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {tab === 'memory' && (
          <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Long-Term Memory (Editable &amp; Local)</h2>
              {memories.length > 0 && (
                confirmClearMemories ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button type="button" onClick={clearAllMemories} className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-semibold text-white">
                      {lang === 'ar' ? 'تأكيد مسح الكل' : 'Confirm clear'}
                    </button>
                    <button type="button" onClick={() => setConfirmClearMemories(false)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-500">
                      {t.actions.cancel}
                    </button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmClearMemories(true)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-500 hover:text-rose-600">
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{lang === 'ar' ? 'مسح الكل' : 'Clear all'}</span>
                  </button>
                )
              )}
            </div>
            <form onSubmit={addMemory} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input value={newMem.key} onChange={(e) => setNewMem({...newMem, key: e.target.value})} placeholder="Topic (e.g. Preference)" className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
              <input value={newMem.content} onChange={(e) => setNewMem({...newMem, content: e.target.value})} placeholder="Remember this fact across chats..." className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
              <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white">
                <Plus className="h-3.5 w-3.5" /> Add Memory
              </button>
            </form>
            <div className="divide-y divide-slate-100 dark:divide-[#172027]">
              {memories.length === 0 && <p className="py-4 text-xs text-slate-400">No memories stored yet.</p>}
              {memories.map((m) => (
                <div key={m.id} className="flex items-start justify-between gap-4 py-3 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{m.key}:</span>{' '}
                    <span className="text-slate-600 dark:text-slate-300">{m.content}</span>
                    <div className="mt-0.5 text-[11px] text-slate-400">{m.source} · {formatTime(m.updated_at)}</div>
                  </div>
                  <button type="button" onClick={() => deleteMemory(m.id)} className="text-slate-400 hover:text-rose-500">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'rag' && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Local Document Q&amp;A (SQLite BM25 Index)</h2>
                <div className="flex flex-wrap items-center gap-2">
                  {docs.length > 0 && (
                    confirmClearDocs ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button type="button" onClick={clearAllDocs} className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1.5 text-xs font-semibold text-white">
                          {lang === 'ar' ? 'تأكيد مسح الكل' : 'Confirm clear'}
                        </button>
                        <button type="button" onClick={() => setConfirmClearDocs(false)} className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-500">
                          {t.actions.cancel}
                        </button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setConfirmClearDocs(true)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs text-slate-500 hover:text-rose-600">
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{lang === 'ar' ? 'مسح الكل' : 'Clear all'}</span>
                      </button>
                    )
                  )}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-[#172027]">
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload .txt / .md / .json</span>
                    <input type="file" accept=".txt,.md,.json,.csv" className="hidden" onChange={(e) => handleUploadText(e.target.files)} />
                  </label>
                </div>
              </div>
              <form onSubmit={indexDoc} className="space-y-2">
                <input value={docForm.name} onChange={(e) => setDocForm({...docForm, name: e.target.value})} placeholder="Document title (e.g. architecture-notes.md)" className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
                <textarea value={docForm.content} onChange={(e) => setDocForm({...docForm, content: e.target.value})} rows={3} placeholder="Paste document text to chunk and index locally..." className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
                <button type="submit" className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white">Index Locally</button>
              </form>
              <div className="divide-y divide-slate-100 dark:divide-[#172027]">
                {docs.map((d) => (
                  <div key={d.id} className="flex items-center justify-between py-2.5 text-xs">
                    <div>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{d.name}</span>
                      <span className="mx-2 text-slate-400">·</span>
                      <span className="tabular-nums text-slate-500">{d.chunk_count} chunks · {formatBytes(d.size_bytes)}</span>
                    </div>
                    <button type="button" onClick={async () => { await api(`/api/rag/documents/${d.id}`, {method: 'DELETE'}); loadTab('rag'); }} className="text-slate-400 hover:text-rose-500">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
              <div className="flex gap-2">
                <input value={ragQuery} onChange={(e) => setRagQuery(e.target.value)} placeholder="Test semantic/keyword search across indexed chunks..." className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
                <button type="button" onClick={searchRag} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-3 py-2 text-xs font-medium">
                  <Search className="h-3.5 w-3.5" /> Search
                </button>
              </div>
              {ragHits.map((h, i) => (
                <div key={i} className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] p-3 text-xs space-y-1">
                  <div className="font-mono text-[11px] text-teal-700 dark:text-teal-400">{h.documentName} · chunk #{h.chunkIndex} · score {h.score}</div>
                  <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{h.content}</p>
                </div>
              ))}
            </section>
          </div>
        )}

        {tab === 'security' && (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Lock className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <span>Optional Local Workspace Login Lock</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Currently {lockEnabled ? 'protected by password' : 'open (no login required)'}. Passwords are hashed server-side with scrypt and admin login persists securely via an HttpOnly session cookie stored in SQLite (30 days when &ldquo;Keep me signed in&rdquo; is checked).
              </p>
              <div className="flex flex-wrap gap-2">
                <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New password (min 4 chars)" className="flex-1 min-w-[200px] rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-xs text-slate-900 dark:text-slate-100" />
                <button type="button" disabled={newPassword.length < 4} onClick={() => updateLock(false)} className="rounded-lg bg-teal-600 disabled:opacity-40 px-4 py-2 text-xs font-semibold text-white">Save Lock Password</button>
                {lockEnabled && (
                  <button type="button" onClick={() => updateLock(true)} className="rounded-lg border border-rose-500/40 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">Disable Lock</button>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-slate-200 dark:border-[#1e2933]">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Audit Log ({logs.length})</span>
                {logs.length > 0 && (
                  confirmClearAudit ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button type="button" onClick={clearAllAuditLogs} className="rounded-md bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-semibold text-white">
                        {lang === 'ar' ? 'تأكيد مسح الكل' : 'Confirm clear'}
                      </button>
                      <button type="button" onClick={() => setConfirmClearAudit(false)} className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-500">
                        {t.actions.cancel}
                      </button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setConfirmClearAudit(true)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-500 hover:text-rose-600">
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{lang === 'ar' ? 'مسح الكل' : 'Clear all'}</span>
                    </button>
                  )
                )}
              </div>
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#1e2933] text-slate-500">
                      <th className="px-4 py-2 text-start font-medium">Time</th>
                      <th className="px-4 py-2 text-start font-medium">Actor</th>
                      <th className="px-4 py-2 text-start font-medium">Action</th>
                      <th className="px-4 py-2 text-start font-medium">Risk</th>
                      <th className="px-4 py-2 text-start font-medium">Outcome</th>
                      <th className="px-4 py-2 text-end font-medium" aria-label={t.actions.delete} />
                    </tr>
                  </thead>
                  <tbody>
                    {logs.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-400">
                          {lang === 'ar' ? 'سجل التدقيق فارغ.' : 'Audit log is empty.'}
                        </td>
                      </tr>
                    )}
                    {logs.map((l) => (
                      <tr key={l.id} className="border-b border-slate-100 dark:border-[#172027]">
                        <td className="px-4 py-2 tabular-nums text-slate-400 whitespace-nowrap">{formatTime(l.created_at)}</td>
                        <td className="px-4 py-2 font-mono text-slate-700 dark:text-slate-300">{l.actor}</td>
                        <td className="px-4 py-2 font-mono text-slate-900 dark:text-slate-100">{l.action}</td>
                        <td className={`px-4 py-2 font-medium ${l.risk_level === 'high' ? 'text-rose-600 dark:text-rose-400' : l.risk_level === 'medium' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}`}>{l.risk_level}</td>
                        <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{l.outcome}</td>
                        <td className="px-4 py-2 text-end">
                          <button
                            type="button"
                            onClick={() => deleteAuditLog(l.id)}
                            className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                            aria-label={t.actions.delete}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {tab === 'repo' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <aside className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027] max-h-[540px] overflow-y-auto">
              {bundleFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setPreviewFile(f)}
                  className={`w-full text-start px-4 py-2.5 text-xs hover:bg-slate-50 dark:hover:bg-[#141c22] ${
                    previewFile?.path === f.path ? 'bg-slate-100 dark:bg-[#172027]' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                    <FileCode2 className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                    <span className="truncate">{f.path}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400 truncate">{f.description}</div>
                </button>
              ))}
            </aside>
            <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-[#1e2933] bg-slate-950 text-slate-100 overflow-hidden flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs">
                <span className="font-mono text-teal-400">{previewFile?.path || 'Select a file'}</span>
                <a href="/api/repo-bundle/download" className="text-slate-300 hover:text-white underline underline-offset-2">
                  Download all (.zip)
                </a>
              </div>
              <pre dir="ltr" className="flex-1 overflow-auto p-4 text-xs font-mono leading-relaxed max-h-[490px]">
                <code>{previewFile?.content || ''}</code>
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
