import { EventEmitter } from 'node:events';
import type { HelperLike } from '../src/agent.ts';
import type { Brain, Shot, TurnOutput } from '../src/brains.ts';
import type { Capture, HelperEvent, PointInfo, UiElement, WindowInfo } from '../src/helper.ts';

export const win = (hwnd: number, process: string, title: string): WindowInfo => ({ hwnd, title, pid: hwnd, process, exe: `C:\\${process}.exe`, x: 0, y: 0, w: 1366, h: 768, minimized: false });
export const el = (i: number, role: string, name: string, more: Partial<UiElement> = {}): UiElement => ({ i, role, name, x: 100, y: i * 40, w: 60, h: 30, ...more });

/** A pretend PC with several windows. `on` lets a test change the screen when something happens. */
export class Desk extends EventEmitter implements HelperLike {
  log: string[] = [];
  wins: WindowInfo[];
  front: WindowInfo | null;
  /** Controls per window. */
  els = new Map<number, UiElement[]>();
  /** What Windows says is under a point; null means it did not answer. */
  under: ((x: number, y: number) => PointInfo | null) | null = null;
  focusedEl: PointInfo = { role: 'edit', name: 'Text editor' };
  allow = true;
  asked: string[] = [];
  answers: Record<string, Record<string, unknown>> = {};
  /** Runs after each action: "click", "type", "key", "open"… */
  after: (cmd: string, args: Record<string, unknown>) => void = () => {};

  constructor(...wins: WindowInfo[]) {
    super();
    this.wins = wins;
    this.front = wins[0] ?? null;
  }
  private here(hwnd?: number): WindowInfo | null {
    return hwnd ? (this.wins.find((w) => w.hwnd === hwnd) ?? null) : this.front;
  }
  async capture(o: { hwnd?: number } = {}): Promise<Capture> {
    return { image: 'AAAA', mime: 'image/jpeg', w: 1366, h: 768, x: 0, y: 0, screenW: 1366, screenH: 768, screen: 0, cursorX: 10, cursorY: 10, ms: 5, window: this.here(o.hwnd) };
  }
  async elements(o: { hwnd?: number } = {}) {
    const w = this.here(o.hwnd);
    return { elements: (w && this.els.get(w.hwnd)) ?? [], partial: false, window: w };
  }
  async windows() {
    return this.wins;
  }
  async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (cmd in this.answers) {
      this.log.push(`${cmd} ${JSON.stringify(args)}`);
      this.after(cmd, args);
      return this.answers[cmd] as T;
    }
    if (cmd === 'foreground') return { window: this.front } as T;
    if (cmd === 'focused' || cmd === 'focusedIn') return this.focusedEl as T;
    const here = (this.front && this.els.get(this.front.hwnd)) ?? [];
    if (cmd === 'fromPoint') {
      if (this.under) {
        const u = this.under(Number(args.x), Number(args.y));
        return (u ?? { unknown: true }) as T;
      }
      const e = here.find((x) => Number(args.x) >= x.x && Number(args.x) < x.x + x.w && Number(args.y) >= x.y && Number(args.y) < x.y + x.h);
      return (e ? { role: e.role, name: e.name, password: e.password } : { role: 'window', name: '' }) as T;
    }
    if (cmd === 'element') {
      const e = [...this.els.values()].flat().find((x) => x.i === args.i && here.includes(x)) ?? [...this.els.values()].flat().find((x) => x.i === args.i);
      return (e ? { exists: true, name: e.name, x: e.x, y: e.y, w: e.w, h: e.h } : { exists: false }) as T;
    }
    if (cmd === 'activate') this.front = this.wins.find((w) => w.hwnd === args.hwnd) ?? this.front;
    this.log.push(`${cmd} ${JSON.stringify(args)}`);
    this.after(cmd, args);
    return (cmd === 'open' ? { how: 'program', name: String(args.target) } : {}) as T;
  }
  async pill() {
    return {};
  }
  async confirm(text: string) {
    this.asked.push(text);
    return { allow: this.allow, by: 'button' };
  }
  async arm() {
    return {};
  }
  fire(e: HelperEvent) {
    this.emit('event', e);
  }
  /** What it really did, without waits and rings. */
  get did(): string[] {
    return this.log.filter((l) => /^(click|type|key|open|drag|scroll|act|post\w+|activate) /.test(l)).map((l) => l.replace(/,"(?:button":"left","count":1,")?glideMs".*$/, '}'));
  }
}

/** A pretend AI that answers with scripted replies. */
export class ScriptBrain implements Brain {
  readonly id = 'fake';
  readonly model = 'test';
  readonly stateful = true;
  seen: string[] = [];
  private replies: string[];
  constructor(...replies: string[]) {
    this.replies = replies;
  }
  async turn(text: string, _shot: Shot, onText: (c: string) => void): Promise<TurnOutput> {
    this.seen.push(text);
    const r = this.replies.shift() ?? 'done "Could not: out of script"';
    onText(r);
    return { text: r, ms: 1 };
  }
  close() {}
}

export const quick = { settleMs: 0, onEvent: () => {} };
