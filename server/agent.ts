import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {db, WORKSPACE_DIR, logAudit} from './db.ts';
import {classifyActionRisk, resolveWorkspacePath, validateExternalWebUrl, wrapUntrustedData} from './security.ts';
import {streamChatCompletion} from './providers.ts';
import {searchRagChunks} from './rag.ts';
import {detectHardware} from './hardware.ts';

const execFileAsync = promisify(execFile);

export type BroadcastFn = (event: string, payload: unknown) => void;
export type NotifyFn = (title: string, message: string, options?: {urgent?: boolean; approvalId?: string}) => Promise<void>;

interface RunController {
  paused: boolean;
  stopped: boolean;
  takeover: boolean;
  kind: 'agent' | 'team';
  teamId: string | null;
  agentId: string | null;
  goal: string;
  startedAt: string;
  approvalResolver?: (decision: 'approved' | 'rejected') => void;
}

const activeControllers = new Map<string, RunController>();

export function getActiveRunIds(): string[] {
  return Array.from(activeControllers.keys());
}

export function getActiveRuns(): Array<{
  runId: string;
  kind: 'agent' | 'team';
  teamId: string | null;
  agentId: string | null;
  goal: string;
  startedAt: string;
  paused: boolean;
}> {
  return Array.from(activeControllers.entries()).map(([runId, c]) => ({
    runId,
    kind: c.kind,
    teamId: c.teamId,
    agentId: c.agentId,
    goal: c.goal,
    startedAt: c.startedAt,
    paused: c.paused,
  }));
}

export function stopAllActiveRuns(): number {
  let count = 0;
  for (const runId of Array.from(activeControllers.keys())) {
    if (controlAgentRun(runId, 'stop')) count += 1;
  }
  return count;
}

export function stopTeamRuns(teamId: string): number {
  let count = 0;
  for (const [runId, ctrl] of Array.from(activeControllers.entries())) {
    if (ctrl.teamId === teamId && controlAgentRun(runId, 'stop')) {
      count += 1;
    }
  }
  return count;
}

let broadcastRef: BroadcastFn = () => {};
let notifyRef: NotifyFn = async () => {};

export function bindAgentCallbacks(broadcast: BroadcastFn, notify: NotifyFn): void {
  broadcastRef = broadcast;
  notifyRef = notify;
}

function addStep(
  runId: string,
  stepIndex: number,
  phase: 'plan' | 'act' | 'observe' | 'approval' | 'browser' | 'result' | 'error' | 'paused',
  toolName: string,
  inputObj: unknown,
  outputText: string,
  untrusted = false,
  screenshotData = ''
) {
  const id = `stp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_steps (id, run_id, step_index, phase, tool_name, input_json, output_text, untrusted, screenshot_data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, runId, stepIndex, phase, toolName, JSON.stringify(inputObj), outputText, untrusted ? 1 : 0, screenshotData, createdAt);

  const step = {
    id,
    run_id: runId,
    step_index: stepIndex,
    phase,
    tool_name: toolName,
    input_json: JSON.stringify(inputObj),
    output_text: outputText,
    untrusted: untrusted ? 1 : 0,
    screenshot_data: screenshotData,
    created_at: createdAt,
  };
  broadcastRef('agent:step', step);
  return step;
}

function updateRunStatus(runId: string, status: string, summary?: string, currentUrl?: string) {
  const now = new Date().toISOString();
  const row = db.prepare('SELECT summary, current_url FROM agent_runs WHERE id = ?').get(runId) as {summary: string; current_url: string} | undefined;
  db.prepare(`
    UPDATE agent_runs SET status = ?, summary = ?, current_url = ?, updated_at = ? WHERE id = ?
  `).run(
    status,
    summary !== undefined ? summary : row?.summary || '',
    currentUrl !== undefined ? currentUrl : row?.current_url || '',
    now,
    runId
  );
  broadcastRef('agent:run_updated', {runId, status, summary, currentUrl, updatedAt: now});
}

export function controlAgentRun(runId: string, action: 'pause' | 'resume' | 'stop' | 'takeover' | 'handback'): boolean {
  const ctrl = activeControllers.get(runId);
  if (action === 'takeover') {
    if (ctrl) ctrl.takeover = true;
    db.prepare('UPDATE agent_runs SET takeover_active = 1, updated_at = ? WHERE id = ?').run(new Date().toISOString(), runId);
    broadcastRef('agent:takeover', {runId, active: true});
    logAudit('user', 'browser.takeover', 'low', 'active', {runId});
    return true;
  }
  if (action === 'handback') {
    if (ctrl) ctrl.takeover = false;
    db.prepare('UPDATE agent_runs SET takeover_active = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), runId);
    broadcastRef('agent:takeover', {runId, active: false});
    logAudit('user', 'browser.handback', 'low', 'active', {runId});
    return true;
  }
  if (!ctrl) return false;
  if (action === 'pause') {
    ctrl.paused = true;
    updateRunStatus(runId, 'paused');
    logAudit('user', 'agent.pause', 'low', 'paused', {runId});
    return true;
  }
  if (action === 'resume') {
    ctrl.paused = false;
    updateRunStatus(runId, 'running');
    logAudit('user', 'agent.resume', 'low', 'running', {runId});
    return true;
  }
  if (action === 'stop') {
    ctrl.stopped = true;
    ctrl.paused = false;
    if (ctrl.approvalResolver) ctrl.approvalResolver('rejected');
    updateRunStatus(runId, 'stopped', 'Stopped by user.');
    logAudit('user', 'agent.stop', 'low', 'stopped', {runId});
    return true;
  }
  return false;
}

export function resolveApproval(approvalId: string, decision: 'approved' | 'rejected', decidedBy: string): boolean {
  const row = db.prepare('SELECT * FROM approvals WHERE id = ? AND status = ?').get(approvalId, 'pending') as
    | {id: string; run_id: string | null; action_type: string; title: string; details_json: string}
    | undefined;
  if (!row) return false;

  const now = new Date().toISOString();
  db.prepare('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(decision, decidedBy, now, approvalId);
  logAudit(decidedBy, `approval.${decision}`, 'medium', decision, {approvalId, actionType: row.action_type, title: row.title});
  broadcastRef('approval:updated', {id: approvalId, status: decision, decidedBy, decidedAt: now});

  if (row.run_id) {
    const ctrl = activeControllers.get(row.run_id);
    if (ctrl?.approvalResolver) {
      ctrl.approvalResolver(decision);
      ctrl.approvalResolver = undefined;
    }
  }
  return true;
}

async function waitForGate(runId: string, ctrl: RunController): Promise<boolean> {
  while ((ctrl.paused || ctrl.takeover) && !ctrl.stopped) {
    await new Promise((r) => setTimeout(r, 300));
  }
  return !ctrl.stopped;
}

async function requestUserApproval(
  runId: string,
  ctrl: RunController,
  actionType: string,
  riskLevel: 'low' | 'medium' | 'high',
  title: string,
  details: Record<string, unknown>
): Promise<'approved' | 'rejected'> {
  const approvalId = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO approvals (id, run_id, action_type, risk_level, title, details_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(approvalId, runId, actionType, riskLevel, title, JSON.stringify(details), now);

  updateRunStatus(runId, 'awaiting_approval');
  broadcastRef('approval:requested', {
    id: approvalId,
    run_id: runId,
    action_type: actionType,
    risk_level: riskLevel,
    title,
    details_json: JSON.stringify(details),
    status: 'pending',
    created_at: now,
  });

  await notifyRef('Approval Needed', `${title}\nRisk: ${riskLevel.toUpperCase()}`, {urgent: true, approvalId});

  return new Promise<'approved' | 'rejected'>((resolve) => {
    ctrl.approvalResolver = (decision) => {
      if (!ctrl.stopped) updateRunStatus(runId, 'running');
      resolve(decision);
    };
  });
}

// Workspace FS helpers (strictly confined)
export function listWorkspaceFiles(): Array<{path: string; size: number; isDir: boolean; modifiedAt: string}> {
  const results: Array<{path: string; size: number; isDir: boolean; modifiedAt: string}> = [];
  const walk = (dir: string, relPrefix: string) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stat = fs.statSync(full);
      results.push({path: rel, size: stat.size, isDir: entry.isDirectory(), modifiedAt: stat.mtime.toISOString()});
      if (entry.isDirectory()) walk(full, rel);
    }
  };
  walk(WORKSPACE_DIR, '');
  return results;
}

export async function runSafeCommand(bin: string, args: string[]): Promise<string> {
  const allowBins = new Set(['ls', 'pwd', 'date', 'echo', 'cat', 'wc', 'head', 'tail', 'grep']);
  if (!allowBins.has(bin)) {
    throw new Error(`Command "${bin}" is not permitted in the safe workspace runner.`);
  }
  const {stdout, stderr} = await execFileAsync(bin, args, {
    cwd: WORKSPACE_DIR,
    timeout: 5000,
    maxBuffer: 1024 * 256,
  });
  return (stdout || stderr || '(no output)').trim();
}

export async function executeAgentRun(
  agentId: string,
  goal: string,
  source: 'web' | 'telegram' | 'scheduler' = 'web'
): Promise<string> {
  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId) as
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
  if (!agent) throw new Error('Agent not found.');

  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_runs (id, agent_id, goal, status, source, summary, current_url, takeover_active, created_at, updated_at)
    VALUES (?, ?, ?, 'running', ?, '', '', 0, ?, ?)
  `).run(runId, agentId, goal, source, now, now);

  const ctrl: RunController = {
    paused: false,
    stopped: false,
    takeover: false,
    kind: 'agent',
    teamId: null,
    agentId: agent.id,
    goal,
    startedAt: now,
  };
  activeControllers.set(runId, ctrl);
  broadcastRef('agent:run_created', {id: runId, agent_id: agentId, goal, status: 'running', source, created_at: now});
  logAudit(source, 'agent.start', 'low', 'running', {runId, agentName: agent.name});

  // Run asynchronously so HTTP request returns immediately
  (async () => {
    let stepIndex = 0;
    try {
      const allowedTools = JSON.parse(agent.tools_json || '[]') as string[];

      // Step 1: Plan
      const planText = `Goal: ${goal}\nAgent: ${agent.name} (${agent.role})\nAllowed tools: ${allowedTools.join(', ') || 'none'}\nSecurity: Untrusted data delimiters active · Approval gate ${agent.require_approval ? 'ON' : 'OFF'}`;
      addStep(runId, stepIndex++, 'plan', 'planner', {goal, allowedTools}, planText);

      if (!(await waitForGate(runId, ctrl))) return;

      // Step 2: Gather workspace / RAG context
      let contextParts: string[] = [];
      if (allowedTools.includes('files')) {
        const files = listWorkspaceFiles();
        const listing = files.map((f) => `${f.path} (${f.size} B)`).join('\n') || '(workspace empty)';
        addStep(runId, stepIndex++, 'act', 'workspace.list', {}, `Listing isolated workspace (${files.length} items)`);
        addStep(runId, stepIndex++, 'observe', 'workspace.list', {}, wrapUntrustedData('workspace://', listing), true);
        contextParts.push(wrapUntrustedData('workspace://list', listing));
      }

      if (!(await waitForGate(runId, ctrl))) return;

      if (allowedTools.includes('rag')) {
        const hits = searchRagChunks(goal, 3);
        if (hits.length > 0) {
          const ragBlock = hits.map((h) => `[${h.documentName} #${h.chunkIndex}] ${h.content}`).join('\n---\n');
          addStep(runId, stepIndex++, 'act', 'rag.search', {query: goal}, `Retrieved ${hits.length} matching chunk(s).`);
          addStep(runId, stepIndex++, 'observe', 'rag.search', {hits: hits.length}, wrapUntrustedData('local_rag', ragBlock), true);
          contextParts.push(wrapUntrustedData('local_rag', ragBlock));
        }
      }

      if (!(await waitForGate(runId, ctrl))) return;

      // Check if goal mentions a URL for safe web fetch / browser preview
      const urlMatch = goal.match(/https?:\/\/[^\s"'<>]+/i);
      if (urlMatch && (allowedTools.includes('browser') || allowedTools.includes('web_search'))) {
        try {
          const safeUrl = validateExternalWebUrl(urlMatch[0]);
          updateRunStatus(runId, 'running', undefined, safeUrl.toString());
          addStep(runId, stepIndex++, 'browser', 'browser.navigate', {url: safeUrl.toString()}, `Fetching ${safeUrl.toString()} (Playwright container available in Docker bundle; live HTTP preview active).`);
          const resp = await fetch(safeUrl.toString(), {
            headers: {'User-Agent': 'IzanagiAgent/1.0'},
            signal: AbortSignal.timeout(6000),
          });
          const rawHtml = await resp.text();
          const textPreview = rawHtml
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 2500);
          addStep(runId, stepIndex++, 'observe', 'browser.extract', {status: resp.status, url: safeUrl.toString()}, wrapUntrustedData(safeUrl.hostname, textPreview), true);
          contextParts.push(wrapUntrustedData(safeUrl.toString(), textPreview));
        } catch (err) {
          addStep(runId, stepIndex++, 'observe', 'browser.navigate', {url: urlMatch[0]}, `Fetch skipped: ${err instanceof Error ? err.message : 'blocked URL'}`);
        }
      }

      // Check if goal requests a risky action (ignoring negated instructions like "do not delete" or "do not modify or delete")
      const scrubbedGoal = goal
        .replace(
          /\b(?:do not|don't|never|without|no)\s+(?:delete|remove|drop|wipe|modify|edit|change|overwrite|submit|pay|purchase|buy|send)\w*(?:\s*(?:,|\/|\bor\b|\band\b)\s*(?:delete|remove|drop|wipe|modify|edit|change|overwrite|submit|pay|purchase|buy|send)\w*)*/gi,
          ' '
        )
        .replace(/\b(?:do not|don't|never)\s+run\s+(?:command|script|bash|shell)\w*/gi, ' ');
      const riskyMatch =
        /\b(delete|remove|rm\s|drop\s|wipe)\b/i.test(scrubbedGoal)
          ? {type: 'delete_file', title: `Confirm destructive file action for: "${goal.slice(0, 80)}"`}
          : /\b(pay|purchase|checkout|buy|transfer|submit form)\b/i.test(scrubbedGoal)
            ? {type: 'payment', title: `Confirm external submission / payment for: "${goal.slice(0, 80)}"`}
            : /\b(send email|send message|whatsapp|tweet|post to)\b/i.test(scrubbedGoal)
              ? {type: 'send_message', title: `Confirm outbound message for: "${goal.slice(0, 80)}"`}
              : /\b(run command|execute|shell|script|bash)\b/i.test(scrubbedGoal)
                ? {type: 'shell', title: `Confirm sandboxed command execution for: "${goal.slice(0, 80)}"`}
                : null;

      if (riskyMatch && agent.require_approval) {
        const cls = classifyActionRisk(riskyMatch.type, goal);
        addStep(runId, stepIndex++, 'approval', riskyMatch.type, {risk: cls.riskLevel, reason: cls.reason}, `Paused awaiting user approval: ${cls.reason}`);
        const decision = await requestUserApproval(runId, ctrl, riskyMatch.type, cls.riskLevel, riskyMatch.title, {
          goal,
          agentName: agent.name,
          reason: cls.reason,
        });
        if (decision === 'rejected' || ctrl.stopped) {
          addStep(runId, stepIndex++, 'result', 'approval', {decision}, 'Risky action was rejected by the user and aborted safely.');
          updateRunStatus(runId, 'stopped', 'Action rejected by user.');
          await notifyRef('Task Stopped', `${agent.name} stopped: approval rejected for "${goal.slice(0, 60)}"`);
          return;
        }
        addStep(runId, stepIndex++, 'observe', 'approval', {decision}, 'Approved by user. Continuing execution.');
      }

      if (!(await waitForGate(runId, ctrl))) return;

      // Step 3: Call configured model (honestly reports error if local runtime/provider is unreachable)
      addStep(runId, stepIndex++, 'act', 'model.reason', {provider: agent.provider_id, model: agent.model_id}, `Requesting plan synthesis from ${agent.provider_id} / ${agent.model_id}...`);
      const prompt = [
        `Task goal: ${goal}`,
        contextParts.length > 0 ? `\nObserved context:\n${contextParts.join('\n\n')}` : '',
        '\nRespond with a clear, structured outcome and any recommended next steps.',
      ].join('\n');

      const result = await streamChatCompletion({
        providerId: agent.provider_id,
        modelId: agent.model_id,
        systemPrompt: agent.system_prompt,
        messages: [{role: 'user', content: prompt}],
        onDelta: () => {},
      });

      addStep(runId, stepIndex++, 'result', 'assistant', {model: result.model, durationMs: result.durationMs}, result.text);
      updateRunStatus(runId, 'completed', result.text.slice(0, 260));
      logAudit('agent', 'agent.completed', 'low', 'success', {runId, agentName: agent.name});
      await notifyRef('Task Completed', `${agent.name} finished "${goal.slice(0, 60)}"\n\n${result.text.slice(0, 320)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent execution error.';
      addStep(runId, stepIndex++, 'error', 'runtime', {}, msg);
      updateRunStatus(runId, 'failed', msg);
      logAudit('agent', 'agent.failed', 'medium', 'error', {runId, error: msg});
      await notifyRef('Task Failed', `${agent.name} hit an error: ${msg}`);
    } finally {
      activeControllers.delete(runId);
    }
  })();

  return runId;
}

export async function runTeamSession(teamId: string, topic: string): Promise<string> {
  const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId) as
    | {
        id: string;
        name: string;
        coordinator_agent_id: string | null;
        member_ids_json: string;
        max_turns: number;
        max_seconds: number;
        memory_queue_enabled: number;
      }
    | undefined;
  if (!team) throw new Error('Team not found.');

  const memberIds = JSON.parse(team.member_ids_json || '[]') as string[];
  const members = memberIds
    .map(
      (id) =>
        db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as
          | {id: string; name: string; role: string; system_prompt: string; provider_id: string; model_id: string}
          | undefined
    )
    .filter(Boolean) as Array<{id: string; name: string; role: string; system_prompt: string; provider_id: string; model_id: string}>;

  if (members.length === 0) throw new Error('Team has no member agents.');

  const runId = `teamrun-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_runs (id, team_id, goal, status, source, summary, current_url, takeover_active, created_at, updated_at)
    VALUES (?, ?, ?, 'running', 'web', '', '', 0, ?, ?)
  `).run(runId, teamId, topic, now, now);

  const ctrl: RunController = {
    paused: false,
    stopped: false,
    takeover: false,
    kind: 'team',
    teamId,
    agentId: null,
    goal: topic,
    startedAt: now,
  };
  activeControllers.set(runId, ctrl);

  broadcastRef('team:run_created', {runId, teamId, topic, createdAt: now});
  const hw = detectHardware();

  (async () => {
    const startMs = Date.now();
    const transcript: Array<{agentName: string; role: string; content: string}> = [];
    const distinctModels = new Set(members.map((m) => m.model_id));
    const queueActive = Boolean(team.memory_queue_enabled) && distinctModels.size > 1 && hw.usableMemoryGb < distinctModels.size * 6.5;

    try {
      for (let turn = 0; turn < team.max_turns; turn++) {
        const shouldContinue = await waitForGate(runId, ctrl);
        if (!shouldContinue || ctrl.stopped) {
          updateRunStatus(runId, 'stopped', 'Team session stopped by user.');
          broadcastRef('team:run_updated', {runId, teamId, status: 'stopped'});
          return;
        }
        if ((Date.now() - startMs) / 1000 >= team.max_seconds) {
          break;
        }
        const member = members[turn % members.length];
        const queuedReason = queueActive ? `Sequential memory queue (${distinctModels.size} models vs ${hw.usableMemoryGb} GB budget)` : '';

        const prompt = [
          `Team: ${team.name}`,
          `Topic / Task: ${topic}`,
          `Your role: ${member.name} (${member.role})`,
          transcript.length > 0
            ? `Prior discussion:\n${transcript.map((x) => `${x.agentName} (${x.role}): ${x.content}`).join('\n\n')}`
            : 'You are opening the discussion.',
          turn === team.max_turns - 1
            ? 'This is the final turn. Synthesize concrete conclusions and next actions.'
            : 'Add a concise, high-signal contribution from your perspective (3-5 sentences).',
        ].join('\n\n');

        const res = await streamChatCompletion({
          providerId: member.provider_id,
          modelId: member.model_id,
          systemPrompt: member.system_prompt,
          messages: [{role: 'user', content: prompt}],
          onDelta: () => {},
        });

        if (ctrl.stopped) {
          updateRunStatus(runId, 'stopped', 'Team session stopped by user.');
          broadcastRef('team:run_updated', {runId, teamId, status: 'stopped'});
          return;
        }

        const msgId = `tm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const ts = new Date().toISOString();
        db.prepare(`
          INSERT INTO team_messages (id, run_id, team_id, agent_id, agent_name, role, model_id, content, queued_reason, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(msgId, runId, teamId, member.id, member.name, member.role, member.model_id, res.text, queuedReason, ts);

        transcript.push({agentName: member.name, role: member.role, content: res.text});
        broadcastRef('team:message', {
          id: msgId,
          run_id: runId,
          team_id: teamId,
          agent_id: member.id,
          agent_name: member.name,
          role: member.role,
          model_id: member.model_id,
          content: res.text,
          queued_reason: queuedReason,
          created_at: ts,
        });
      }

      if (ctrl.stopped) {
        updateRunStatus(runId, 'stopped', 'Team session stopped by user.');
        broadcastRef('team:run_updated', {runId, teamId, status: 'stopped'});
        return;
      }

      const finalSummary = transcript[transcript.length - 1]?.content.slice(0, 280) || 'Team session complete.';
      updateRunStatus(runId, 'completed', finalSummary);
      broadcastRef('team:run_updated', {runId, teamId, status: 'completed'});
      await notifyRef('Team Session Complete', `${team.name} finished "${topic.slice(0, 60)}"`);
    } catch (err) {
      if (ctrl.stopped) {
        updateRunStatus(runId, 'stopped', 'Team session stopped by user.');
        broadcastRef('team:run_updated', {runId, teamId, status: 'stopped'});
        return;
      }
      const msg = err instanceof Error ? err.message : 'Team run failed.';
      updateRunStatus(runId, 'failed', msg);
      broadcastRef('team:error', {runId, teamId, error: msg});
      broadcastRef('team:run_updated', {runId, teamId, status: 'failed'});
    } finally {
      activeControllers.delete(runId);
    }
  })();

  return runId;
}
