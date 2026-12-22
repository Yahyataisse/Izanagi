import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

export interface RepoBundleFile {
  path: string;
  category: 'docker' | 'python' | 'scripts' | 'docs' | 'github';
  description: string;
  content: string;
}

export function getRepoBundleFiles(): RepoBundleFile[] {
  return [
    {
      path: 'docker-compose.yml',
      category: 'docker',
      description: 'Runs the full Izanagi Node 22 + Express + SQLite + WebSocket + React app on port 3000 with persistent volumes and optional Ollama/GPU/Playwright/Voice profiles.',
      content: `name: izanagi

services:
  app:
    build: .
    container_name: izanagi-app
    env_file:
      - .env
    environment:
      - NODE_ENV=production
      - PORT=3000
      - HOST=0.0.0.0
      - IZANAGI_DATA_DIR=/data
      - OLLAMA_BASE_URL=\${OLLAMA_BASE_URL:-http://host.docker.internal:11434}
      - BROWSER_SERVICE_URL=\${BROWSER_SERVICE_URL:-http://browser:8091}
      - VOICE_SERVICE_URL=\${VOICE_SERVICE_URL:-http://voice:8092}
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - izanagi_data:/data
    ports:
      - "127.0.0.1:3000:3000"
    depends_on:
      - sandbox
    restart: unless-stopped

  sandbox:
    image: python:3.12-slim
    container_name: izanagi-sandbox
    working_dir: /workspace
    command: ["sleep", "infinity"]
    volumes:
      - izanagi_workspace:/workspace
    # Security: NEVER mount /var/run/docker.sock and NEVER enable privileged mode
    read_only: true
    tmpfs:
      - /tmp:size=256m,noexec,nosuid
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 512m
    cpus: 1.0
    network_mode: "none"
    restart: unless-stopped

  ollama:
    image: ollama/ollama:latest
    container_name: izanagi-ollama
    dns:
      - 1.1.1.1
      - 8.8.8.8
    volumes:
      - ollama_models:/root/.ollama
    ports:
      - "127.0.0.1:11434:11434"
    restart: unless-stopped
    profiles: ["local-ollama"]

  ollama-gpu:
    image: ollama/ollama:latest
    container_name: izanagi-ollama-gpu
    dns:
      - 1.1.1.1
      - 8.8.8.8
    volumes:
      - ollama_models:/root/.ollama
    ports:
      - "127.0.0.1:11434:11434"
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
    restart: unless-stopped
    profiles: ["gpu"]

  browser:
    build: ./services/browser
    container_name: izanagi-browser
    environment:
      - PLAYWRIGHT_HEADLESS=true
    shm_size: "1gb"
    security_opt:
      - no-new-privileges:true
    profiles: ["browser", "full"]
    restart: unless-stopped

  voice:
    build: ./services/voice
    container_name: izanagi-voice
    environment:
      - WHISPER_MODEL=small
      - PIPER_VOICES_DIR=/models/piper
    volumes:
      - voice_models:/models
    profiles: ["voice", "full"]
    restart: unless-stopped

volumes:
  izanagi_data:
  izanagi_workspace:
  ollama_models:
  voice_models:
`,
    },
    {
      path: 'docker-compose.macos.yml',
      category: 'docker',
      description: 'Override for macOS Apple Silicon connecting Docker containers to native host Ollama/llama.cpp/MLX.',
      content: `services:
  app:
    environment:
      - OLLAMA_BASE_URL=http://host.docker.internal:11434
    extra_hosts:
      - "host.docker.internal:host-gateway"
`,
    },
    {
      path: 'Dockerfile',
      category: 'docker',
      description: 'Production Node 22 container serving the full Izanagi React UI, Express REST API, SQLite DB, WebSockets, and Telegram long-poller on port 3000.',
      content: `FROM node:22-slim

WORKDIR /app

# Note: better-sqlite3 ships prebuilt binaries for Node 22 glibc Linux (x64/arm64),
# so python3/make/g++ are not required during standard installs.
COPY package.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 IZANAGI_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
`,
    },
    {
      path: '.dockerignore',
      category: 'docker',
      description: 'Excludes local caches, secrets, SQLite data, and build outputs from the Docker build context.',
      content: `node_modules
dist
data
.git
.env
.env.local
__pycache__
*.db
*.db-wal
*.db-shm
`,
    },
    {
      path: 'backend/Dockerfile',
      category: 'python',
      description: 'Python 3.12 FastAPI backend container definition.',
      content: `FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
`,
    },
    {
      path: 'backend/requirements.txt',
      category: 'python',
      description: 'Pinned Python 3.12 backend dependencies.',
      content: `fastapi>=0.115.0
uvicorn[standard]>=0.32.0
websockets>=13.1
httpx>=0.28.0
pydantic>=2.10.0
cryptography>=44.0.0
huggingface-hub>=0.27.0
psutil>=6.1.0
`,
    },
    {
      path: 'backend/main.py',
      category: 'python',
      description: 'FastAPI entry point with WebSockets, hardware inspection, Hugging Face GGUF resolver, and local-first SQLite setup.',
      content: `"""Izanagi Backend — Python 3.12 / FastAPI / WebSockets / SQLite.
Author: kyro dev yahya (https://github.com/Yahyataisse)
License: MIT
"""
from __future__ import annotations

import os
import platform
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import psutil
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from huggingface_hub import HfApi

DB_PATH = Path(os.getenv("IZANAGI_DB_PATH", "./data/izanagi.db"))
WORKSPACE_DIR = Path(os.getenv("IZANAGI_WORKSPACE", "./data/workspace"))
DB_PATH.parent.mkdir(parents=True, exist_ok=True)
WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Izanagi API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "service": "izanagi-backend"}


@app.get("/api/hardware")
async def hardware() -> dict[str, Any]:
    vm = psutil.virtual_memory()
    disk = shutil.disk_usage("/")
    return {
        "os": f"{platform.system()} {platform.release()}",
        "arch": platform.machine(),
        "cpu_cores": psutil.cpu_count(logical=True) or 1,
        "ram_total_gb": round(vm.total / (1024 ** 3), 1),
        "ram_free_gb": round(vm.available / (1024 ** 3), 1),
        "disk_free_gb": round(disk.free / (1024 ** 3), 1),
    }


@app.get("/api/models/resolve")
async def resolve_model(repo_id: str) -> dict[str, Any]:
    api = HfApi()
    try:
        info = api.repo_info(repo_id=repo_id, repo_type="model", files_metadata=True)
    except Exception as exc:
        raise HTTPException(status_code=404, detail=f"Unable to resolve {repo_id}: {exc}") from exc

    variants = []
    for sib in info.siblings or []:
        if sib.rfilename.lower().endswith(".gguf"):
            variants.append({
                "filename": sib.rfilename,
                "size_bytes": sib.size or 0,
                "sha256": sib.lfs.sha256 if sib.lfs else None,
            })
    return {"repo_id": info.id, "gguf_variants": variants}


@app.post("/api/ollama/pull")
async def pull_ollama(payload: dict[str, str]) -> dict[str, Any]:
    model = payload.get("model", "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="model is required")
    base = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/")
    async with httpx.AsyncClient(timeout=None) as client:
        resp = await client.post(f"{base}/api/pull", json={"model": model, "stream": False})
        resp.raise_for_status()
        return resp.json()


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    try:
        while True:
            data = await ws.receive_text()
            await ws.send_text(data)
    except WebSocketDisconnect:
        pass
`,
    },
    {
      path: 'services/browser/Dockerfile',
      category: 'python',
      description: 'Playwright Chromium microservice container for autonomous browsing and screenshot streaming.',
      content: `FROM mcr.microsoft.com/playwright/python:v1.49.1-noble
WORKDIR /app
RUN pip install --no-cache-dir fastapi uvicorn playwright
COPY server.py .
EXPOSE 8091
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8091"]
`,
    },
    {
      path: 'services/browser/server.py',
      category: 'python',
      description: 'Persistent Playwright Chromium service with /health, /navigate, /click, and /fill returning live PNG screenshots.',
      content: `from __future__ import annotations

import base64
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException
from playwright.async_api import Browser, Page, Playwright, async_playwright

app = FastAPI(title="Izanagi Browser Service")

_pw: Playwright | None = None
_browser: Browser | None = None
_page: Page | None = None


def ensure_safe_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="Only http/https URLs are allowed.")
    host = (parsed.hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "0.0.0.0", "169.254.169.254"):
        raise HTTPException(status_code=403, detail="Internal network targets are blocked.")


async def get_page() -> Page:
    global _pw, _browser, _page
    if _pw is None:
        _pw = await async_playwright().start()
    if _browser is None or not _browser.is_connected():
        _browser = await _pw.chromium.launch(headless=True)
    if _page is None or _page.is_closed():
        _page = await _browser.new_page(viewport={"width": 1280, "height": 720})
    return _page


async def snapshot(page: Page) -> dict[str, str]:
    title = await page.title()
    text = await page.inner_text("body")
    png = await page.screenshot(type="png")
    return {
        "url": page.url,
        "title": title,
        "text": text[:6000],
        "screenshot_b64": base64.b64encode(png).decode("ascii"),
    }


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/navigate")
async def navigate(payload: dict[str, str]) -> dict[str, str]:
    url = payload.get("url", "")
    ensure_safe_url(url)
    page = await get_page()
    await page.goto(url, wait_until="domcontentloaded", timeout=15000)
    return await snapshot(page)


@app.post("/click")
async def click(payload: dict[str, str]) -> dict[str, str]:
    selector = payload.get("selector", "").strip()
    if not selector:
        raise HTTPException(status_code=400, detail="selector is required")
    page = await get_page()
    url = payload.get("url", "").strip()
    if url and page.url != url:
        ensure_safe_url(url)
        await page.goto(url, wait_until="domcontentloaded", timeout=15000)
    await page.locator(selector).first.click(timeout=8000)
    await page.wait_for_timeout(400)
    return await snapshot(page)


@app.post("/fill")
async def fill(payload: dict[str, str]) -> dict[str, str]:
    selector = payload.get("selector", "").strip()
    value = payload.get("value", "")
    if not selector:
        raise HTTPException(status_code=400, detail="selector is required")
    page = await get_page()
    url = payload.get("url", "").strip()
    if url and page.url != url:
        ensure_safe_url(url)
        await page.goto(url, wait_until="domcontentloaded", timeout=15000)
    await page.locator(selector).first.fill(value, timeout=8000)
    return await snapshot(page)
`,
    },
    {
      path: 'services/voice/Dockerfile',
      category: 'python',
      description: 'Local faster-whisper (STT) and Piper (TTS) voice service container for Arabic and English.',
      content: `FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir fastapi uvicorn python-multipart faster-whisper piper-tts
COPY server.py .
EXPOSE 8092
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8092"]
`,
    },
    {
      path: 'services/voice/server.py',
      category: 'python',
      description: 'FastAPI wrapper for local faster-whisper Arabic/English transcription and Piper speech synthesis.',
      content: `from __future__ import annotations

import os
import tempfile

from fastapi import FastAPI, File, UploadFile
from faster_whisper import WhisperModel

app = FastAPI(title="Izanagi Local Voice Service")
model_size = os.getenv("WHISPER_MODEL", "small")
_whisper: WhisperModel | None = None


def get_whisper() -> WhisperModel:
    global _whisper
    if _whisper is None:
        _whisper = WhisperModel(model_size, device="auto", compute_type="int8")
    return _whisper


@app.post("/stt")
async def transcribe(audio: UploadFile = File(...), language: str | None = None) -> dict[str, str]:
    with tempfile.NamedTemporaryFile(suffix=".ogg", delete=False) as tmp:
        tmp.write(await audio.read())
        path = tmp.name
    try:
        segments, info = get_whisper().transcribe(path, language=language)
        text = " ".join(s.text.strip() for s in segments)
        return {"text": text, "language": info.language}
    finally:
        os.unlink(path)
`,
    },
    {
      path: 'scripts/install.sh',
      category: 'scripts',
      description: 'One-command Linux and macOS installer for Izanagi (handles Apple Silicon native Ollama bridge automatically).',
      content: `#!/usr/bin/env bash
set -euo pipefail

echo "Installing Izanagi (Local-First AI Chat & Agent Platform)..."

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker Desktop or Docker Engine first."
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  KEY=$(openssl rand -hex 32)
  sed -i.bak "s/^IZANAGI_ENCRYPTION_KEY=.*/IZANAGI_ENCRYPTION_KEY=\${KEY}/" .env && rm -f .env.bak
fi

OS="$(uname -s)"
if [ "$OS" = "Darwin" ]; then
  echo "macOS detected: connecting containers to native host Ollama/MLX runtime."
  docker compose -f docker-compose.yml -f docker-compose.macos.yml up --build -d
elif command -v nvidia-smi >/dev/null 2>&1; then
  echo "NVIDIA GPU detected: starting with GPU profile."
  docker compose --profile gpu up --build -d
else
  echo "CPU mode detected: starting local Ollama container with CPU fallback."
  docker compose --profile local-ollama up --build -d
fi

echo "Izanagi is running at http://localhost:3000"
`,
    },
    {
      path: 'scripts/install.ps1',
      category: 'scripts',
      description: 'One-command Windows PowerShell installer for Izanagi.',
      content: `$ErrorActionPreference = "Stop"
Write-Host "Installing Izanagi (Local-First AI Chat & Agent Platform)..."

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker Desktop is required. Install Docker Desktop with WSL2 backend first."
}

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $key = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  (Get-Content ".env") -replace '^IZANAGI_ENCRYPTION_KEY=.*', "IZANAGI_ENCRYPTION_KEY=$key" | Set-Content ".env"
}

if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  docker compose --profile gpu up --build -d
} else {
  docker compose --profile local-ollama up --build -d
}

Write-Host "Izanagi is running at http://localhost:3000"
`,
    },
    {
      path: 'README.md',
      category: 'docs',
      description: 'Pure English README with hero banner, social showcase preview, architecture visual, dedicated WhatsApp/Email studio docs, persistent admin login, delete controls, Docker guides, third-party licenses, and MIT license.',
      content: `<div align="center">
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

**Izanagi** is a self-hosted, local-first AI platform engineered by **[kyro dev yahya](https://github.com/Yahyataisse)**. Run open-weight LLMs locally via Ollama, coordinate autonomous agents and multi-agent teams with live pause/stop controls, manage and chat remotely through Telegram with native \`/\` slash commands, and automate **WhatsApp Business** and **Email (SMTP)** replies from dedicated workspace studios powered by templates, installed models, or specialized agents.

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
| **Local-First Chat** | Streaming Markdown & code, searchable history, mobile slide-out conversations drawer, image/file attachments, mid-conversation model switching, single & **Clear All** delete controls, and \`Ctrl/Cmd + K\` command palette. |
| **Hardware-Aware Model Hub** | Detects CPU, RAM, GPU/VRAM, and disk; scores models (**Great / OK / Too large**); resolves Hugging Face repos/URLs to runnable GGUF variants with LFS SHA-256 verification; live streaming pulls with cancellation support. |
| **Installed-Model Guarantee** | When Ollama is reachable, every picker across Chat, Agents, Teams, Tasks, and Auto-Reply lists genuinely pulled models — with missing-model warnings and 1-click **Fix** / **Apply to all** actions. |
| **Autonomous Agents** | Clean tabbed workspace (**Run Trace** / **Agents & Models** / **Browser & Workspace**), full **Edit Agent** modal, Plan &rarr; Act &rarr; Observe trace, **Active Runs** strip, **Pause / Resume / Stop / Stop & Start New / Stop All**, isolated workspace files, and per-run **Delete** / **Clear All** history controls. |
| **Multi-Agent Teams** | Custom coordinator & member roles, turn/time caps, memory-aware sequential model queueing, inline member model pickers, live **Stop Team** & **Stop & Start New** controls, and transcript reset. |
| **Browser Automation** | Optional Playwright Chromium microservice for live PNG screenshots, CSS selector **Click** and **Fill** actions, and manual user takeover/handback — with safe HTTP extraction fallback. |
| **Telegram Control Center** | Zero-public-IP long polling (\`getUpdates\`), 6-digit one-time pairing, live message activity log with individual **Delete** & **Clear All**, voice-note reply toggle, persistent multi-turn chat history, and native \`/\` command menu via \`setMyCommands\`. |
| **WhatsApp Replies Studio** | Dedicated **WhatsApp Replies** sidebar page for Meta Business Cloud API rules (24h customer window & approved templates), **Template / Model / Agent** reply modes, inbound simulator, approval queue, and channel-scoped log deletion. |
| **Email Replies Studio** | Dedicated **Email Replies** sidebar page for SMTP configuration (\`nodemailer\`, SSL/TLS & STARTTLS), test sender, keyword/catch-all auto-reply rules (**Template / Model / Agent**), approval queue, and channel-scoped log deletion. |
| **Knowledge, Memory & Tasks** | Local document Q&A (RAG), editable long-term memory, scheduled recurring tasks, reusable task templates, MCP server registry, and audit log with per-entry **Delete** & **Clear All**. |
| **Cross-Device & PWA Ready** | Dynamic viewport sizing (\`100dvh\`, \`viewport-fit=cover\`), mobile chat drawer, touch-friendly action buttons, dark/light themes, full LTR & RTL interface support, and installable PWA. |
| **Persistent Admin Login** | Optional password lock hashed with **scrypt**; check **Keep me signed in (30 days)** for an **HttpOnly** cookie session stored in SQLite with server-side CSRF verification. |

---

## Architecture

<div align="center">
  <img src="public/images/izanagi-architecture.jpg" alt="Izanagi Local-First Architecture Diagram by kyro dev yahya" width="100%" />
</div>

\`\`\`text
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
\`\`\`

---

## Hardware Sizing Guide

| Tier | RAM / VRAM | Recommended Local Models |
|------|------------|--------------------------|
| **Entry (CPU)** | 8 GB RAM | \`qwen2.5:1.5b\`, \`llama3.2:3b\` |
| **Balanced** | 16 GB RAM or 8 GB VRAM | \`qwen2.5:7b\`, \`qwen2.5-coder:7b\` |
| **Pro** | 24-32 GB VRAM | \`qwen2.5:14b\`, \`qwen2.5:32b\` |
| **Workstation** | 48+ GB VRAM / Unified | \`llama3.3:70b\` |

---

## Quick Start

### 1. Docker Compose (Linux / Windows WSL2)

\`\`\`bash
git clone https://github.com/Yahyataisse/izanagi.git
cd izanagi
cp .env.example .env
docker compose --profile local-ollama up --build
\`\`\`

Open **\`http://localhost:3000\`** in your browser.

> **Updating without re-downloading Docker images:**
> Extract the updated repository over your existing folder while keeping your \`.env\` and \`data/\` directory, then run:
> \`\`\`bash
> docker compose --profile local-ollama up --build --pull never
> \`\`\`

### 2. Optional Profiles

- **NVIDIA GPU:** \`docker compose --profile gpu up --build\`
- **Playwright Browser:** \`docker compose --profile browser up -d\`
- **Local Voice (faster-whisper + Piper):** \`docker compose --profile voice up -d\`
- **macOS Apple Silicon:** Run Ollama or MLX natively on the host, then launch:
  \`\`\`bash
  docker compose -f docker-compose.yml -f docker-compose.macos.yml up --build
  \`\`\`

### 3. Pull a Local Model

1. Open **Models** in the Izanagi web UI and download a model matching your hardware (e.g., \`qwen2.5:1.5b\`), **or** run:
   \`\`\`bash
   docker exec -it izanagi-ollama ollama pull qwen2.5:1.5b
   \`\`\`
2. Open **Agents &rarr; Agents &amp; Models** and click **Apply to all** (or tap \`/model\` on Telegram and choose **All Agents**) to bind every agent to your installed model.

---

## Telegram Control Center

1. Create a bot via \`@BotFather\` and copy the API token.
2. Open **Integrations &rarr; Telegram**, paste the token, click **Save**, and click **Start Long Polling**.
3. Send the 6-digit pairing code shown in the UI to your bot on Telegram.
4. Click **Sync / Commands** once to register Telegram's native slash menu.

- **Normal plain messages** chat directly with the active model using persistent multi-turn history (no unsolicited menus or button clutter).
- **Menus and controls appear only when you type \`/\`:**

| Command | Action |
|---------|--------|
| \`/menu\` | Show interactive control buttons |
| \`/chat\` | Show active chat model & message count |
| \`/model\` | Pick an installed model (chat only or **All Agents**) |
| \`/settings\` | View provider, active model, voice toggle, active runs & approvals |
| \`/agents\` | List all agents and their assigned models |
| \`/teams\` | List configured multi-agent teams |
| \`/task <goal>\` | Launch the Lead Coordinator agent |
| \`/run <AgentName> <goal>\` | Launch a specific agent directly |
| \`/team <topic>\` | Start a multi-agent team session |
| \`/status\` | Inspect active/recent runs with quick **Stop** buttons |
| \`/stop [runId]\` | Stop one specific run or all active agent/team runs |
| \`/clear\` | Start a fresh Telegram chat thread |

---

## WhatsApp & Email Reply Studios

Izanagi includes dedicated sidebar pages for **WhatsApp Replies** and **Email Replies** (also accessible from **Integrations**):

- **WhatsApp Replies Studio:** Configure Meta Phone Number ID, permanent access token, approved template name/language, and Meta Webhook Verify Token (\`GET/POST /api/webhooks/whatsapp\`). Free-form replies are sent inside the 24-hour session window; approved templates are used outside it.
- **Email Replies Studio:** Connect Gmail App Password, Outlook, or any custom SMTP host (SSL/TLS on port \`465\` or STARTTLS on port \`587\`), send a live test email, and receive inbound mail via \`POST /api/webhooks/email\` (protected with \`x-webhook-secret\`).
- **Reply Modes (per rule):**
  1. **Template:** Admin-defined text supporting \`{{sender}}\`, \`{{message}}\`, \`{{subject}}\`, and \`{{date}}\` placeholders.
  2. **Model:** Any installed local or enabled cloud model drafts the reply in the sender's language.
  3. **Agent:** Delegates drafting to a specific configured agent persona and model.
- **Human-in-the-Loop Safety & Cleanup:** Enable **Hold for my approval before sending** to edit, approve & send, or reject drafts inside the **Reply Queue & Log**. Test rules with the built-in **Inbound Simulator**, and delete individual log items or clear the channel history with inline confirmation.

---

## Security & Privacy

- **Zero Telemetry:** Conversations, rules, logs, and credentials stay inside your local \`data/izanagi.db\` SQLite database.
- **Persistent Session Security:** Admin passwords are hashed with **scrypt**; logins issue random opaque tokens stored in SQLite inside an **HttpOnly** cookie (\`SameSite=Lax\` locally, \`Secure; SameSite=None; Partitioned\` on HTTPS) with CSRF checks on cookie-authenticated mutations.
- **Secret Encryption:** Bot tokens, cloud API keys, SMTP passwords, and webhook secrets are encrypted at rest with **AES-256-GCM** and redacted from audit logs.
- **Prompt Injection Defense:** External web extracts, workspace files, and inbound WhatsApp/Email messages are wrapped inside \`<untrusted_data>\` delimiters.
- **Approval Gates:** Destructive actions, shell execution, payments, and outbound messages pause for explicit confirmation — with negation-aware matching so instructions like *"Do not delete or modify files"* do not trigger false alarms.
- **Sandboxed Execution:** No \`docker.sock\` mount, no privileged containers, and strict path confinement to the isolated workspace folder.
- **Responsible Disclosure:** See [SECURITY.md](SECURITY.md).

---

## Project Structure

\`\`\`text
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
\`\`\`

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
`,
    },
    {
      path: 'LICENSE',
      category: 'github',
      description: 'MIT open-source license attributed to kyro dev yahya.',
      content: `MIT License

Copyright (c) 2026 kyro dev yahya (https://github.com/Yahyataisse)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`,
    },
    {
      path: 'CONTRIBUTING.md',
      category: 'github',
      description: 'Contributor workflow, branch conventions, and testing expectations.',
      content: `# Contributing to Izanagi

Thank you for helping improve Izanagi!

## Workflow

1. Fork the repository and create a branch (\`feat/short-name\` or \`fix/short-name\`).
2. Keep local-first privacy intact — never add telemetry, trackers, or hardcoded credentials.
3. Follow existing TypeScript, Tailwind CSS, and bilingual (EN / AR RTL) conventions.
4. Run build and type checks before opening a pull request:
   \`\`\`bash
   npm run lint
   npm run build
   \`\`\`
5. Update \`README.md\` and \`CHANGELOG.md\` for user-facing changes.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
`,
    },
    {
      path: 'CODE_OF_CONDUCT.md',
      category: 'github',
      description: 'Community Code of Conduct.',
      content: `# Code of Conduct

We are committed to maintaining a welcoming, respectful, and harassment-free open-source community for everyone regardless of background, language, identity, or experience level.

- Be constructive and empathetic in issues, discussions, and pull requests.
- Respect differing perspectives and prioritize user privacy and safety.
- Report unacceptable behavior privately through https://github.com/Yahyataisse.
`,
    },
    {
      path: 'SECURITY.md',
      category: 'github',
      description: 'Responsible disclosure policy and security design invariants.',
      content: `# Security Policy

## Core Safeguards

- Only paired Telegram user IDs can execute remote commands or approve actions.
- High-risk operations (destructive file deletes, shell commands, payments, outbound messages) pause for explicit approval — with negation-aware matching to reduce false positives.
- External web content, workspace files, and inbound WhatsApp/Email messages are wrapped inside \`<untrusted_data>\` delimiters.
- The code execution sandbox never mounts the Docker socket and never runs in privileged mode.
- API keys, bot tokens, SMTP passwords, and webhook secrets are encrypted at rest with **AES-256-GCM** and redacted from audit logs.
- Optional webhook verification tokens (\`hub.verify_token\` for WhatsApp and \`x-webhook-secret\` for Email) protect inbound endpoints.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories at https://github.com/Yahyataisse rather than opening a public issue.
`,
    },
    {
      path: 'CHANGELOG.md',
      category: 'github',
      description: 'Release changelog.',
      content: `# Changelog

## 1.2.0 — 2026-12-21
- **Brand Assets & Showcase:** Added hero banner, GitHub/social showcase image, and architecture visual under \`public/images/\` attributed to **kyro dev yahya**, downloadable directly from **Settings → General**.
- **Dedicated WhatsApp & Email Studios:** Standalone sidebar pages for **WhatsApp Replies** and **Email Replies** with channel-scoped rules, queues, settings, and log cleanup.
- **Persistent Admin Login:** Optional 30-day **HttpOnly** cookie sessions persisted in SQLite (\`Keep me signed in\`) with CSRF origin/header verification.
- **Full Delete & Clear-All Controls:** Inline-confirmed deletion across Chats, Recent Runs, WhatsApp & Email Reply Logs, Telegram Activity Log, Audit Log, Long-Term Memories, and RAG Documents.
- **Cross-Device Polish:** Dynamic \`100dvh\` viewport layout, \`viewport-fit=cover\`, mobile conversations drawer, and touch-friendly delete actions.
- **Documentation:** Updated \`README.md\` to pure English (removed \`README.ar.md\`) with embedded showcase visuals and OpenGraph social metadata.

## 1.1.0 — 2026-12-21
- **Full Edit Agent Modal & Installed-Model Picker:** Edit agent name, role, system prompt, allowed tools, approval toggle, and bound model; missing-model warnings with 1-click Fix and \`Apply to all\`.
- **Live Agent & Team Run Controls:** Active Runs bar with Pause, Resume, Stop, **Stop & Start New**, and **Stop All** for both individual agents and multi-agent teams.
- **Organized Workspace UI:** Tabbed layouts for Agents (**Run Trace**, **Agents & Models**, **Browser & Workspace**) and Teams (**Transcript**, **Members & Models**).
- **Telegram Slash-Only Menu & Persistent Chat:** Native \`/\` menu registered via \`setMyCommands\`, multi-turn persistent chat history, \`/settings\`, \`/chat\`, \`/run\`, \`/model\` inline picker, \`/useall\`, and clean direct replies without unsolicited menus.
- **WhatsApp & Email Auto-Reply Studio:** SMTP Email integration (\`nodemailer\`), Meta WhatsApp webhook support, per-channel rules (**Template**, **Model**, or **Agent**), inbound simulator, and approval queue.
- **Fixes:** Negation-aware approval detection (\`"Do not delete or modify"\`), clearer Ollama 404 installed-model hints, and refreshed documentation.

## 1.0.0 — 2026-12-21
- Initial open-source release of Izanagi.
- Local-first streaming chat with mid-conversation model switching.
- Hardware detector & Hugging Face GGUF resolver with LFS SHA-256 verification.
- Telegram Bot API long-polling control center with inline approval buttons.
- Agent mode (Plan → Act → Observe), Playwright browser takeover pane, MCP server registry.
- Multi-agent teams with memory-aware sequential queueing.
- Arabic (RTL) & English UI, dark/light themes, installable PWA, Docker Compose stack.
`,
    },
    {
      path: '.gitignore',
      category: 'github',
      description: 'Prevents secrets, SQLite data, local models, and build outputs from committing to Git.',
      content: `.env
.env.local
data/
models/
node_modules/
dist/
__pycache__/
*.pyc
*.db
*.db-wal
*.db-shm
.DS_Store
`,
    },
    {
      path: '.github/workflows/ci.yml',
      category: 'github',
      description: 'GitHub Actions workflow for Python lint/test, frontend TypeScript check, and Vite build.',
      content: `name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  frontend:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npm ci
      - run: npm run lint
      - run: npm run build

  backend:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: pip install -r backend/requirements.txt ruff pytest
      - run: ruff check backend services
      - run: python -m compileall backend services
`,
    },
    {
      path: '.github/ISSUE_TEMPLATE/bug_report.yml',
      category: 'github',
      description: 'Structured bug report issue template.',
      content: `name: Bug Report
description: Report a reproducible bug in Izanagi.
body:
  - type: textarea
    id: description
    attributes:
      label: What happened?
    validations:
      required: true
  - type: input
    id: hardware
    attributes:
      label: OS / RAM / GPU / Runtime
      placeholder: Ubuntu 24.04 · 32 GB RAM · RTX 4070 · Ollama
`,
    },
    {
      path: '.github/PULL_REQUEST_TEMPLATE.md',
      category: 'github',
      description: 'Pull request checklist template.',
      content: `## Summary
Describe what changed and why.

## Checklist
- [ ] Tested locally (no mock stubs or broken buttons)
- [ ] No secrets or telemetry introduced
- [ ] Lint, tests, and build pass
`,
    },
    {
      path: 'docs/architecture.md',
      category: 'docs',
      description: 'System architecture overview and trust boundaries.',
      content: `# Izanagi Architecture

Izanagi separates presentation, orchestration, model runtimes, and untrusted execution across explicit trust boundaries.

1. **Web PWA / Telegram Client**: Communicates strictly with the local backend over HTTP/WebSocket.
2. **Backend Orchestrator**: Holds encrypted provider secrets, enforces approval gates, manages SQLite WAL persistence, and records all privileged events in the audit log.
3. **Model Runtimes**: Ollama, llama.cpp, vLLM, or native MLX on macOS. Optional cloud providers are disabled by default.
4. **Isolated Sandbox**: Read-only container with no Docker socket, dropped capabilities, memory/CPU caps, and no network access.
`,
    },
    {
      path: 'docs/troubleshooting.md',
      category: 'docs',
      description: 'Common setup fixes for Ollama, Docker GPU, macOS MLX, and Telegram polling.',
      content: `# Troubleshooting

- **Ollama unreachable from Docker**: On Linux use \`--profile local-ollama\`; on macOS use \`docker-compose.macos.yml\` so containers reach \`host.docker.internal:11434\`.
- **Telegram polling conflict (409)**: Ensure no webhook is registered and only one Izanagi instance is polling with the same bot token.
- **Model marked Too Large**: Pick a smaller quantization (\`Q4_K_M\` or \`IQ4_XS\`) or enable partial GPU/RAM offload.
`,
    },
    {
      path: '.env.example',
      category: 'docker',
      description: 'Environment template copied to .env during installation (no real secrets included).',
      content: `# Encryption key for API keys and BotFather tokens (auto-generated by install scripts)
IZANAGI_ENCRYPTION_KEY=

# Optional workspace login password override
IZANAGI_ADMIN_PASSWORD=

# Default local Ollama endpoint:
#   - With --profile local-ollama or --profile gpu: http://ollama:11434
#   - With Ollama running directly on your host (or macOS): http://host.docker.internal:11434
OLLAMA_BASE_URL=http://ollama:11434

# Optional Playwright & Voice services (enabled with --profile browser / --profile voice / --profile full)
BROWSER_SERVICE_URL=http://browser:8091
VOICE_SERVICE_URL=http://voice:8092

# Optional cloud provider keys (off by default)
GEMINI_API_KEY=
`,
    },
  ];
}

function addDirToZip(zip: JSZip, localDir: string, zipPrefix: string): void {
  if (!fs.existsSync(localDir)) return;
  for (const entry of fs.readdirSync(localDir, {withFileTypes: true})) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git' || entry.name === 'data') continue;
    const full = path.join(localDir, entry.name);
    const target = `${zipPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      addDirToZip(zip, full, target);
    } else if (entry.isFile()) {
      zip.file(target, fs.readFileSync(full));
    }
  }
}

export async function buildRepoZipBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  for (const file of getRepoBundleFiles()) {
    zip.file(file.path, file.content);
  }
  const root = process.cwd();
  for (const f of ['index.html', 'package.json', 'vite.config.ts', 'tsconfig.json', 'server.ts']) {
    const p = path.join(root, f);
    if (fs.existsSync(p)) {
      zip.file(f, fs.readFileSync(p));
    }
  }
  addDirToZip(zip, path.join(root, 'server'), 'server');
  addDirToZip(zip, path.join(root, 'src'), 'src');
  addDirToZip(zip, path.join(root, 'public'), 'public');
  return zip.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'});
}

