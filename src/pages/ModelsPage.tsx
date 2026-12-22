import {useEffect, useState} from 'react';
import {AlertTriangle, Cpu, Download, Gauge, HardDrive, RefreshCw, Search, Trash2} from 'lucide-react';
import type {HardwareProfile, HfResolutionResult, Lang, RecommendedModel} from '../types';
import {api, formatBytes, getAuthToken} from '../lib/api';
import {getCopy} from '../i18n';

interface SavedModel {
  id: string;
  name: string;
  size_bytes: number;
  quantization: string;
  sha256: string;
  estimated_ram_gb: number;
  last_benchmark_json: string | null;
}

export function ModelsPage({lang}: {lang: Lang}) {
  const t = getCopy(lang);
  const [hw, setHw] = useState<HardwareProfile | null>(null);
  const [recommended, setRecommended] = useState<RecommendedModel[]>([]);
  const [savedModels, setSavedModels] = useState<SavedModel[]>([]);
  const [ollamaReachable, setOllamaReachable] = useState(false);
  const [liveOllama, setLiveOllama] = useState<Array<{name: string; size: number; quantization: string}>>([]);
  const [query, setQuery] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolved, setResolved] = useState<HfResolutionResult | null>(null);
  const [error, setError] = useState('');
  const [pullStatus, setPullStatus] = useState('');
  const [pullProgress, setPullProgress] = useState<number | null>(null);
  const [confirmModel, setConfirmModel] = useState<{name: string; ram: number; sha256?: string; quant?: string; sizeBytes?: number} | null>(null);
  const [benchResult, setBenchResult] = useState<string>('');

  const loadAll = async () => {
    try {
      const [hwData, modData] = await Promise.all([
        api<{hardware: HardwareProfile; recommended: RecommendedModel[]}>('/api/hardware'),
        api<{models: SavedModel[]; liveOllama: Array<{name: string; size: number; quantization: string}>; ollamaReachable: boolean}>('/api/models'),
      ]);
      setHw(hwData.hardware);
      setRecommended(hwData.recommended);
      setSavedModels(modData.models);
      setLiveOllama(modData.liveOllama);
      setOllamaReachable(modData.ollamaReachable);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to detect hardware.');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleResolve = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setResolving(true);
    setError('');
    setResolved(null);
    try {
      const res = await api<HfResolutionResult>(`/api/models/resolve?q=${encodeURIComponent(query.trim())}`);
      setResolved(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resolution failed.');
    } finally {
      setResolving(false);
    }
  };

  const pullModel = async (opts: {name: string; ram: number; sha256?: string; quant?: string; sizeBytes?: number; force?: boolean}) => {
    if (hw && opts.ram > hw.usableMemoryGb && !opts.force) {
      setConfirmModel(opts);
      return;
    }
    setConfirmModel(null);
    setError('');
    setPullStatus(`Starting download of ${opts.name}...`);
    setPullProgress(0);
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      const token = getAuthToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/models/pull', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: opts.name,
          force: Boolean(opts.force),
          sha256: opts.sha256 || '',
          quantization: opts.quant || '',
          sizeBytes: opts.sizeBytes || 0,
          estimatedRamGb: opts.ram,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({error: `HTTP ${res.status}`}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      if (!res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        buf += decoder.decode(value, {stream: true});
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const obj = JSON.parse(line) as {status?: string; total?: number; completed?: number; error?: string};
          if (obj.error) throw new Error(obj.error);
          if (obj.status) setPullStatus(obj.status);
          if (obj.total && obj.completed) {
            setPullProgress(Math.round((obj.completed / obj.total) * 100));
          }
        }
      }
      setPullStatus(`Installed ${opts.name}`);
      setPullProgress(100);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
      setPullStatus('');
      setPullProgress(null);
    }
  };

  const deleteModel = async (id: string) => {
    await api(`/api/models/${encodeURIComponent(id)}`, {method: 'DELETE'});
    loadAll();
  };

  const runBenchmark = async (modelId: string) => {
    setBenchResult(`Benchmarking ${modelId}...`);
    try {
      const res = await api<{benchmark: {ttftMs: number; totalMs: number; tokensPerSec: number}}>('/api/models/benchmark', {
        method: 'POST',
        body: JSON.stringify({providerId: 'ollama', modelId}),
      });
      setBenchResult(`${modelId}: ${res.benchmark.tokensPerSec} tok/s · TTFT ${res.benchmark.ttftMs} ms · total ${res.benchmark.totalMs} ms`);
      loadAll();
    } catch (err) {
      setBenchResult(err instanceof Error ? err.message : 'Benchmark failed.');
    }
  };

  const applyModelToAllAgents = async (modelId: string, providerId = 'ollama') => {
    setError('');
    try {
      await api('/api/agents/set-model', {
        method: 'POST',
        body: JSON.stringify({providerId, modelId}),
      });
      setPullStatus(`All agents & default Ollama model set to ${modelId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign model.');
    }
  };

  const fitClass = (fit: 'Great' | 'OK' | 'Too large') =>
    fit === 'Great'
      ? 'text-emerald-700 dark:text-emerald-400'
      : fit === 'OK'
        ? 'text-amber-700 dark:text-amber-400'
        : 'text-rose-700 dark:text-rose-400';

  const fitText = (fit: 'Great' | 'OK' | 'Too large') =>
    fit === 'Great' ? t.models.fitGreat : fit === 'OK' ? t.models.fitOK : t.models.fitTooLarge;

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t.models.title}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.models.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Hardware</span>
          </button>
        </div>

        {/* Hardware readout */}
        {hw && (
          <section className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-slate-200 dark:border-[#1e2933] bg-slate-200 dark:bg-[#1e2933] sm:grid-cols-2 lg:grid-cols-4">
            <div className="bg-white dark:bg-[#10161b] p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Cpu className="h-3.5 w-3.5" />
                <span>CPU &amp; OS</span>
              </div>
              <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{hw.cpuCores} Cores · {hw.arch}</div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">{hw.os}</div>
            </div>
            <div className="bg-white dark:bg-[#10161b] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">System RAM</div>
              <div className="mt-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {hw.ramTotalGb} GB total
              </div>
              <div className="mt-0.5 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                {hw.ramFreeGb} GB free · ~{hw.usableMemoryGb} GB model budget
              </div>
            </div>
            <div className="bg-white dark:bg-[#10161b] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">GPU / Accelerator</div>
              <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{hw.gpuName}</div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {hw.vramTotalGb > 0 ? `${hw.vramTotalGb} GB VRAM` : hw.recommendedRuntime}
              </div>
            </div>
            <div className="bg-white dark:bg-[#10161b] p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <HardDrive className="h-3.5 w-3.5" />
                <span>Free Disk</span>
              </div>
              <div className="mt-2 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {hw.diskFreeGb} GB free
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Ollama: {ollamaReachable ? 'Connected' : 'Not detected on host'}
              </div>
            </div>
          </section>
        )}

        {/* HF / URL / Ollama Resolver */}
        <section className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.models.resolverTitle}</h2>
          <form onSubmit={handleResolve} className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-3 start-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.models.resolverPlaceholder}
                className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] py-2.5 ps-9 pe-3 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
              />
            </div>
            <button
              type="submit"
              disabled={resolving || !query.trim()}
              className="rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              {resolving ? 'Inspecting...' : t.actions.resolve}
            </button>
          </form>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          {pullStatus && (
            <div className="space-y-1.5 rounded-lg border border-teal-500/30 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">
              <div className="flex justify-between">
                <span>{pullStatus}</span>
                {pullProgress !== null && <span className="font-mono tabular-nums">{pullProgress}%</span>}
              </div>
              {pullProgress !== null && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-teal-950/20 dark:bg-teal-950">
                  <div className="h-full bg-teal-600 dark:bg-teal-400 transition-all" style={{width: `${pullProgress}%`}} />
                </div>
              )}
            </div>
          )}

          {resolved && (
            <div className="space-y-3 border-t border-slate-200 dark:border-[#1e2933] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                <div>
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{resolved.resolvedRepo}</span>
                  <span className="mx-2">·</span>
                  <span>{resolved.format}</span>
                  <span className="mx-2">·</span>
                  <span>{resolved.architecture}</span>
                </div>
                <span className={resolved.supported ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-rose-700 dark:text-rose-400 font-medium'}>
                  {resolved.supported ? 'Runnable' : 'Unsupported format / arch'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{resolved.supportNote}</p>

              {resolved.warnings.map((w, i) => (
                <div key={i} className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}

              {resolved.variants.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#1e2933] text-slate-500 dark:text-slate-400">
                        <th className="py-2 text-start font-medium">File / Quant</th>
                        <th className="py-2 text-end font-medium">Size</th>
                        <th className="py-2 text-end font-medium">Est. RAM</th>
                        <th className="py-2 text-start ps-4 font-medium">Fit</th>
                        <th className="py-2 text-start font-medium">LFS SHA-256</th>
                        <th className="py-2 text-end font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resolved.variants.slice(0, 12).map((v) => (
                        <tr key={v.filename} className="border-b border-slate-100 dark:border-[#172027]">
                          <td className="py-2.5 font-mono text-slate-900 dark:text-slate-100 max-w-[260px] truncate">{v.filename}</td>
                          <td className="py-2.5 text-end tabular-nums text-slate-600 dark:text-slate-300">{v.sizeGb} GB</td>
                          <td className="py-2.5 text-end tabular-nums text-slate-600 dark:text-slate-300">~{v.estimatedRamGb} GB</td>
                          <td className={`py-2.5 ps-4 font-medium ${fitClass(v.fit)}`}>{fitText(v.fit)}</td>
                          <td className="py-2.5 font-mono text-[11px] text-slate-400 max-w-[140px] truncate" title={v.sha256}>{v.sha256}</td>
                          <td className="py-2.5 text-end">
                            <button
                              type="button"
                              onClick={() =>
                                pullModel({
                                  name: resolved.inputType === 'ollama_name' ? v.filename : `hf.co/${resolved.resolvedRepo}:${v.quantization}`,
                                  ram: v.estimatedRamGb,
                                  sha256: v.sha256,
                                  quant: v.quantization,
                                  sizeBytes: v.sizeBytes,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"
                            >
                              <Download className="h-3 w-3" />
                              <span>{t.actions.pull}</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Recommended local models */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.models.recommendedTitle}</h2>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b]">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1e2933] text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3 text-start font-medium">Model</th>
                  <th className="px-4 py-3 text-start font-medium">Quant</th>
                  <th className="px-4 py-3 text-end font-medium">Size</th>
                  <th className="px-4 py-3 text-end font-medium">Est. RAM</th>
                  <th className="px-4 py-3 text-start font-medium">Arabic</th>
                  <th className="px-4 py-3 text-start font-medium">Fit</th>
                  <th className="px-4 py-3 text-end font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {recommended.map((m) => (
                  <tr key={m.id} className="border-b border-slate-100 dark:border-[#172027] last:border-0 hover:bg-slate-50 dark:hover:bg-[#141c22]">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{m.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">{m.ollamaName} · {m.contextK}k ctx</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 dark:text-slate-300">{m.quantization}</td>
                    <td className="px-4 py-3 text-end tabular-nums text-slate-600 dark:text-slate-300">{m.sizeGb} GB</td>
                    <td className="px-4 py-3 text-end tabular-nums text-slate-600 dark:text-slate-300">~{m.estimatedRamGb} GB</td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{m.arabicSupport}</td>
                    <td className="px-4 py-3">
                      <div className={`font-semibold ${fitClass(m.fit)}`}>{fitText(m.fit)}</div>
                    </td>
                    <td className="px-4 py-3 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => pullModel({name: m.ollamaName, ram: m.estimatedRamGb, quant: m.quantization, sizeBytes: Math.round(m.sizeGb * 1024 ** 3)})}
                        className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"
                      >
                        {t.actions.pull}
                      </button>
                      <button
                        type="button"
                        onClick={() => runBenchmark(m.ollamaName)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#172027]"
                      >
                        <Gauge className="h-3 w-3" />
                        <span>{t.actions.benchmark}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {benchResult && (
            <p className="text-xs font-mono text-slate-600 dark:text-slate-300">{benchResult}</p>
          )}
        </section>

        {/* Installed models */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t.models.installedTitle}</h2>
          <div className="rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] divide-y divide-slate-100 dark:divide-[#172027]">
            {liveOllama.length === 0 && savedModels.length === 0 && (
              <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No local Ollama models detected on this host yet. Start Ollama locally or deploy via the Docker Compose bundle in Settings → Docker &amp; Repo.
              </p>
            )}
            {liveOllama.map((m) => (
              <div key={m.name} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                <div>
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{m.name}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="tabular-nums text-slate-500">{formatBytes(m.size)}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono text-slate-500">{m.quantization}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyModelToAllAgents(m.name, 'ollama')}
                    className="rounded-md border border-teal-600/40 bg-teal-600/10 hover:bg-teal-600/20 px-2.5 py-1 text-xs font-medium text-teal-800 dark:text-teal-200 whitespace-nowrap"
                  >
                    {lang === 'ar' ? 'استخدام لكل الوكلاء' : 'Use for all agents'}
                  </button>
                  <button
                    type="button"
                    onClick={() => runBenchmark(m.name)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#172027]"
                  >
                    <Gauge className="h-3 w-3" />
                    <span>{t.actions.benchmark}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteModel(m.name)}
                    className="text-slate-400 hover:text-rose-500"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
            {savedModels.map((m) => (
              <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                <div>
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{m.name}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono text-slate-500">{m.quantization || 'GGUF'}</span>
                  {m.sha256 && (
                    <>
                      <span className="mx-2 text-slate-400">·</span>
                      <span className="font-mono text-[11px] text-slate-400">{m.sha256.slice(0, 12)}</span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyModelToAllAgents(m.id, 'ollama')}
                    className="rounded-md border border-teal-600/40 bg-teal-600/10 hover:bg-teal-600/20 px-2.5 py-1 text-xs font-medium text-teal-800 dark:text-teal-200 whitespace-nowrap"
                  >
                    {lang === 'ar' ? 'استخدام لكل الوكلاء' : 'Use for all agents'}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteModel(m.id)}
                    className="text-slate-400 hover:text-rose-500"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Oversized confirmation modal */}
        {confirmModel && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-6 space-y-4">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-base font-semibold">Memory Warning</h3>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">{t.models.warnTooLarge}</p>
              <div className="text-xs font-mono text-slate-500">
                {confirmModel.name} · ~{confirmModel.ram} GB est. RAM
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmModel(null)}
                  className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  {t.actions.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => pullModel({...confirmModel, force: true})}
                  className="rounded-lg bg-amber-600 hover:bg-amber-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  Download Anyway
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
