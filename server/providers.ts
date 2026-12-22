import {GoogleGenAI} from '@google/genai';
import {db} from './db.ts';
import {decryptSecret} from './crypto.ts';
import {validateModelEndpointUrl} from './security.ts';

export interface ProviderRow {
  id: string;
  name: string;
  type: string;
  base_url: string;
  encrypted_api_key: string;
  enabled: number;
  is_local: number;
  default_model: string;
  created_at: string;
  updated_at: string;
}

export interface ChatTurnMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  attachments?: Array<{name: string; mimeType: string; dataBase64?: string; textContent?: string}>;
}

export interface StreamOptions {
  providerId: string;
  modelId: string;
  messages: ChatTurnMessage[];
  systemPrompt?: string;
  signal?: AbortSignal;
  onDelta: (chunk: string) => void;
}

export interface CompletionResult {
  text: string;
  model: string;
  provider: string;
  durationMs: number;
  tokensPerSec?: number;
}

let sharedGeminiClient: GoogleGenAI | null = null;
function getServerGeminiClient(): GoogleGenAI {
  if (!sharedGeminiClient) {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('Server-side GEMINI_API_KEY is not configured. Configure it in Settings > Secrets or enable a local Ollama / OpenAI-compatible provider.');
    }
    sharedGeminiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
    });
  }
  return sharedGeminiClient;
}

export function getProviderById(id: string): ProviderRow | undefined {
  return db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
}

export function listOllamaModels(baseUrl: string): Promise<Array<{name: string; size: number; quantization: string; digest: string}>> {
  const safeUrl = validateModelEndpointUrl(baseUrl);
  const url = `${safeUrl.toString().replace(/\/$/, '')}/api/tags`;
  return fetch(url, {signal: AbortSignal.timeout(4000)})
    .then(async (res) => {
      if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
      const data = (await res.json()) as {
        models?: Array<{
          name?: string;
          size?: number;
          digest?: string;
          details?: {quantization_level?: string};
        }>;
      };
      return (data.models || []).map((m) => ({
        name: m.name || '',
        size: m.size || 0,
        quantization: m.details?.quantization_level || 'unknown',
        digest: m.digest || '',
      }));
    });
}

export async function testProviderConnection(providerId: string): Promise<{ok: boolean; message: string; models: string[]}> {
  const provider = getProviderById(providerId);
  if (!provider) return {ok: false, message: 'Provider not found.', models: []};

  try {
    if (provider.type === 'google') {
      if (!process.env.GEMINI_API_KEY) {
        return {ok: false, message: 'Server GEMINI_API_KEY environment variable is not set.', models: []};
      }
      return {
        ok: true,
        message: 'Server-side Google Gemini key detected.',
        models: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
      };
    }

    const safeBase = validateModelEndpointUrl(provider.base_url).toString().replace(/\/$/, '');
    const apiKey = decryptSecret(provider.encrypted_api_key);

    if (provider.type === 'ollama') {
      const models = await listOllamaModels(safeBase);
      return {
        ok: true,
        message: `Connected to Ollama (${models.length} local model${models.length === 1 ? '' : 's'} found).`,
        models: models.map((m) => m.name),
      };
    }

    if (provider.type === 'anthropic') {
      if (!apiKey) return {ok: false, message: 'Add an Anthropic API key before testing.', models: []};
      return {
        ok: true,
        message: 'Anthropic key stored and encrypted at rest. Ready for messages.',
        models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
      };
    }

    // OpenAI-compatible or OpenRouter
    const headers: Record<string, string> = {Accept: 'application/json'};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${safeBase}/models`, {headers, signal: AbortSignal.timeout(5000)});
    if (!res.ok) {
      return {ok: false, message: `Endpoint responded with HTTP ${res.status}.`, models: []};
    }
    const json = (await res.json()) as {data?: Array<{id?: string}>};
    const models = (json.data || []).map((m) => m.id || '').filter(Boolean).slice(0, 40);
    return {
      ok: true,
      message: `Connected (${models.length} model${models.length === 1 ? '' : 's'} listed).`,
      models,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Connection failed';
    return {ok: false, message: `Cannot reach ${provider.name}: ${msg}`, models: []};
  }
}

export async function streamChatCompletion(opts: StreamOptions): Promise<CompletionResult> {
  const start = Date.now();
  const provider = getProviderById(opts.providerId);
  if (!provider) {
    throw new Error(`Provider "${opts.providerId}" does not exist.`);
  }
  if (!provider.enabled) {
    throw new Error(`Provider "${provider.name}" is disabled. Enable it in Settings → Providers before chatting.`);
  }

  const modelId = opts.modelId || provider.default_model;
  let fullText = '';

  // 1) Optional server-side Google Gemini via @google/genai Interactions API
  if (provider.type === 'google') {
    const ai = getServerGeminiClient();
    const inputBlocks: Array<Record<string, unknown>> = [];
    for (const m of opts.messages) {
      if (m.role === 'system') continue;
      const content: Array<Record<string, unknown>> = [];
      if (m.attachments) {
        for (const att of m.attachments) {
          if (att.dataBase64 && att.mimeType.startsWith('image/')) {
            content.push({type: 'image', mime_type: att.mimeType, data: att.dataBase64});
          } else if (att.textContent) {
            content.push({type: 'text', text: `[Attachment: ${att.name}]\n${att.textContent}`});
          }
        }
      }
      content.push({type: 'text', text: m.content});
      inputBlocks.push({
        type: m.role === 'assistant' ? 'model_output' : 'user_input',
        content,
      });
    }

    const stream = await ai.interactions.create({
      model: modelId || 'gemini-helium',
      input: inputBlocks.length > 0 ? (inputBlocks as unknown as string) : opts.messages[opts.messages.length - 1]?.content || '',
      system_instruction: opts.systemPrompt || undefined,
      stream: true,
      store: false,
    });

    for await (const event of stream) {
      if (opts.signal?.aborted) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        fullText += event.delta.text;
        opts.onDelta(event.delta.text);
      }
    }
    const durationMs = Date.now() - start;
    return {
      text: fullText,
      model: modelId || 'gemini-helium',
      provider: provider.id,
      durationMs,
      tokensPerSec: durationMs > 0 ? Math.round(((fullText.length / 4) / (durationMs / 1000)) * 10) / 10 : undefined,
    };
  }

  const safeBase = validateModelEndpointUrl(provider.base_url).toString().replace(/\/$/, '');
  const apiKey = decryptSecret(provider.encrypted_api_key);

  // 2) Ollama REST API (/api/chat, NDJSON stream)
  if (provider.type === 'ollama') {
    const msgs: Array<{role: string; content: string; images?: string[]}> = [];
    if (opts.systemPrompt) msgs.push({role: 'system', content: opts.systemPrompt});
    for (const m of opts.messages) {
      const images = (m.attachments || [])
        .filter((a) => a.dataBase64 && a.mimeType.startsWith('image/'))
        .map((a) => a.dataBase64 as string);
      const extraText = (m.attachments || [])
        .filter((a) => a.textContent)
        .map((a) => `\n[File: ${a.name}]\n${a.textContent}`)
        .join('');
      msgs.push({
        role: m.role,
        content: m.content + extraText,
        ...(images.length > 0 ? {images} : {}),
      });
    }

    const res = await fetch(`${safeBase}/api/chat`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({model: modelId, messages: msgs, stream: true}),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) {
      const errBody = await res.text().catch(() => '');
      if (res.status === 404) {
        let installedHint = '';
        try {
          const tags = await listOllamaModels(safeBase);
          if (tags.length > 0) {
            installedHint = ` Installed models: ${tags.map((t) => t.name).join(', ')}. Switch via Agents, Models → Use for all agents, or Telegram /model.`;
          } else {
            installedHint = ' No models are pulled in Ollama yet. Open Models to download one.';
          }
        } catch {
          // keep original 404 detail
        }
        throw new Error(`Ollama HTTP 404: ${errBody || `model '${modelId}' not found.`}${installedHint}`);
      }
      throw new Error(`Ollama HTTP ${res.status}: ${errBody || 'Make sure Ollama is running and the model is pulled.'}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let evalCount = 0;
    let evalDurationNs = 0;

    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as {
          message?: {content?: string};
          eval_count?: number;
          eval_duration?: number;
          error?: string;
        };
        if (parsed.error) throw new Error(parsed.error);
        const chunk = parsed.message?.content || '';
        if (chunk) {
          fullText += chunk;
          opts.onDelta(chunk);
        }
        if (parsed.eval_count) evalCount = parsed.eval_count;
        if (parsed.eval_duration) evalDurationNs = parsed.eval_duration;
      }
    }

    const durationMs = Date.now() - start;
    const tps = evalCount && evalDurationNs ? Math.round((evalCount / (evalDurationNs / 1e9)) * 10) / 10 : undefined;
    return {text: fullText, model: modelId, provider: provider.id, durationMs, tokensPerSec: tps};
  }

  // 3) Anthropic Messages API (SSE)
  if (provider.type === 'anthropic') {
    if (!apiKey) throw new Error('Anthropic API key is missing.');
    const res = await fetch(`${safeBase}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 4096,
        stream: true,
        system: opts.systemPrompt || undefined,
        messages: opts.messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({role: m.role, content: m.content})),
      }),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`Anthropic HTTP ${res.status}: ${await res.text().catch(() => '')}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const events = buffer.split('\n');
      buffer = events.pop() || '';
      for (const line of events) {
        if (!line.startsWith('data: ')) continue;
        const dataStr = line.slice(6).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        try {
          const ev = JSON.parse(dataStr) as {type?: string; delta?: {type?: string; text?: string}};
          if (ev.type === 'content_block_delta' && ev.delta?.text) {
            fullText += ev.delta.text;
            opts.onDelta(ev.delta.text);
          }
        } catch {
          // ignore keepalive
        }
      }
    }
    return {text: fullText, model: modelId, provider: provider.id, durationMs: Date.now() - start};
  }

  // 4) OpenAI-compatible (llama.cpp, vLLM, MLX, OpenAI, OpenRouter)
  const headers: Record<string, string> = {'Content-Type': 'application/json'};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider.type === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'Izanagi';
  }

  const oaMsgs: Array<{role: string; content: string}> = [];
  if (opts.systemPrompt) oaMsgs.push({role: 'system', content: opts.systemPrompt});
  for (const m of opts.messages) {
    const extraText = (m.attachments || [])
      .filter((a) => a.textContent)
      .map((a) => `\n[File: ${a.name}]\n${a.textContent}`)
      .join('');
    oaMsgs.push({role: m.role, content: m.content + extraText});
  }

  const res = await fetch(`${safeBase}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({model: modelId, messages: oaMsgs, stream: true}),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${provider.name} HTTP ${res.status}: ${errText || 'Failed to stream completion.'}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const dataStr = line.slice(6).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const parsed = JSON.parse(dataStr) as {choices?: Array<{delta?: {content?: string}}>};
        const delta = parsed.choices?.[0]?.delta?.content || '';
        if (delta) {
          fullText += delta;
          opts.onDelta(delta);
        }
      } catch {
        // skip partial sse
      }
    }
  }
  const durationMs = Date.now() - start;
  return {
    text: fullText,
    model: modelId,
    provider: provider.id,
    durationMs,
    tokensPerSec: durationMs > 0 ? Math.round(((fullText.length / 4) / (durationMs / 1000)) * 10) / 10 : undefined,
  };
}
