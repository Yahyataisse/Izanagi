from __future__ import annotations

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
