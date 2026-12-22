// Keep session bearer token strictly in JS memory (never in localStorage/sessionStorage).
let memoryToken = '';
let onUnauthorizedCb: (() => void) | null = null;

export function setAuthToken(token: string): void {
  memoryToken = token;
}

export function getAuthToken(): string {
  return memoryToken;
}

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorizedCb = fn;
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Izanagi',
    ...(init.headers as Record<string, string>),
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  const res = await fetch(path, {...init, headers, credentials: 'same-origin'});
  if (res.status === 401 && onUnauthorizedCb && !path.startsWith('/api/auth/')) {
    onUnauthorizedCb();
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as {error?: string};
      if (errBody?.error) message = errBody.error;
    } catch {
      // keep fallback
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function openIzanagiSocket(onEvent: (event: string, payload: unknown) => void): () => void {
  let active = true;
  let socket: WebSocket | null = null;
  let retryTimer: number | null = null;

  const connect = () => {
    if (!active) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    socket = new WebSocket(url);

    socket.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {event: string; payload: unknown};
        onEvent(msg.event, msg.payload);
      } catch {
        // ignore invalid frames
      }
    };

    socket.onclose = () => {
      if (active) {
        retryTimer = window.setTimeout(connect, 2500);
      }
    };
  };

  connect();

  return () => {
    active = false;
    if (retryTimer) window.clearTimeout(retryTimer);
    socket?.close();
  };
}
