# Changelog

## 1.2.0 — 2026-12-21
- **Brand Assets & Showcase:** Added hero banner, GitHub/social showcase image, and architecture visual under `public/images/` attributed to **kyro dev yahya**, downloadable directly from **Settings → General**.
- **Dedicated WhatsApp & Email Studios:** Standalone sidebar pages for **WhatsApp Replies** and **Email Replies** with channel-scoped rules, queues, settings, and log cleanup.
- **Persistent Admin Login:** Optional 30-day **HttpOnly** cookie sessions persisted in SQLite (`Keep me signed in`) with CSRF origin/header verification.
- **Full Delete & Clear-All Controls:** Inline-confirmed deletion across Chats, Recent Runs, WhatsApp & Email Reply Logs, Telegram Activity Log, Audit Log, Long-Term Memories, and RAG Documents.
- **Cross-Device Polish:** Dynamic `100dvh` viewport layout, `viewport-fit=cover`, mobile conversations drawer, and touch-friendly delete actions.
- **Documentation:** Updated `README.md` to pure English (removed `README.ar.md`) with embedded showcase visuals and OpenGraph social metadata.

## 1.1.0 — 2026-12-21
- **Full Edit Agent Modal & Installed-Model Picker:** Edit agent name, role, system prompt, allowed tools, approval toggle, and bound model; missing-model warnings with 1-click Fix and `Apply to all`.
- **Live Agent & Team Run Controls:** Active Runs bar with Pause, Resume, Stop, **Stop & Start New**, and **Stop All** for both individual agents and multi-agent teams.
- **Organized Workspace UI:** Tabbed layouts for Agents (**Run Trace**, **Agents & Models**, **Browser & Workspace**) and Teams (**Transcript**, **Members & Models**).
- **Telegram Slash-Only Menu & Persistent Chat:** Native `/` menu registered via `setMyCommands`, multi-turn persistent chat history, `/settings`, `/chat`, `/run`, `/model` inline picker, `/useall`, and clean direct replies without unsolicited menus.
- **WhatsApp & Email Auto-Reply Studio:** SMTP Email integration (`nodemailer`), Meta WhatsApp webhook support, per-channel rules (**Template**, **Model**, or **Agent**), inbound simulator, and approval queue.
- **Fixes:** Negation-aware approval detection (`"Do not delete or modify"`), clearer Ollama 404 installed-model hints, and refreshed documentation.

## 1.0.0 — 2026-12-21
- Initial open-source release of Izanagi.
- Local-first streaming chat with mid-conversation model switching.
- Hardware detector & Hugging Face GGUF resolver with LFS SHA-256 verification.
- Telegram Bot API long-polling control center with inline approval buttons.
- Agent mode (Plan → Act → Observe), Playwright browser takeover pane, MCP server registry.
- Multi-agent teams with memory-aware sequential queueing.
- Arabic (RTL) & English UI, dark/light themes, installable PWA, Docker Compose stack.
