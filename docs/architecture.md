# Izanagi Architecture

Izanagi separates presentation, orchestration, model runtimes, and untrusted execution across explicit trust boundaries.

1. **Web PWA / Telegram Client**: Communicates strictly with the local backend over HTTP/WebSocket.
2. **Backend Orchestrator**: Holds encrypted provider secrets, enforces approval gates, manages SQLite WAL persistence, and records all privileged events in the audit log.
3. **Model Runtimes**: Ollama, llama.cpp, vLLM, or native MLX on macOS. Optional cloud providers are disabled by default.
4. **Isolated Sandbox**: Read-only container with no Docker socket, dropped capabilities, memory/CPU caps, and no network access.
