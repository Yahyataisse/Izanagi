import {useEffect, useRef, useState} from 'react';
import {
  ChevronDown,
  Cpu,
  FileText,
  History,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ChatAttachment,
  ChatMessage,
  Conversation,
  Lang,
  PageId,
  ProviderInfo,
  RecommendedModel,
} from '../types';
import {api, formatTime, getAuthToken} from '../lib/api';
import {getCopy} from '../i18n';
import {MarkdownRenderer} from '../components/MarkdownRenderer';

interface SpeechRecInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: {results: ArrayLike<{isFinal: boolean; 0: {transcript: string}}>}) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface ChatPageProps {
  lang: Lang;
  providers: ProviderInfo[];
  onNavigate?: (page: PageId) => void;
}

interface LiveOllamaModel {
  name: string;
  size: number;
  quantization: string;
}

interface SavedModel {
  id: string;
  name: string;
  provider_id: string;
  quantization?: string;
}

export function ChatPage({lang, providers, onNavigate}: ChatPageProps) {
  const t = getCopy(lang);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConv, setActiveConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [search, setSearch] = useState('');
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastPrompt, setLastPrompt] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [connFeedback, setConnFeedback] = useState<{ok: boolean; message: string} | null>(null);
  const [ragEnabled, setRagEnabled] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState('ollama');
  const [selectedModel, setSelectedModel] = useState('qwen2.5:7b');
  const [voiceMode, setVoiceMode] = useState<'off' | 'push' | 'handsfree'>('off');
  const [voiceLang, setVoiceLang] = useState<'en-US' | 'ar-SA'>(lang === 'ar' ? 'ar-SA' : 'en-US');
  const [speakReplies, setSpeakReplies] = useState(false);

  // Live Model Picker state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [liveOllama, setLiveOllama] = useState<LiveOllamaModel[]>([]);
  const [ollamaReachable, setOllamaReachable] = useState(false);
  const [savedModels, setSavedModels] = useState<SavedModel[]>([]);
  const [recommended, setRecommended] = useState<RecommendedModel[]>([]);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [confirmClearChats, setConfirmClearChats] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recRef = useRef<SpeechRecInstance | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const loadModelCatalog = async () => {
    try {
      const [mRes, hRes] = await Promise.all([
        api<{models: SavedModel[]; liveOllama: LiveOllamaModel[]; ollamaReachable: boolean}>('/api/models'),
        api<{recommended: RecommendedModel[]}>('/api/hardware'),
      ]);
      setSavedModels(mRes.models || []);
      setLiveOllama(mRes.liveOllama || []);
      setOllamaReachable(Boolean(mRes.ollamaReachable));
      setRecommended(hRes.recommended || []);
    } catch {
      // Keep manual model entry functional if catalog fetch fails
    }
  };

  useEffect(() => {
    loadModelCatalog();
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [pickerOpen]);

  useEffect(() => {
    setVoiceLang(lang === 'ar' ? 'ar-SA' : 'en-US');
  }, [lang]);

  useEffect(() => {
    const enabled = providers.find((p) => p.enabled);
    if (enabled && !activeConv) {
      setSelectedProvider(enabled.id);
      if (enabled.defaultModel) setSelectedModel(enabled.defaultModel);
    }
  }, [providers, activeConv]);

  const loadConversations = async (q = '') => {
    try {
      const data = await api<{conversations: Conversation[]}>(
        `/api/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`
      );
      setConversations(data.conversations);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load chats.');
    }
  };

  useEffect(() => {
    loadConversations(search);
  }, [search]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [messages, streamingText]);

  const selectConversation = async (conv: Conversation) => {
    setActiveConv(conv);
    setSelectedProvider(conv.provider_id);
    setSelectedModel(conv.model_id);
    setRagEnabled(Boolean(conv.rag_enabled));
    setErrorMsg('');
    try {
      const data = await api<{messages: ChatMessage[]}>(`/api/conversations/${conv.id}/messages`);
      setMessages(data.messages);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load messages.');
    }
  };

  const createConversation = async (): Promise<Conversation | null> => {
    try {
      const res = await api<{conversation: Conversation}>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({
          title: 'New Chat',
          providerId: selectedProvider,
          modelId: selectedModel,
          ragEnabled,
        }),
      });
      await loadConversations(search);
      setActiveConv(res.conversation);
      setMessages([]);
      return res.conversation;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create conversation.');
      return null;
    }
  };

  const deleteConversation = async (id: string) => {
    await api(`/api/conversations/${id}`, {method: 'DELETE'});
    if (activeConv?.id === id) {
      setActiveConv(null);
      setMessages([]);
    }
    loadConversations(search);
  };

  const clearAllConversations = async () => {
    try {
      await api('/api/conversations', {method: 'DELETE'});
      setConversations([]);
      setActiveConv(null);
      setMessages([]);
      setConfirmClearChats(false);
      setMobileDrawerOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to clear conversations.');
    }
  };

  const switchModelMidThread = async (providerId: string, modelId: string) => {
    setSelectedProvider(providerId);
    setSelectedModel(modelId);
    if (activeConv) {
      const res = await api<{conversation: Conversation}>(`/api/conversations/${activeConv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({providerId, modelId}),
      });
      setActiveConv(res.conversation);
      setConversations((prev) => prev.map((c) => (c.id === activeConv.id ? res.conversation : c)));
    }
  };

  const handleFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const base64 = result.includes(',') ? result.split(',')[1] : result;
          setAttachments((prev) => [...prev, {name: file.name, mimeType: file.type, dataBase64: base64}]);
        };
        reader.readAsDataURL(file);
      } else {
        const reader = new FileReader();
        reader.onload = () => {
          setAttachments((prev) => [
            ...prev,
            {name: file.name, mimeType: file.type || 'text/plain', textContent: String(reader.result || '').slice(0, 12000)},
          ]);
        };
        reader.readAsText(file);
      }
    });
  };

  const speakText = (text: string) => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.slice(0, 1000));
    utter.lang = /[\u0600-\u06FF]/.test(text) ? 'ar-SA' : 'en-US';
    window.speechSynthesis.speak(utter);
  };

  const sendMessage = async (overrideText?: string) => {
    const content = (overrideText !== undefined ? overrideText : input).trim();
    if (!content || isStreaming) return;
    setErrorMsg('');
    setConnFeedback(null);
    setLastPrompt(content);

    let conv = activeConv;
    if (!conv) {
      conv = await createConversation();
      if (!conv) return;
    }

    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      conversation_id: conv.id,
      role: 'user',
      content,
      model_id: selectedModel,
      provider_id: selectedProvider,
      attachments_json: JSON.stringify(attachments),
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    const sentAttachments = attachments;
    setInput('');
    setAttachments([]);
    setStreamingText('');
    setIsStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'Izanagi',
      };
      const token = getAuthToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({
          conversationId: conv.id,
          content,
          providerId: selectedProvider,
          modelId: selectedModel,
          attachments: sentAttachments,
          ragEnabled,
        }),
        signal: ctrl.signal,
      });

      if (!res.ok || !res.body) {
        const txt = await res.text().catch(() => '');
        throw new Error(txt || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let assembled = '';

      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6)) as {
            type: 'delta' | 'done' | 'error';
            text?: string;
            error?: string;
            messageId?: string;
            model?: string;
            provider?: string;
          };
          if (ev.type === 'delta' && ev.text) {
            assembled += ev.text;
            setStreamingText(assembled);
          } else if (ev.type === 'error') {
            throw new Error(ev.error || 'Model error');
          } else if (ev.type === 'done') {
            const assistantMsg: ChatMessage = {
              id: ev.messageId || `asst-${Date.now()}`,
              conversation_id: conv.id,
              role: 'assistant',
              content: assembled,
              model_id: ev.model || selectedModel,
              provider_id: ev.provider || selectedProvider,
              attachments_json: '[]',
              created_at: new Date().toISOString(),
            };
            setMessages((prev) => [...prev, assistantMsg]);
            setStreamingText('');
            speakText(assembled);
            loadConversations(search);
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach model provider.');
      }
      setStreamingText('');
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const stopGeneration = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const toggleVoice = (mode: 'push' | 'handsfree') => {
    if (voiceMode !== 'off') {
      recRef.current?.stop();
      setVoiceMode('off');
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setErrorMsg('Browser speech recognition is not supported here. Docker bundle uses local faster-whisper.');
      return;
    }
    const rec = new SR();
    rec.lang = voiceLang;
    rec.continuous = mode === 'handsfree';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const transcript = last?.[0]?.transcript?.trim() || '';
      if (transcript) {
        if (mode === 'handsfree') {
          sendMessage(transcript);
        } else {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      }
    };
    rec.onerror = () => setVoiceMode('off');
    rec.onend = () => setVoiceMode('off');
    recRef.current = rec;
    setVoiceMode(mode);
    rec.start();
  };

  const testActiveProvider = async () => {
    setTestingConn(true);
    setConnFeedback(null);
    try {
      const res = await api<{ok: boolean; detail?: string; error?: string}>(
        `/api/providers/${encodeURIComponent(selectedProvider)}/test`,
        {method: 'POST'}
      );
      setConnFeedback({
        ok: res.ok,
        message: res.ok ? (res.detail || 'Connection succeeded.') : (res.error || 'Provider unreachable.'),
      });
    } catch (err) {
      setConnFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection test failed.',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const providerOptions = providers.length > 0 ? providers : [];
  const qLower = pickerQuery.trim().toLowerCase();
  const filteredOllama = liveOllama.filter((m) => !qLower || m.name.toLowerCase().includes(qLower));
  const filteredSaved = savedModels.filter(
    (m) =>
      (!qLower || m.name.toLowerCase().includes(qLower) || m.id.toLowerCase().includes(qLower)) &&
      !liveOllama.some((lo) => lo.name === m.id)
  );
  const filteredEnabledProviders = providerOptions.filter(
    (p) =>
      p.enabled &&
      p.defaultModel &&
      (!qLower || p.name.toLowerCase().includes(qLower) || p.defaultModel.toLowerCase().includes(qLower))
  );
  const filteredRecommended = recommended
    .filter(
      (r) =>
        (!qLower || r.name.toLowerCase().includes(qLower) || r.ollamaName.toLowerCase().includes(qLower)) &&
        !liveOllama.some((lo) => lo.name === r.ollamaName)
    )
    .slice(0, 6);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Mobile conversations drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <button
            type="button"
            aria-label={t.actions.cancel}
            onClick={() => setMobileDrawerOpen(false)}
            className="flex-1 bg-black/50 backdrop-blur-xs"
          />
          <aside className="flex w-72 max-w-[82vw] flex-col border-s border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] shadow-2xl">
            <div className="flex items-center justify-between gap-2 px-3 py-3 border-b border-slate-200 dark:border-[#1e2933]">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'ar' ? 'المحادثات' : 'Conversations'} ({conversations.length})
              </span>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label={t.actions.cancel}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-200 dark:border-[#1e2933] space-y-2">
              <button
                type="button"
                onClick={() => {
                  createConversation();
                  setMobileDrawerOpen(false);
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3 py-2 text-xs font-semibold text-white transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.actions.newChat}</span>
              </button>
              <div className="relative">
                <Search className="pointer-events-none absolute top-2.5 start-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t.chat.searchPlaceholder}
                  className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] py-1.5 ps-8 pe-3 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
              </div>
              {conversations.length > 0 && (
                confirmClearChats ? (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={clearAllConversations}
                      className="flex-1 rounded-md bg-rose-600 hover:bg-rose-700 px-2.5 py-1.5 text-[11px] font-semibold text-white"
                    >
                      {lang === 'ar' ? 'تأكيد حذف الكل' : 'Confirm Clear All'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearChats(false)}
                      className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-[11px] text-slate-500"
                    >
                      {t.actions.cancel}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearChats(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 dark:border-[#1e2933] px-2.5 py-1 text-[11px] text-slate-500 hover:text-rose-600 hover:border-rose-500/40 transition-colors"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{lang === 'ar' ? 'حذف جميع المحادثات' : 'Clear all chats'}</span>
                  </button>
                )
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
              {conversations.length === 0 && (
                <p className="px-2 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'ar' ? 'لا توجد محادثات بعد.' : 'No conversations yet.'}
                </p>
              )}
              {conversations.map((c) => (
                <div
                  key={`m-${c.id}`}
                  className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                    activeConv?.id === c.id
                      ? 'bg-slate-100 dark:bg-[#172027] text-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-[#141c22]'
                  }`}
                  onClick={() => {
                    selectConversation(c);
                    setMobileDrawerOpen(false);
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{c.title}</div>
                    <div className="truncate text-[11px] text-slate-400 tabular-nums">
                      {c.model_id} · {formatTime(c.updated_at)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteConversation(c.id);
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-500 transition-colors"
                    aria-label={t.actions.delete}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {/* History list panel */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-e border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b]">
        <div className="p-3 border-b border-slate-200 dark:border-[#1e2933] space-y-2.5">
          <button
            type="button"
            onClick={createConversation}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 hover:bg-teal-700 px-3 py-2 text-xs font-semibold text-white transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t.actions.newChat}</span>
          </button>
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 start-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.chat.searchPlaceholder}
              className="w-full rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] py-1.5 ps-8 pe-3 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
            />
          </div>
          {conversations.length > 0 && (
            confirmClearChats ? (
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={clearAllConversations}
                  className="flex-1 rounded-md bg-rose-600 hover:bg-rose-700 px-2 py-1 text-[11px] font-semibold text-white"
                >
                  {lang === 'ar' ? 'تأكيد حذف الكل' : 'Confirm Clear All'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearChats(false)}
                  className="rounded-md border border-slate-200 dark:border-[#1e2933] px-2 py-1 text-[11px] text-slate-500"
                >
                  {t.actions.cancel}
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between px-0.5 text-[11px] text-slate-400">
                <span className="tabular-nums">
                  {conversations.length} {lang === 'ar' ? 'محادثة' : 'chats'}
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmClearChats(true)}
                  className="inline-flex items-center gap-1 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>{lang === 'ar' ? 'مسح الكل' : 'Clear all'}</span>
                </button>
              </div>
            )
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {conversations.length === 0 && (
            <p className="px-2 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              {lang === 'ar' ? 'لا توجد محادثات بعد.' : 'No conversations yet.'}
            </p>
          )}
          {conversations.map((c) => (
            <div
              key={c.id}
              className={`group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                activeConv?.id === c.id
                  ? 'bg-slate-100 dark:bg-[#172027] text-slate-900 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-[#141c22]'
              }`}
              onClick={() => selectConversation(c)}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.title}</div>
                <div className="truncate text-[11px] text-slate-400 tabular-nums">
                  {c.model_id} · {formatTime(c.updated_at)}
                </div>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteConversation(c.id);
                }}
                className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-500 transition-opacity"
                aria-label={t.actions.delete}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </aside>

      {/* Main chat thread */}
      <div className="flex min-w-0 flex-1 flex-col bg-slate-50 dark:bg-[#090d10]">
        {/* Toolbar with mid-conversation model switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <select
              value={selectedProvider}
              onChange={(e) => {
                const nextProv = providerOptions.find((p) => p.id === e.target.value);
                setConnFeedback(null);
                switchModelMidThread(e.target.value, nextProv?.defaultModel || selectedModel);
              }}
              aria-label="Provider"
              className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
            >
              {providerOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {!p.enabled ? '(off)' : ''}
                </option>
              ))}
            </select>

            <div className="relative" ref={pickerRef}>
              <button
                type="button"
                onClick={() => {
                  setPickerOpen((v) => !v);
                  if (!pickerOpen) loadModelCatalog();
                }}
                className="inline-flex max-w-[240px] items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 hover:border-teal-500/50 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                aria-haspopup="listbox"
                aria-expanded={pickerOpen}
              >
                <span className="truncate">{selectedModel || 'Select model'}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>

              {pickerOpen && (
                <div className="absolute start-0 top-full z-30 mt-1.5 w-80 max-w-[90vw] rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] shadow-xl overflow-hidden">
                  <div className="p-2 border-b border-slate-100 dark:border-[#172027] flex items-center gap-1.5">
                    <Search className="h-3.5 w-3.5 text-slate-400 shrink-0 ms-1" />
                    <input
                      autoFocus
                      type="text"
                      value={pickerQuery}
                      onChange={(e) => setPickerQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && pickerQuery.trim()) {
                          switchModelMidThread(selectedProvider, pickerQuery.trim());
                          setPickerQuery('');
                          setPickerOpen(false);
                        }
                      }}
                      placeholder={lang === 'ar' ? 'ابحث أو اكتب اسم نموذج...' : 'Search or type custom model ID...'}
                      className="w-full bg-transparent px-1 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => loadModelCatalog()}
                      className="p-1 text-slate-400 hover:text-teal-600 dark:hover:text-teal-400"
                      title={lang === 'ar' ? 'تحديث النماذج' : 'Refresh models'}
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  </div>

                  <div className="max-h-72 overflow-y-auto p-1.5 space-y-2 text-xs">
                    {pickerQuery.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          switchModelMidThread(selectedProvider, pickerQuery.trim());
                          setPickerQuery('');
                          setPickerOpen(false);
                        }}
                        className="w-full flex items-center justify-between rounded-lg px-2.5 py-2 text-start bg-teal-600/10 text-teal-800 dark:text-teal-200 hover:bg-teal-600/20"
                      >
                        <span className="font-mono truncate">Use &ldquo;{pickerQuery.trim()}&rdquo;</span>
                        <span className="text-[11px] shrink-0 ms-2">{selectedProvider}</span>
                      </button>
                    )}

                    {/* Live Ollama / Installed */}
                    <div>
                      <div className="px-2 py-1 text-[11px] font-medium text-slate-400">
                        {lang === 'ar' ? 'النماذج المثبتة' : 'Live Ollama / Installed'} ·{' '}
                        {ollamaReachable ? (lang === 'ar' ? 'متصل' : 'connected') : (lang === 'ar' ? 'غير متصل' : 'offline')}
                      </div>
                      {filteredOllama.length === 0 && filteredSaved.length === 0 ? (
                        <p className="px-2 py-1.5 text-[11px] text-slate-400">
                          {lang === 'ar' ? 'لم يتم اكتشاف نماذج محلية بعد.' : 'No running Ollama models detected.'}
                        </p>
                      ) : (
                        <>
                          {filteredOllama.map((m) => (
                            <button
                              key={`ollama-${m.name}`}
                              type="button"
                              onClick={() => {
                                switchModelMidThread('ollama', m.name);
                                setPickerOpen(false);
                              }}
                              className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-start hover:bg-slate-100 dark:hover:bg-[#172027] ${
                                selectedProvider === 'ollama' && selectedModel === m.name
                                  ? 'bg-slate-100 dark:bg-[#172027] text-teal-700 dark:text-teal-300'
                                  : 'text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <span className="font-mono truncate">{m.name}</span>
                              <span className="text-[11px] text-slate-400 shrink-0 ms-2 tabular-nums">
                                {m.quantization || 'live'}
                              </span>
                            </button>
                          ))}
                          {filteredSaved.map((m) => (
                            <button
                              key={`saved-${m.id}`}
                              type="button"
                              onClick={() => {
                                switchModelMidThread(m.provider_id || 'ollama', m.id);
                                setPickerOpen(false);
                              }}
                              className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-start text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172027]"
                            >
                              <span className="font-mono truncate">{m.id}</span>
                              <span className="text-[11px] text-slate-400 shrink-0 ms-2">{m.provider_id}</span>
                            </button>
                          ))}
                        </>
                      )}
                    </div>

                    {/* Enabled Providers */}
                    {filteredEnabledProviders.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[11px] font-medium text-slate-400">
                          {lang === 'ar' ? 'المزوّدون المفعّلون' : 'Enabled Providers'}
                        </div>
                        {filteredEnabledProviders.map((p) => (
                          <button
                            key={`prov-${p.id}`}
                            type="button"
                            onClick={() => {
                              switchModelMidThread(p.id, p.defaultModel);
                              setPickerOpen(false);
                            }}
                            className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-start hover:bg-slate-100 dark:hover:bg-[#172027] ${
                              selectedProvider === p.id && selectedModel === p.defaultModel
                                ? 'bg-slate-100 dark:bg-[#172027] text-teal-700 dark:text-teal-300'
                                : 'text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            <span className="font-mono truncate">{p.defaultModel}</span>
                            <span className="text-[11px] text-slate-400 shrink-0 ms-2">{p.name}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Recommended by hardware */}
                    {filteredRecommended.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[11px] font-medium text-slate-400">
                          {lang === 'ar' ? 'موصى به لجهازك' : 'Recommended for This Hardware'}
                        </div>
                        {filteredRecommended.map((r) => (
                          <button
                            key={`rec-${r.id}`}
                            type="button"
                            onClick={() => {
                              switchModelMidThread('ollama', r.ollamaName);
                              setPickerOpen(false);
                            }}
                            className="w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-start text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#172027]"
                          >
                            <span className="font-mono truncate">{r.ollamaName}</span>
                            <span
                              className={`text-[11px] shrink-0 ms-2 tabular-nums ${
                                r.fit === 'Great'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : r.fit === 'OK'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-slate-400'
                              }`}
                            >
                              {r.fit} · {r.sizeGb}GB
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <span className="hidden xl:inline text-[11px] text-slate-400">
              {t.chat.switchModelHint}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRagEnabled((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                ragEnabled
                  ? 'border-teal-600/50 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                  : 'border-slate-200 dark:border-[#1e2933] text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#172027]'
              }`}
            >
              {t.chat.ragToggle}
            </button>
            <button
              type="button"
              onClick={() => setSpeakReplies((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                speakReplies
                  ? 'border-teal-600/50 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                  : 'border-slate-200 dark:border-[#1e2933] text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#172027]'
              }`}
              title={t.chat.speakReplies}
            >
              {speakReplies ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="lg:hidden inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-[#1e2933] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
              title={lang === 'ar' ? 'سجل المحادثات' : 'Chat history'}
              aria-label={lang === 'ar' ? 'سجل المحادثات' : 'Chat history'}
            >
              <History className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={createConversation}
              className="lg:hidden inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
              aria-label={t.actions.newChat}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Messages viewport */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-3xl space-y-6">
            {messages.length === 0 && !streamingText && (
              <div className="py-16 text-center space-y-3">
                <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100 text-balance">
                  {t.chat.emptyTitle}
                </h1>
                <p className="mx-auto max-w-lg text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                  {t.chat.emptySubtitle}
                </p>
                <div className="pt-4 flex flex-wrap justify-center gap-2">
                  {[
                    lang === 'ar'
                      ? 'قارن بين Ollama و llama.cpp على جهاز بذاكرة 16 جيجابايت'
                      : 'Compare Ollama vs llama.cpp on a 16 GB laptop',
                    lang === 'ar'
                      ? 'اكتب خطة أمان لتشغيل وكيل محلي مع موافقات بشرية'
                      : 'Draft a safety checklist for running local tool-using agents',
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => setInput(prompt)}
                      className="rounded-lg border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-3 py-2 text-xs text-slate-700 dark:text-slate-300 hover:border-teal-500/50 transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                <div className="mb-1 flex items-center gap-2 text-[11px] text-slate-400">
                  <span>{m.role === 'user' ? (lang === 'ar' ? 'أنت' : 'You') : t.brand}</span>
                  {m.model_id && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{m.model_id}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatTime(m.created_at)}</span>
                </div>
                <div
                  className={`max-w-[90%] rounded-xl px-4 py-3 text-sm ${
                    m.role === 'user'
                      ? 'bg-slate-900 dark:bg-[#172027] text-white border border-slate-800 dark:border-[#24323d]'
                      : 'w-full bg-white dark:bg-[#10161b] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#1e2933]'
                  }`}
                >
                  {m.role === 'user' ? (
                    <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                  ) : (
                    <MarkdownRenderer content={m.content} />
                  )}
                </div>
              </div>
            ))}

            {streamingText && (
              <div className="flex flex-col items-start">
                <div className="mb-1 text-[11px] text-slate-400">
                  {t.brand} · <span className="font-mono">{selectedModel}</span>
                </div>
                <div className="w-full max-w-[90%] rounded-xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-4 py-3 text-slate-900 dark:text-slate-100">
                  <MarkdownRenderer content={streamingText} />
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-800 dark:text-rose-200 space-y-2.5">
                <p className="leading-relaxed">{errorMsg}</p>
                {connFeedback && (
                  <p
                    className={`font-mono text-[11px] ${
                      connFeedback.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {connFeedback.message}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={testActiveProvider}
                    disabled={testingConn}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-white/70 dark:bg-[#10161b] px-2.5 py-1.5 font-medium text-slate-800 dark:text-slate-100 hover:bg-white dark:hover:bg-[#172027] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${testingConn ? 'animate-spin' : ''}`} />
                    <span>{lang === 'ar' ? 'اختبار الاتصال' : 'Test Connection'}</span>
                  </button>
                  {lastPrompt && (
                    <button
                      type="button"
                      onClick={() => sendMessage(lastPrompt)}
                      disabled={isStreaming}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 px-2.5 py-1.5 font-medium text-white disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}</span>
                    </button>
                  )}
                  {onNavigate && (
                    <>
                      <button
                        type="button"
                        onClick={() => onNavigate('models')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/70 dark:border-[#1e2933] bg-white/70 dark:bg-[#10161b] px-2.5 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#172027]"
                      >
                        <Cpu className="h-3 w-3" />
                        <span>{lang === 'ar' ? 'فتح النماذج' : 'Open Models'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('settings')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/70 dark:border-[#1e2933] bg-white/70 dark:bg-[#10161b] px-2.5 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#172027]"
                      >
                        <Settings className="h-3 w-3" />
                        <span>{lang === 'ar' ? 'فتح المزوّدين' : 'Open Providers'}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] px-4 py-3 sm:px-8">
          <div className="mx-auto max-w-3xl space-y-2">
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att, idx) => (
                  <div
                    key={`${att.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-2.5 py-1 text-xs text-slate-700 dark:text-slate-300"
                  >
                    <FileText className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((p) => p.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-rose-500"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-xl border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] p-2 focus-within:ring-2 focus-within:ring-teal-500/40">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                title={t.chat.attach}
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
                placeholder={voiceMode !== 'off' ? t.chat.listening : t.chat.placeholder}
                className="flex-1 resize-none bg-transparent py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none max-h-36"
              />
              <button
                type="button"
                onClick={() => setVoiceLang((v) => (v === 'en-US' ? 'ar-SA' : 'en-US'))}
                className="px-2 py-1.5 text-[11px] font-mono text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                title="Voice language"
              >
                {voiceLang === 'ar-SA' ? 'AR' : 'EN'}
              </button>
              <button
                type="button"
                onClick={() => toggleVoice('push')}
                className={`p-2 rounded-lg transition-colors ${
                  voiceMode === 'push'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
                title={t.chat.voicePush}
              >
                {voiceMode === 'push' ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
              {isStreaming ? (
                <button
                  type="button"
                  onClick={stopGeneration}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 px-3 py-2 text-xs font-semibold text-white dark:text-slate-900"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>{t.actions.stop}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => sendMessage()}
                  disabled={!input.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-3 py-2 text-xs font-semibold text-white transition-colors"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{t.actions.send}</span>
                </button>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>
                {selectedProvider} · {selectedModel}
              </span>
              <button
                type="button"
                onClick={() => toggleVoice('handsfree')}
                className={`hover:text-teal-600 dark:hover:text-teal-400 transition-colors ${
                  voiceMode === 'handsfree' ? 'text-teal-600 dark:text-teal-400 font-medium' : ''
                }`}
              >
                {voiceMode === 'handsfree' ? `${t.chat.voiceHandsFree}: ON` : t.chat.voiceHandsFree}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
