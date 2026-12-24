import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgent, type AgentEvent, type AgentRequest } from '../src/agent.ts';
import type { ShownElement } from '../src/prompt.ts';
import { findTarget, readSaved, sameTitle, sayStep, targetOf, whyFresh, whyNotFound, type SavedTask } from '../src/saved.ts';
import { Desk, el, quick, ScriptBrain, win } from './fakes.ts';

const shown = (i: number, role: string, name: string, more: Partial<ShownElement> = {}): ShownElement => ({ i, role, name, cx: 0, cy: 0, box: { x: 0, y: 0, w: 10, h: 10 }, ...more });

/** An app with an address field and a Save button; Save shows “Saved” in the title. */
function shop() {
  const app = win(1, 'shop', 'New order - Shop');
  const h = new Desk(win(9, 'explorer', 'Documents'), app);
  h.els.set(1, [el(1, 'edit', 'Customer'), el(2, 'button', 'Save'), el(3, 'button', 'Cancel')]);
  h.after = (cmd, a) => {
    if (cmd === 'open') h.front = app;
    if (cmd === 'click' && a.y === 95) app.title = 'Order saved - Shop';
  };
  return { h, app };
}
const SCRIPT = ['open "Shop"', 'type #1 "Ana Silva"\nclick #2', 'done "Saved the order for Ana Silva."'];
const TASK = 'open Shop, type Ana Silva as the customer and save';

async function learn(): Promise<SavedTask> {
  const { h } = shop();
  const r = await runAgent({ task: TASK, mode: 'drive' }, { helper: h, brain: new ScriptBrain(...SCRIPT), ...quick });
  assert.equal(r.outcome, 'done', r.summary);
  assert.equal(r.cannotRepeat, null);
  assert.ok(r.saved);
  return r.saved;
}
const again = (h: Desk, saved: SavedTask, more: Partial<Parameters<typeof runAgent>[1]> = {}, req: Partial<AgentRequest> = {}) =>
  runAgent({ task: TASK, mode: 'drive', saved, ...req }, { helper: h, brain: null, findMs: 60, ...quick, ...more });

test('a finished task is kept as steps that name controls, never places on the screen', async () => {
  const saved = await learn();
  assert.deepEqual(saved.steps.map(sayStep), ['Open Shop', 'Type “Ana Silva” into “Customer”', 'Click “Save”']);
  assert.deepEqual([saved.endApp, saved.endTitle], ['shop', 'Order saved - Shop']);
  assert.ok(!/"x"|"y"/.test(JSON.stringify(saved)));
  assert.equal(whyFresh(TASK, saved), null);
  assert.deepEqual(readSaved(JSON.parse(JSON.stringify(saved))), saved, 'survives being stored');
});

test('repeating does the same without an AI, wherever the controls are now', async () => {
  const saved = await learn();
  const { h } = shop();
  h.els.set(1, [el(1, 'button', 'New'), el(2, 'button', 'Save', { x: 700, y: 80 }), el(3, 'edit', 'Customer', { x: 300, y: 300 })]);
  let usage = 0;
  const r = await again(h, saved, { onUsage: () => usage++ });
  assert.equal(r.outcome, 'done', r.summary);
  assert.match(r.summary, /3 saved steps again. No AI used/);
  assert.equal(usage, 0);
  assert.deepEqual(h.did, ['open {"target":"Shop"}', 'click {"x":330,"y":315}', 'type {"text":"Ana Silva"}', 'click {"x":730,"y":95}']);
});

test('a control that is gone is never replaced by another one: it stops and says what is missing', async () => {
  const saved = await learn();
  const { h } = shop();
  h.els.set(1, [el(1, 'edit', 'Customer'), el(2, 'button', 'Submit order'), el(3, 'button', 'Cancel')]);
  const r = await again(h, saved);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.summary, 'Stopped after 2 of 3 steps: “Save” is not there.');
  assert.ok(!h.did.includes('click {"x":130,"y":95}'));
});

test('when a step no longer fits, the AI finishes from there and knows what was done', async () => {
  const saved = await learn();
  const { h, app } = shop();
  h.els.set(1, [el(1, 'edit', 'Customer'), el(2, 'button', 'Store'), el(3, 'button', 'Cancel')]);
  h.after = (cmd, a) => {
    if (cmd === 'open') h.front = app;
    if (cmd === 'click' && a.y === 95) app.title = 'Order saved - Shop';
  };
  const ai = new ScriptBrain('click #2', 'done "Saved."');
  const events: AgentEvent[] = [];
  let usage = 0;
  const r = await again(h, saved, { takeOver: () => ai, onEvent: (e) => events.push(e), onUsage: () => usage++ });
  assert.equal(r.outcome, 'done', r.summary);
  assert.match(ai.seen[0]!, /Task: open Shop/);
  assert.match(ai.seen[0]!, /Already done:\n1\. Open Shop\n2\. Type “Ana Silva” into “Customer”/);
  assert.match(ai.seen[0]!, /“Save” is not there/);
  assert.ok(events.some((e) => e.type === 'handover'));
  assert.equal(usage, 1);
  assert.deepEqual(r.saved?.steps.map(sayStep), ['Open Shop', 'Type “Ana Silva” into “Customer”', 'Click “Store”'], 'the corrected steps can be kept');
});

test('it waits for a page that is still loading', async () => {
  const saved = await learn();
  const { h } = shop();
  const full = h.els.get(1)!;
  h.els.set(1, []);
  setTimeout(() => h.els.set(1, full), 150);
  const r = await again(h, saved, { findMs: 3000 });
  assert.equal(r.outcome, 'done', r.summary);
});

test('another document of the same app is not touched', async () => {
  const note = win(1, 'Notepad', 'todo.txt - Notepad');
  const h = new Desk(note);
  const r1 = await runAgent({ task: 'type milk', mode: 'drive', examples: [{ name: 'x', kind: 'text', data: 'x' }] }, { helper: h, brain: new ScriptBrain('type "milk"', 'done "ok"'), ...quick });
  assert.ok(r1.saved);
  const other = new Desk(win(5, 'Notepad', 'diary.txt - Notepad'));
  const r = await again(other, r1.saved);
  assert.equal(r.outcome, 'failed');
  assert.match(r.summary, /“diary.txt - Notepad” is in front, not “todo.txt - Notepad”/);
  assert.deepEqual(other.did.filter((l) => l.startsWith('type')), []);
  // The right one is open behind it: bring it forward.
  const both = new Desk(win(5, 'Notepad', 'diary.txt - Notepad'), win(6, 'Notepad', '*todo.txt - Notepad'));
  const ok = await again(both, { ...r1.saved, endApp: null, endTitle: null });
  assert.equal(ok.outcome, 'done', ok.summary);
  assert.deepEqual(both.did, ['activate {"hwnd":6}', 'type {"text":"milk"}']);
});

test('an unexpected question at the end is noticed', async () => {
  const saved = await learn();
  const { h, app } = shop();
  h.after = (cmd, a) => {
    if (cmd === 'open') h.front = app;
    if (cmd === 'click' && a.y === 95) h.front = win(3, 'shop', 'Replace the order?');
  };
  const r = await again(h, saved);
  assert.equal(r.outcome, 'failed');
  assert.match(r.summary, /all steps ran, but it ended in “Replace the order\?”/);
});

test('sensitive steps still ask every time, and no means stop', async () => {
  const mail = () => {
    const h = new Desk(win(1, 'mail', 'Draft'));
    h.els.set(1, [el(1, 'button', 'Send')]);
    return h;
  };
  const first = await runAgent({ task: 'press send', mode: 'drive' }, { helper: mail(), brain: new ScriptBrain('click #1', 'done "Sent"'), ...quick });
  const h = mail();
  h.allow = false;
  const ai = new ScriptBrain('click #1');
  const r = await again(h, first.saved!, { takeOver: () => ai });
  assert.equal(r.outcome, 'stopped');
  assert.deepEqual(h.asked, ['Click “Send”?']);
  assert.deepEqual(h.did, []);
  assert.equal(ai.seen.length, 0, 'a no is not passed to the AI to try again');
});

test('password fields stay off limits when repeating', async () => {
  const saved: SavedTask = { steps: [{ do: 'type', text: 'x', target: { role: 'edit', name: 'Code', nth: 0 }, app: 'app', title: 'A' }], endApp: null, endTitle: null };
  const h = new Desk(win(1, 'app', 'A'));
  h.els.set(1, [el(1, 'edit', 'Code', { password: true })]);
  const r = await again(h, saved);
  assert.equal(r.outcome, 'failed');
  assert.deepEqual(h.did, []);
});

test('text is never added to what is already in a field', async () => {
  const make = (filled: boolean) => {
    const h = new Desk(win(1, 'app', 'A'));
    h.els.set(1, [el(1, 'edit', 'City'), el(2, 'button', 'Go')]);
    h.focusedEl = { role: 'edit', name: 'City', filled };
    return h;
  };
  const learnt = async (script: string, filled = false) => {
    const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: make(filled), brain: new ScriptBrain(script, 'done "ok"'), ...quick });
    assert.ok(r.saved, r.cannotRepeat ?? r.summary);
    return r.saved;
  };
  for (const script of ['type #1 "Porto"', 'click #1\ntype "Porto"']) {
    const saved = await learnt(script);
    assert.deepEqual(readSaved(JSON.parse(JSON.stringify(saved))), saved);
    assert.equal((await again(make(false), saved)).outcome, 'done');
    const h = make(true);
    const r = await again(h, saved);
    assert.equal(r.outcome, 'failed');
    assert.match(r.summary, /“City” already has text in it/);
    assert.ok(!h.did.some((l) => l.startsWith('type')));
    // The form empties itself a moment later: then it goes on.
    const slow = make(true);
    slow.after = (cmd) => {
      if (cmd === 'click') slow.focusedEl = { ...slow.focusedEl, filled: false };
    };
    if (script.startsWith('type')) assert.equal((await again(slow, saved)).outcome, 'done');
  }
  // It had text the first time as well (a file name to replace, say): the same again is fine.
  assert.equal((await again(make(true), await learnt('type #1 "Porto"', true))).outcome, 'done');
});

test('text and Enter go only where the keyboard was the first time', async () => {
  const make = (role: string, name: string) => {
    const h = new Desk(win(1, 'app', 'A'));
    h.focusedEl = { role, name, filled: role === 'edit' ? false : undefined };
    return h;
  };
  const learnt = async (h: Desk, script: string) => (await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain(script, 'done "ok"'), ...quick })).saved!;
  const text = await learnt(make('edit', 'City'), 'key tab\ntype "Porto"');
  assert.equal((await again(make('edit', 'City'), text)).outcome, 'done');
  const other = make('edit', 'Street');
  const r = await again(other, text);
  assert.match(r.summary, /“Street” is selected, not “City”/);
  assert.ok(!other.did.some((l) => l.startsWith('type')));
  const silent = make('edit', 'City');
  silent.focusedEl = { unknown: true };
  assert.match((await again(silent, text)).summary, /did not say whether “City” is selected/);
  const enter = await learnt(make('button', 'Next'), 'key enter');
  const wrong = make('button', 'Delete all');
  assert.match((await again(wrong, enter)).summary, /“Delete all” is selected, not “Next”/);
  assert.deepEqual([wrong.did, wrong.asked], [[], []], 'not even a question');
});

test('Esc Esc and a pause work while repeating', async () => {
  const saved = await learn();
  const { h } = shop();
  h.els.set(1, []);
  setTimeout(() => h.fire({ event: 'stop', by: 'esc' }), 60);
  const r = await again(h, saved, { findMs: 5000 });
  assert.equal(r.outcome, 'stopped');
  const p = shop().h;
  setTimeout(() => p.fire({ event: 'pause', by: 'app' }), 0);
  setTimeout(() => p.fire({ event: 'resume', by: 'app' }), 200);
  const done = await again(p, saved, { findMs: 500 });
  assert.equal(done.outcome, 'done', done.summary);
  assert.ok(done.ms >= 180, 'it waited');
});

test('tasks that cannot be repeated say why', async () => {
  const cases: [string[], RegExp, ((h: Desk) => void)?][] = [
    [['click 1200 700', 'done "ok"'], /no name Pipdo could find/],
    [['drag 1 1 50 50', 'done "ok"'], /dragged/],
    [['key ctrl+s\nclick #99', 'done "ok"'], /last step did not run/],
  ];
  for (const [script, why] of cases) {
    const h = new Desk(win(1, 'app', 'A'));
    h.under = () => ({ role: 'pane', name: '' });
    const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain(...script), ...quick });
    assert.equal(r.outcome, 'done', r.summary);
    assert.equal(r.saved, null);
    assert.match(r.cannotRepeat ?? '', why);
  }
  const h = new Desk(win(1, 'app', 'A'));
  h.els.set(1, [el(1, 'button', 'Go')]);
  const r = await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain('click #1', 'done "ok"'), steering: ['use the other one'], ...quick });
  assert.match(r.cannotRepeat ?? '', /told it something/);
});

test('background tasks repeat inside their own window', async () => {
  const make = () => {
    const h = new Desk(win(9, 'chrome', 'My work'), win(1, 'form', 'Entry'));
    h.els.set(1, [el(1, 'button', 'Save')]);
    h.answers = { act: { did: true, how: 'invoke' } };
    return h;
  };
  const r1 = await runAgent({ task: 'press save', mode: 'background', hwnd: 1 }, { helper: make(), brain: new ScriptBrain('click #1', 'done "ok"'), ...quick });
  assert.ok(r1.saved, r1.cannotRepeat ?? '');
  const h = make();
  const r = await again(h, r1.saved, {}, { mode: 'background' });
  assert.equal(r.outcome, 'done', r.summary);
  assert.deepEqual(h.did, ['act {"i":1,"action":"click","hwnd":1}']);
  assert.equal(h.front?.process, 'chrome', 'your window stays in front');
});

test('finding a control again: same name, then the same name with another number, never a guess', () => {
  const all = [shown(1, 'button', 'Edit'), shown(2, 'button', 'Edit'), shown(3, 'treeitem', 'Inbox (12)'), shown(4, 'button', ''), shown(5, 'edit', '')];
  assert.equal(findTarget(targetOf(all[1]!, all)!, all)?.i, 2);
  assert.equal(findTarget({ role: 'treeitem', name: 'Inbox (3)', nth: 0 }, all)?.i, 3);
  assert.equal(findTarget({ role: 'button', name: 'Edit', nth: 2, of: 3 }, all), null, 'a row went away');
  assert.equal(findTarget({ role: 'button', name: 'Edit', nth: 0 }, all), null, 'there was one, now there are two');
  assert.equal(whyNotFound({ role: 'button', name: 'Edit', nth: 0 }, all), 'there are now 2 “Edit”, not 1, so it can’t tell which one');
  const grey = [shown(1, 'button', 'Save', { disabled: true }), shown(2, 'button', 'Save')];
  assert.equal(findTarget(targetOf(grey[1]!, grey)!, grey)?.i, 2, 'a greyed-out twin does not shift the count');
  assert.equal(findTarget({ role: 'link', name: 'Edit', nth: 0 }, all), null);
  assert.equal(findTarget({ role: 'button', name: 'Save', nth: 0 }, all), null);
  assert.equal(targetOf(all[4]!, all)?.role, 'edit', 'the only unnamed field');
  assert.equal(targetOf(shown(4, 'button', ''), [...all, shown(6, 'button', '')]), null);
  assert.equal(findTarget({ role: 'button', name: '12', nth: 0 }, [shown(1, 'button', '15')]), null, 'numbers alone are different buttons');
  assert.equal(findTarget({ role: 'button', name: 'Save', nth: 0 }, [shown(1, 'button', 'Save', { disabled: true })]), null);
  assert.ok(sameTitle('(3) Inbox - Mail', 'Inbox - Mail'.replace('Inbox', '(14) Inbox')));
  assert.ok(sameTitle('*notes.txt - Notepad', 'notes.txt - Notepad'));
  assert.ok(sameTitle('Docs and 2 more pages - Work - Edge', 'Docs - Work - Edge'));
  assert.ok(!sameTitle('notes.txt - Notepad', 'diary.txt - Notepad'));
});

test('tasks whose answer changes are left to the AI by default, with the reason', () => {
  const type = (text: string): SavedTask => ({ steps: [{ do: 'type', text, target: null, app: 'a', title: 't' }], endApp: null, endTitle: null });
  const click = (role: string, name: string): SavedTask => ({ steps: [{ do: 'click', target: { role, name, nth: 0 }, app: 'a', title: 't' }], endApp: null, endTitle: null });
  assert.equal(whyFresh('type hello world and save it as test', type('test.txt')), null);
  assert.equal(whyFresh('open a new tab and go to the next page', click('button', 'New tab')), null);
  assert.match(whyFresh('write a poem about rain', type('Rain falls softly')) ?? '', /wrote some of the text/);
  assert.match(whyFresh('open the latest invoice', click('button', 'Open')) ?? '', /latest/);
  assert.match(whyFresh('open the invoice', click('listitem', 'INV-1042 Contoso')) ?? '', /INV-1042/);
  assert.match(whyFresh('press edit', { steps: [{ do: 'click', target: { role: 'button', name: 'Edit', nth: 2, of: 5 }, app: 'a', title: 't' }], endApp: null, endTitle: null }) ?? '', /number 3 of 5 “Edit”/);
  assert.equal(whyFresh('open the Contoso invoice', click('listitem', 'INV-1042 Contoso')), null);
});

test('damaged saved steps are refused whole', () => {
  const good = { app: 'a', title: 't', do: 'key', keys: ['enter'] };
  assert.ok(readSaved({ steps: [good], endApp: null }));
  for (const bad of [null, {}, { steps: [] }, { steps: [good, { ...good, do: 'run' }] }, { steps: [good, { ...good, do: 'click', target: { role: 'button' } }] }, { steps: [{ ...good, keys: [1] }] }, { steps: [{ ...good, in: { role: 'button' } }] }, { steps: [{ ...good, do: 'click', target: { role: 'button', name: 'Edit', nth: 2, of: 2 } }] }, { steps: Array(61).fill(good) }]) assert.equal(readSaved(bad), null, JSON.stringify(bad)?.slice(0, 80));
});
