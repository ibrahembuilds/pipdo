import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { UpdateView } from './api-types.ts';

/** A small public file on the Pipdo website. The request is a plain download: it says nothing about you or this PC. */
export const UPDATE_URL = 'https://pipdo.site/latest.json';
const DAY_MS = 24 * 3600_000;

export function appVersion(): string {
  try {
    const v = (JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && VERSION.test(v) ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

interface Latest {
  version: string;
  date: string | null;
  notes: string[];
  url: string;
}

/** Only a sane version and a page on pipdo.site get through; the app shows a link and never runs anything itself. */
export function parseLatest(value: unknown): Latest | null {
  const v = (value ?? {}) as Record<string, unknown>;
  if (typeof v.version !== 'string' || !VERSION.test(v.version)) return null;
  const url = typeof v.url === 'string' && /^https:\/\/pipdo\.site\/[\w./#?=&-]*$/.test(v.url) ? v.url : 'https://pipdo.site/#install';
  return {
    version: v.version,
    date: typeof v.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.date) ? v.date : null,
    notes: Array.isArray(v.notes) ? v.notes.filter((n): n is string => typeof n === 'string' && !!n.trim()).slice(0, 6).map((n) => n.trim().slice(0, 160)) : [],
    url,
  };
}

export class Updates {
  private file: string;
  private get: typeof fetch;
  private changed: () => void;
  readonly version: string;
  private state: { auto: boolean; checkedAt: string | null; latest: Latest | null; skipped: string | null } = { auto: true, checkedAt: null, latest: null, skipped: null };
  private error: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string, changed: () => void, get: typeof fetch = fetch, version = appVersion()) {
    this.file = file;
    this.get = get;
    this.changed = changed;
    this.version = version;
    try {
      const s = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      this.state = {
        auto: s.auto !== false,
        checkedAt: typeof s.checkedAt === 'string' && !Number.isNaN(Date.parse(s.checkedAt)) ? s.checkedAt : null,
        latest: parseLatest(s.latest),
        skipped: typeof s.skipped === 'string' ? s.skipped : null,
      };
    } catch {
      /* first run */
    }
  }

  /** Look soon after the start, then about once a day while Pipdo stays open. */
  start(delayMs = 6000): void {
    const look = () => {
      const last = this.state.checkedAt ? Date.parse(this.state.checkedAt) : 0;
      if (this.state.auto && Date.now() - last > DAY_MS) void this.check();
    };
    setTimeout(look, delayMs).unref?.();
    this.timer = setInterval(look, 3600_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  view(): UpdateView {
    const l = this.state.latest;
    const newer = !!l && isNewer(l.version, this.version);
    return { version: this.version, latest: l, newer, show: newer && this.state.skipped !== l.version, auto: this.state.auto, checkedAt: this.state.checkedAt, error: this.error };
  }

  async check(): Promise<UpdateView> {
    try {
      const r = await this.get(UPDATE_URL, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(String(r.status));
      const latest = parseLatest(JSON.parse((await r.text()).slice(0, 20_000)));
      if (!latest) throw new Error('unreadable');
      this.state = { ...this.state, latest, checkedAt: new Date().toISOString() };
      this.error = null;
      this.save();
    } catch {
      this.error = 'Could not reach pipdo.site. Check your internet connection, then try again.';
    }
    this.changed();
    return this.view();
  }

  /** Turn the daily check on or off, or hide the notice for the version it shows. */
  async set(body: Record<string, unknown>): Promise<UpdateView> {
    if (typeof body.auto === 'boolean') this.state.auto = body.auto;
    if (body.hide === true && this.state.latest) this.state.skipped = this.state.latest.version;
    this.save();
    if (body.check === true) return this.check();
    this.changed();
    return this.view();
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.state, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
