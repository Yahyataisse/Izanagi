<div align="center">
  <img src="public/images/izanagi-banner.jpg" alt="Izanagi — Local-First AI & Agent Platform by kyro dev yahya" width="100%" />

  <br />

  <h1>Izanagi</h1>
  <p><strong>Open-source, local-first AI chat, autonomous agents, and omnichannel automation.</strong></p>
  <p>Built by <strong><a href="https://github.com/Yahyataisse">kyro dev yahya</a></strong> &middot; Private by default &middot; Telegram slash-command control &middot; Dedicated WhatsApp &amp; Email Reply Studios</p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0d9488?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" />
    <img src="https://img.shields.io/badge/Ollama-Local%20First-0f172a?style=flat-square" alt="Ollama Local First" />
    <img src="https://img.shields.io/badge/PWA-Mobile%20%26%20Desktop-0ea5e9?style=flat-square" alt="Installable PWA" />
    <img src="https://img.shields.io/badge/Telemetry-None-16a34a?style=flat-square" alt="No Telemetry" />
  </p>

  <p>
    <a href="#showcase">Showcase</a> &middot;
    <a href="#features">Features</a> &middot;
    <a href="#architecture">Architecture</a> &middot;
    <a href="#quick-start">Quick Start</a> &middot;
    <a href="#telegram-control-center">Telegram</a> &middot;
    <a href="#whatsapp--email-reply-studios">WhatsApp &amp; Email</a> &middot;
    <a href="#security--privacy">Security</a> &middot;
    <a href="#license">License</a>
  </p>
</div>

---

## Overview

**Izanagi** is a self-hosted, local-first AI platform engineered by **[kyro dev yahya](https://github.com/Yahyataisse)**. Run open-weight LLMs locally via Ollama, coordinate autonomous agents and multi-agent teams with live pause/stop controls, manage and chat remotely through Telegram with native `/` slash commands, and automate **WhatsApp Business** and **Email (SMTP)** replies from dedicated workspace studios powered by templates, installed models, or specialized agents.

> Zero telemetry. No forced cloud accounts. API keys, tokens, and SMTP passwords are encrypted at rest with **AES-256-GCM**. Admin lock logins persist securely for 30 days using **HttpOnly** SQLite-backed session cookies.

---

## Showcase

<div align="center">
  <img src="public/images/izanagi-social.jpg" alt="Izanagi Social Showcase — Local AI Chat, Agents & Omnichannel Automation by kyro dev yahya" width="100%" />
  <p><sub>Shareable showcase graphic (also available directly inside <strong>Settings &rarr; General</strong> for one-click download and social media posts).</sub></p>
</div>

---

## Features

| Area | Capabilities |
|------|-------------|
| **Local-First Chat** | Streaming Markdown & code, searchable history, mobile slide-out conversations drawer, image/file attachments, mid-conversation model switching, single & **Clear All** delete controls, and `Ctrl/Cmd + K` command palette. |
| **Hardware-Aware Model Hub** | Detects CPU, RAM, GPU/VRAM, and disk; scores models (**Great / OK / Too large**); resolves Hugging Face repos/URLs to runnable GGUF variants with LFS SHA-256 verification; live streaming pulls with cancellation support. |
| **Installed-Model Guarantee** | When Ollama is reachable, every picker across Chat, Agents, Teams, Tasks, and Auto-Reply lists genuinely pulled models — with missing-model warnings and 1-click **Fix** / **Apply to all** actions. |
| **Autonomous Agents** | Clean tabbed workspace (**Run Trace** / **Agents & Models** / **Browser & Workspace**), full **Edit Agent** modal, Plan &rarr; Act &rarr; Observe trace, **Active Runs** strip, **Pause / Resume / Stop / Stop & Start New / Stop All**, isolated workspace files, and per-run **Delete** / **Clear All** history controls. |
| **Multi-Agent Teams** | Custom coordinator & member roles, turn/time caps, memory-aware sequential model queueing, inline member model pickers, live **Stop Team** & **Stop & Start New** controls, and transcript reset. |
| **Browser Automation** | Optional Playwright Chromium microservice for live PNG screenshots, CSS selector **Click** and **Fill** actions, and manual user takeover/handback — with safe HTTP extraction fallback. |
| **Telegram Control Center** | Zero-public-IP long polling (`getUpdates`), 6-digit one-time pairing, live message activity log with individual **Delete** & **Clear All**, voice-note reply toggle, persistent multi-turn chat history, and native `/` command menu via `setMyCommands`. |
| **WhatsApp Replies Studio** | Dedicated **WhatsApp Replies** sidebar page for Meta Business Cloud API rules (24h customer window & approved templates), **Template / Model / Agent** reply modes, inbound simulator, approval queue, and channel-scoped log deletion. |
| **Email Replies Studio** | Dedicated **Email Replies** sidebar page for SMTP configuration (`nodemailer`, SSL/TLS & STARTTLS), test sender, keyword/catch-all auto-reply rules (**Template / Model / Agent**), approval queue, and channel-scoped log deletion. |
| **Knowledge, Memory & Tasks** | Local document Q&A (RAG), editable long-term memory, scheduled recurring tasks, reusable task templates, MCP server registry, and audit log with per-entry **Delete** & **Clear All**. |
| **Cross-Device & PWA Ready** | Dynamic viewport sizing (`100dvh`, `viewport-fit=cover`), mobile chat drawer, touch-friendly action buttons, dark/light themes, full LTR & RTL interface support, and installable PWA. |
| **Persistent Admin Login** | Optional password lock hashed with **scrypt**; check **Keep me signed in (30 days)** for an **HttpOnly** cookie session stored in SQLite with server-side CSRF verification. |

---

## Architecture

<div align="center">
  <img src="public/images/izanagi-architecture.jpg" alt="Izanagi Local-First Architecture Diagram by kyro dev yahya" width="100%" />
</div>

```text
                Web PWA (React 19)       Telegram / WhatsApp / Email
                        │                            │
                        ▼                            ▼
        ┌────────────────────────────────────────────────────────┐
        │   Izanagi Server (Express + Node 22 + WebSocket)       │
        │   · SQLite (WAL) persistence + Persistent Sessions     │
        │   · AES-256-GCM Secret Vault + CSRF Guard              │
        │   · Provider Router (Ollama, llama.cpp, vLLM, Cloud)   │
        │   · Agent Loop, Team Queue & Run Stop Controllers      │
        │   · Telegram Poller (setMyCommands) & Chat Threads     │
        │   · Auto-Reply Engine (Template / Model / Agent)       │
        └───────────────┬────────────────────────┬───────────────┘
                        ▼                        ▼
               Isolated Workspace        Optional Local Services
               (confined path,           (Ollama, Playwright,
                no docker.sock)           faster-whisper / Piper)
```

---

## Hardware Sizing Guide

| Tier | RAM / VRAM | Recommended Local Models |
|------|------------|--------------------------|
| **Entry (CPU)** | 8 GB RAM | `qwen2.5:1.5b`, `llama3.2:3b` |
| **Balanced** | 16 GB RAM or 8 GB VRAM | `qwen2.5:7b`, `qwen2.5-coder:7b` |
| **Pro** | 24-32 GB VRAM | `qwen2.5:14b`, `qwen2.5:32b` |
| **Workstation** | 48+ GB VRAM / Unified | `llama3.3:70b` |

---

## Quick Start

### 1. Docker Compose (Linux / Windows WSL2)

```bash
git clone https://github.com/Yahyataisse/izanagi.git
cd izanagi
cp .env.example .env
docker compose --profile local-ollama up --build
```

Open **`http://localhost:3000`** in your browser.

> **Updating without re-downloading Docker images:**
> Extract the updated repository over your existing folder while keeping your `.env` and `data/` directory, then run:
> ```bash
> docker compose --profile local-ollama up --build --pull never
> ```

### 2. Optional Profiles

- **NVIDIA GPU:** `docker compose --profile gpu up --build`
- **Playwright Browser:** `docker compose --profile browser up -d`
- **Local Voice (faster-whisper + Piper):** `docker compose --profile voice up -d`
- **macOS Apple Silicon:** Run Ollama or MLX natively on the host, then launch:
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.macos.yml up --build
  ```

### 3. Pull a Local Model

1. Open **Models** in the Izanagi web UI and download a model matching your hardware (e.g., `qwen2.5:1.5b`), **or** run:
   ```bash
   docker exec -it izanagi-ollama ollama pull qwen2.5:1.5b
   ```
2. Open **Agents &rarr; Agents &amp; Models** and click **Apply to all** (or tap `/model` on Telegram and choose **All Agents**) to bind every agent to your installed model.

---

## Telegram Control Center

1. Create a bot via `@BotFather` and copy the API token.
2. Open **Integrations &rarr; Telegram**, paste the token, click **Save**, and click **Start Long Polling**.
3. Send the 6-digit pairing code shown in the UI to your bot on Telegram.
4. Click **Sync / Commands** once to register Telegram's native slash menu.

- **Normal plain messages** chat directly with the active model using persistent multi-turn history (no unsolicited menus or button clutter).
- **Menus and controls appear only when you type `/`:**

| Command | Action |
|---------|--------|
| `/menu` | Show interactive control buttons |
| `/chat` | Show active chat model & message count |
| `/model` | Pick an installed model (chat only or **All Agents**) |
| `/settings` | View provider, active model, voice toggle, active runs & approvals |
| `/agents` | List all agents and their assigned models |
| `/teams` | List configured multi-agent teams |
| `/task <goal>` | Launch the Lead Coordinator agent |
| `/run <AgentName> <goal>` | Launch a specific agent directly |
| `/team <topic>` | Start a multi-agent team session |
| `/status` | Inspect active/recent runs with quick **Stop** buttons |
| `/stop [runId]` | Stop one specific run or all active agent/team runs |
| `/clear` | Start a fresh Telegram chat thread |

---

## WhatsApp & Email Reply Studios

Izanagi includes dedicated sidebar pages for **WhatsApp Replies** and **Email Replies** (also accessible from **Integrations**):

- **WhatsApp Replies Studio:** Configure Meta Phone Number ID, permanent access token, approved template name/language, and Meta Webhook Verify Token (`GET/POST /api/webhooks/whatsapp`). Free-form replies are sent inside the 24-hour session window; approved templates are used outside it.
- **Email Replies Studio:** Connect Gmail App Password, Outlook, or any custom SMTP host (SSL/TLS on port `465` or STARTTLS on port `587`), send a live test email, and receive inbound mail via `POST /api/webhooks/email` (protected with `x-webhook-secret`).
- **Reply Modes (per rule):**
  1. **Template:** Admin-defined text supporting `{{sender}}`, `{{message}}`, `{{subject}}`, and `{{date}}` placeholders.
  2. **Model:** Any installed local or enabled cloud model drafts the reply in the sender's language.
  3. **Agent:** Delegates drafting to a specific configured agent persona and model.
- **Human-in-the-Loop Safety & Cleanup:** Enable **Hold for my approval before sending** to edit, approve & send, or reject drafts inside the **Reply Queue & Log**. Test rules with the built-in **Inbound Simulator**, and delete individual log items or clear the channel history with inline confirmation.

---

## Security & Privacy

- **Zero Telemetry:** Conversations, rules, logs, and credentials stay inside your local `data/izanagi.db` SQLite database.
- **Persistent Session Security:** Admin passwords are hashed with **scrypt**; logins issue random opaque tokens stored in SQLite inside an **HttpOnly** cookie (`SameSite=Lax` locally, `Secure; SameSite=None; Partitioned` on HTTPS) with CSRF checks on cookie-authenticated mutations.
- **Secret Encryption:** Bot tokens, cloud API keys, SMTP passwords, and webhook secrets are encrypted at rest with **AES-256-GCM** and redacted from audit logs.
- **Prompt Injection Defense:** External web extracts, workspace files, and inbound WhatsApp/Email messages are wrapped inside `<untrusted_data>` delimiters.
- **Approval Gates:** Destructive actions, shell execution, payments, and outbound messages pause for explicit confirmation — with negation-aware matching so instructions like *"Do not delete or modify files"* do not trigger false alarms.
- **Sandboxed Execution:** No `docker.sock` mount, no privileged containers, and strict path confinement to the isolated workspace folder.
- **Responsible Disclosure:** See [SECURITY.md](SECURITY.md).

---

## Project Structure

```text
.
├── server.ts                    # Express API, WebSocket server, persistent cookie auth
├── server/
│   ├── db.ts                    # SQLite schema, WAL setup, safe migrations & seeds
│   ├── agent.ts                 # Agent loop, Team sessions, pause/stop controllers
│   ├── providers.ts             # Ollama, OpenAI-compatible, Anthropic & Gemini router
│   ├── telegram.ts              # Long polling, setMyCommands, persistent chat threads
│   ├── whatsapp.ts              # Meta Cloud API client (24h window & templates)
│   ├── autoReply.ts             # WhatsApp & Email rules, SMTP sender, simulator & queue
│   ├── hardware.ts              # Hardware sizing & Hugging Face GGUF resolver
│   ├── security.ts              # SSRF/path guards, risk classifier, untrusted delimiters
│   ├── rag.ts                   # Local document indexing & retrieval
│   └── repoBundle.ts            # Docker Compose, scripts & GitHub docs exporter
├── public/
│   └── images/
│       ├── izanagi-banner.jpg       # Repository hero banner
│       ├── izanagi-social.jpg       # Social media & OpenGraph showcase image
│       └── izanagi-architecture.jpg # System architecture visual
├── src/
│   ├── pages/                   # Chat, Models, Agents, Teams, Tasks, WhatsApp, Email, Integrations, Settings
│   ├── components/              # Shared UI, MarkdownRenderer, AutoReplyPanel
│   └── lib/                     # API client & installed-model choice loader
├── docker-compose.yml           # Local-first Compose stack & optional profiles
├── LICENSE                      # MIT License
└── SECURITY.md                  # Security invariants & vulnerability reporting
```

---

## Documentation

- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)

---

## Third-Party Open-Source Licenses

Izanagi builds on respected open-source projects, each governed by its own license:

| Dependency / Service | License | Purpose |
|---------------------|---------|---------|
| React, Vite, Tailwind CSS | MIT | Web interface & PWA build pipeline |
| Express, better-sqlite3, ws, JSZip | MIT | Backend API, SQLite database, WebSockets & ZIP export |
| Nodemailer | MIT-0 | SMTP email delivery (TLS / STARTTLS) |
| Lucide Icons | ISC | UI iconography |
| Ollama *(optional service)* | MIT | Local LLM runtime |
| Playwright *(optional service)* | Apache-2.0 | Headless Chromium automation & screenshots |
| faster-whisper / Piper *(optional)* | MIT | Local speech-to-text & text-to-speech |

---

## Credits & License

Designed, engineered, and maintained by **[kyro dev yahya](https://github.com/Yahyataisse)**.

Distributed under the **[MIT License](LICENSE)** &copy; 2026 kyro dev yahya. See [LICENSE](LICENSE) for the full legal text.
