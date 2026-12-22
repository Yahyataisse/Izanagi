from __future__ import annotations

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
