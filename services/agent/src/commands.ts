/**
 * The agent's command lines. The model writes one per line; each line runs as soon as it
 * is complete, while the model keeps writing. Anything that is not a command is ignored.
 */

export type Target = { kind: 'xy'; x: number; y: number } | { kind: 'el'; i: number };
export type ScrollDir = 'up' | 'down' | 'left' | 'right';

export type Command =
  | { verb: 'click' | 'double' | 'right' | 'move'; target: Target }
  | { verb: 'drag'; from: Target; to: Target }
  | { verb: 'scroll'; target: Target | null; dir: ScrollDir; amount: number }
  | { verb: 'type'; text: string; target: Target | null }
  | { verb: 'key'; keys: string[] }
  | { verb: 'open'; target: string }
  | { verb: 'wait'; ms: number }
  | { verb: 'say' | 'ask' | 'done'; text: string };

export type Verb = Command['verb'];

/** Commands that touch the mouse or keyboard. */
export const INPUT_VERBS: ReadonlySet<Verb> = new Set<Verb>(['click', 'double', 'right', 'move', 'drag', 'scroll', 'type', 'key']);

const KEY_ALIASES: Record<string, string> = {
  control: 'ctrl', return: 'enter', escape: 'esc', cmd: 'win', windows: 'win', super: 'win', meta: 'win',
  del: 'delete', pgup: 'pageup', pgdn: 'pagedown', 'page up': 'pageup', 'page down': 'pagedown', arrowup: 'up',
  arrowdown: 'down', arrowleft: 'left', arrowright: 'right', option: 'alt', bksp: 'backspace', spacebar: 'space',
  ins: 'insert', '+': 'plus', '-': 'minus',
};

const NAMED_KEYS = new Set([
  'ctrl', 'shift', 'alt', 'win', 'enter', 'tab', 'esc', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup',
  'pagedown', 'up', 'down', 'left', 'right', 'space', 'menu', 'printscreen', 'capslock', 'plus', 'minus', 'comma', 'period',
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
]);

export const MODIFIERS = new Set(['ctrl', 'shift', 'alt', 'win']);

export function normalizeKey(raw: string): string | null {
  const k = raw.trim().toLowerCase();
  if (!k) return null;
  const a = KEY_ALIASES[k] ?? k;
  if (NAMED_KEYS.has(a)) return a;
  if ([...a].length === 1) return a;
  return null;
}

/** "ctrl+shift+t", "ctrl s", "Ctrl + S" -> ['ctrl','shift','t']. Null if any key is unknown. */
export function parseKeys(spec: string): string[] | null {
  const s = spec.trim();
  if (!s) return null;
  // A lone "+" or "-" is a key, not a separator.
  if (s === '+' || s === '-') return [normalizeKey(s)!];
  const parts = s.split(/\s*\+\s*|\s+/).filter(Boolean);
  const keys: string[] = [];
  for (const p of parts) {
    const k = normalizeKey(p);
    if (!k) return null;
    keys.push(k);
  }
  return keys.length ? keys : null;
}

/** A double-quoted string with \n \t \" \\ escapes, or the rest of the line when unquoted. */
export function parseText(rest: string): string {
  const s = rest.trim();
  const q = s[0];
  if (q === '"' || q === '“') {
    const close = q === '“' ? '”' : '"';
    let out = '';
    for (let i = 1; i < s.length; i++) {
      const c = s[i]!;
      if (c === '\\' && i + 1 < s.length) {
        const n = s[++i]!;
        out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '' : n;
        continue;
      }
      if (c === close) return out;
      out += c;
    }
    return out;
  }
  if (q === "'" && s.endsWith("'") && s.length >= 2) return s.slice(1, -1);
  return s;
}

const NUM = String.raw`(-?\d+(?:\.\d+)?)`;
const XY = new RegExp(String.raw`^\(?\s*${NUM}\s*[, ]\s*${NUM}\s*\)?`);

function readTarget(rest: string): { target: Target; rest: string } | null {
  const s = rest.trim();
  const el = /^#(\d{1,4})\b/.exec(s);
  if (el) return { target: { kind: 'el', i: Number(el[1]) }, rest: s.slice(el[0].length) };
  const xy = XY.exec(s);
  if (xy) return { target: { kind: 'xy', x: Math.round(Number(xy[1])), y: Math.round(Number(xy[2])) }, rest: s.slice(xy[0].length) };
  return null;
}

/** Parse one line. Prose, headings and blank lines give null. */
export function parseLine(line: string): Command | null {
  let s = line.trim();
  if (!s) return null;
  s = s.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '').replace(/^`+|`+$/g, '').trim();
  const m = /^([a-z]+)\b\s*(.*)$/i.exec(s);
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  const rest = m[2] ?? '';
  switch (verb) {
    case 'click':
    case 'double':
    case 'right':
    case 'move': {
      const t = readTarget(rest);
      if (!t) return null;
      // "click 10 20 right" is a right click; "click 10 20 x2" a double click.
      const tail = t.rest.trim().toLowerCase();
      if (verb === 'click' && /^right\b/.test(tail)) return { verb: 'right', target: t.target };
      if (verb === 'click' && /^(x2|double)\b/.test(tail)) return { verb: 'double', target: t.target };
      return { verb, target: t.target };
    }
    case 'drag': {
      const a = readTarget(rest);
      const b = a ? readTarget(a.rest) : null;
      return a && b ? { verb: 'drag', from: a.target, to: b.target } : null;
    }
    case 'scroll': {
      const t = readTarget(rest);
      const after = (t ? t.rest : rest).trim().toLowerCase();
      const d = /^(up|down|left|right)\b\s*(\d+)?/.exec(after);
      if (!d) return null;
      const amount = Math.max(1, Math.min(20, d[2] ? Number(d[2]) : 3));
      return { verb: 'scroll', target: t ? t.target : null, dir: d[1] as ScrollDir, amount };
    }
    case 'type': {
      const t = /^#\d/.test(rest.trim()) ? readTarget(rest) : null;
      const text = parseText(t ? t.rest : rest);
      return text.length ? { verb: 'type', text, target: t ? t.target : null } : null;
    }
    case 'key':
    case 'press':
    case 'hotkey': {
      const keys = parseKeys(parseText(rest));
      return keys ? { verb: 'key', keys } : null;
    }
    case 'open':
    case 'launch': {
      const target = parseText(rest).trim();
      return target ? { verb: 'open', target } : null;
    }
    case 'wait': {
      const n = /^(\d+(?:\.\d+)?)\s*(ms|s)?/.exec(rest.trim());
      if (!n) return { verb: 'wait', ms: 500 };
      const ms = n[2] === 's' ? Number(n[1]) * 1000 : Number(n[1]);
      return { verb: 'wait', ms: Math.max(0, Math.min(5000, Math.round(ms))) };
    }
    case 'say':
    case 'ask':
    case 'done':
      return { verb, text: parseText(rest).trim() };
    default:
      return null;
  }
}

/** Splits streamed text into complete lines as they arrive. */
export class LineSplitter {
  private buf = '';
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r?\n/);
    this.buf = parts.pop() ?? '';
    return parts;
  }
  end(): string[] {
    const last = this.buf;
    this.buf = '';
    return last.trim() ? [last] : [];
  }
}

const KEY_LABEL: Record<string, string> = {
  ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', win: 'Win', enter: 'Enter', tab: 'Tab', esc: 'Esc', backspace: 'Backspace',
  delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'Page Up', pagedown: 'Page Down', up: '↑',
  down: '↓', left: '←', right: '→', space: 'Space', plus: '+', minus: '−',
};

export function keyLabel(keys: string[]): string {
  return keys.map((k) => KEY_LABEL[k] ?? (k.length === 1 ? k.toUpperCase() : k.toUpperCase())).join('+');
}

function quote(s: string, max = 48): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return `“${one.length > max ? `${one.slice(0, max - 1)}…` : one}”`;
}

/** Plain words for the activity list. `name` is the element's name when known. */
export function describe(cmd: Command, name?: string): string {
  const where = (t: Target) => (name ? quote(name, 40) : t.kind === 'el' ? `item #${t.i}` : `${t.x}, ${t.y}`);
  switch (cmd.verb) {
    case 'click':
      return `Click ${where(cmd.target)}`;
    case 'double':
      return `Double-click ${where(cmd.target)}`;
    case 'right':
      return `Right-click ${where(cmd.target)}`;
    case 'move':
      return `Point at ${where(cmd.target)}`;
    case 'drag':
      return 'Drag';
    case 'scroll':
      return `Scroll ${cmd.dir}`;
    case 'type':
      return `Type ${quote(cmd.text)}`;
    case 'key':
      return `Press ${keyLabel(cmd.keys)}`;
    case 'open':
      return cmd.target === 'calc' ? 'Open Calculator' : `Open ${cmd.target}`;
    case 'wait':
      return `Wait ${(cmd.ms / 1000).toFixed(1)} s`;
    case 'say':
      return cmd.text;
    case 'ask':
      return `Question: ${cmd.text}`;
    case 'done':
      return cmd.text || 'Done';
  }
}
