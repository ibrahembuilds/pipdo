import type { Command, Target } from './commands.ts';
import { describe, keyLabel } from './commands.ts';
import type { PointInfo, WindowInfo } from './helper.ts';
import { ROLE_WORD } from './prompt.ts';
import type { ShownElement } from './prompt.ts';

/**
 * Steps of a finished task, saved so they can be done again without an AI.
 *
 * A step names the app and the control it used ("Save" in Notepad), never a place on the screen,
 * so it still works when the window moved. Before each step the control is looked up again. When it
 * is not there, nothing is clicked: the AI takes over, or the task stops and says what was missing.
 */

/** A control by its kind and name. nth counts controls that share both, from 0; of is how many there were, when more than one. */
export interface SavedTarget {
  role: string;
  name: string;
  nth: number;
  of?: number;
}

/** The control the keyboard was in, for a step that does not name one. */
export interface SavedField {
  role: string;
  name: string;
}

export type SavedStep = {
  /** The app in front (its process), and its window's title when the step ran. */
  app: string;
  title: string;
} & (
  | { do: 'click' | 'double' | 'right' | 'move'; target: SavedTarget }
  /** empty: the field had no text yet, so typing into one that has some would join the two. */
  | { do: 'type'; text: string; target: SavedTarget | null; empty?: true; in?: SavedField }
  | { do: 'key'; keys: string[]; in?: SavedField }
  | { do: 'scroll'; target: SavedTarget | null; dir: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { do: 'open'; what: string }
  | { do: 'wait'; ms: number }
);

export interface SavedTask {
  steps: SavedStep[];
  /** The app and window in front when it was done, seen after the last step; null when it did not look again. */
  endApp: string | null;
  endTitle: string | null;
}

export const SAVED_MAX = 60;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Counters, dates and "unsaved" marks change on their own: "(3) Inbox" and "*notes" are still the same page. */
export const plainName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/ and \d+ more pages?\b/g, '')
    .replace(/[\d.,:/-]*\d[\d.,:/-]*/g, '#')
    .replace(/[*●•()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export const sameTitle = (a: string, b: string) => plainName(a) === plainName(b);

/** How to find this control again, or null when it has no name to look for. */
export function targetOf(e: ShownElement, all: Iterable<ShownElement>): SavedTarget | null {
  const alike = [...all].filter((x) => x.role === e.role && x.name === e.name);
  // A control without a name is only recognisable when it is the only one of its kind.
  if (!e.name.trim() && alike.length !== 1) return null;
  const nth = Math.max(0, alike.findIndex((x) => x.i === e.i));
  return { role: e.role, name: e.name, nth, ...(alike.length > 1 ? { of: alike.length } : {}) };
}

/** The control a saved step used, in what is on screen now. Null when it is not there, or not clearly the same one. */
export function findTarget(t: SavedTarget, all: Iterable<ShownElement>): ShownElement | null {
  const usable = (x: ShownElement | undefined) => (x && !x.disabled ? x : null);
  const kind = [...all].filter((x) => x.role === t.role);
  if (!t.name.trim()) {
    const unnamed = kind.filter((x) => !x.name.trim());
    return unnamed.length === 1 ? usable(unnamed[0]) : null;
  }
  const exact = kind.filter((x) => x.name === t.name);
  // One row more or less, and the third “Edit” belongs to something else.
  if (exact.length) return exact.length === (t.of ?? 1) ? usable(exact[t.nth]) : null;
  // "Inbox (3)" is "Inbox (12)" tomorrow, but only when nothing else could be meant.
  const close = kind.filter((x) => plainName(x.name) === plainName(t.name) && /\p{L}/u.test(plainName(t.name)));
  return close.length === 1 ? usable(close[0]) : null;
}

/** Why findTarget found nothing, in words for the person who saved it. */
export function whyNotFound(t: SavedTarget, all: Iterable<ShownElement>): string {
  const what = `“${t.name.trim().slice(0, 60) || (ROLE_WORD[t.role] ?? t.role)}”`;
  const exact = [...all].filter((x) => x.role === t.role && x.name === t.name);
  if (!exact.length || !t.name.trim()) return `${what} is not there`;
  if (exact.length !== (t.of ?? 1)) return `there ${exact.length === 1 ? 'is' : 'are'} now ${exact.length} ${what}, not ${t.of ?? 1}, so it can’t tell which one`;
  return `${what} can’t be used right now`;
}

const PRESSED = /^(enter|space)$/;
const BUTTONS = /^(button|splitbutton|menuitem|hyperlink|checkbox|radiobutton|listitem|treeitem|tabitem)$/;

/** Note where the keyboard was, when the step depends on it: text, or Enter on a button. */
export function withField(s: SavedStep, p: PointInfo | null | undefined): SavedStep {
  if (!p || p.unknown) return s;
  const name = (p.name ?? '').trim();
  const at = name && p.role ? { role: p.role, name } : null;
  if (s.do === 'type') return { ...s, ...(p.filled === false ? { empty: true as const } : {}), ...(!s.target && at && /^(edit|combobox)$/.test(at.role) ? { in: at } : {}) };
  if (s.do === 'key' && s.keys.length === 1 && PRESSED.test(s.keys[0]!) && at && BUTTONS.test(at.role)) return { ...s, in: at };
  return s;
}

/** What is different about the control with the keyboard now, or null when the step still fits. */
export function wrongField(s: SavedStep, p: PointInfo | null | undefined): string | null {
  if (s.do !== 'type' && s.do !== 'key') return null;
  if (s.in) {
    if (!p || p.unknown) return `Windows did not say whether “${s.in.name.slice(0, 60)}” is selected`;
    if (p.role !== s.in.role || plainName(p.name ?? '') !== plainName(s.in.name)) return `${p.name?.trim() ? `“${p.name.trim().slice(0, 60)}”` : 'something else'} is selected, not “${s.in.name.slice(0, 60)}”`;
  }
  if (s.do === 'type' && s.empty && p?.filled) return `${p.name?.trim() ? `“${p.name.trim().slice(0, 60)}”` : 'the field'} already has text in it`;
  return null;
}

/** The step to save for a command that just worked, or why it cannot be repeated. */
export function stepFor(cmd: Command, at: { app: string; title: string }, el: ShownElement | null, all: Iterable<ShownElement>): SavedStep | { cannot: string } | null {
  const where = { app: at.app, title: at.title };
  const named = (): SavedTarget | null => (el ? targetOf(el, all) : null);
  const NO_NAME = 'it clicked a spot that has no name Pipdo could find again';
  switch (cmd.verb) {
    case 'click':
    case 'double':
    case 'right':
    case 'move': {
      const target = named();
      return target ? { ...where, do: cmd.verb, target } : { cannot: NO_NAME };
    }
    case 'type': {
      const target = cmd.target ? named() : null;
      return cmd.target && !target ? { cannot: NO_NAME } : { ...where, do: 'type', text: cmd.text, target };
    }
    case 'scroll': {
      const target = cmd.target ? named() : null;
      return cmd.target && !target ? { cannot: NO_NAME } : { ...where, do: 'scroll', target, dir: cmd.dir, amount: cmd.amount };
    }
    case 'key':
      return { ...where, do: 'key', keys: cmd.keys };
    case 'open':
      return { ...where, do: 'open', what: cmd.target };
    case 'wait':
      return { ...where, do: 'wait', ms: cmd.ms };
    case 'drag':
      return { cannot: 'it dragged something, and that depends on where things are' };
    default:
      return null;
  }
}

/** The command for a saved step, once its control was found. */
export function commandFor(s: SavedStep, el: ShownElement | null): Command {
  const t: Target | null = el ? { kind: 'el', i: el.i } : null;
  switch (s.do) {
    case 'type':
      return { verb: 'type', text: s.text, target: t };
    case 'scroll':
      return { verb: 'scroll', target: t, dir: s.dir, amount: s.amount };
    case 'key':
      return { verb: 'key', keys: s.keys };
    case 'open':
      return { verb: 'open', target: s.what };
    case 'wait':
      return { verb: 'wait', ms: s.ms };
    default:
      return { verb: s.do, target: t ?? { kind: 'el', i: -1 } };
  }
}

export const needsTarget = (s: SavedStep): SavedTarget | null => ('target' in s ? s.target : null);

/** "Click “Save” in Notepad", for the list you check before you save. Typed text is shown whole. */
export function sayStep(s: SavedStep): string {
  const t = needsTarget(s);
  const name = t ? t.name.trim() || `the ${ROLE_WORD[t.role] ?? t.role}` : undefined;
  if (s.do === 'open') return describe(commandFor(s, null));
  if (s.do === 'type') return `Type “${s.text}”${name ? ` into ${t?.name.trim() ? `“${name}”` : name}` : ''}`;
  if (s.do === 'key') return `Press ${keyLabel(s.keys)}`;
  return describe(commandFor(s, null), name);
}

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** The answer changes from day to day, so the AI has to read the screen each time. */
const CHANGES = /\b(today('s)?|tonight|tomorrow|yesterday|current|latest|newest|most recent|recent|last|unread|new (e-?mails?|messages?|orders?|files?|leads?|invoices?)|this (week|month|morning)|summar\w+|reply|respond|answer|translate|rewrite|describe|analy[sz]e|compare|read|find out|decide|how (many|much)|tell me|which|what)\b/i;
/** Endings the AI adds to a file name or address you gave it. */
const ENDINGS = /^(txt|docx?|xlsx?|pptx?|pdf|png|jpe?g|csv|md|www|com|https?)$/;

/**
 * Whether doing exactly the same again is the right thing, or the AI should look each time.
 * Null when the saved steps fit; otherwise the reason, in words you can check.
 */
export function whyFresh(task: string, saved: SavedTask): string | null {
  const said = words(task);
  const typed = saved.steps.filter((s) => s.do === 'type').map((s) => (s.do === 'type' ? s.text : ''));
  const own = typed.find((t) => [...words(t)].some((w) => !said.has(w) && !ENDINGS.test(w)));
  if (own !== undefined) return 'The AI wrote some of the text itself. The saved steps would type the same text every time.';
  const m = CHANGES.exec(task);
  if (m) return `“${m[0]}” can mean something different each time.`;
  // Rows, links and files are what the screen showed that day; buttons and menus are part of the app.
  const item = saved.steps.map(needsTarget).find((t) => t && /^(listitem|dataitem|treeitem|hyperlink)$/.test(t.role) && t.name.trim() && ![...words(t.name)].some((w) => w.length > 2 && said.has(w)));
  const row = saved.steps.map(needsTarget).find((t) => (t?.of ?? 1) > 2);
  if (row) return `It used number ${row.nth + 1} of ${row.of} “${row.name.slice(0, 60)}”. The saved steps would use the same number every time.`;
  if (item) return `It picked “${item.name.slice(0, 60)}” from what was on the screen. The saved steps would pick the same one every time.`;
  return null;
}

/** Read steps back from disk. Anything unexpected drops the whole set: half a task is worse than none. */
export function readSaved(raw: unknown): SavedTask | null {
  const r = raw as { steps?: unknown } | null;
  if (!r || !Array.isArray(r.steps) || !r.steps.length || r.steps.length > SAVED_MAX) return null;
  const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
  const target = (v: unknown): boolean => {
    const t = v as SavedTarget | null;
    return !!t && str(t.role, 40) && str(t.name, 200) && Number.isInteger(t.nth) && t.nth >= 0 && (t.of === undefined || (Number.isInteger(t.of) && t.of > t.nth));
  };
  const field = (v: unknown): { in?: SavedField } | null => {
    const f = v as SavedField | undefined;
    if (f === undefined) return {};
    return f && str(f.role, 40) && str(f.name, 200) ? { in: { role: f.role, name: f.name } } : null;
  };
  const steps: SavedStep[] = [];
  for (const x of r.steps as Record<string, unknown>[]) {
    if (!x || !str(x.app, 120) || !str(x.title, 400)) return null;
    const at = { app: x.app, title: x.title };
    const inside = field(x.in);
    if (!inside) return null;
    if ((x.do === 'click' || x.do === 'double' || x.do === 'right' || x.do === 'move') && target(x.target)) steps.push({ ...at, do: x.do, target: x.target as SavedTarget });
    else if (x.do === 'type' && str(x.text, 5000) && x.text && (x.target === null || target(x.target))) steps.push({ ...at, do: 'type', text: x.text, target: x.target as SavedTarget | null, ...(x.empty === true ? { empty: true as const } : {}), ...inside });
    else if (x.do === 'key' && Array.isArray(x.keys) && x.keys.length && x.keys.every((k) => str(k, 20))) steps.push({ ...at, do: 'key', keys: x.keys as string[], ...inside });
    else if (x.do === 'scroll' && (x.target === null || target(x.target)) && /^(up|down|left|right)$/.test(String(x.dir)) && typeof x.amount === 'number' && x.amount >= 1 && x.amount <= 20) steps.push({ ...at, do: 'scroll', target: x.target as SavedTarget | null, dir: x.dir as 'up', amount: x.amount });
    else if (x.do === 'open' && str(x.what, 2000) && x.what) steps.push({ ...at, do: 'open', what: x.what });
    else if (x.do === 'wait' && typeof x.ms === 'number' && x.ms >= 0 && x.ms <= 5000) steps.push({ ...at, do: 'wait', ms: x.ms });
    else return null;
  }
  const end = r as { endApp?: unknown; endTitle?: unknown };
  return { steps, endApp: str(end.endApp, 120) ? end.endApp : null, endTitle: str(end.endTitle, 400) ? end.endTitle : null };
}

/** The open window a saved step belongs to: the one with the same title, else the only one of that app. */
export function windowFor(s: { app: string; title: string }, wins: WindowInfo[]): WindowInfo | null {
  const mine = wins.filter((w) => same(w.process, s.app));
  return mine.find((w) => sameTitle(w.title, s.title)) ?? (mine.length === 1 ? (mine[0] ?? null) : null);
}

/** Text and keys go to whatever window is in front, so the window has to be the same one, not just the same app. */
export function rightPlace(s: SavedStep, first: boolean, w: WindowInfo | null): boolean {
  if (!w || !same(w.process, s.app)) return false;
  return first || s.do === 'type' || s.do === 'key' ? sameTitle(w.title, s.title) : true;
}
