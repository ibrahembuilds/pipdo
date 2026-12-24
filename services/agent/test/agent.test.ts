import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { runAgent, type AgentEvent, type HelperLike } from '../src/agent.ts';
import type { Brain, Shot, TurnOutput } from '../src/brains.ts';
import type { Capture, HelperEvent, PointInfo, UiElement, WindowInfo } from '../src/helper.ts';

const NOTEPAD: WindowInfo = { hwnd: 42, title: 'Untitled - Notepad', pid: 7, process: 'Notepad', exe: 'C:\\Windows\\notepad.exe', x: 0, y: 0, w: 1366, h: 768, minimized: false };

/** A pretend screen: records what the agent did, answers like the real helper. */
class FakeHelper extends EventEmitter implements HelperLike {
  log: string[] = [];
  front: WindowInfo | null = NOTEPAD;
  under: PointInfo = { role: 'button', name: 'OK' };
  focusedEl: PointInfo = { role: 'edit', name: 'Text editor' };
  els: UiElement[] = [
    { i: 1, role: 'button', name: 'Save', x: 100, y: 100, w: 60, h: 30 },
    { i: 2, role: 'edit', name: 'Text editor', x: 0, y: 60, w: 1366, h: 700, focus: true },
  ];
  confirmAnswer = true;

  async capture(): Promise<Capture> {
    return { image: 'AAAA', mime: 'image/jpeg', w: 1366, h: 768, x: 0, y: 0, screenW: 1366, screenH: 768, screen: 0, cursorX: 10, cursorY: 10, ms: 5, window: this.front };
  }
  async elements() {
    return { elements: this.els, partial: false, window: this.front };
  }
  async windows() {
    return this.front ? [this.front] : [];
  }
  async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (cmd === 'foreground') return { window: this.front } as T;
    if (cmd === 'fromPoint') return this.under as T;
    if (cmd === 'focused') return this.focusedEl as T;
    if (cmd === 'element') {
      const e = this.els.find((x) => x.i === args.i);
      return (e ? { exists: true, name: e.name, x: e.x, y: e.y, w: e.w, h: e.h } : { exists: false }) as T;
    }
    if (cmd === 'open') {
      this.log.push(`open ${String(args.target)}`);
      this.front = { ...NOTEPAD, hwnd: 99 };
      return { how: 'start-menu', name: String(args.target) } as T;
    }
    this.log.push(`${cmd} ${JSON.stringify(args)}`);
    return {} as T;
  }
  async pill() {
    return {};
  }
  async confirm(text: string) {
    this.log.push(`confirm ${text}`);
    return { allow: this.confirmAnswer, by: 'button' };
  }
  async arm(on: boolean) {
    this.log.push(`arm ${on}`);
    return {};
  }
  fire(e: HelperEvent) {
    this.emit('event', e);
  }
}

/** A pretend AI that streams scripted replies, one per step. */
class FakeBrain implements Brain {
  readonly id = 'fake';
  readonly model = 'test';
  readonly stateful = true;
  seen: string[] = [];
  extras: number[] = [];
  private replies: string[];
  constructor(replies: string[]) {
    this.replies = replies;
  }
  async turn(text: string, _shot: Shot, onText: (c: string) => void, signal: AbortSignal, extra?: Shot[]): Promise<TurnOutput> {
    this.seen.push(text);
    this.extras.push(extra?.length ?? 0);
    const r = this.replies.shift() ?? 'done "out of script"';
    for (const ch of r.match(/[\s\S]{1,7}/g) ?? []) {
      if (signal.aborted) throw new Error('Stopped.');
      onText(ch);
      await new Promise((res) => setTimeout(res, 1));
    }
    return { text: r, ms: 5 };
  }
  close() {}
}

const settle = { settleMs: 0 };

test('drives a task: clicks a listed element, types, finishes', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['click #1\ntype "hello"', 'done "Typed hello"']);
  const events: AgentEvent[] = [];
  const r = await runAgent({ task: 'type hello in notepad', mode: 'drive' }, { helper: h, brain, onEvent: (e) => events.push(e), ...settle });
  assert.equal(r.outcome, 'done');
  assert.equal(r.summary, 'Typed hello');
  assert.equal(r.turns, 2);
  assert.ok(h.log.some((l) => l.startsWith('click {"x":130,"y":115')), h.log.join('\n'));
  assert.ok(h.log.includes('type {"text":"hello"}'));
  assert.deepEqual([h.log[0], h.log.at(-1)], ['arm true', 'arm false']);
  assert.match(brain.seen[0]!, /#1 button "Save" at 130 115/);
  assert.match(brain.seen[1]!, /click #1: done/);
  assert.ok(events.some((e) => e.type === 'step' && e.text === 'Click “Save”' && e.status === 'done'));
});

test('asks before a risky click and respects no', async () => {
  const h = new FakeHelper();
  h.under = { role: 'button', name: 'Send' };
  h.confirmAnswer = false;
  const brain = new FakeBrain(['click 500 500', 'done "Did not send"']);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.ok(h.log.includes('confirm Click “Send”?'));
  assert.ok(!h.log.some((l) => l.startsWith('click ')), 'must not click after no');
  assert.match(brain.seen[1]!, /click 500 500: declined \(you said no\)/);
  assert.equal(r.outcome, 'done');
});

test('never types into a password field', async () => {
  const h = new FakeHelper();
  h.focusedEl = { role: 'edit', name: 'Password', password: true };
  const brain = new FakeBrain(['type "hunter2"', 'done "x"']);
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.ok(!h.log.some((l) => l.startsWith('type ')));
  assert.match(brain.seen[1]!, /blocked \(I never type into password fields/);
});

test('if another window comes to the front, it looks again before acting', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['click 10 10\nclick 20 20', 'done "ok"']);
  const orig = h.call.bind(h);
  let first = true;
  h.call = async <T,>(cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'foreground' && first) {
      first = false;
      return { window: { ...NOTEPAD, hwnd: 7 } } as T;
    }
    return orig<T>(cmd, args);
  };
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.ok(!h.log.some((l) => l.startsWith('click {"x":10')));
  assert.match(brain.seen[1]!, /front window changed/);
});

test('Esc Esc stops it mid-task', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['wait 3000\nclick 1 1']);
  setTimeout(() => h.fire({ event: 'stop', by: 'esc' }), 40);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'stopped');
  assert.ok(!h.log.some((l) => l.startsWith('click ')));
  assert.equal(h.log.at(-1), 'arm false');
});

test('moving your own mouse takes over', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['wait 3000']);
  setTimeout(() => h.fire({ event: 'takeover', by: 'mouse' }), 40);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'takeover');
});

test('watch mode shows targets and touches nothing', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['click #1\ntype "x"']);
  const r = await runAgent({ task: 'x', mode: 'watch' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'shown');
  assert.ok(h.log.some((l) => l.startsWith('ring ')));
  assert.ok(!h.log.some((l) => /^(click|type|key|arm true)/.test(l)), h.log.join('\n'));
});

test('simple requests run with no AI at all', async () => {
  const h = new FakeHelper();
  const r = await runAgent({ task: 'new tab', mode: 'drive' }, { helper: h, brain: null, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(h.log.includes('key {"keys":["ctrl","t"]}'));
});

test('a reply with no commands is retried, then fails clearly', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['I think we should click save.', 'Sure!', 'Okay.']);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'failed');
  assert.match(brain.seen[1]!, /no commands/);
});

test('you can see where it goes: the pointer glides and is labelled with what it will do', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['click #1\ndone "ok"']);
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  const click = h.log.find((l) => l.startsWith('click '));
  assert.ok(click, h.log.join('\n'));
  const args = JSON.parse(click.slice(6)) as { glideMs: number; label: string };
  assert.equal(args.label, 'Clicking “Save”');
  assert.ok(args.glideMs >= 200, 'slow enough to follow');
});

test('it asks you, waits for the answer on the screen, and goes on with it', async () => {
  const h = new FakeHelper();
  const events: AgentEvent[] = [];
  const realCall = h.call.bind(h);
  h.call = async <T,>(cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === 'question') setTimeout(() => h.fire({ event: 'answer', text: 'Use the blue one', by: 'send' }), 30);
    return realCall<T>(cmd, args);
  };
  const brain = new FakeBrain(['ask "Which color?"\nclick #1', 'done "Picked blue"']);
  const r = await runAgent({ task: 'pick a color', mode: 'drive', speak: true }, { helper: h, brain, onEvent: (e) => events.push(e), ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(h.log.includes('question {"text":"Which color?","speak":true,"timeoutMs":180000}'), h.log.join('\n'));
  assert.ok(!h.log.some((l) => l.startsWith('click ')), 'what came after the question waits for a new look');
  assert.match(brain.seen[1]!, /The user answered: “Use the blue one”/);
  assert.ok(events.some((e) => e.type === 'question' && e.text === 'Which color?'));
  assert.ok(events.some((e) => e.type === 'answer' && e.text === 'Use the blue one'));
});

test('an answer typed in the app works too, and closes the box on the screen', async () => {
  const h = new FakeHelper();
  const steering: string[] = [];
  const brain = new FakeBrain(['ask "Which file?"', 'done "ok"']);
  // Answer once the question is up (a fixed delay raced the first turn when the whole suite ran at once).
  const onEvent = (e: AgentEvent) => {
    if (e.type === 'question') setTimeout(() => steering.push('report.txt'), 30);
  };
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent, steering, ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(h.log.includes('closeTalk {"by":"app"}'), h.log.join('\n'));
  assert.match(brain.seen[1]!, /answered: “report.txt”/);
});

test('moving your mouse pauses it; after Resume it looks again before acting', async () => {
  const h = new FakeHelper();
  const events: AgentEvent[] = [];
  const brain = new FakeBrain(['wait 120\nclick #1', 'done "ok"']);
  setTimeout(() => h.fire({ event: 'pause', by: 'mouse' }), 30);
  setTimeout(() => {
    assert.ok(!h.log.some((l) => l.startsWith('click ')), 'nothing happens while paused');
    h.fire({ event: 'resume', by: 'button' });
  }, 400);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: (e) => events.push(e), ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(!h.log.some((l) => l.startsWith('click ')), 'the old click was dropped for a new look');
  assert.ok(events.some((e) => e.type === 'step' && e.status === 'skipped' && /paused/.test(e.note ?? '')));
  assert.ok(events.some((e) => e.type === 'pause' && e.on) && events.some((e) => e.type === 'pause' && !e.on));
});

test('what you tell it on the screen reaches the next step', async () => {
  const h = new FakeHelper();
  const events: AgentEvent[] = [];
  const brain = new FakeBrain(['wait 200', 'done "ok"']);
  setTimeout(() => {
    h.fire({ event: 'talk', open: true });
    h.fire({ event: 'note', text: 'save it as draft.txt' });
    h.fire({ event: 'talk', open: false });
  }, 30);
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: (e) => events.push(e), ...settle });
  assert.match(brain.seen[1]!, /The user says: save it as draft.txt/);
  assert.ok(events.some((e) => e.type === 'heard' && e.text === 'save it as draft.txt'));
});

test('examples you attach are shown to the AI', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['wait 10', 'done "ok"']);
  const examples = [
    { name: 'letter.txt', kind: 'text' as const, data: 'Dear team, thank you.' },
    { name: 'layout.png', kind: 'image' as const, data: 'iVBORw0KGgo=', mime: 'image/png' as const },
  ];
  await runAgent({ task: 'write a note like this', mode: 'drive', examples }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.match(brain.seen[0]!, /Dear team, thank you\./);
  assert.match(brain.seen[0]!, /"layout.png": picture 2/);
  assert.deepEqual(brain.extras, [1, 0], 'pictures go with the first step of a session that keeps them');
});

test('Ask blocks app launches and input even when the task exactly matches a local command', async () => {
  const h = new FakeHelper();
  let restored = false;
  const brain = new FakeBrain(['open calc\nclick #1\ntype "do not type"\nkey ctrl+s\ndone "You are editing a document."']);
  const r = await runAgent({ task: 'Open Calculator', mode: 'ask' }, {
    helper: h, brain, onEvent: () => {}, ...settle, showApp: async () => { restored = true; },
  });
  assert.equal(r.summary, 'You are editing a document.');
  assert.ok(restored);
  assert.match(brain.seen[0]!, /ASK MODE/);
  assert.ok(!h.log.some(l => /^(open|click|type|key|ring|arm true)/.test(l)), h.log.join('\n'));
});

test('Ask retries an action-only reply once and never acts', async () => {
  const h = new FakeHelper();
  const brain = new FakeBrain(['click #1', 'open calc']);
  const r = await runAgent({ task: 'what is open?', mode: 'ask' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'failed');
  assert.equal(brain.seen.length, 2);
  assert.ok(!h.log.some(l => /^(open|click|type|key|ring|arm true)/.test(l)));
});

test('a simple launch skips screenshots and model calls', async () => {
  const h = new FakeHelper();
  h.capture = async () => { throw new Error('unexpected capture'); };
  const r = await runAgent({ task: 'open calculator', mode: 'drive' }, { helper: h, brain: null, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(h.log.includes('open calc'));
});

test('the same blocked input cannot burn through the turn budget', async () => {
  const h = new FakeHelper();
  h.focusedEl = { role: 'edit', password: true };
  const brain = new FakeBrain(['type "x"', 'type "x"']);
  const r = await runAgent({ task: 'fill in this form', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'failed');
  assert.equal(brain.seen.length, 2);
  assert.match(brain.seen[1]!, /Do not repeat/);
  assert.ok(!h.log.some(l => l.startsWith('type ')));
});

test('does not ask to approve the same declined action twice in one window', async () => {
  const h = new FakeHelper();
  h.under = { role: 'button', name: 'Send' };
  h.confirmAnswer = false;
  const brain = new FakeBrain(['click 500 500', 'click 500 500']);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'failed');
  assert.equal(h.log.filter(l => l.startsWith('confirm ')).length, 1);
  assert.ok(!h.log.some(l => l.startsWith('click ')));
});

/** The helper for background work: answers act/post commands, records captures of one window. */
class BackgroundHelper extends FakeHelper {
  answers: Record<string, Record<string, unknown>> = {};
  captured: unknown[] = [];
  override async capture(opts: { hwnd?: number } = {}): Promise<Capture> {
    this.captured.push(opts.hwnd);
    return super.capture();
  }
  override async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (cmd in this.answers) {
      this.log.push(`${cmd} ${JSON.stringify(args)}`);
      // The real helper marks every answer "ok"; whether the control took it is in "did".
      return { ...this.answers[cmd], ok: true } as T;
    }
    return super.call<T>(cmd, args);
  }
}

test('background: works inside the window through its controls, never the pointer', async () => {
  const h = new BackgroundHelper();
  h.answers = { act: { did: true, how: 'invoke' }, focusedIn: { role: 'edit', name: 'Text editor' } };
  const brain = new FakeBrain(['click #1\ntype #2 "hello"', 'done "Saved"']);
  let hidden = false;
  const r = await runAgent({ task: 'fill the form and press Save', mode: 'background' }, { helper: h, brain, onEvent: () => {}, hideApp: async () => void (hidden = true), ...settle });
  assert.equal(r.outcome, 'done', r.summary + '\n' + h.log.join('\n'));
  assert.equal(hidden, false, 'the app stays where it is');
  assert.deepEqual(h.captured, [42, 42], 'it pictures only the target window');
  assert.ok(h.log.includes('act {"i":1,"action":"click","hwnd":42}'), h.log.join('\n'));
  assert.ok(h.log.includes('act {"i":2,"action":"set","text":"hello","hwnd":42}'), h.log.join('\n'));
  assert.ok(!h.log.some((l) => /^(click|move|type|arm) /.test(l)), 'no pointer, no keyboard, no mouse hooks');
  assert.match(brain.seen[0]!, /BACKGROUND MODE/);
});

test('background: a step that needs the mouse ends the task with a clear way on', async () => {
  const h = new BackgroundHelper();
  h.answers = { act: { did: false, why: 'this control only answers to the mouse' }, postClick: { did: false, why: 'this app only takes clicks from the mouse' } };
  const brain = new FakeBrain(['click #1', 'click #1', 'done "never"']);
  const r = await runAgent({ task: 'press save', mode: 'background' }, { helper: h, brain, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'mouse');
  assert.match(r.summary, /needs the mouse/);
  assert.match(brain.seen[1]!, /needs the mouse/, 'the AI was told once before it gave up');
});

test('background: the AI saying it needs the mouse ends as mouse, not failed', async () => {
  const h = new BackgroundHelper();
  const r = await runAgent({ task: 'draw a circle', mode: 'background' }, { helper: h, brain: new FakeBrain(['done "Could not: needs the mouse to draw"']), onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'mouse');
});

test('background: never picks the app’s own window', async () => {
  const h = new BackgroundHelper();
  const ours: WindowInfo = { ...NOTEPAD, hwnd: 7, title: 'Pipdo', process: 'msedge' };
  h.windows = async () => [ours, NOTEPAD];
  await runAgent({ task: 'x', mode: 'background' }, { helper: h, brain: new FakeBrain(['done "ok"']), onEvent: () => {}, ownWindow: (w) => w.hwnd === 7, ...settle });
  assert.deepEqual(h.captured, [42]);
});

test('Pause from the app waits after the current step; Continue looks again', async () => {
  const h = new FakeHelper();
  const control = { paused: false };
  const events: AgentEvent[] = [];
  const brain = new FakeBrain(['wait 120\nclick #1', 'done "ok"']);
  setTimeout(() => h.fire({ event: 'pause', by: 'app' }), 30);
  // A pause by you never turns into a takeover, unlike a long mouse pause.
  setTimeout(() => {
    assert.ok(!h.log.some((l) => l.startsWith('click ')), 'nothing happens while paused');
    h.fire({ event: 'resume', by: 'app' });
  }, 400);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, control, onEvent: (e) => events.push(e), ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(events.some((e) => e.type === 'pause' && e.on && e.by === 'you'));
  assert.ok(events.some((e) => e.type === 'step' && e.status === 'skipped' && /paused/.test(e.note ?? '')));
});

test('a paused control holds the next step until it is cleared', async () => {
  const h = new FakeHelper();
  const control = { paused: true };
  setTimeout(() => {
    assert.ok(!h.log.some((l) => l.startsWith('click ')));
    control.paused = false;
  }, 300);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new FakeBrain(['click #1', 'done "ok"']), control, onEvent: () => {}, ...settle });
  assert.equal(r.outcome, 'done');
  assert.ok(h.log.some((l) => l.startsWith('click ')));
});

test('paused when the AI says it is done: the task stays open, and a note you add comes first', async () => {
  const h = new FakeHelper();
  const control = { paused: false };
  const steering: string[] = [];
  const brain = new FakeBrain(['wait 120\ndone "first answer"', 'done "with your note"']);
  let ended = false;
  setTimeout(() => (control.paused = true), 30);
  setTimeout(() => {
    assert.equal(ended, false, 'a paused task does not finish on its own');
    steering.push('also save a copy');
    control.paused = false;
  }, 450);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain, control, steering, onEvent: () => {}, ...settle });
  ended = true;
  assert.equal(r.outcome, 'done');
  assert.equal(r.summary, 'with your note');
  assert.match(brain.seen[1]!, /The user says: also save a copy/);
});

test('the ending says who stopped it', async () => {
  for (const [by, said] of [[undefined, 'Stopped by you.'], ['Claude Code', 'Stopped by Claude Code.']] as const) {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 40);
    const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: new FakeHelper(), brain: new FakeBrain(['wait 3000']), signal: ctl.signal, stoppedBy: () => by, onEvent: () => {}, ...settle });
    assert.equal(r.outcome, 'stopped');
    assert.equal(r.summary, said);
  }
});
