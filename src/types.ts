export type Lang = 'en' | 'ar';
export type Theme = 'dark' | 'light';
export type PageId = 'chat' | 'agents' | 'teams' | 'tasks' | 'models' | 'whatsapp' | 'email' | 'integrations' | 'settings';

export interface BootstrapState {
  onboardingCompleted: boolean;
  language: Lang;
  theme: Theme;
  lockEnabled: boolean;
  envLockOverride: boolean;
  authenticated: boolean;
  ephemeralEncryptionKey: boolean;
}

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
  fit: 'Great' | 'OK' | 'Too large';
  fitReason: string;
}

export interface HfVariant {
  filename: string;
  quantization: string;
  sizeBytes: number;
  sizeGb: number;
  estimatedRamGb: number;
  sha256: string;
  fit: 'Great' | 'OK' | 'Too large';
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

export interface ProviderInfo {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  envKeyConfigured: boolean;
  enabled: boolean;
  isLocal: boolean;
  defaultModel: string;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  provider_id: string;
  model_id: string;
  rag_enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ChatAttachment {
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model_id: string;
  provider_id: string;
  attachments_json: string;
  created_at: string;
}

export interface Agent {
  id: string;
  name: string;
  role: string;
  system_prompt: string;
  provider_id: string;
  model_id: string;
  tools_json: string;
  require_approval: number;
  created_at: string;
}

export interface AgentRun {
  id: string;
  agent_id: string | null;
  team_id: string | null;
  goal: string;
  status: string;
  source: string;
  summary: string;
  current_url: string;
  takeover_active: number;
  created_at: string;
  updated_at: string;
}

export interface AgentStep {
  id: string;
  run_id: string;
  step_index: number;
  phase: string;
  tool_name: string;
  input_json: string;
  output_text: string;
  untrusted: number;
  screenshot_data: string;
  created_at: string;
}

export interface ApprovalItem {
  id: string;
  run_id: string | null;
  action_type: string;
  risk_level: 'low' | 'medium' | 'high';
  title: string;
  details_json: string;
  status: 'pending' | 'approved' | 'rejected';
  decided_by: string;
  created_at: string;
  decided_at: string | null;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  coordinator_agent_id: string | null;
  member_ids_json: string;
  max_turns: number;
  max_seconds: number;
  memory_queue_enabled: number;
  created_at: string;
}

export interface TeamMessage {
  id: string;
  run_id: string;
  team_id: string;
  agent_id: string;
  agent_name: string;
  role: string;
  model_id: string;
  content: string;
  queued_reason: string;
  created_at: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  target_id: string | null;
  schedule_expr: string;
  interval_minutes: number;
  enabled: number;
  last_run_at: string | null;
  last_status: string;
  next_run_at: string | null;
}

export interface TaskTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  prompt: string;
  recommended_tools_json: string;
}

export interface MemoryItem {
  id: string;
  key: string;
  content: string;
  source: string;
  pinned: number;
  updated_at: string;
}

export interface RagDocument {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  chunk_count: number;
  created_at: string;
}

export interface McpServer {
  id: string;
  name: string;
  transport: string;
  endpoint: string;
  enabled: number;
  status: string;
}

export interface TelegramStatus {
  hasToken: boolean;
  botUsername: string;
  pollingEnabled: boolean;
  pollingActive: boolean;
  voiceReplyEnabled: boolean;
  pairingCode: string;
  pairingExpiresAt: string | null;
  pairedUsers: Array<{
    telegram_user_id: string;
    chat_id: string;
    username: string;
    first_name: string;
    paired_at: string;
  }>;
  lastPollError: string;
}

export interface WhatsappStatus {
  phoneNumberId: string;
  hasToken: boolean;
  recipientPhone: string;
  approvedTemplateName: string;
  approvedTemplateLang: string;
  webhookVerifyToken: string;
  lastInboundAt: string | null;
  windowOpen: boolean;
  windowRemainingHours: number;
  enabled: boolean;
}

export interface ActiveRunInfo {
  runId: string;
  kind: 'agent' | 'team';
  teamId: string | null;
  agentId: string | null;
  goal: string;
  startedAt: string;
  paused: boolean;
}

export interface EmailStatus {
  senderName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasSmtpPass: boolean;
  hasWebhookSecret: boolean;
  enabled: boolean;
  updatedAt: string;
}

export interface AutoReplyRule {
  id: string;
  channel: 'whatsapp' | 'email';
  name: string;
  enabled: number;
  match_keyword: string;
  reply_mode: 'template' | 'model' | 'agent';
  template_text: string;
  provider_id: string;
  model_id: string;
  agent_id: string;
  require_approval: number;
  created_at: string;
  updated_at: string;
}

export interface ReplyLogEntry {
  id: string;
  channel: 'whatsapp' | 'email';
  direction: 'in' | 'out';
  sender: string;
  subject: string;
  inbound_text: string;
  reply_text: string;
  reply_mode: string;
  target_label: string;
  status: string;
  error_text: string;
  created_at: string;
}

export interface AuditLog {
  id: string;
  actor: string;
  action: string;
  risk_level: string;
  outcome: string;
  details_json: string;
  created_at: string;
}

export interface TelegramLogEntry {
  id: string;
  direction: 'in' | 'out';
  sender: string;
  kind: string;
  text: string;
  created_at: string;
}

export interface BrowserStatus {
  playwrightConnected: boolean;
  mode: string;
  serviceUrl?: string;
}

export interface RepoBundleFile {
  path: string;
  category: 'docker' | 'python' | 'scripts' | 'docs' | 'github';
  description: string;
  content: string;
}
