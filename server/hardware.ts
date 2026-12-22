import os from 'node:os';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

export interface HardwareProfile {
  os: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  ramTotalGb: number;
  ramFreeGb: number;
  diskFreeGb: number;
  diskTotalGb: number;
  gpuName: string;
  vramTotalGb: number;
  hasNvidiaGpu: boolean;
  isAppleSilicon: boolean;
  recommendedRuntime: string;
  usableMemoryGb: number;
}

export type FitLabel = 'Great' | 'OK' | 'Too large';

export interface RecommendedModel {
  id: string;
  name: string;
  ollamaName: string;
  hfRepo: string;
  family: string;
  paramsB: number;
  quantization: string;
  sizeGb: number;
  estimatedRamGb: number;
  contextK: number;
  arabicSupport: 'Strong' | 'Good' | 'Basic';
  capabilities: string[];
  fit: FitLabel;
  fitReason: string;
}

export interface HfVariant {
  filename: string;
  quantization: string;
  sizeBytes: number;
  sizeGb: number;
  estimatedRamGb: number;
  sha256: string;
  fit: FitLabel;
  downloadUrl: string;
  supportedByOllama: boolean;
}

export interface HfResolutionResult {
  input: string;
  inputType: 'hf_repo' | 'hf_url' | 'ollama_name';
  resolvedRepo: string;
  originalRepo: string;
  wasRedirectedToGguf: boolean;
  architecture: string;
  format: string;
  supported: boolean;
  supportNote: string;
  variants: HfVariant[];
  warnings: string[];
  readmeUrl: string;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function detectGpu(): {gpuName: string; vramTotalGb: number; hasNvidiaGpu: boolean} {
  try {
    const out = execFileSync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      {timeout: 2500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}
    ).trim();
    if (out) {
      const first = out.split('\n')[0];
      const [name, memMb] = first.split(',').map((s) => s.trim());
      const vramGb = round1((Number(memMb) || 0) / 1024);
      if (name) {
        return {gpuName: name, vramTotalGb: vramGb, hasNvidiaGpu: true};
      }
    }
  } catch {
    // No NVIDIA GPU or nvidia-smi unavailable
  }

  if (process.platform === 'darwin' && os.arch() === 'arm64') {
    const unifiedGb = round1((os.totalmem() / 1024 ** 3) * 0.72);
    return {gpuName: 'Apple Silicon Unified Memory (MLX / Metal)', vramTotalGb: unifiedGb, hasNvidiaGpu: false};
  }

  return {gpuName: 'CPU only (no dedicated GPU detected)', vramTotalGb: 0, hasNvidiaGpu: false};
}

function detectDisk(): {diskFreeGb: number; diskTotalGb: number} {
  try {
    const stats = fs.statfsSync(process.cwd());
    const total = (stats.blocks * stats.bsize) / 1024 ** 3;
    const free = (stats.bavail * stats.bsize) / 1024 ** 3;
    return {diskFreeGb: round1(free), diskTotalGb: round1(total)};
  } catch {
    return {diskFreeGb: 0, diskTotalGb: 0};
  }
}

export function detectHardware(): HardwareProfile {
  const cpus = os.cpus();
  const ramTotalGb = round1(os.totalmem() / 1024 ** 3);
  const ramFreeGb = round1(os.freemem() / 1024 ** 3);
  const {diskFreeGb, diskTotalGb} = detectDisk();
  const {gpuName, vramTotalGb, hasNvidiaGpu} = detectGpu();
  const isAppleSilicon = process.platform === 'darwin' && os.arch() === 'arm64';

  const usableMemoryGb = hasNvidiaGpu
    ? round1(vramTotalGb + Math.max(0, ramTotalGb * 0.35))
    : isAppleSilicon
      ? round1(ramTotalGb * 0.72)
      : round1(ramTotalGb * 0.78);

  const recommendedRuntime = isAppleSilicon
    ? 'MLX (native macOS) or Ollama'
    : hasNvidiaGpu
      ? 'Ollama / llama.cpp (NVIDIA CUDA) or vLLM'
      : 'Ollama / llama.cpp (CPU mode)';

  return {
    os: `${os.type()} ${os.release()}`,
    platform: process.platform,
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
    cpuCores: cpus.length || 1,
    ramTotalGb,
    ramFreeGb,
    diskFreeGb,
    diskTotalGb,
    gpuName,
    vramTotalGb,
    hasNvidiaGpu,
    isAppleSilicon,
    recommendedRuntime,
    usableMemoryGb,
  };
}

export function classifyFit(estimatedRamGb: number, hw: HardwareProfile): {fit: FitLabel; reason: string} {
  if (hw.hasNvidiaGpu && hw.vramTotalGb > 0) {
    if (estimatedRamGb <= hw.vramTotalGb * 0.85) {
      return {fit: 'Great', reason: `Fits cleanly inside ${hw.vramTotalGb} GB VRAM.`};
    }
    if (estimatedRamGb <= hw.usableMemoryGb) {
      return {fit: 'OK', reason: 'Partial GPU + system RAM offload; slightly slower.'};
    }
    return {fit: 'Too large', reason: `Needs ~${round1(estimatedRamGb)} GB; exceeds ${hw.usableMemoryGb} GB usable budget.`};
  }
  if (estimatedRamGb <= hw.usableMemoryGb * 0.65) {
    return {fit: 'Great', reason: `Comfortable headroom on ${hw.ramTotalGb} GB RAM.`};
  }
  if (estimatedRamGb <= hw.usableMemoryGb) {
    return {fit: 'OK', reason: 'Fits in memory with limited headroom for other apps.'};
  }
  return {fit: 'Too large', reason: `Needs ~${round1(estimatedRamGb)} GB; exceeds ${hw.usableMemoryGb} GB available budget.`};
}

const CATALOG: Array<Omit<RecommendedModel, 'fit' | 'fitReason'>> = [
  {
    id: 'qwen2.5:1.5b',
    name: 'Qwen 2.5 1.5B Instruct',
    ollamaName: 'qwen2.5:1.5b',
    hfRepo: 'Qwen/Qwen2.5-1.5B-Instruct-GGUF',
    family: 'Qwen2.5',
    paramsB: 1.5,
    quantization: 'Q4_K_M',
    sizeGb: 1.0,
    estimatedRamGb: 2.0,
    contextK: 32,
    arabicSupport: 'Good',
    capabilities: ['Chat', 'Fast', 'Bilingual'],
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B Instruct',
    ollamaName: 'llama3.2:3b',
    hfRepo: 'bartowski/Llama-3.2-3B-Instruct-GGUF',
    family: 'Llama 3.2',
    paramsB: 3.2,
    quantization: 'Q4_K_M',
    sizeGb: 2.0,
    estimatedRamGb: 3.2,
    contextK: 128,
    arabicSupport: 'Basic',
    capabilities: ['Chat', 'Summary', 'Lightweight'],
  },
  {
    id: 'qwen2.5:7b',
    name: 'Qwen 2.5 7B Instruct',
    ollamaName: 'qwen2.5:7b',
    hfRepo: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    family: 'Qwen2.5',
    paramsB: 7.6,
    quantization: 'Q4_K_M',
    sizeGb: 4.7,
    estimatedRamGb: 6.2,
    contextK: 32,
    arabicSupport: 'Strong',
    capabilities: ['Chat', 'Tools', 'Arabic/EN'],
  },
  {
    id: 'qwen2.5-coder:7b',
    name: 'Qwen 2.5 Coder 7B',
    ollamaName: 'qwen2.5-coder:7b',
    hfRepo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    family: 'Qwen2.5',
    paramsB: 7.6,
    quantization: 'Q4_K_M',
    sizeGb: 4.7,
    estimatedRamGb: 6.4,
    contextK: 32,
    arabicSupport: 'Good',
    capabilities: ['Coding', 'Tools', 'Agents'],
  },
  {
    id: 'gemma2:9b',
    name: 'Gemma 2 9B Instruct',
    ollamaName: 'gemma2:9b',
    hfRepo: 'bartowski/gemma-2-9b-it-GGUF',
    family: 'Gemma 2',
    paramsB: 9.2,
    quantization: 'Q4_K_M',
    sizeGb: 5.5,
    estimatedRamGb: 7.5,
    contextK: 8,
    arabicSupport: 'Good',
    capabilities: ['Chat', 'Reasoning', 'Writing'],
  },
  {
    id: 'mistral-nemo:12b',
    name: 'Mistral Nemo 12B',
    ollamaName: 'mistral-nemo:12b',
    hfRepo: 'bartowski/Mistral-Nemo-Instruct-2407-GGUF',
    family: 'Mistral',
    paramsB: 12.2,
    quantization: 'Q4_K_M',
    sizeGb: 7.1,
    estimatedRamGb: 9.5,
    contextK: 128,
    arabicSupport: 'Good',
    capabilities: ['Long Context', 'Tools', 'Chat'],
  },
  {
    id: 'qwen2.5:14b',
    name: 'Qwen 2.5 14B Instruct',
    ollamaName: 'qwen2.5:14b',
    hfRepo: 'Qwen/Qwen2.5-14B-Instruct-GGUF',
    family: 'Qwen2.5',
    paramsB: 14.7,
    quantization: 'Q4_K_M',
    sizeGb: 9.0,
    estimatedRamGb: 11.8,
    contextK: 32,
    arabicSupport: 'Strong',
    capabilities: ['Agents', 'Reasoning', 'Arabic/EN'],
  },
  {
    id: 'qwen2.5:32b',
    name: 'Qwen 2.5 32B Instruct',
    ollamaName: 'qwen2.5:32b',
    hfRepo: 'Qwen/Qwen2.5-32B-Instruct-GGUF',
    family: 'Qwen2.5',
    paramsB: 32.5,
    quantization: 'Q4_K_M',
    sizeGb: 19.8,
    estimatedRamGb: 24.5,
    contextK: 32,
    arabicSupport: 'Strong',
    capabilities: ['Deep Reasoning', 'Arabic/EN', 'Agents'],
  },
  {
    id: 'llama3.3:70b',
    name: 'Llama 3.3 70B Instruct',
    ollamaName: 'llama3.3:70b',
    hfRepo: 'unsloth/Llama-3.3-70B-Instruct-GGUF',
    family: 'Llama 3.3',
    paramsB: 70.6,
    quantization: 'Q4_K_M',
    sizeGb: 42.5,
    estimatedRamGb: 49.0,
    contextK: 128,
    arabicSupport: 'Good',
    capabilities: ['Flagship', 'Coding', 'Reasoning'],
  },
];

export function getRecommendedModels(hw: HardwareProfile): RecommendedModel[] {
  const rank: Record<FitLabel, number> = {Great: 0, OK: 1, 'Too large': 2};
  return CATALOG.map((m) => {
    const {fit, reason} = classifyFit(m.estimatedRamGb, hw);
    return {...m, fit, fitReason: reason};
  }).sort((a, b) => rank[a.fit] - rank[b.fit] || a.estimatedRamGb - b.estimatedRamGb);
}

function parseQuantization(filename: string): string {
  const m = filename.match(/(IQ[1-4]_[A-Z0-9_]+|Q[2-8]_[A-Z0-9_]+|F16|BF16|FP16|F32|MXFP4)/i);
  return m ? m[1].toUpperCase() : 'GGUF';
}

function parseModelInput(raw: string): {type: 'hf_repo' | 'hf_url' | 'ollama_name'; value: string} {
  const trimmed = raw.trim();
  const hfUrlMatch = trimmed.match(/huggingface\.co\/([^/\s]+\/[^/\s?#]+)/i);
  if (hfUrlMatch) {
    return {type: 'hf_url', value: hfUrlMatch[1].replace(/\.git$/, '')};
  }
  if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return {type: 'hf_repo', value: trimmed};
  }
  return {type: 'ollama_name', value: trimmed};
}

interface HfSibling {
  rfilename?: string;
  size?: number;
  lfs?: {sha256?: string; size?: number};
}

interface HfApiResponse {
  id?: string;
  siblings?: HfSibling[];
  config?: {model_type?: string; architectures?: string[]};
  tags?: string[];
  error?: string;
}

async function fetchHfRepo(repoId: string): Promise<HfApiResponse | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const res = await fetch(`https://huggingface.co/api/models/${encodeURIComponent(repoId).replace('%2F', '/')}`, {
      headers: {Accept: 'application/json', 'User-Agent': 'Izanagi/1.0'},
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return (await res.json()) as HfApiResponse;
  } catch {
    return null;
  }
}

async function searchHfGgufVariant(baseName: string): Promise<string | null> {
  const query = encodeURIComponent(`${baseName} GGUF`);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`https://huggingface.co/api/models?search=${query}&limit=5&sort=downloads&direction=-1`, {
      headers: {Accept: 'application/json', 'User-Agent': 'Izanagi/1.0'},
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const list = (await res.json()) as Array<{id?: string}>;
    const hit = list.find((item) => item.id && /gguf/i.test(item.id));
    return hit?.id || null;
  } catch {
    return null;
  }
}

const KNOWN_UNSUPPORTED_ARCHS = ['diffusion', 'video', 'whisper', 'bert', 'clip', 'tts'];

export async function resolveModelInput(rawInput: string, hw: HardwareProfile): Promise<HfResolutionResult> {
  const parsed = parseModelInput(rawInput);

  if (parsed.type === 'ollama_name') {
    const name = parsed.value;
    const isCatalog = CATALOG.find((c) => c.ollamaName.toLowerCase() === name.toLowerCase());
    const sizeGb = isCatalog?.sizeGb ?? 4.7;
    const ramGb = isCatalog?.estimatedRamGb ?? round1(sizeGb * 1.32);
    const {fit, reason} = classifyFit(ramGb, hw);
    return {
      input: rawInput,
      inputType: 'ollama_name',
      resolvedRepo: name,
      originalRepo: name,
      wasRedirectedToGguf: false,
      architecture: isCatalog?.family || 'Ollama registry model',
      format: 'GGUF (Ollama manifest)',
      supported: true,
      supportNote: 'Pull directly via Ollama /api/pull with automatic resume and digest verification.',
      variants: [
        {
          filename: name,
          quantization: isCatalog?.quantization || 'Default',
          sizeBytes: Math.round(sizeGb * 1024 ** 3),
          sizeGb,
          estimatedRamGb: ramGb,
          sha256: 'Verified by Ollama manifest digest during pull',
          fit,
          downloadUrl: `ollama:${name}`,
          supportedByOllama: true,
        },
      ],
      warnings: fit === 'Too large' ? [reason] : [],
      readmeUrl: `https://ollama.com/library/${encodeURIComponent(name.split(':')[0])}`,
    };
  }

  let repoId = parsed.value;
  let info = await fetchHfRepo(repoId);
  let wasRedirected = false;
  const warnings: string[] = [];

  if (!info) {
    // Try searching for a matching GGUF companion repo
    const shortName = repoId.split('/')[1] || repoId;
    const companion = await searchHfGgufVariant(shortName);
    if (companion) {
      info = await fetchHfRepo(companion);
      if (info) {
        repoId = companion;
        wasRedirected = true;
        warnings.push(`"${parsed.value}" was not directly accessible or lacks GGUF weights; resolved to "${companion}".`);
      }
    }
  }

  if (!info) {
    throw new Error(`Could not resolve "${parsed.value}" on Hugging Face Hub. Check the repo ID, network access, or whether it is gated.`);
  }

  let ggufSiblings = (info.siblings || []).filter((s) => s.rfilename && s.rfilename.toLowerCase().endsWith('.gguf'));

  if (ggufSiblings.length === 0 && !/gguf/i.test(repoId)) {
    const shortName = repoId.split('/')[1] || repoId;
    const companion = await searchHfGgufVariant(shortName);
    if (companion && companion !== repoId) {
      const compInfo = await fetchHfRepo(companion);
      const compGguf = (compInfo?.siblings || []).filter((s) => s.rfilename && s.rfilename.toLowerCase().endsWith('.gguf'));
      if (compInfo && compGguf.length > 0) {
        info = compInfo;
        repoId = companion;
        ggufSiblings = compGguf;
        wasRedirected = true;
        warnings.push(`Base repo "${parsed.value}" does not contain GGUF weights. Resolved runnable variant "${companion}".`);
      }
    }
  }

  const hasSafetensors = (info.siblings || []).some((s) => s.rfilename?.toLowerCase().endsWith('.safetensors'));
  const arch =
    info.config?.architectures?.[0] ||
    info.config?.model_type ||
    (info.tags || []).find((tg) => ['llama', 'qwen2', 'mistral', 'gemma2', 'phi3', 'deepseek'].some((k) => tg.toLowerCase().includes(k))) ||
    'unknown';

  const isUnsupportedArch = KNOWN_UNSUPPORTED_ARCHS.some((u) => arch.toLowerCase().includes(u));
  const format = ggufSiblings.length > 0 ? 'GGUF' : hasSafetensors ? 'Safetensors (non-GGUF)' : 'Unknown';
  const supported = ggufSiblings.length > 0 && !isUnsupportedArch;

  if (ggufSiblings.length === 0) {
    warnings.push(
      hasSafetensors
        ? 'Only safetensors weights were found. Ollama and llama.cpp require GGUF; use vLLM or convert to GGUF first.'
        : 'No GGUF or safetensors model weights were detected in this repository.'
    );
  }
  if (isUnsupportedArch) {
    warnings.push(`Architecture "${arch}" is not supported as a standard chat LLM in Ollama/llama.cpp.`);
  }

  const variants: HfVariant[] = ggufSiblings
    .map((s) => {
      const sizeBytes = s.lfs?.size || s.size || 0;
      const sizeGb = round1(sizeBytes / 1024 ** 3);
      const estimatedRamGb = round1(Math.max(0.8, sizeGb * 1.28 + 0.6));
      const {fit} = classifyFit(estimatedRamGb, hw);
      return {
        filename: s.rfilename || '',
        quantization: parseQuantization(s.rfilename || ''),
        sizeBytes,
        sizeGb,
        estimatedRamGb,
        sha256: s.lfs?.sha256 || 'Not provided (non-LFS)',
        fit,
        downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${encodeURIComponent(s.rfilename || '').replace(/%2F/g, '/')}`,
        supportedByOllama: true,
      };
    })
    .sort((a, b) => a.sizeBytes - b.sizeBytes);

  if (variants.length > 0 && variants.every((v) => v.fit === 'Too large')) {
    warnings.push(`Even the smallest quantization (${variants[0].quantization}, ~${variants[0].estimatedRamGb} GB RAM) exceeds this machine's ${hw.usableMemoryGb} GB budget.`);
  }

  return {
    input: rawInput,
    inputType: parsed.type,
    resolvedRepo: repoId,
    originalRepo: parsed.value,
    wasRedirectedToGguf: wasRedirected,
    architecture: arch,
    format,
    supported,
    supportNote: supported
      ? `Compatible GGUF repository resolved with ${variants.length} selectable file${variants.length === 1 ? '' : 's'}.`
      : 'This repository cannot run directly in Ollama/llama.cpp without conversion or a different runtime.',
    variants,
    warnings,
    readmeUrl: `https://huggingface.co/${repoId}`,
  };
}
