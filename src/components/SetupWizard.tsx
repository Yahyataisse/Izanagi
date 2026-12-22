import {useEffect, useState} from 'react';
import {Cpu, Lock, ShieldCheck} from 'lucide-react';
import type {HardwareProfile, Lang, Theme} from '../types';
import {api} from '../lib/api';
import {getCopy} from '../i18n';
import {IzanagiLogo} from './IzanagiLogo';

interface SetupWizardProps {
  lang: Lang;
  theme: Theme;
  onChangeLang: (l: Lang) => void;
  onChangeTheme: (th: Theme) => void;
  onComplete: (token?: string, lockEnabled?: boolean) => void;
}

export function SetupWizard({lang, theme, onChangeLang, onChangeTheme, onComplete}: SetupWizardProps) {
  const t = getCopy(lang);
  const [step, setStep] = useState(0);
  const [hw, setHw] = useState<HardwareProfile | null>(null);
  const [enableLock, setEnableLock] = useState(false);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api<{hardware: HardwareProfile}>('/api/hardware')
      .then((res) => setHw(res.hardware))
      .catch(() => {});
  }, []);

  const finish = async () => {
    setSubmitting(true);
    try {
      const res = await api<{token?: string; lockEnabled: boolean}>('/api/onboarding/complete', {
        method: 'POST',
        body: JSON.stringify({
          language: lang,
          theme,
          password: enableLock && password.trim().length >= 4 ? password.trim() : undefined,
        }),
      });
      onComplete(res.token, res.lockEnabled);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-[#1e2933] bg-white dark:bg-[#10161b] p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3">
          <IzanagiLogo className="h-9 w-9 shrink-0" />
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {step === 0 ? t.wizard.step1 : step === 1 ? t.wizard.step2 : step === 2 ? t.wizard.step3 : t.wizard.step4}
            </h2>
            <p className="text-xs text-slate-400">Step {step + 1} of 4 · Izanagi by kyro dev yahya</p>
          </div>
        </div>

        {step === 0 && (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Private, local-first AI chat and autonomous agent platform. Zero telemetry — your chats, memory, and credentials stay on your machine.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => onChangeLang('en')} className={`rounded-xl border p-3 text-sm font-medium ${lang === 'en' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>English (LTR)</button>
              <button type="button" onClick={() => onChangeLang('ar')} className={`rounded-xl border p-3 text-sm font-medium ${lang === 'ar' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>العربية (RTL)</button>
              <button type="button" onClick={() => onChangeTheme('dark')} className={`rounded-xl border p-3 text-sm font-medium ${theme === 'dark' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>Obsidian Dark</button>
              <button type="button" onClick={() => onChangeTheme('light')} className={`rounded-xl border p-3 text-sm font-medium ${theme === 'light' ? 'border-teal-600 bg-teal-600/10 text-teal-700 dark:text-teal-300' : 'border-slate-200 dark:border-[#1e2933]'}`}>Alabaster Light</button>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs text-teal-700 dark:text-teal-400">
              <Cpu className="h-4 w-4" />
              <span>Detected machine profile</span>
            </div>
            {hw ? (
              <div className="grid grid-cols-2 gap-3 text-xs rounded-xl border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] p-4">
                <div><span className="text-slate-400">OS:</span> <div className="font-mono text-slate-900 dark:text-slate-100">{hw.os}</div></div>
                <div><span className="text-slate-400">CPU:</span> <div className="font-mono text-slate-900 dark:text-slate-100">{hw.cpuCores} cores ({hw.arch})</div></div>
                <div><span className="text-slate-400">RAM:</span> <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{hw.ramTotalGb} GB total ({hw.ramFreeGb} free)</div></div>
                <div><span className="text-slate-400">Disk Free:</span> <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{hw.diskFreeGb} GB</div></div>
                <div className="col-span-2"><span className="text-slate-400">Recommended Runtime:</span> <div className="font-medium text-teal-700 dark:text-teal-300">{hw.recommendedRuntime}</div></div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Checking hardware...</p>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-2 text-teal-700 dark:text-teal-400 text-xs font-medium">
              <ShieldCheck className="h-4 w-4" />
              <span>Local-first defaults configured</span>
            </div>
            <p className="leading-relaxed">
              Ollama (<code className="font-mono text-xs">http://localhost:11434</code>) is enabled by default. All cloud providers (Anthropic, Google Gemini, OpenRouter, OpenAI-compatible) start turned off and can be toggled in Settings → Providers.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              You can also download the full Docker Compose + Python FastAPI + Playwright + faster-whisper + Piper repository bundle anytime from Settings.
            </p>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 dark:border-[#1e2933] p-3 text-sm cursor-pointer">
              <input type="radio" checked={!enableLock} onChange={() => setEnableLock(false)} />
              <span>{t.wizard.skipLock}</span>
            </label>
            <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 dark:border-[#1e2933] p-3 text-sm cursor-pointer">
              <input type="radio" checked={enableLock} onChange={() => setEnableLock(true)} />
              <span>{t.wizard.enableLock}</span>
            </label>
            {enableLock && (
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-slate-400" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Choose a workspace password (min 4 chars)"
                  className="flex-1 rounded-lg border border-slate-200 dark:border-[#1e2933] bg-slate-50 dark:bg-[#090d10] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-[#172027]">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            className="rounded-lg border border-slate-200 dark:border-[#1e2933] px-4 py-2 text-xs font-medium disabled:opacity-40"
          >
            {t.actions.back}
          </button>
          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => s + 1)}
              className="rounded-lg bg-teal-600 hover:bg-teal-700 px-5 py-2 text-xs font-semibold text-white"
            >
              {t.actions.next}
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || (enableLock && password.trim().length < 4)}
              onClick={finish}
              className="rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-5 py-2 text-xs font-semibold text-white"
            >
              {t.actions.finish}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
