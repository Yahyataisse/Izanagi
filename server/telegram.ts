import {db, logAudit} from './db.ts';
import {decryptSecret, encryptSecret, randomPairingCode} from './crypto.ts';
import {streamChatCompletion, listOllamaModels} from './providers.ts';
import {controlAgentRun, executeAgentRun, getActiveRuns, resolveApproval, runTeamSession, stopAllActiveRuns} from './agent.ts';

interface TelegramConfigRow {
  id: number;
  encrypted_token: string;
  bot_username: string;
  polling_enabled: number;
  voice_reply_enabled: number;
  pairing_code: string;
  pairing_expires_at: string | null;
  last_update_id: number;
  active_conversation_id: string | null;
  updated_at: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: {id: number; username?: string; first_name?: string};
    chat: {id: number; type: string};
    text?: string;
    caption?: string;
    voice?: {file_id: string; duration?: number};
    document?: {file_id: string; file_name?: string};
  };
  callback_query?: {
    id: string;
    from: {id: number; username?: string; first_name?: string};
    message?: {chat: {id: number}; message_id: number};
    data?: string;
  };
}

let pollingActive = false;
let pollAbort: AbortController | null = null;
let lastPollError = '';
let broadcastFn: (event: string, payload: unknown) => void = () => {};

// Short-ID lookup map so long model names never exceed Telegram's 64-byte callback_data limit
const cbModelMap = new Map<string, {providerId: string; modelId: string}>();
function registerCbModel(providerId: string, modelId: string): string {
  for (const [k, v] of cbModelMap.entries()) {
    if (v.providerId === providerId && v.modelId === modelId) return k;
  }
  const key = `m${cbModelMap.size}`;
  cbModelMap.set(key, {providerId, modelId});
  return key;
}

const TELEGRAM_BOT_COMMANDS = [
  {command: 'menu', description: 'Show control panel buttons'},
  {command: 'chat', description: 'Show active chat model & thread info'},
  {command: 'model', description: 'Pick installed model (chat or all agents)'},
  {command: 'settings', description: 'Current model, voice reply & settings'},
  {command: 'agents', description: 'List agents and assigned models'},
  {command: 'teams', description: 'List teams'},
  {command: 'task', description: 'Run an agent task (/task goal)'},
  {command: 'run', description: 'Run named agent (/run Kaito goal)'},
  {command: 'team', description: 'Start a team session (/team topic)'},
  {command: 'status', description: 'Active runs & pending approvals'},
  {command: 'stop', description: 'Stop active agent or team run'},
  {command: 'clear', description: 'Start a new Telegram chat thread'},
];

export async function syncTelegramCommands(token?: string): Promise<boolean> {
  const cfg = getConfig();
  const tok = token || decryptSecret(cfg.encrypted_token);
  if (!tok) return false;
  try {
    await tgApi(tok, 'setMyCommands', {commands: TELEGRAM_BOT_COMMANDS});
    return true;
  } catch {
    return false;
  }
}

function ensureTelegramConversation(providerId: string, modelId: string): string {
  const cfg = getConfig();
  if (cfg.active_conversation_id) {
    const exists = db.prepare('SELECT id FROM conversations WHERE id = ?').get(cfg.active_conversation_id) as {id: string} | undefined;
    if (exists) return exists.id;
  }
  const convId = `conv-tg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO conversations (id, title, provider_id, model_id, rag_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `).run(convId, 'Telegram Chat', providerId, modelId, now, now);
  db.prepare('UPDATE telegram_config SET active_conversation_id = ?, updated_at = ? WHERE id = 1').run(convId, now);
  return convId;
}

function getTelegramChatCount(): number {
  const cfg = getConfig();
  if (!cfg.active_conversation_id) return 0;
  return (
    db.prepare('SELECT COUNT(*) as c FROM messages WHERE conversation_id = ?').get(cfg.active_conversation_id) as {c: number}
  ).c;
}

async function getTelegramAvailableModels(): Promise<Array<{providerId: string; modelId: string; label: string}>> {
  const results: Array<{providerId: string; modelId: string; label: string}> = [];
  const seen = new Set<string>();
  let ollamaReachable = false;
  const add = (providerId: string, modelId: string, label: string) => {
    const k = `${providerId}::${modelId}`;
    if (!modelId || seen.has(k)) return;
    seen.add(k);
    results.push({providerId, modelId, label});
  };
  const enabledProviders = db.prepare('SELECT id, name, type, base_url, default_model FROM providers WHERE enabled = 1 ORDER BY is_local DESC, name ASC').all() as Array<{
    id: string;
    name: string;
    type: string;
    base_url: string;
    default_model: string;
  }>;
  for (const p of enabledProviders) {
    if (p.type === 'ollama' && p.base_url) {
      try {
        const live = await listOllamaModels(p.base_url);
        ollamaReachable = true;
        for (const m of live) {
          add(p.id, m.name, `${m.name} (Ollama)`);
        }
      } catch {
        // ignore if unreachable
      }
    } else if (p.default_model) {
      add(p.id, p.default_model, `${p.default_model} (${p.name})`);
    }
  }
  const saved = db.prepare('SELECT id, provider_id FROM models ORDER BY updated_at DESC').all() as Array<{id: string; provider_id: string}>;
  for (const s of saved) {
    const pid = s.provider_id || 'ollama';
    if (ollamaReachable && pid === 'ollama') continue;
    add(pid, s.id, `${s.id} (saved)`);
  }
  return results;
}

function getActiveTelegramModel(): {providerId: string; modelId: string} {
  const cfg = getConfig();
  if (cfg.active_conversation_id) {
    const conv = db.prepare('SELECT provider_id, model_id FROM conversations WHERE id = ?').get(cfg.active_conversation_id) as
      | {provider_id: string; model_id: string}
      | undefined;
    if (conv?.provider_id && conv?.model_id) {
      return {providerId: conv.provider_id, modelId: conv.model_id};
    }
  }
  const def = db.prepare('SELECT id, default_model FROM providers WHERE enabled = 1 ORDER BY is_local DESC LIMIT 1').get() as
    | {id: string; default_model: string}
    | undefined;
  return {providerId: def?.id || 'ollama', modelId: def?.default_model || ''};
}

function applyTelegramModel(providerId: string, modelId: string, applyAllAgents: boolean): void {
  const now = new Date().toISOString();
  const cfg = getConfig();
  db.prepare('UPDATE providers SET default_model = ?, enabled = 1, updated_at = ? WHERE id = ?').run(modelId, now, providerId);
  if (cfg.active_conversation_id) {
    db.prepare('UPDATE conversations SET provider_id = ?, model_id = ?, updated_at = ? WHERE id = ?').run(
      providerId,
      modelId,
      now,
      cfg.active_conversation_id
    );
  }
  if (applyAllAgents) {
    db.prepare('UPDATE agents SET provider_id = ?, model_id = ?, updated_at = ?').run(providerId, modelId, now);
  }
  logAudit('telegram', applyAllAgents ? 'agents.bulk_model_updated' : 'telegram.model_switched', 'low', 'success', {providerId, modelId});
}

async function sendMenu(token: string, chatId: string | number): Promise<void> {
  const cur = getActiveTelegramModel();
  const active = getActiveRuns();
  const text = [
    'Izanagi Remote Control',
    `Active model: ${cur.providerId} / ${cur.modelId || 'none'}`,
    `Active runs: ${active.length}`,
    '',
    'Commands (type / to open this list):',
    '/model — Switch chat or all-agents model',
    '/settings — Model, voice reply & thread info',
    '/chat — Check current chat session',
    '/agents — View agents & assigned models',
    '/teams — View teams',
    '/task <goal> — Launch coordinator task',
    '/run <agent> <goal> — Launch a specific agent',
    '/team <topic> — Launch a team session',
    '/status — Active & recent runs',
    '/stop [runId] — Stop active agent/team run',
    '/clear — Reset chat history',
    '',
    'Send any plain message without / to chat directly with the active model.',
  ].join('\n');
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text,
    reply_markup: {
      inline_keyboard: [
        [
          {text: '🧠 Models', callback_data: 'menu:models'},
          {text: '⚙️ Settings', callback_data: 'menu:settings'},
        ],
        [
          {text: '📊 Status', callback_data: 'menu:status'},
          {text: '🤖 Agents', callback_data: 'menu:agents'},
        ],
        [
          {text: '👥 Teams', callback_data: 'menu:teams'},
          {text: '⏹ Stop Active', callback_data: 'menu:stop'},
        ],
        [{text: '🧹 New Chat Thread', callback_data: 'menu:clear'}],
      ],
    },
  });
}

async function sendSettingsSummary(token: string, chatId: string | number): Promise<void> {
  const cfg = getConfig();
  const cur = getActiveTelegramModel();
  const active = getActiveRuns();
  const pending = (db.prepare("SELECT COUNT(*) as c FROM approvals WHERE status = 'pending'").get() as {c: number}).c;
  const msgCount = getTelegramChatCount();
  const pairedCount = (db.prepare('SELECT COUNT(*) as c FROM telegram_paired_users').get() as {c: number}).c;
  const text = [
    '⚙️ Izanagi Telegram Settings',
    `• Provider: ${cur.providerId}`,
    `• Chat model: ${cur.modelId || 'none'}`,
    `• Voice replies: ${cfg.voice_reply_enabled ? 'ON' : 'OFF'}`,
    `• Chat history: ${msgCount} message(s)`,
    `• Active runs: ${active.length}`,
    `• Pending approvals: ${pending}`,
    `• Paired users: ${pairedCount}`,
  ].join('\n');
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text,
    reply_markup: {
      inline_keyboard: [
        [{text: '🧠 Switch Model', callback_data: 'menu:models'}],
        [
          {
            text: cfg.voice_reply_enabled ? '🔇 Turn Voice Off' : '🔊 Turn Voice On',
            callback_data: cfg.voice_reply_enabled ? 'voice:off' : 'voice:on',
          },
          {text: '🧹 New Chat', callback_data: 'menu:clear'},
        ],
        ...(active.length > 0 ? [[{text: `⏹ Stop Active (${active.length})`, callback_data: 'menu:stop'}]] : []),
      ],
    },
  });
}

async function sendModelPicker(token: string, chatId: string | number): Promise<void> {
  const cur = getActiveTelegramModel();
  const models = await getTelegramAvailableModels();
  if (models.length === 0) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: 'No installed models detected yet. Open Izanagi → Models and pull a model first (e.g. qwen2.5:1.5b).',
    });
    return;
  }
  const rows: Array<Array<{text: string; callback_data: string}>> = [];
  for (const m of models.slice(0, 10)) {
    const key = registerCbModel(m.providerId, m.modelId);
    const activeMark = m.providerId === cur.providerId && m.modelId === cur.modelId ? '✅ ' : '';
    rows.push([
      {text: `${activeMark}${m.modelId}`, callback_data: `setmodel:${key}`},
      {text: 'All Agents', callback_data: `useall:${key}`},
    ]);
  }
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text: `Active model: ${cur.providerId} / ${cur.modelId || 'none'}\nTap a model to switch chat, or "All Agents" to update every agent & task:`,
    reply_markup: {inline_keyboard: rows},
  });
}

async function sendStatusSummary(token: string, chatId: string | number): Promise<void> {
  const cur = getActiveTelegramModel();
  const runs = db.prepare('SELECT id, goal, status, team_id FROM agent_runs ORDER BY updated_at DESC LIMIT 6').all() as Array<{
    id: string;
    goal: string;
    status: string;
    team_id: string | null;
  }>;
  const pending = (db.prepare("SELECT COUNT(*) as c FROM approvals WHERE status = 'pending'").get() as {c: number}).c;
  const active = getActiveRuns();
  const summary = runs.length
    ? runs.map((r) => `• [${r.team_id ? 'team' : 'agent'}] ${r.status}: ${r.goal.slice(0, 44)} (${r.id})`).join('\n')
    : 'No recent agent runs.';
  const buttons: Array<Array<{text: string; callback_data: string}>> = [];
  for (const ar of active.slice(0, 3)) {
    buttons.push([{text: `⏹ Stop ${ar.kind}: ${ar.goal.slice(0, 20)}`, callback_data: `stop:${ar.runId}`}]);
  }
  if (active.length > 1) {
    buttons.push([{text: `⏹ Stop All (${active.length})`, callback_data: 'menu:stop'}]);
  }
  buttons.push([{text: '🧠 Switch Model', callback_data: 'menu:models'}, {text: '⚙️ Settings', callback_data: 'menu:settings'}]);
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text: `Model: ${cur.providerId} / ${cur.modelId || 'none'}\nPending approvals: ${pending}\nActive runs: ${active.length}\n\n${summary}`,
    reply_markup: {inline_keyboard: buttons},
  });
}

async function sendAgentsSummary(token: string, chatId: string | number): Promise<void> {
  const agents = db.prepare('SELECT id, name, role, provider_id, model_id FROM agents ORDER BY created_at ASC').all() as Array<{
    id: string;
    name: string;
    role: string;
    provider_id: string;
    model_id: string;
  }>;
  const lines = agents.map((a) => `• ${a.name} (${a.role})\n  Model: ${a.provider_id} / ${a.model_id}`).join('\n');
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text: `Agents (${agents.length}):\n\n${lines || 'No agents configured.'}\n\nRun any agent with:\n/run <AgentName> <goal>`,
    reply_markup: {
      inline_keyboard: [[{text: '🧠 Pick Model for All', callback_data: 'menu:models'}]],
    },
  });
}

async function sendTeamsSummary(token: string, chatId: string | number): Promise<void> {
  const teams = db.prepare('SELECT id, name, description, max_turns, max_seconds FROM teams ORDER BY created_at ASC').all() as Array<{
    id: string;
    name: string;
    description: string;
    max_turns: number;
    max_seconds: number;
  }>;
  const lines = teams.map((tm) => `• ${tm.name} (${tm.max_turns} turns / ${tm.max_seconds}s)\n  ${tm.description}`).join('\n');
  await tgApi(token, 'sendMessage', {
    chat_id: chatId,
    text: `Teams (${teams.length}):\n\n${lines || 'No teams yet.'}\n\nLaunch a team with: /team <topic>\nStop active team with: /stop`,
  });
}

export function bindTelegramBroadcast(fn: (event: string, payload: unknown) => void): void {
  broadcastFn = fn;
}

function getConfig(): TelegramConfigRow {
  return db.prepare('SELECT * FROM telegram_config WHERE id = 1').get() as TelegramConfigRow;
}

function isPaired(userId: string): boolean {
  const row = db.prepare('SELECT telegram_user_id FROM telegram_paired_users WHERE telegram_user_id = ?').get(userId);
  return Boolean(row);
}

export function recordTelegramLog(direction: 'in' | 'out', sender: string, kind: string, text: string): void {
  const id = `tgl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = new Date().toISOString();
  const safeText = text.slice(0, 1500);
  db.prepare('INSERT INTO telegram_logs (id, direction, sender, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    direction,
    sender,
    kind,
    safeText,
    createdAt
  );
  broadcastFn('telegram:log', {id, direction, sender, kind, text: safeText, created_at: createdAt});
}

export function getTelegramLogs(limit = 60) {
  return db.prepare('SELECT * FROM telegram_logs ORDER BY created_at DESC LIMIT ?').all(limit);
}

export function deleteTelegramLog(id: string): void {
  db.prepare('DELETE FROM telegram_logs WHERE id = ?').run(id);
}

export function clearTelegramLogs(): void {
  db.prepare('DELETE FROM telegram_logs').run();
}

export function setTelegramVoiceReply(enabled: boolean): ReturnType<typeof getTelegramStatus> {
  db.prepare('UPDATE telegram_config SET voice_reply_enabled = ?, updated_at = ? WHERE id = 1').run(
    enabled ? 1 : 0,
    new Date().toISOString()
  );
  logAudit('user', 'telegram.voice_reply_toggled', 'low', 'success', {enabled});
  const status = getTelegramStatus();
  broadcastFn('telegram:status', status);
  return status;
}

export function getTelegramStatus() {
  const cfg = getConfig();
  const paired = db.prepare('SELECT telegram_user_id, chat_id, username, first_name, paired_at FROM telegram_paired_users ORDER BY paired_at DESC').all();
  return {
    hasToken: Boolean(cfg.encrypted_token),
    botUsername: cfg.bot_username,
    pollingEnabled: Boolean(cfg.polling_enabled),
    pollingActive,
    voiceReplyEnabled: Boolean(cfg.voice_reply_enabled),
    pairingCode: cfg.pairing_code,
    pairingExpiresAt: cfg.pairing_expires_at,
    pairedUsers: paired,
    lastPollError,
  };
}

async function tgApi<T = unknown>(token: string, method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
    signal,
  });
  const json = (await res.json()) as {ok: boolean; result: T; description?: string};
  if (!json.ok) {
    throw new Error(json.description || `Telegram API error on ${method}`);
  }
  return json.result;
}

export async function saveTelegramToken(token: string): Promise<{botUsername: string}> {
  const trimmed = token.trim();
  if (!trimmed) throw new Error('BotFather token cannot be empty.');
  const me = await tgApi<{username?: string}>(trimmed, 'getMe', {});
  const botUsername = me.username || '';
  const code = randomPairingCode();
  const expires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  db.prepare(`
    UPDATE telegram_config
    SET encrypted_token = ?, bot_username = ?, pairing_code = ?, pairing_expires_at = ?, updated_at = ?
    WHERE id = 1
  `).run(encryptSecret(trimmed), botUsername, code, expires, new Date().toISOString());
  await syncTelegramCommands(trimmed);
  logAudit('user', 'telegram.token_saved', 'medium', 'success', {botUsername});
  broadcastFn('telegram:status', getTelegramStatus());
  return {botUsername};
}

export function regeneratePairingCode(): {pairingCode: string; pairingExpiresAt: string} {
  const code = randomPairingCode();
  const expires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  db.prepare('UPDATE telegram_config SET pairing_code = ?, pairing_expires_at = ?, updated_at = ? WHERE id = 1').run(
    code,
    expires,
    new Date().toISOString()
  );
  broadcastFn('telegram:status', getTelegramStatus());
  return {pairingCode: code, pairingExpiresAt: expires};
}

export function removePairedUser(telegramUserId: string): void {
  db.prepare('DELETE FROM telegram_paired_users WHERE telegram_user_id = ?').run(telegramUserId);
  logAudit('user', 'telegram.unpair', 'medium', 'success', {telegramUserId});
  broadcastFn('telegram:status', getTelegramStatus());
}

export async function notifyTelegramPaired(title: string, message: string, options?: {urgent?: boolean; approvalId?: string}): Promise<void> {
  const cfg = getConfig();
  const token = decryptSecret(cfg.encrypted_token);
  if (!token) return;
  const users = db.prepare('SELECT chat_id FROM telegram_paired_users').all() as Array<{chat_id: string}>;
  if (users.length === 0) return;

  const prefix = options?.urgent ? '⚠️ URGENT — ' : '';
  const text = `${prefix}${title}\n\n${message}`.slice(0, 4000);
  const replyMarkup = options?.approvalId
    ? {
        inline_keyboard: [
          [
            {text: 'Approve', callback_data: `approve:${options.approvalId}`},
            {text: 'Reject', callback_data: `reject:${options.approvalId}`},
          ],
        ],
      }
    : undefined;

  for (const u of users) {
    try {
      await tgApi(token, 'sendMessage', {
        chat_id: u.chat_id,
        text,
        ...(replyMarkup ? {reply_markup: replyMarkup} : {}),
      });
      recordTelegramLog('out', 'izanagi', options?.approvalId ? 'approval' : options?.urgent ? 'urgent' : 'notification', text);
    } catch (err) {
      lastPollError = err instanceof Error ? err.message : 'Notification failed';
    }
  }
}

async function handleTelegramUpdate(token: string, upd: TelegramUpdate): Promise<void> {
  if (upd.callback_query) {
    const cq = upd.callback_query;
    const uid = String(cq.from.id);
    if (!isPaired(uid)) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: 'Unauthorized user.'});
      logAudit(`tg:${uid}`, 'telegram.unauthorized_callback', 'high', 'blocked', {});
      return;
    }
    const data = cq.data || '';
    const cbChatId = cq.message?.chat.id;
    if (data.startsWith('approve:') || data.startsWith('reject:')) {
      const [verb, approvalId] = data.split(':');
      const decision = verb === 'approve' ? 'approved' : 'rejected';
      const ok = resolveApproval(approvalId, decision, `telegram:${cq.from.username || uid}`);
      await tgApi(token, 'answerCallbackQuery', {
        callback_query_id: cq.id,
        text: ok ? `Action ${decision}.` : 'Approval already resolved.',
      });
      if (cbChatId) {
        await tgApi(token, 'sendMessage', {
          chat_id: cbChatId,
          text: ok ? `Approval ${decision} (${approvalId}).` : `Approval ${approvalId} is no longer pending.`,
        });
      }
      return;
    }

    if (data === 'menu:models' && cbChatId) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
      await sendModelPicker(token, cbChatId);
      return;
    }
    if (data === 'menu:status' && cbChatId) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
      await sendStatusSummary(token, cbChatId);
      return;
    }
    if (data === 'menu:agents' && cbChatId) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
      await sendAgentsSummary(token, cbChatId);
      return;
    }
    if (data === 'menu:teams' && cbChatId) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
      await sendTeamsSummary(token, cbChatId);
      return;
    }
    if (data === 'menu:settings' && cbChatId) {
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
      await sendSettingsSummary(token, cbChatId);
      return;
    }
    if ((data === 'voice:on' || data === 'voice:off') && cbChatId) {
      const enabled = data === 'voice:on';
      setTelegramVoiceReply(enabled);
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: enabled ? 'Voice replies ON' : 'Voice replies OFF'});
      await sendSettingsSummary(token, cbChatId);
      return;
    }
    if (data === 'menu:clear' && cbChatId) {
      db.prepare('UPDATE telegram_config SET active_conversation_id = NULL, updated_at = ? WHERE id = 1').run(new Date().toISOString());
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: 'Chat thread reset.'});
      await tgApi(token, 'sendMessage', {chat_id: cbChatId, text: 'Started a fresh Telegram chat thread.'});
      return;
    }
    if (data === 'menu:stop' && cbChatId) {
      const stopped = stopAllActiveRuns();
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: stopped ? `Stopped ${stopped} run(s).` : 'No active runs.'});
      await tgApi(token, 'sendMessage', {chat_id: cbChatId, text: stopped ? `Stopped ${stopped} active run(s).` : 'No active runs right now.'});
      return;
    }
    if (data.startsWith('stop:') && cbChatId) {
      const runId = data.slice(5);
      const ok = controlAgentRun(runId, 'stop');
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: ok ? 'Stopped.' : 'Already finished.'});
      await tgApi(token, 'sendMessage', {chat_id: cbChatId, text: ok ? `Stopped ${runId}.` : `Run ${runId} is no longer active.`});
      return;
    }
    if (data.startsWith('setmodel:') || data.startsWith('useall:')) {
      const applyAll = data.startsWith('useall:');
      const ref = data.slice(applyAll ? 7 : 9);
      const target = cbModelMap.get(ref);
      if (!target) {
        await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: 'List expired — send /model again.'});
        return;
      }
      applyTelegramModel(target.providerId, target.modelId, applyAll);
      await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id, text: `Switched to ${target.modelId}`});
      if (cbChatId) {
        const msgText = applyAll
          ? `✅ Applied ${target.providerId} / ${target.modelId} to ALL agents, tasks, and Telegram chat.`
          : `✅ Switched Telegram & default chat model to ${target.providerId} / ${target.modelId}.`;
        await tgApi(token, 'sendMessage', {chat_id: cbChatId, text: msgText});
        recordTelegramLog('out', 'izanagi', 'model', msgText);
      }
      return;
    }
    await tgApi(token, 'answerCallbackQuery', {callback_query_id: cq.id});
    return;
  }

  const msg = upd.message;
  if (!msg || !msg.from) return;
  const uid = String(msg.from.id);
  const chatId = String(msg.chat.id);
  const text = (msg.text || msg.caption || '').trim();
  const cfg = getConfig();

  // Pairing flow (allow unpaired user only if submitting exact valid pairing code)
  if (!isPaired(uid)) {
    const matchCode = text.replace(/^\/pair\s+/i, '').trim();
    const notExpired = cfg.pairing_expires_at && new Date(cfg.pairing_expires_at).getTime() > Date.now();
    if (cfg.pairing_code && notExpired && matchCode === cfg.pairing_code) {
      db.prepare(`
        INSERT OR REPLACE INTO telegram_paired_users (telegram_user_id, chat_id, username, first_name, paired_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(uid, chatId, msg.from.username || '', msg.from.first_name || '', new Date().toISOString());
      // Rotate code immediately so it cannot be reused
      db.prepare('UPDATE telegram_config SET pairing_code = ?, pairing_expires_at = NULL WHERE id = 1').run('');
      logAudit(`tg:${uid}`, 'telegram.paired', 'medium', 'success', {username: msg.from.username || ''});
      broadcastFn('telegram:status', getTelegramStatus());
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Paired with Izanagi. Commands: /status, /model <id>, /task <goal>, /stop <runId>, /help — or send any message to chat.',
      });
      return;
    }

    logAudit(`tg:${uid}`, 'telegram.unauthorized_message', 'high', 'blocked', {});
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: 'This bot is locked to paired Izanagi users. Send the 6-digit pairing code shown in Settings → Integrations → Telegram.',
    });
    return;
  }

  // Authorized commands — menu/controls appear ONLY when the user types /
  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');

  if (text === '/' || cmd === '/start' || cmd === '/help' || cmd === '/menu') {
    await sendMenu(token, chatId);
    return;
  }

  if (cmd === '/settings' || cmd === '/info') {
    await sendSettingsSummary(token, chatId);
    return;
  }

  if (cmd === '/chat') {
    const cur = getActiveTelegramModel();
    const count = getTelegramChatCount();
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Chat mode is active.\nModel: ${cur.providerId} / ${cur.modelId || 'none'}\nMessages in this thread: ${count}\n\nSend any normal message (without /) to chat. Use /model to switch models or /clear for a fresh thread.`,
    });
    return;
  }

  if (cmd === '/status') {
    await sendStatusSummary(token, chatId);
    return;
  }

  if (cmd === '/agents') {
    await sendAgentsSummary(token, chatId);
    return;
  }

  if (cmd === '/teams') {
    await sendTeamsSummary(token, chatId);
    return;
  }

  if (cmd === '/clear') {
    db.prepare('UPDATE telegram_config SET active_conversation_id = NULL, updated_at = ? WHERE id = 1').run(new Date().toISOString());
    await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'Started a fresh Telegram chat thread.'});
    return;
  }

  if (cmd === '/stop') {
    const runId = text.slice(cmd.length).trim();
    if (!runId) {
      const stopped = stopAllActiveRuns();
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: stopped ? `Stopped ${stopped} active run(s).` : 'No active runs right now.'});
      return;
    }
    const ok = controlAgentRun(runId, 'stop');
    await tgApi(token, 'sendMessage', {chat_id: chatId, text: ok ? `Stopped ${runId}.` : `Run ${runId} is not active.`});
    return;
  }

  if (cmd === '/task') {
    const goal = text.slice(cmd.length).trim();
    if (!goal) {
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'Usage: /task <goal>\nExample: /task Summarize README.txt in the workspace'});
      return;
    }
    const runId = await executeAgentRun('agent-coordinator', goal, 'telegram');
    recordTelegramLog('in', msg.from.username || uid, 'task', goal);
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Started task (${runId}): ${goal}`,
      reply_markup: {inline_keyboard: [[{text: '⏹ Stop Task', callback_data: `stop:${runId}`}]]},
    });
    return;
  }

  if (cmd === '/run') {
    const rest = text.slice(cmd.length).trim();
    const firstSpace = rest.indexOf(' ');
    if (firstSpace === -1) {
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'Usage: /run <agentName> <goal>\nExample: /run Sora Research local LLM quantization'});
      return;
    }
    const agentQuery = rest.slice(0, firstSpace).trim().toLowerCase();
    const goal = rest.slice(firstSpace + 1).trim();
    const agents = db.prepare('SELECT id, name, model_id FROM agents').all() as Array<{id: string; name: string; model_id: string}>;
    const match = agents.find((a) => a.name.toLowerCase() === agentQuery || a.id.toLowerCase() === agentQuery);
    if (!match) {
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: `Agent "${agentQuery}" not found. Available: ${agents.map((a) => a.name).join(', ')}`});
      return;
    }
    const runId = await executeAgentRun(match.id, goal, 'telegram');
    recordTelegramLog('in', msg.from.username || uid, 'task', `[${match.name}] ${goal}`);
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Started ${match.name} (${match.model_id}) — ${runId}\nGoal: ${goal}`,
      reply_markup: {inline_keyboard: [[{text: `⏹ Stop ${match.name}`, callback_data: `stop:${runId}`}]]},
    });
    return;
  }

  if (cmd === '/team') {
    const topic = text.slice(cmd.length).trim();
    if (!topic) {
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'Usage: /team <topic>\nExample: /team Review security checklist'});
      return;
    }
    const firstTeam = db.prepare('SELECT id, name FROM teams ORDER BY created_at ASC LIMIT 1').get() as {id: string; name: string} | undefined;
    if (!firstTeam) {
      await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'No teams configured yet. Create one in the Teams page.'});
      return;
    }
    const runId = await runTeamSession(firstTeam.id, topic);
    recordTelegramLog('in', msg.from.username || uid, 'team', topic);
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Started team "${firstTeam.name}" (${runId}): ${topic}`,
      reply_markup: {inline_keyboard: [[{text: '⏹ Stop Team', callback_data: `stop:${runId}`}]]},
    });
    return;
  }

  if (cmd === '/model' || cmd === '/useall') {
    const applyAll = cmd === '/useall';
    const spec = text.slice(cmd.length).trim();
    if (!spec) {
      await sendModelPicker(token, chatId);
      return;
    }
    const models = await getTelegramAvailableModels();
    const colonIdx = spec.indexOf(':');
    const knownProviders = ['ollama', 'llamacpp', 'vllm', 'openai_custom', 'anthropic', 'google', 'openrouter'];
    const maybeProv = colonIdx > 0 ? spec.slice(0, colonIdx) : '';
    const providerId = knownProviders.includes(maybeProv) ? maybeProv : 'ollama';
    const modelId = knownProviders.includes(maybeProv) ? spec.slice(colonIdx + 1) : spec;
    const exists = models.some((m) => m.providerId === providerId && m.modelId === modelId);
    if (providerId === 'ollama' && models.some((m) => m.providerId === 'ollama') && !exists) {
      await tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: `Model "${modelId}" is not installed in Ollama. Pick an installed one below:`,
      });
      await sendModelPicker(token, chatId);
      return;
    }
    applyTelegramModel(providerId, modelId, applyAll);
    const doneMsg = applyAll
      ? `✅ Applied ${providerId} / ${modelId} to ALL agents, tasks, and Telegram chat.`
      : `✅ Switched chat model to ${providerId} / ${modelId}.`;
    await tgApi(token, 'sendMessage', {chat_id: chatId, text: doneMsg});
    recordTelegramLog('out', 'izanagi', 'model', doneMsg);
    return;
  }

  if (text.startsWith('/')) {
    await sendMenu(token, chatId);
    return;
  }

  if (msg.voice) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Voice note received. Local faster-whisper transcription runs automatically in the Docker Compose deployment; in this hosted preview, send text or attach audio in the web Voice bar.',
    });
    return;
  }

  if (msg.document) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: `Document "${msg.document.file_name || 'file'}" noted. Upload documents in Settings → Documents (RAG) to index them for Q&A.`,
    });
    return;
  }

  if (/call me/i.test(text)) {
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: '⚠️ Urgent Izanagi Alert: Telegram bots cannot place native phone calls. Treating "call me" as a priority notification. Configure an optional telephony plugin for real PSTN calls.',
    });
    return;
  }

  // Standard direct multi-turn chat (clean reply with NO unsolicited menu buttons)
  const active = getActiveTelegramModel();
  const targetProvider = db.prepare('SELECT id, default_model FROM providers WHERE id = ? AND enabled = 1').get(active.providerId) as
    | {id: string; default_model: string}
    | undefined;
  const fallbackProvider = targetProvider || (db.prepare('SELECT id, default_model FROM providers WHERE enabled = 1 ORDER BY is_local DESC LIMIT 1').get() as
    | {id: string; default_model: string}
    | undefined);
  if (!fallbackProvider) {
    await tgApi(token, 'sendMessage', {chat_id: chatId, text: 'No provider is enabled yet. Enable Ollama or a cloud provider in Izanagi Settings.'});
    return;
  }

  const chosenModel = active.modelId || fallbackProvider.default_model;
  const convId = ensureTelegramConversation(fallbackProvider.id, chosenModel);
  const userMsgId = `msg-tg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const tsNow = new Date().toISOString();

  const historyRows = db
    .prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 12')
    .all(convId) as Array<{role: 'user' | 'assistant' | 'system'; content: string}>;
  const chatHistory = historyRows.reverse().map((r) => ({role: r.role, content: r.content}));
  chatHistory.push({role: 'user', content: text});

  db.prepare(`
    INSERT INTO messages (id, conversation_id, role, content, model_id, provider_id, attachments_json, created_at)
    VALUES (?, ?, 'user', ?, ?, ?, '[]', ?)
  `).run(userMsgId, convId, text, chosenModel, fallbackProvider.id, tsNow);
  db.prepare('UPDATE conversations SET updated_at = ?, provider_id = ?, model_id = ? WHERE id = ?').run(
    tsNow,
    fallbackProvider.id,
    chosenModel,
    convId
  );

  try {
    recordTelegramLog('in', msg.from.username || uid, 'text', text);
    const result = await streamChatCompletion({
      providerId: fallbackProvider.id,
      modelId: chosenModel,
      systemPrompt: 'You are Izanagi replying clearly and concisely over Telegram in the same language as the user.',
      messages: chatHistory,
      onDelta: () => {},
    });
    const replyTs = new Date().toISOString();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, model_id, provider_id, attachments_json, created_at)
      VALUES (?, ?, 'assistant', ?, ?, ?, '[]', ?)
    `).run(`msg-tg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, convId, result.text, chosenModel, fallbackProvider.id, replyTs);

    await tgApi(token, 'sendMessage', {chat_id: chatId, text: result.text.slice(0, 4000)});
    recordTelegramLog('out', 'izanagi', cfg.voice_reply_enabled ? 'text+voice' : 'text', result.text);
    broadcastFn('telegram:message', {from: msg.from.username || uid, userText: text, replyText: result.text, at: replyTs});
  } catch (err) {
    const errText = `Model error (${fallbackProvider.id}/${chosenModel}): ${err instanceof Error ? err.message : 'Unable to reach provider.'}`;
    await tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: errText,
      reply_markup: {inline_keyboard: [[{text: '🧠 /model', callback_data: 'menu:models'}]]},
    });
    recordTelegramLog('out', 'izanagi', 'error', errText);
  }
}

export async function startTelegramPolling(): Promise<void> {
  if (pollingActive) return;
  const cfg = getConfig();
  const token = decryptSecret(cfg.encrypted_token);
  if (!token) throw new Error('Save a BotFather token first.');

  await syncTelegramCommands(token);
  db.prepare('UPDATE telegram_config SET polling_enabled = 1, updated_at = ? WHERE id = 1').run(new Date().toISOString());
  pollingActive = true;
  lastPollError = '';
  pollAbort = new AbortController();
  broadcastFn('telegram:status', getTelegramStatus());

  (async () => {
    while (pollingActive && pollAbort && !pollAbort.signal.aborted) {
      try {
        const current = getConfig();
        const updates = await tgApi<TelegramUpdate[]>(
          token,
          'getUpdates',
          {offset: current.last_update_id + 1, timeout: 25, allowed_updates: ['message', 'callback_query']},
          pollAbort.signal
        );
        for (const u of updates) {
          db.prepare('UPDATE telegram_config SET last_update_id = ? WHERE id = 1').run(u.update_id);
          await handleTelegramUpdate(token, u);
        }
        lastPollError = '';
      } catch (err) {
        if (!pollingActive) break;
        lastPollError = err instanceof Error ? err.message : 'Polling error';
        broadcastFn('telegram:status', getTelegramStatus());
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    pollingActive = false;
    broadcastFn('telegram:status', getTelegramStatus());
  })();
}

export function stopTelegramPolling(): void {
  pollingActive = false;
  if (pollAbort) {
    pollAbort.abort();
    pollAbort = null;
  }
  db.prepare('UPDATE telegram_config SET polling_enabled = 0, updated_at = ? WHERE id = 1').run(new Date().toISOString());
  broadcastFn('telegram:status', getTelegramStatus());
}
