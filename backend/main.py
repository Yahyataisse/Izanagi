"""Izanagi Backend — Python 3.12 / FastAPI / WebSockets / SQLite.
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
