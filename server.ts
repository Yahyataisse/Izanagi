import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type {Request, Response, NextFunction} from 'express';
import {WebSocketServer} from 'ws';
import {createServer as createViteServer} from 'vite';
import {db, getSetting, setSetting, logAudit, WORKSPACE_DIR} from './server/db.ts';
import {encryptSecret, decryptSecret, hashPassword, verifyPassword, maskSecret, randomToken, isEncryptionKeyEphemeral} from './server/crypto.ts';
import {detectHardware, getRecommendedModels, resolveModelInput} from './server/hardware.ts';
import {getProviderById, listOllamaModels, streamChatCompletion, testProviderConnection} from './server/providers.ts';
import {indexRagDocument, searchRagChunks} from './server/rag.ts';
import {
  bindAgentCallbacks,
  controlAgentRun,
  executeAgentRun,
  getActiveRuns,
  listWorkspaceFiles,
  resolveApproval,
  runTeamSession,
  stopAllActiveRuns,
  stopTeamRuns,
} from './server/agent.ts';
import {
  bindTelegramBroadcast,
  clearTelegramLogs,
  deleteTelegramLog,
  getTelegramLogs,
  getTelegramStatus,
  notifyTelegramPaired,
  regeneratePairingCode,
  removePairedUser,
  saveTelegramToken,
  setTelegramVoiceReply,
  startTelegramPolling,
  stopTelegramPolling,
  syncTelegramCommands,
} from './server/telegram.ts';
import {getWhatsappStatus, sendWhatsappNotification} from './server/whatsapp.ts';
import {
  approveAndSendReplyLog,
  bindAutoReplyBroadcast,
  clearReplyLogs,
  deleteAutoReplyRule,
  deleteReplyLog,
  getEmailStatus,
  listAutoReplyRules,
  listReplyLogs,
  processInboundMessage,
  rejectReplyLog,
  saveAutoReplyRule,
  saveEmailConfig,
  sendEmailViaSmtp,
  verifyEmailWebhookSecret,
} from './server/autoReply.ts';
import {buildRepoZipBuffer, getRepoBundleFiles} from './server/repoBundle.ts';
import {resolveWorkspacePath, validateExternalWebUrl, validateModelEndpointUrl, wrapUntrustedData} from './server/security.ts';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({limit: '15mb'}));

const server = http.createServer(app);
const wss = new WebSocketServer({server, path: '/ws'});

function broadcast(event: string, payload: unknown): void {
  const msg = JSON.stringify({event, payload, at: new Date().toISOString()});
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

bindTelegramBroadcast(broadcast);
bindAutoReplyBroadcast(broadcast);
bindAgentCallbacks(broadcast, async (title, message, options) => {
  await notifyTelegramPaired(title, message, options);
  // Best-effort secondary notification via WhatsApp when enabled
  try {
    const wa = getWhatsappStatus();
    if (wa.enabled && wa.hasToken && wa.recipientPhone) {
      await sendWhatsappNotification(`${title}: ${message}`);
    }
  } catch {
    // Keep Telegram and web notifications resilient if WA fails
  }
});

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({event: 'connected', payload: {ok: true}, at: new Date().toISOString()}));
});

// Optional local login lock helper
function isLockEnabled(): boolean {
  if (process.env.IZANAGI_ADMIN_PASSWORD?.trim()) return true;
  return Boolean(getSetting('workspace_password_hash', ''));
}

function isTokenValid(token: string): boolean {
  if (!token) return false;
  const row = db.prepare('SELECT token, expires_at FROM sessions WHERE token = ?').get(token) as
    | {token: string; expires_at: string}
    | undefined;
  if (!row) return false;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return false;
  }
  return true;
}

const SESSION_COOKIE_NAME = 'izanagi_session';
const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_DEFAULT_MS = 24 * 60 * 60 * 1000;

function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.cookie || '';
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || proto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string, maxAgeMs: number): void {
  const maxAgeSec = Math.floor(maxAgeMs / 1000);
  const parts = [`${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', `Max-Age=${maxAgeSec}`];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractAuthToken(req: Request): {token: string; viaCookie: boolean} {
  const hdr = req.headers.authorization || '';
  if (hdr.startsWith('Bearer ')) {
    return {token: hdr.slice(7).trim(), viaCookie: false};
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return {token: cookies[SESSION_COOKIE_NAME], viaCookie: true};
  }
  return {token: '', viaCookie: false};
}

function passesCsrfCheck(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'Izanagi') return true;
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isLockEnabled()) return next();
  const {token, viaCookie} = extractAuthToken(req);
  if (isTokenValid(token)) {
    if (viaCookie && !passesCsrfCheck(req)) {
      res.status(403).json({error: 'Blocked cross-site request.'});
      return;
    }
    return next();
  }
  res.status(401).json({error: 'Workspace is locked. Please sign in.'});
}

// ---------- Public Health, Auth & Boot State ----------
app.get('/api/health', (_req, res) => {
  res.json({status: 'ok', app: 'Izanagi', time: new Date().toISOString()});
});

app.get('/api/bootstrap', (req, res) => {
  const locked = isLockEnabled();
  const {token} = extractAuthToken(req);
  const authenticated = !locked || isTokenValid(token);
  res.json({
    onboardingCompleted: getSetting('onboarding_completed', '0') === '1',
    language: getSetting('language', 'en'),
    theme: getSetting('theme', 'dark'),
    lockEnabled: locked,
    envLockOverride: Boolean(process.env.IZANAGI_ADMIN_PASSWORD?.trim()),
    authenticated,
    ephemeralEncryptionKey: isEncryptionKeyEphemeral(),
  });
});

app.post('/api/auth/login', (req, res) => {
  const password = String(req.body?.password || '');
  const rememberMe = req.body?.rememberMe !== false;
  const envPass = process.env.IZANAGI_ADMIN_PASSWORD?.trim();
  let ok = false;
  if (envPass) {
    ok = password === envPass;
  } else {
    const hash = getSetting('workspace_password_hash', '');
    ok = verifyPassword(password, hash);
  }
  if (!ok) {
    logAudit('anonymous', 'auth.login_failed', 'medium', 'denied', {});
    res.status(401).json({error: 'Invalid workspace password.'});
    return;
  }
  const token = randomToken(32);
  const ttlMs = rememberMe ? SESSION_REMEMBER_MS : SESSION_DEFAULT_MS;
  const expires = new Date(Date.now() + ttlMs).toISOString();
  db.prepare('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)').run(token, new Date().toISOString(), expires);
  setSessionCookie(req, res, token, ttlMs);
  logAudit('user', 'auth.login', 'low', 'success', {rememberMe});
  res.json({token, expiresAt: expires, rememberMe});
});

app.post('/api/auth/logout', (req, res) => {
  const {token} = extractAuthToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  clearSessionCookie(req, res);
  res.json({ok: true});
});

app.post('/api/onboarding/complete', (req, res) => {
  const {language, theme, password} = req.body || {};
  if (language === 'ar' || language === 'en') setSetting('language', language);
  if (theme === 'dark' || theme === 'light') setSetting('theme', theme);
  let sessionToken = '';
  if (typeof password === 'string' && password.trim().length >= 4 && !process.env.IZANAGI_ADMIN_PASSWORD?.trim()) {
    setSetting('workspace_password_hash', hashPassword(password.trim()));
    sessionToken = randomToken(32);
    const expires = new Date(Date.now() + SESSION_REMEMBER_MS).toISOString();
    db.prepare('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)').run(sessionToken, new Date().toISOString(), expires);
    setSessionCookie(req, res, sessionToken, SESSION_REMEMBER_MS);
    logAudit('user', 'security.lock_enabled', 'medium', 'success', {});
  }
  setSetting('onboarding_completed', '1');
  logAudit('user', 'onboarding.completed', 'low', 'success', {});
  res.json({ok: true, token: sessionToken || undefined, lockEnabled: isLockEnabled()});
});

// All operational routes respect optional workspace lock
app.use('/api', (req, res, next) => {
  if (
    req.path === '/health' ||
    req.path === '/bootstrap' ||
    req.path.startsWith('/auth/') ||
    req.path === '/onboarding/complete' ||
    req.path.startsWith('/repo-bundle/') ||
    req.path.startsWith('/webhooks/')
  ) {
    return next();
  }
  return requireAuth(req, res, next);
});

// ---------- Settings & Security ----------
app.put('/api/settings', (req, res) => {
  const {language, theme, newPassword, disableLock} = req.body || {};
  if (language === 'ar' || language === 'en') setSetting('language', language);
  if (theme === 'dark' || theme === 'light') setSetting('theme', theme);
  if (disableLock === true && !process.env.IZANAGI_ADMIN_PASSWORD?.trim()) {
    setSetting('workspace_password_hash', '');
    db.prepare('DELETE FROM sessions').run();
    logAudit('user', 'security.lock_disabled', 'high', 'success', {});
  } else if (typeof newPassword === 'string' && newPassword.trim().length >= 4 && !process.env.IZANAGI_ADMIN_PASSWORD?.trim()) {
    setSetting('workspace_password_hash', hashPassword(newPassword.trim()));
    logAudit('user', 'security.password_updated', 'medium', 'success', {});
  }
  res.json({
    ok: true,
    language: getSetting('language', 'en'),
    theme: getSetting('theme', 'dark'),
    lockEnabled: isLockEnabled(),
  });
});

app.get('/api/audit', (_req, res) => {
  const rows = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200').all();
  res.json({logs: rows});
});

app.delete('/api/audit/:id', (req, res) => {
  db.prepare('DELETE FROM audit_logs WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/audit', (_req, res) => {
  db.prepare('DELETE FROM audit_logs').run();
  res.json({ok: true});
});

// ---------- Hardware & Models ----------
app.get('/api/hardware', (_req, res) => {
  const hw = detectHardware();
  const recommended = getRecommendedModels(hw);
  res.json({hardware: hw, recommended});
});

app.get('/api/models/resolve', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.status(400).json({error: 'Enter a Hugging Face repo ID, URL, or Ollama model name.'});
    return;
  }
  try {
    const hw = detectHardware();
    const resolved = await resolveModelInput(q, hw);
    res.json(resolved);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Resolution failed.'});
  }
});

app.get('/api/models', async (_req, res) => {
  const saved = db.prepare('SELECT * FROM models ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  const ollama = getProviderById('ollama');
  let liveOllama: Array<{name: string; size: number; quantization: string; digest: string}> = [];
  let ollamaReachable = false;
  if (ollama && ollama.enabled && ollama.base_url) {
    try {
      liveOllama = await listOllamaModels(ollama.base_url);
      ollamaReachable = true;
    } catch {
      ollamaReachable = false;
    }
  }
  res.json({models: saved, liveOllama, ollamaReachable});
});

app.post('/api/models/pull', async (req, res) => {
  const modelName = String(req.body?.model || '').trim();
  const force = Boolean(req.body?.force);
  const sha256 = String(req.body?.sha256 || '');
  const quantization = String(req.body?.quantization || '');
  const sizeBytes = Number(req.body?.sizeBytes || 0);
  const estimatedRamGb = Number(req.body?.estimatedRamGb || 0);

  if (!modelName) {
    res.status(400).json({error: 'Model name is required.'});
    return;
  }
  const hw = detectHardware();
  if (estimatedRamGb > hw.usableMemoryGb && !force) {
    res.status(409).json({
      error: `Model requires ~${estimatedRamGb} GB RAM, exceeding usable memory (${hw.usableMemoryGb} GB). Confirm override to download anyway.`,
      requiresConfirm: true,
    });
    return;
  }

  const ollama = getProviderById('ollama');
  if (!ollama) {
    res.status(400).json({error: 'Ollama provider not configured.'});
    return;
  }

  try {
    const base = validateModelEndpointUrl(ollama.base_url).toString().replace(/\/$/, '');
    const abortCtrl = new AbortController();
    const connectTimer = setTimeout(() => abortCtrl.abort(new Error('Timed out connecting to Ollama.')), 60000);
    res.on('close', () => {
      if (!res.writableEnded) abortCtrl.abort();
    });

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${base}/api/pull`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({model: modelName, stream: true}),
        signal: abortCtrl.signal,
      });
    } finally {
      clearTimeout(connectTimer);
    }

    if (!upstream.ok || !upstream.body) {
      throw new Error(`Ollama returned HTTP ${upstream.status}. Ensure Ollama is running at ${base}.`);
    }

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let streamError = '';
    let remainder = '';
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, {stream: true});
      res.write(chunk);
      remainder += chunk;
      const lines = remainder.split('\n');
      remainder = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as {error?: string};
          if (parsed.error) streamError = parsed.error;
        } catch {
          // ignore partial JSON
        }
      }
    }
    if (remainder.trim()) {
      try {
        const parsed = JSON.parse(remainder) as {error?: string};
        if (parsed.error) streamError = parsed.error;
      } catch {
        // ignore trailing fragment
      }
    }
    if (streamError) {
      logAudit('user', 'model.pull_failed', 'low', 'error', {modelName, error: streamError});
      res.end();
      return;
    }
    db.prepare(`
      INSERT OR REPLACE INTO models (id, name, provider_id, source, size_bytes, quantization, sha256, estimated_ram_gb, status, updated_at)
      VALUES (?, ?, 'ollama', 'ollama', ?, ?, ?, ?, 'installed', ?)
    `).run(modelName, modelName, sizeBytes, quantization, sha256, estimatedRamGb, new Date().toISOString());
    logAudit('user', 'model.pull', 'low', 'success', {modelName});
    res.end();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to reach Ollama daemon.';
    logAudit('user', 'model.pull_failed', 'low', 'error', {modelName, error: msg});
    if (!res.headersSent) {
      res.status(502).json({error: msg});
    } else {
      res.write(`${JSON.stringify({error: msg})}\n`);
      res.end();
    }
  }
});

app.delete('/api/models/:id', async (req, res) => {
  const modelId = decodeURIComponent(req.params.id);
  const ollama = getProviderById('ollama');
  if (ollama && ollama.enabled) {
    try {
      const base = validateModelEndpointUrl(ollama.base_url).toString().replace(/\/$/, '');
      await fetch(`${base}/api/delete`, {
        method: 'DELETE',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({model: modelId}),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Remove from local registry even if Ollama is currently offline
    }
  }
  db.prepare('DELETE FROM models WHERE id = ?').run(modelId);
  logAudit('user', 'model.delete', 'medium', 'success', {modelId});
  res.json({ok: true});
});

app.post('/api/models/benchmark', async (req, res) => {
  const providerId = String(req.body?.providerId || 'ollama');
  const modelId = String(req.body?.modelId || 'qwen2.5:7b');
  const prompt = 'Explain in exactly two crisp sentences why local-first software improves privacy.';
  const start = Date.now();
  let firstTokenMs = 0;
  try {
    const result = await streamChatCompletion({
      providerId,
      modelId,
      messages: [{role: 'user', content: prompt}],
      onDelta: () => {
        if (!firstTokenMs) firstTokenMs = Date.now() - start;
      },
    });
    const bench = {
      ttftMs: firstTokenMs || result.durationMs,
      totalMs: result.durationMs,
      tokensPerSec: result.tokensPerSec || 0,
      measuredAt: new Date().toISOString(),
    };
    db.prepare('UPDATE models SET last_benchmark_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(bench), bench.measuredAt, modelId);
    res.json({ok: true, benchmark: bench, sample: result.text});
  } catch (err) {
    res.status(502).json({error: err instanceof Error ? err.message : 'Benchmark failed.'});
  }
});

// ---------- Providers ----------
app.get('/api/providers', (_req, res) => {
  const rows = db.prepare('SELECT * FROM providers ORDER BY is_local DESC, name ASC').all() as Array<{
    id: string;
    name: string;
    type: string;
    base_url: string;
    encrypted_api_key: string;
    enabled: number;
    is_local: number;
    default_model: string;
    updated_at: string;
  }>;
  res.json({
    providers: rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      baseUrl: r.base_url,
      hasApiKey: Boolean(r.encrypted_api_key),
      maskedApiKey: r.encrypted_api_key ? maskSecret(decryptSecret(r.encrypted_api_key)) : '',
      envKeyConfigured: r.type === 'google' ? Boolean(process.env.GEMINI_API_KEY) : false,
      enabled: Boolean(r.enabled),
      isLocal: Boolean(r.is_local),
      defaultModel: r.default_model,
      updatedAt: r.updated_at,
    })),
  });
});

app.put('/api/providers/:id', (req, res) => {
  const id = req.params.id;
  const existing = getProviderById(id);
  if (!existing) {
    res.status(404).json({error: 'Provider not found.'});
    return;
  }
  const {baseUrl, apiKey, enabled, defaultModel, clearApiKey} = req.body || {};
  let nextUrl = existing.base_url;
  if (typeof baseUrl === 'string' && existing.type !== 'google') {
    try {
      nextUrl = baseUrl.trim() ? validateModelEndpointUrl(baseUrl.trim()).toString().replace(/\/$/, '') : '';
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Invalid endpoint URL.'});
      return;
    }
  }
  let nextEncKey = existing.encrypted_api_key;
  if (clearApiKey === true) {
    nextEncKey = '';
  } else if (typeof apiKey === 'string' && apiKey.trim() && existing.type !== 'google') {
    nextEncKey = encryptSecret(apiKey.trim());
  }
  const nextEnabled = typeof enabled === 'boolean' ? (enabled ? 1 : 0) : existing.enabled;
  const nextDefault = typeof defaultModel === 'string' ? defaultModel.trim() : existing.default_model;

  db.prepare(`
    UPDATE providers
    SET base_url = ?, encrypted_api_key = ?, enabled = ?, default_model = ?, updated_at = ?
    WHERE id = ?
  `).run(nextUrl, nextEncKey, nextEnabled, nextDefault, new Date().toISOString(), id);

  logAudit('user', 'provider.updated', 'medium', 'success', {providerId: id, enabled: Boolean(nextEnabled)});
  res.json({ok: true});
});

app.post('/api/providers/:id/test', async (req, res) => {
  const result = await testProviderConnection(req.params.id);
  res.json(result);
});

// ---------- Chat Conversations & Streaming ----------
app.get('/api/conversations', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q) {
    const like = `%${q}%`;
    const rows = db.prepare(`
      SELECT DISTINCT c.* FROM conversations c
      LEFT JOIN messages m ON m.conversation_id = c.id
      WHERE c.title LIKE ? OR m.content LIKE ?
      ORDER BY c.updated_at DESC
    `).all(like, like);
    res.json({conversations: rows});
    return;
  }
  const rows = db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all();
  res.json({conversations: rows});
});

app.post('/api/conversations', (req, res) => {
  const id = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const title = String(req.body?.title || 'New Chat').slice(0, 120);
  const providerId = String(req.body?.providerId || 'ollama');
  const modelId = String(req.body?.modelId || 'qwen2.5:7b');
  const ragEnabled = req.body?.ragEnabled ? 1 : 0;
  db.prepare(`
    INSERT INTO conversations (id, title, provider_id, model_id, system_prompt, rag_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, title, providerId, modelId, String(req.body?.systemPrompt || ''), ragEnabled, now, now);
  const created = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  res.json({conversation: created});
});

app.patch('/api/conversations/:id', (req, res) => {
  const id = req.params.id;
  const existing = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as
    | {id: string; title: string; provider_id: string; model_id: string; rag_enabled: number}
    | undefined;
  if (!existing) {
    res.status(404).json({error: 'Conversation not found.'});
    return;
  }
  const title = typeof req.body?.title === 'string' ? req.body.title.slice(0, 120) : existing.title;
  const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId : existing.provider_id;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : existing.model_id;
  const ragEnabled = typeof req.body?.ragEnabled === 'boolean' ? (req.body.ragEnabled ? 1 : 0) : existing.rag_enabled;
  db.prepare('UPDATE conversations SET title = ?, provider_id = ?, model_id = ?, rag_enabled = ?, updated_at = ? WHERE id = ?').run(
    title,
    providerId,
    modelId,
    ragEnabled,
    new Date().toISOString(),
    id
  );
  res.json({conversation: db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)});
});

app.delete('/api/conversations/:id', (req, res) => {
  db.prepare('DELETE FROM conversations WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/conversations', (_req, res) => {
  db.prepare('DELETE FROM conversations').run();
  db.prepare('UPDATE telegram_config SET active_conversation_id = NULL WHERE id = 1').run();
  logAudit('user', 'conversations.cleared', 'medium', 'success', {});
  res.json({ok: true});
});

app.get('/api/conversations/:id/messages', (req, res) => {
  const rows = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC').all(req.params.id);
  res.json({messages: rows});
});

app.post('/api/chat/stream', async (req, res) => {
  const {conversationId, content, providerId, modelId, attachments, ragEnabled} = req.body || {};
  if (!conversationId || !String(content || '').trim()) {
    res.status(400).json({error: 'conversationId and content are required.'});
    return;
  }
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) as
    | {id: string; title: string; provider_id: string; model_id: string; system_prompt: string; rag_enabled: number}
    | undefined;
  if (!conv) {
    res.status(404).json({error: 'Conversation not found.'});
    return;
  }

  const useProviderId = String(providerId || conv.provider_id);
  const useModelId = String(modelId || conv.model_id);
  const now = new Date().toISOString();

  // Save user message
  const userMsgId = `msg-${Date.now()}-u`;
  db.prepare(`
    INSERT INTO messages (id, conversation_id, role, content, model_id, provider_id, attachments_json, created_at)
    VALUES (?, ?, 'user', ?, ?, ?, ?, ?)
  `).run(userMsgId, conversationId, String(content), useModelId, useProviderId, JSON.stringify(attachments || []), now);

  const nextTitle = conv.title === 'New Chat' ? String(content).trim().slice(0, 52) : conv.title;
  db.prepare('UPDATE conversations SET title = ?, provider_id = ?, model_id = ?, updated_at = ? WHERE id = ?').run(
    nextTitle,
    useProviderId,
    useModelId,
    now,
    conversationId
  );

  // Build context from full history (preserves context across mid-conversation model switches!)
  const historyRows = db.prepare('SELECT role, content, attachments_json FROM messages WHERE conversation_id = ? ORDER BY created_at ASC').all(conversationId) as Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
    attachments_json: string;
  }>;

  const memories = db.prepare('SELECT key, content FROM memories ORDER BY pinned DESC, updated_at DESC LIMIT 12').all() as Array<{key: string; content: string}>;
  const sysParts = [
    conv.system_prompt || 'You are Izanagi, a helpful, concise, privacy-first AI assistant. Answer in the same language as the user (Arabic or English).',
  ];
  if (memories.length > 0) {
    sysParts.push(`User long-term memory:\n${memories.map((m) => `- ${m.key}: ${m.content}`).join('\n')}`);
  }
  if (ragEnabled || conv.rag_enabled) {
    const hits = searchRagChunks(String(content), 4);
    if (hits.length > 0) {
      sysParts.push(
        `Relevant local document excerpts:\n${hits
          .map((h) => wrapUntrustedData(`${h.documentName}#${h.chunkIndex}`, h.content))
          .join('\n')}`
      );
    }
  }

  // SSE stream setup
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortCtrl = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortCtrl.abort();
  });

  let fullReply = '';
  try {
    const result = await streamChatCompletion({
      providerId: useProviderId,
      modelId: useModelId,
      systemPrompt: sysParts.join('\n\n'),
      messages: historyRows.map((h) => ({
        role: h.role,
        content: h.content,
        attachments: JSON.parse(h.attachments_json || '[]'),
      })),
      signal: abortCtrl.signal,
      onDelta: (chunk) => {
        fullReply += chunk;
        res.write(`data: ${JSON.stringify({type: 'delta', text: chunk})}\n\n`);
      },
    });

    const asstId = `msg-${Date.now()}-a`;
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, model_id, provider_id, attachments_json, created_at)
      VALUES (?, ?, 'assistant', ?, ?, ?, '[]', ?)
    `).run(asstId, conversationId, fullReply, result.model, result.provider, new Date().toISOString());

    res.write(`data: ${JSON.stringify({type: 'done', messageId: asstId, model: result.model, provider: result.provider, durationMs: result.durationMs, tokensPerSec: result.tokensPerSec})}\n\n`);
    res.end();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Streaming failed.';
    res.write(`data: ${JSON.stringify({type: 'error', error: msg})}\n\n`);
    res.end();
  }
});

// ---------- Agents, Runs, Approvals & Workspace Files ----------
app.get('/api/agents', (_req, res) => {
  res.json({agents: db.prepare('SELECT * FROM agents ORDER BY created_at ASC').all()});
});

app.post('/api/agents', (req, res) => {
  const {name, role, systemPrompt, providerId, modelId, tools, requireApproval} = req.body || {};
  if (!name || !role) {
    res.status(400).json({error: 'Name and role are required.'});
    return;
  }
  const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agents (id, name, role, system_prompt, provider_id, model_id, tools_json, require_approval, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(name),
    String(role),
    String(systemPrompt || ''),
    String(providerId || 'ollama'),
    String(modelId || 'qwen2.5:7b'),
    JSON.stringify(Array.isArray(tools) ? tools : ['files']),
    requireApproval === false ? 0 : 1,
    now,
    now
  );
  res.json({agent: db.prepare('SELECT * FROM agents WHERE id = ?').get(id)});
});

app.post('/api/agents/set-model', (req, res) => {
  const providerId = String(req.body?.providerId || 'ollama').trim();
  const modelId = String(req.body?.modelId || '').trim();
  if (!modelId) {
    res.status(400).json({error: 'modelId is required.'});
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE agents SET provider_id = ?, model_id = ?, updated_at = ?').run(providerId, modelId, now);
  db.prepare('UPDATE providers SET default_model = ?, updated_at = ? WHERE id = ?').run(modelId, now, providerId);
  logAudit('user', 'agents.bulk_model_updated', 'low', 'success', {providerId, modelId});
  res.json({ok: true, agents: db.prepare('SELECT * FROM agents ORDER BY created_at ASC').all()});
});

app.patch('/api/agents/:id', (req, res) => {
  const id = req.params.id;
  const existing = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as
    | {
        id: string;
        name: string;
        role: string;
        system_prompt: string;
        provider_id: string;
        model_id: string;
        tools_json: string;
        require_approval: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({error: 'Agent not found.'});
    return;
  }
  const b = req.body || {};
  const nextName = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : existing.name;
  const nextRole = typeof b.role === 'string' && b.role.trim() ? b.role.trim() : existing.role;
  const nextPrompt = typeof b.systemPrompt === 'string' ? b.systemPrompt : existing.system_prompt;
  const nextProvider = typeof b.providerId === 'string' && b.providerId.trim() ? b.providerId.trim() : existing.provider_id;
  const nextModel = typeof b.modelId === 'string' && b.modelId.trim() ? b.modelId.trim() : existing.model_id;
  const nextTools = Array.isArray(b.tools) ? JSON.stringify(b.tools) : existing.tools_json;
  const nextApproval = typeof b.requireApproval === 'boolean' ? (b.requireApproval ? 1 : 0) : existing.require_approval;
  db.prepare(`
    UPDATE agents
    SET name = ?, role = ?, system_prompt = ?, provider_id = ?, model_id = ?, tools_json = ?, require_approval = ?, updated_at = ?
    WHERE id = ?
  `).run(nextName, nextRole, nextPrompt, nextProvider, nextModel, nextTools, nextApproval, new Date().toISOString(), id);
  logAudit('user', 'agent.updated', 'low', 'success', {agentId: id, providerId: nextProvider, modelId: nextModel});
  res.json({agent: db.prepare('SELECT * FROM agents WHERE id = ?').get(id)});
});

app.delete('/api/agents/:id', (req, res) => {
  db.prepare('DELETE FROM agents WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.get('/api/agent-runs', (_req, res) => {
  res.json({
    runs: db.prepare('SELECT * FROM agent_runs WHERE team_id IS NULL ORDER BY created_at DESC LIMIT 40').all(),
    active: getActiveRuns(),
  });
});

app.get('/api/agent-runs/active', (_req, res) => {
  res.json({active: getActiveRuns()});
});

app.post('/api/agent-runs/stop-all', (_req, res) => {
  const stopped = stopAllActiveRuns();
  res.json({ok: true, stopped});
});

app.get('/api/agent-runs/:id/steps', (req, res) => {
  res.json({steps: db.prepare('SELECT * FROM agent_steps WHERE run_id = ? ORDER BY step_index ASC').all(req.params.id)});
});

app.post('/api/agent-runs', async (req, res) => {
  const {agentId, goal} = req.body || {};
  if (!agentId || !String(goal || '').trim()) {
    res.status(400).json({error: 'agentId and goal are required.'});
    return;
  }
  try {
    const runId = await executeAgentRun(String(agentId), String(goal).trim(), 'web');
    res.json({runId});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Unable to start agent.'});
  }
});

app.post('/api/agent-runs/:id/control', (req, res) => {
  const action = String(req.body?.action || '') as 'pause' | 'resume' | 'stop' | 'takeover' | 'handback';
  if (!['pause', 'resume', 'stop', 'takeover', 'handback'].includes(action)) {
    res.status(400).json({error: 'Invalid control action.'});
    return;
  }
  const ok = controlAgentRun(req.params.id, action);
  res.json({ok});
});

app.delete('/api/agent-runs/:id', (req, res) => {
  controlAgentRun(req.params.id, 'stop');
  db.prepare('DELETE FROM agent_runs WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/agent-runs', (req, res) => {
  const includeTeam = req.query.includeTeam === '1';
  if (includeTeam) {
    db.prepare('DELETE FROM agent_runs WHERE status NOT IN (?, ?)').run('running', 'paused');
  } else {
    db.prepare('DELETE FROM agent_runs WHERE team_id IS NULL AND status NOT IN (?, ?)').run('running', 'paused');
  }
  logAudit('user', 'agent_runs.cleared', 'medium', 'success', {includeTeam});
  res.json({ok: true});
});

app.get('/api/approvals', (_req, res) => {
  res.json({approvals: db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 50').all()});
});

app.post('/api/approvals/:id/decide', (req, res) => {
  const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
  const ok = resolveApproval(req.params.id, decision, 'web-user');
  res.json({ok});
});

app.delete('/api/approvals/:id', (req, res) => {
  db.prepare('DELETE FROM approvals WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/approvals', (_req, res) => {
  db.prepare("DELETE FROM approvals WHERE status != 'pending'").run();
  res.json({ok: true});
});

app.get('/api/workspace/files', (_req, res) => {
  res.json({workspaceDir: WORKSPACE_DIR, files: listWorkspaceFiles()});
});

app.post('/api/workspace/files', (req, res) => {
  try {
    const target = resolveWorkspacePath(String(req.body?.path || ''));
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, String(req.body?.content || ''), 'utf8');
    logAudit('user', 'workspace.write', 'low', 'success', {path: String(req.body?.path || '')});
    res.json({ok: true});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Invalid path.'});
  }
});

app.delete('/api/workspace/files', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    const target = resolveWorkspacePath(rel);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      fs.unlinkSync(target);
      logAudit('user', 'workspace.delete', 'high', 'success', {path: rel});
    }
    res.json({ok: true});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Delete blocked.'});
  }
});

// ---------- Teams ----------
app.get('/api/teams', (_req, res) => {
  res.json({teams: db.prepare('SELECT * FROM teams ORDER BY created_at DESC').all()});
});

app.post('/api/teams', (req, res) => {
  const {name, description, coordinatorAgentId, memberIds, maxTurns, maxSeconds, memoryQueueEnabled} = req.body || {};
  if (!name || !Array.isArray(memberIds) || memberIds.length === 0) {
    res.status(400).json({error: 'Team name and at least one member agent are required.'});
    return;
  }
  const id = `team-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO teams (id, name, description, coordinator_agent_id, member_ids_json, max_turns, max_seconds, memory_queue_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(name),
    String(description || ''),
    coordinatorAgentId || memberIds[0],
    JSON.stringify(memberIds),
    Math.min(20, Math.max(2, Number(maxTurns || 6))),
    Math.min(600, Math.max(30, Number(maxSeconds || 180))),
    memoryQueueEnabled === false ? 0 : 1,
    now,
    now
  );
  res.json({team: db.prepare('SELECT * FROM teams WHERE id = ?').get(id)});
});

app.delete('/api/teams/:id', (req, res) => {
  db.prepare('DELETE FROM teams WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.post('/api/teams/:id/run', async (req, res) => {
  const topic = String(req.body?.topic || '').trim();
  if (!topic) {
    res.status(400).json({error: 'Topic or task is required.'});
    return;
  }
  try {
    const runId = await runTeamSession(req.params.id, topic);
    res.json({runId});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Unable to start team.'});
  }
});

app.post('/api/teams/:id/stop', (req, res) => {
  const stopped = stopTeamRuns(req.params.id);
  res.json({ok: true, stopped});
});

app.get('/api/teams/:id/messages', (req, res) => {
  res.json({
    messages: db.prepare('SELECT * FROM team_messages WHERE team_id = ? ORDER BY created_at ASC LIMIT 200').all(req.params.id),
    activeRuns: getActiveRuns().filter((r) => r.teamId === req.params.id),
  });
});

app.delete('/api/teams/:id/messages', (req, res) => {
  db.prepare('DELETE FROM team_messages WHERE team_id = ?').run(req.params.id);
  res.json({ok: true});
});

// ---------- Tasks & Templates ----------
app.get('/api/tasks', (_req, res) => {
  res.json({
    tasks: db.prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC').all(),
    templates: db.prepare('SELECT * FROM task_templates ORDER BY created_at ASC').all(),
  });
});

app.post('/api/tasks', (req, res) => {
  const {name, prompt, targetId, intervalMinutes, scheduleExpr} = req.body || {};
  if (!name || !prompt) {
    res.status(400).json({error: 'Task name and prompt are required.'});
    return;
  }
  const id = `tsk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const interval = Math.max(1, Number(intervalMinutes || 60));
  const now = new Date();
  const nextRun = new Date(now.getTime() + interval * 60000).toISOString();
  db.prepare(`
    INSERT INTO scheduled_tasks (id, name, prompt, target_type, target_id, schedule_expr, interval_minutes, enabled, last_status, next_run_at, created_at)
    VALUES (?, ?, ?, 'agent', ?, ?, ?, 1, 'scheduled', ?, ?)
  `).run(id, String(name), String(prompt), targetId || 'agent-coordinator', String(scheduleExpr || `Every ${interval} min`), interval, nextRun, now.toISOString());
  res.json({task: db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id)});
});

app.post('/api/tasks/:id/run-now', async (req, res) => {
  const task = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(req.params.id) as
    | {id: string; target_id: string | null; prompt: string}
    | undefined;
  if (!task) {
    res.status(404).json({error: 'Task not found.'});
    return;
  }
  const runId = await executeAgentRun(task.target_id || 'agent-coordinator', task.prompt, 'scheduler');
  db.prepare('UPDATE scheduled_tasks SET last_run_at = ?, last_status = ? WHERE id = ?').run(new Date().toISOString(), 'running', task.id);
  res.json({runId});
});

app.patch('/api/tasks/:id', (req, res) => {
  const enabled = req.body?.enabled ? 1 : 0;
  db.prepare('UPDATE scheduled_tasks SET enabled = ? WHERE id = ?').run(enabled, req.params.id);
  res.json({ok: true});
});

app.delete('/api/tasks/:id', (req, res) => {
  db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

// Background scheduler ticker (checks every 30s)
setInterval(() => {
  const due = db.prepare('SELECT * FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?').all(
    new Date().toISOString()
  ) as Array<{id: string; target_id: string | null; prompt: string; interval_minutes: number}>;
  for (const t of due) {
    const nextRun = new Date(Date.now() + t.interval_minutes * 60000).toISOString();
    db.prepare('UPDATE scheduled_tasks SET last_run_at = ?, next_run_at = ?, last_status = ? WHERE id = ?').run(
      new Date().toISOString(),
      nextRun,
      'running',
      t.id
    );
    executeAgentRun(t.target_id || 'agent-coordinator', t.prompt, 'scheduler').catch(() => {});
  }
}, 30000);

// ---------- Long-Term Memory ----------
app.get('/api/memories', (_req, res) => {
  res.json({memories: db.prepare('SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC').all()});
});

app.post('/api/memories', (req, res) => {
  const {key, content, pinned} = req.body || {};
  if (!key || !content) {
    res.status(400).json({error: 'Key and content are required.'});
    return;
  }
  const id = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO memories (id, key, content, source, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    String(key),
    String(content),
    'manual',
    pinned ? 1 : 0,
    now,
    now
  );
  res.json({memory: db.prepare('SELECT * FROM memories WHERE id = ?').get(id)});
});

app.delete('/api/memories/:id', (req, res) => {
  db.prepare('DELETE FROM memories WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/memories', (_req, res) => {
  db.prepare('DELETE FROM memories').run();
  res.json({ok: true});
});

// ---------- Local RAG Documents ----------
app.get('/api/rag/documents', (_req, res) => {
  res.json({documents: db.prepare('SELECT * FROM rag_documents ORDER BY created_at DESC').all()});
});

app.post('/api/rag/documents', (req, res) => {
  const {name, mimeType, content} = req.body || {};
  if (!name || !String(content || '').trim()) {
    res.status(400).json({error: 'Document name and text content are required.'});
    return;
  }
  const result = indexRagDocument(String(name), String(mimeType || 'text/plain'), String(content));
  logAudit('user', 'rag.indexed', 'low', 'success', {name: String(name), chunks: result.chunkCount});
  res.json({ok: true, ...result});
});

app.get('/api/rag/search', (req, res) => {
  const q = String(req.query.q || '');
  res.json({results: searchRagChunks(q, 5)});
});

app.delete('/api/rag/documents/:id', (req, res) => {
  db.prepare('DELETE FROM rag_documents WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

app.delete('/api/rag/documents', (_req, res) => {
  db.prepare('DELETE FROM rag_documents').run();
  res.json({ok: true});
});

// ---------- MCP Servers ----------
app.get('/api/mcp', (_req, res) => {
  res.json({servers: db.prepare('SELECT * FROM mcp_servers ORDER BY created_at DESC').all()});
});

app.post('/api/mcp', (req, res) => {
  const {name, transport, endpoint} = req.body || {};
  if (!name || !endpoint) {
    res.status(400).json({error: 'Name and endpoint are required.'});
    return;
  }
  const id = `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare('INSERT INTO mcp_servers (id, name, transport, endpoint, enabled, status, tools_json, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)').run(
    id,
    String(name),
    String(transport || 'http'),
    String(endpoint),
    'configured',
    '[]',
    new Date().toISOString()
  );
  res.json({server: db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id)});
});

app.delete('/api/mcp/:id', (req, res) => {
  db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(req.params.id);
  res.json({ok: true});
});

// ---------- Telegram Integration (Priority #1) ----------
app.get('/api/telegram', (_req, res) => {
  res.json(getTelegramStatus());
});

app.post('/api/telegram/token', async (req, res) => {
  try {
    const out = await saveTelegramToken(String(req.body?.token || ''));
    res.json({ok: true, ...out, status: getTelegramStatus()});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Invalid Telegram token.'});
  }
});

app.post('/api/telegram/pairing-code', (_req, res) => {
  res.json(regeneratePairingCode());
});

app.post('/api/telegram/polling', async (req, res) => {
  try {
    if (req.body?.enabled) {
      await startTelegramPolling();
    } else {
      stopTelegramPolling();
    }
    res.json(getTelegramStatus());
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Unable to toggle polling.'});
  }
});

app.delete('/api/telegram/paired/:userId', (req, res) => {
  removePairedUser(req.params.userId);
  res.json(getTelegramStatus());
});

app.post('/api/telegram/test', async (req, res) => {
  const urgent = Boolean(req.body?.urgent);
  const message = String(req.body?.message || 'Test notification from Izanagi.');
  await notifyTelegramPaired(urgent ? 'Urgent Voice-Note Alert ("call me")' : 'Izanagi Connected', message, {urgent});
  res.json({ok: true});
});

app.get('/api/telegram/logs', (_req, res) => {
  res.json({logs: getTelegramLogs(80)});
});

app.delete('/api/telegram/logs/:id', (req, res) => {
  deleteTelegramLog(req.params.id);
  res.json({ok: true});
});

app.delete('/api/telegram/logs', (_req, res) => {
  clearTelegramLogs();
  res.json({ok: true});
});

app.post('/api/telegram/voice-reply', (req, res) => {
  res.json(setTelegramVoiceReply(Boolean(req.body?.enabled)));
});

// ---------- Browser Control (Playwright microservice proxy + safe HTTP fallback) ----------
const BROWSER_SERVICE_URL = (process.env.BROWSER_SERVICE_URL || '').trim().replace(/\/$/, '');

async function callPlaywright<T>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${BROWSER_SERVICE_URL}${endpoint}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Playwright HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

app.get('/api/browser/status', async (_req, res) => {
  if (!BROWSER_SERVICE_URL) {
    res.json({playwrightConnected: false, mode: 'http-fallback', serviceUrl: ''});
    return;
  }
  try {
    const r = await fetch(`${BROWSER_SERVICE_URL}/health`, {signal: AbortSignal.timeout(3000)});
    res.json({playwrightConnected: r.ok, mode: r.ok ? 'playwright' : 'http-fallback', serviceUrl: BROWSER_SERVICE_URL});
  } catch {
    res.json({playwrightConnected: false, mode: 'http-fallback', serviceUrl: BROWSER_SERVICE_URL});
  }
});

app.post('/api/browser/navigate', async (req, res) => {
  const rawUrl = String(req.body?.url || '').trim();
  if (!rawUrl) {
    res.status(400).json({error: 'URL is required.'});
    return;
  }
  let safeUrl: URL;
  try {
    safeUrl = validateExternalWebUrl(rawUrl);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Invalid URL.'});
    return;
  }
  if (BROWSER_SERVICE_URL) {
    try {
      const data = await callPlaywright<{url: string; title: string; text: string; screenshot_b64: string}>('/navigate', {url: safeUrl.toString()});
      logAudit('user', 'browser.navigate', 'low', 'playwright', {url: safeUrl.toString()});
      res.json({...data, url: data.url || safeUrl.toString(), mode: 'playwright'});
      return;
    } catch (err) {
      res.status(502).json({error: `Playwright service error: ${err instanceof Error ? err.message : 'unreachable'}`});
      return;
    }
  }
  // Safe live HTTP extraction fallback when Playwright container is not running
  try {
    const resp = await fetch(safeUrl.toString(), {
      headers: {'User-Agent': 'IzanagiBrowser/1.0'},
      signal: AbortSignal.timeout(8000),
    });
    const html = await resp.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = (titleMatch?.[1] || safeUrl.hostname).replace(/\s+/g, ' ').trim();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4000);
    logAudit('user', 'browser.navigate', 'low', 'http-fallback', {url: safeUrl.toString()});
    res.json({url: safeUrl.toString(), title, text, screenshot_b64: '', mode: 'http-fallback'});
  } catch (err) {
    res.status(502).json({error: err instanceof Error ? err.message : 'Failed to fetch URL.'});
  }
});

app.post('/api/browser/click', async (req, res) => {
  const selector = String(req.body?.selector || '').trim();
  const url = String(req.body?.url || '').trim();
  if (!selector) {
    res.status(400).json({error: 'CSS selector is required.'});
    return;
  }
  if (!BROWSER_SERVICE_URL) {
    res.status(503).json({error: 'Click requires the Playwright browser container. Start it locally via: docker compose --profile browser up -d'});
    return;
  }
  try {
    const data = await callPlaywright<{url: string; title: string; text: string; screenshot_b64: string}>('/click', {url, selector});
    logAudit('user', 'browser.click', 'medium', 'playwright', {selector});
    res.json({...data, mode: 'playwright'});
  } catch (err) {
    res.status(502).json({error: err instanceof Error ? err.message : 'Click failed.'});
  }
});

app.post('/api/browser/fill', async (req, res) => {
  const selector = String(req.body?.selector || '').trim();
  const value = String(req.body?.value || '');
  const url = String(req.body?.url || '').trim();
  if (!selector) {
    res.status(400).json({error: 'CSS selector is required.'});
    return;
  }
  if (!BROWSER_SERVICE_URL) {
    res.status(503).json({error: 'Fill requires the Playwright browser container. Start it locally via: docker compose --profile browser up -d'});
    return;
  }
  try {
    const data = await callPlaywright<{url: string; title: string; text: string; screenshot_b64: string}>('/fill', {url, selector, value});
    logAudit('user', 'browser.fill', 'medium', 'playwright', {selector});
    res.json({...data, mode: 'playwright'});
  } catch (err) {
    res.status(502).json({error: err instanceof Error ? err.message : 'Fill failed.'});
  }
});

app.post('/api/telegram/sync-commands', async (_req, res) => {
  const ok = await syncTelegramCommands();
  res.json({ok});
});

// ---------- WhatsApp Business Cloud API ----------
app.get('/api/whatsapp', (_req, res) => {
  res.json(getWhatsappStatus());
});

app.put('/api/whatsapp', (req, res) => {
  const {phoneNumberId, accessToken, recipientPhone, approvedTemplateName, approvedTemplateLang, webhookVerifyToken, enabled} = req.body || {};
  const existing = db.prepare('SELECT encrypted_access_token, webhook_verify_token FROM whatsapp_config WHERE id = 1').get() as {
    encrypted_access_token: string;
    webhook_verify_token: string;
  };
  const nextToken = typeof accessToken === 'string' && accessToken.trim() ? encryptSecret(accessToken.trim()) : existing.encrypted_access_token;
  const nextVerify = typeof webhookVerifyToken === 'string' ? webhookVerifyToken.trim() : existing.webhook_verify_token;
  db.prepare(`
    UPDATE whatsapp_config
    SET phone_number_id = ?, encrypted_access_token = ?, recipient_phone = ?, approved_template_name = ?, approved_template_lang = ?, webhook_verify_token = ?, enabled = ?, updated_at = ?
    WHERE id = 1
  `).run(
    String(phoneNumberId || '').trim(),
    nextToken,
    String(recipientPhone || '').trim(),
    String(approvedTemplateName || 'izanagi_alert').trim(),
    String(approvedTemplateLang || 'en_US').trim(),
    nextVerify,
    enabled ? 1 : 0,
    new Date().toISOString()
  );
  logAudit('user', 'whatsapp.updated', 'medium', 'success', {enabled: Boolean(enabled)});
  res.json(getWhatsappStatus());
});

app.post('/api/whatsapp/test', async (req, res) => {
  try {
    const result = await sendWhatsappNotification(String(req.body?.message || 'Izanagi test notification.'));
    res.json(result);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'WhatsApp send failed.'});
  }
});

// ---------- Email SMTP & Auto-Reply Studio (WhatsApp + Email) ----------
app.get('/api/email', (_req, res) => {
  res.json(getEmailStatus());
});

app.put('/api/email', (req, res) => {
  res.json(saveEmailConfig(req.body || {}));
});

app.post('/api/email/test', async (req, res) => {
  try {
    const to = String(req.body?.to || '').trim();
    const subject = String(req.body?.subject || 'Izanagi SMTP Test').trim();
    const text = String(req.body?.text || 'Your Izanagi email integration is connected and working.').trim();
    const result = await sendEmailViaSmtp({to, subject, text});
    res.json(result);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Email send failed.'});
  }
});

app.get('/api/auto-reply/rules', (_req, res) => {
  res.json({rules: listAutoReplyRules()});
});

app.post('/api/auto-reply/rules', (req, res) => {
  try {
    const rule = saveAutoReplyRule(req.body || {});
    res.json({rule});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Unable to save rule.'});
  }
});

app.put('/api/auto-reply/rules/:id', (req, res) => {
  try {
    const rule = saveAutoReplyRule({...(req.body || {}), id: req.params.id});
    res.json({rule});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Unable to update rule.'});
  }
});

app.delete('/api/auto-reply/rules/:id', (req, res) => {
  deleteAutoReplyRule(req.params.id);
  res.json({ok: true});
});

app.get('/api/auto-reply/logs', (req, res) => {
  const ch = req.query.channel === 'whatsapp' || req.query.channel === 'email' ? req.query.channel : undefined;
  res.json({logs: listReplyLogs(80, ch)});
});

app.delete('/api/auto-reply/logs/:id', (req, res) => {
  deleteReplyLog(req.params.id);
  res.json({ok: true});
});

app.delete('/api/auto-reply/logs', (req, res) => {
  const ch = req.query.channel === 'whatsapp' || req.query.channel === 'email' ? req.query.channel : undefined;
  clearReplyLogs(ch);
  res.json({ok: true});
});

app.post('/api/auto-reply/simulate', async (req, res) => {
  try {
    const channel = req.body?.channel === 'email' ? 'email' : 'whatsapp';
    const result = await processInboundMessage({
      channel,
      sender: String(req.body?.sender || ''),
      subject: String(req.body?.subject || ''),
      text: String(req.body?.text || ''),
      ruleId: req.body?.ruleId ? String(req.body.ruleId) : undefined,
      simulateOnly: req.body?.sendLive !== true,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Simulation failed.'});
  }
});

app.post('/api/auto-reply/logs/:id/approve', async (req, res) => {
  try {
    const updated = await approveAndSendReplyLog(req.params.id, typeof req.body?.replyText === 'string' ? req.body.replyText : undefined);
    res.json({log: updated});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Approval send failed.'});
  }
});

app.post('/api/auto-reply/logs/:id/reject', (req, res) => {
  try {
    const updated = rejectReplyLog(req.params.id);
    res.json({log: updated});
  } catch (err) {
    res.status(404).json({error: err instanceof Error ? err.message : 'Log entry not found.'});
  }
});

// ---------- Inbound Webhooks (WhatsApp Cloud API & Email) ----------
app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const row = db.prepare('SELECT webhook_verify_token FROM whatsapp_config WHERE id = 1').get() as {webhook_verify_token: string};
  if (mode === 'subscribe' && row.webhook_verify_token && token === row.webhook_verify_token) {
    res.status(200).send(challenge);
    return;
  }
  res.status(403).json({error: 'Webhook verification failed.'});
});

app.post('/api/webhooks/whatsapp', async (req, res) => {
  try {
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const ch of changes) {
        const messages = Array.isArray(ch?.value?.messages) ? ch.value.messages : [];
        for (const msg of messages) {
          const from = String(msg?.from || '').trim();
          const body = String(msg?.text?.body || '').trim();
          if (from && body) {
            db.prepare('UPDATE whatsapp_config SET last_inbound_at = ?, updated_at = ? WHERE id = 1').run(
              new Date().toISOString(),
              new Date().toISOString()
            );
            await processInboundMessage({channel: 'whatsapp', sender: from, text: body, simulateOnly: false});
          }
        }
      }
    }
    res.json({ok: true});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Webhook handling failed.'});
  }
});

app.post('/api/webhooks/email', async (req, res) => {
  const secretHeader = String(req.headers['x-webhook-secret'] || req.query.secret || '');
  if (!verifyEmailWebhookSecret(secretHeader)) {
    res.status(401).json({error: 'Invalid email webhook secret.'});
    return;
  }
  try {
    const sender = String(req.body?.from || req.body?.sender || '').trim();
    const subject = String(req.body?.subject || '').trim();
    const text = String(req.body?.text || req.body?.body || '').trim();
    if (!sender || !text) {
      res.status(400).json({error: 'from and text are required.'});
      return;
    }
    const result = await processInboundMessage({channel: 'email', sender, subject, text, simulateOnly: false});
    res.json({ok: true, log: result.log});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'Email webhook failed.'});
  }
});

// ---------- Open-Source Repo Bundle (Docker / Python / GitHub Docs) ----------
app.get('/api/repo-bundle/files', (_req, res) => {
  res.json({files: getRepoBundleFiles()});
});

app.get('/api/repo-bundle/download', async (_req, res) => {
  try {
    const buf = await buildRepoZipBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="izanagi-open-source-repo.zip"');
    res.send(buf);
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'ZIP export failed.'});
  }
});

// ---------- Vite Dev Middleware / Static Production ----------
async function start(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve('dist/index.html'));
  if (isProd) {
    app.use(express.static(path.resolve('dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve('dist/index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {middlewareMode: true, hmr: false},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Izanagi server listening on http://${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start Izanagi server:', err);
  process.exit(1);
});
