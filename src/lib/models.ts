import type {ProviderInfo} from '../types';
import {api} from './api';

export interface ModelChoice {
  providerId: string;
  modelId: string;
  label: string;
  source: 'ollama-live' | 'installed' | 'provider';
}

export async function fetchModelChoices(): Promise<ModelChoice[]> {
  const [mRes, pRes] = await Promise.all([
    api<{
      models: Array<{id: string; name: string; provider_id: string}>;
      liveOllama: Array<{name: string; size: number; quantization: string}>;
      ollamaReachable?: boolean;
    }>('/api/models').catch(() => ({models: [], liveOllama: [], ollamaReachable: false})),
    api<{providers: ProviderInfo[]}>('/api/providers').catch(() => ({providers: []})),
  ]);

  const ollamaReachable = Boolean(mRes.ollamaReachable);
  const seen = new Set<string>();
  const choices: ModelChoice[] = [];

  const push = (c: ModelChoice) => {
    const key = `${c.providerId}::${c.modelId}`;
    if (!c.modelId || seen.has(key)) return;
    seen.add(key);
    choices.push(c);
  };

  for (const m of mRes.liveOllama || []) {
    push({
      providerId: 'ollama',
      modelId: m.name,
      label: `${m.name} (Ollama${m.quantization ? ` · ${m.quantization}` : ''})`,
      source: 'ollama-live',
    });
  }

  for (const m of mRes.models || []) {
    const pid = m.provider_id || 'ollama';
    if (ollamaReachable && pid === 'ollama') continue;
    push({
      providerId: pid,
      modelId: m.id,
      label: `${m.id} (${pid})`,
      source: 'installed',
    });
  }

  for (const p of pRes.providers || []) {
    if (ollamaReachable && p.id === 'ollama') continue;
    if (p.enabled && p.defaultModel) {
      push({
        providerId: p.id,
        modelId: p.defaultModel,
        label: `${p.defaultModel} (${p.name})`,
        source: 'provider',
      });
    }
  }

  return choices;
}

export function encodeModelChoice(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}

export function decodeModelChoice(value: string): {providerId: string; modelId: string} {
  const idx = value.indexOf('::');
  if (idx === -1) return {providerId: 'ollama', modelId: value};
  return {providerId: value.slice(0, idx), modelId: value.slice(idx + 2)};
}
