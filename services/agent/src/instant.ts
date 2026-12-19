import { parseKeys, parseLine, parseText, type Command } from './commands.ts';

/**
 * Requests simple enough to run at once, with no AI call: "scroll down", "new tab",
 * "press ctrl+s", "open notepad", "type hello". Anything else returns null and goes to the model.
 */
const PHRASES: [RegExp, string[]][] = [
  [/^(go )?back$/, ['alt', 'left']],
  [/^(go )?forward$/, ['alt', 'right']],
  [/^(open a )?new tab$/, ['ctrl', 't']],
  [/^close (this |the )?tab$/, ['ctrl', 'w']],
  [/^(next|switch) tab$/, ['ctrl', 'tab']],
  [/^(previous|prev|last) tab$/, ['ctrl', 'shift', 'tab']],
  [/^reopen (the )?(closed )?tab$/, ['ctrl', 'shift', 't']],
  [/^(refresh|reload)( (the )?page)?$/, ['f5']],
  [/^copy( (that|this|it))?$/, ['ctrl', 'c']],
  [/^paste( (that|this|it))?$/, ['ctrl', 'v']],
  [/^cut( (that|this|it))?$/, ['ctrl', 'x']],
  [/^undo( (that|this|it))?$/, ['ctrl', 'z']],
  [/^redo$/, ['ctrl', 'y']],
  [/^save( (the )?(file|it|this))?$/, ['ctrl', 's']],
  [/^select all$/, ['ctrl', 'a']],
  [/^(find|search) (on|in) (the )?page$/, ['ctrl', 'f']],
  [/^zoom in$/, ['ctrl', 'plus']],
  [/^zoom out$/, ['ctrl', 'minus']],
  [/^(reset zoom|actual size)$/, ['ctrl', '0']],
  [/^(switch (app|apps|window|windows)|alt tab)$/, ['alt', 'tab']],
  [/^(show (the )?desktop|minimi[sz]e (all|everything))$/, ['win', 'd']],
  [/^minimi[sz]e( (this|the) window)?$/, ['win', 'down']],
  [/^maximi[sz]e( (this|the) window)?$/, ['win', 'up']],
  [/^(open )?(the )?start( menu)?$/, ['win']],
  [/^(take a )?screenshot$/, ['win', 'shift', 's']],
  [/^(lock( (the )?(screen|computer|pc))?)$/, ['win', 'l']],
  [/^(open )?(file )?explorer$/, ['win', 'e']],
  [/^(open )?(windows )?settings$/, ['win', 'i']],
];

export function instantCommands(task: string): Command[] | null {
  const raw = task.trim();
  const t = raw.toLowerCase().replace(/[.!]+$/, '').replace(/^(please |can you |could you )/, '').trim();
  if (!t) return null;

  // Windows dictation can add punctuation or split a program name.
  if (/^(open|start|launch) (the )?(windows )?calculator$/.test(t)) return [{ verb: 'open', target: 'calc' }];
  if (/^(open|start|launch) (the )?note ?pad$/.test(t)) return [{ verb: 'open', target: /notepad$/i.exec(raw)?.[0] ?? 'notepad' }];

  for (const [re, keys] of PHRASES) if (re.test(t)) return [{ verb: 'key', keys }];

  const scroll = /^scroll( (up|down|left|right))?( (a lot|a little|\d+))?$/.exec(t);
  if (scroll) {
    const amount = scroll[4] === 'a lot' ? 10 : scroll[4] === 'a little' ? 1 : scroll[4] ? Number(scroll[4]) : 5;
    return [{ verb: 'scroll', target: null, dir: (scroll[2] ?? 'down') as 'up' | 'down' | 'left' | 'right', amount: Math.min(20, amount) }];
  }
  if (/^(page down)$/.test(t)) return [{ verb: 'key', keys: ['pagedown'] }];
  if (/^(page up)$/.test(t)) return [{ verb: 'key', keys: ['pageup'] }];

  const press = /^(press|hit|key)\s+(.+)$/.exec(t);
  if (press) {
    const keys = parseKeys(press[2]!.replace(/\b(and|then)\b/g, ' '));
    return keys ? [{ verb: 'key', keys }] : null;
  }

  // Keep the original case for what is typed and opened.
  // "type hello" or 'type "hello in notepad"' (quoted) is typed as is; "type hello in notepad" is a task.
  const type = /^(type|write)\s+(.+)$/is.exec(raw);
  if (type) {
    const body = type[2]!.trim();
    const quoted = /^["“'].*["”']$/s.test(body);
    const plain = !/\b(in|into|on|at|to|and|then|email|message|letter|essay|story|summary|reply|post|poem|report|about)\b/i.test(body);
    return quoted || plain ? [{ verb: 'type', text: parseText(body), target: null }] : null;
  }

  const open = /^(open|launch|start|run)\s+(.+)$/i.exec(raw);
  if (open) {
    const what = parseText(open[2]!).trim();
    // "open notepad and write…" is a task for the model.
    if (/^(https?:\/\/\S+|mailto:\S+|[\w .&+()'-]{1,40})$/i.test(what) && !/\b(and|then|to|with)\b/i.test(what)) {
      return [{ verb: 'open', target: what }];
    }
    return null;
  }

  const go = /^(go to|visit)\s+(\S+\.\S+)$/i.exec(raw);
  if (go) return [{ verb: 'open', target: /^https?:\/\//i.test(go[2]!) ? go[2]! : `https://${go[2]!}` }];

  // A raw command line typed by the user ("click 400 300", "key ctrl+s").
  const direct = parseLine(raw);
  if (direct && !['say', 'ask', 'done'].includes(direct.verb)) return [direct];
  return null;
}
