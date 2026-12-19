import type { ServerEvent } from '../../../services/app-server/src/api-types.ts';

export type * from '../../../services/app-server/src/api-types.ts';

const KEY = 'cmj.token';
let token = '';

/**
 * The launcher opens the window at /#t=<token>. The fragment never reaches a server;
 * keep it for this window only (sessionStorage) and remove it from the address.
 */
export function initToken(): boolean {
  const m = /[#&]t=([A-Za-z0-9_-]{16,})/.exec(location.hash);
  if (m?.[1]) {
    sessionStorage.setItem(KEY, m[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
  token = sessionStorage.getItem(KEY) ?? '';
  return token.length > 0;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function parse<T>(r: Response): Promise<T> {
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new ApiError(r.status, body.error ?? `The app server answered ${r.status}.`);
  return body as T;
}

export async function get<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path, { headers: { 'x-cmj-token': token } }));
}

export async function post<T = { ok: boolean }>(path: string, body: object = {}): Promise<T> {
  return parse<T>(await fetch(path, { method: 'POST', headers: { 'x-cmj-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
}

/** One utterance. Closing the request stops the local recognizer. */
export async function dictateTask(signal: AbortSignal, onReady: (language: string) => void) {
  const response = await fetch('/api/agent/dictate', {
    method: 'POST', signal, headers: { 'x-cmj-token': token, 'content-type': 'application/json' }, body: '{}',
  });
  if (response.ok) onReady(response.headers.get('x-speech-language') ?? '');
  const result = await parse<{ text?: string; error?: string }>(response);
  if (!result.text) throw new Error(result.error ?? 'No speech detected. Try again.');
  return result.text;
}

/** Server events over a streamed fetch (EventSource cannot send the token header). Reconnects on its own. */
export function subscribe(onEvent: (e: ServerEvent) => void, onLink: (live: boolean) => void): () => void {
  let stopped = false;
  let ctrl: AbortController | null = null;
  let wait = 500;

  const loop = async () => {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const r = await fetch('/api/events', { headers: { 'x-cmj-token': token }, signal: ctrl.signal });
        if (!r.ok || !r.body) throw new Error(String(r.status));
        onLink(true);
        wait = 500;
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            for (const line of chunk.split('\n')) {
              if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)) as ServerEvent);
            }
          }
        }
      } catch {
        /* fall through to reconnect */
      }
      if (stopped) return;
      onLink(false);
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 8000);
    }
  };
  void loop();
  return () => {
    stopped = true;
    ctrl?.abort();
  };
}
