import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentResult } from '../../agent/src/agent.ts';
import type { SavedTask } from '../../agent/src/saved.ts';
import type { AgentTaskView, RoutineView } from '../src/api-types.ts';
import { createRoutineService } from '../src/routine-service.ts';
import type { RoutineDeps } from '../src/routine-service.ts';
import { dueTime, nextTime, readWhen, RoutineStore } from '../src/routines.ts';
import type { Routine } from '../src/routines.ts';
import { Startup } from '../src/startup.ts';

const DAILY = { days: [0, 1, 2, 3, 4, 5, 6], at: '09:00' };
/** Local time; 21 December 2026 is a Monday. */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
const STEPS: SavedTask = { steps: [{ do: 'key', keys: ['ctrl', 's'], app: 'notepad', title: 'a.txt - Notepad' }], endApp: null, endTitle: null };
const OTHER: SavedTask = { steps: [{ do: 'key', keys: ['ctrl', 'p'], app: 'notepad', title: 'a.txt - Notepad' }], endApp: null, endTitle: null };

class FakeStartup extends Startup {
  value = false;
  constructor() {
    super(() => 'none');
  }
  override async on() {
    return this.value;
  }
  override async set(on: boolean) {
    return (this.value = on);
  }
}

/** A routine service with a clock you set, and tasks that end when the test says so. */
function setup(more: Partial<RoutineDeps> = {}, file = join(mkdtempSync(join(tmpdir(), 'cmj-routines-')), 'routines.json')) {
  const w = {
    file,
    time: at(21, 8),
    busy: false,
    session: { locked: false, idleMs: 60_000 },
    go: true,
    counted: [] as string[],
    started: [] as { r: Routine; scheduled: boolean }[],
    end: null as null | ((v: Partial<AgentTaskView>, saved?: SavedTask | null) => Promise<void>),
    changes: 0,
    failStart: null as null | string,
  };
  const service = createRoutineService({
    file,
    startup: new FakeStartup(),
    busy: () => w.busy,
    session: async () => w.session,
    countdown: async (t, hint) => {
      w.counted.push(`${t} | ${hint}`);
      return w.go;
    },
    start: async (r, scheduled) => {
      if (w.failStart) throw new Error(w.failStart);
      w.started.push({ r, scheduled });
      const v = { id: 'x', state: 'running', instant: false, summary: null, ms: null, startedAt: w.time.toISOString(), repeat: r.how === 'steps' ? 'steps' : undefined } as unknown as AgentTaskView;
      let done!: (r: AgentResult | null) => void;
      const finished = new Promise<AgentResult | null>((res) => (done = res));
      w.end = async (patch, saved = null) => {
        Object.assign(v, { state: 'done', summary: 'ok', ms: 5 }, patch);
        done({ saved } as AgentResult);
        await new Promise((r) => setTimeout(r, 5));
      };
      return { v, finished };
    },
    changed: () => w.changes++,
    now: () => w.time,
    tickMs: 1e9,
    ...more,
  });
  const get = async (id: string) => (await service.view()).routines.find((r) => r.id === id) as RoutineView;
  return { w, service, get };
}

test('times: next and due, across days, weeks and the clock change', () => {
  const work = { days: [1, 2, 3, 4, 5], at: '09:00' };
  assert.deepEqual(nextTime(work, at(21, 8)), at(21, 9));
  assert.deepEqual(nextTime(work, at(21, 9)), at(22, 9), 'the same minute is not next');
  assert.deepEqual(nextTime(work, at(25, 10)), at(28, 9), 'Friday to Monday');
  assert.deepEqual(nextTime({ days: [1], at: '09:00' }, at(21, 9)), at(28, 9), 'a week later');
  assert.equal(dueTime(work, at(21, 8), at(21, 8, 59)), null);
  assert.deepEqual(dueTime(work, at(21, 8), at(21, 9)), at(21, 9));
  assert.equal(dueTime(work, at(21, 9), at(21, 9, 1)), null, 'already dealt with');
  assert.deepEqual(dueTime(work, at(21, 9), at(27, 12)), at(25, 9), 'several missed days count once: the latest');
  // Summer time ends or starts on one of these nights in most places: it stays 09:00 on the clock.
  for (const day of [new Date(2026, 2, 28, 12), new Date(2026, 9, 24, 12), new Date(2026, 9, 31, 12), new Date(2026, 2, 7, 12)]) assert.equal(nextTime(DAILY, day)?.getHours(), 9);
  assert.deepEqual(readWhen({ days: [5, 1, 1, 9, 'x'], at: '07:30' }), { days: [1, 5], at: '07:30' });
  for (const bad of [{ days: [], at: '09:00' }, { days: [1], at: '24:00' }, { days: [1], at: '9:00' }, { days: [1] }, 'daily']) assert.throws(() => readWhen(bad));
});

test('a routine starts at its time, once, after a countdown you can stop', async () => {
  const { w, service, get } = setup();
  service.learn('t1', { saved: STEPS, cannot: null });
  const r = service.add({ from: 't1', task: 'save the file', name: 'Save it', how: 'steps', when: DAILY });
  assert.deepEqual([r.noAi, r.steps.length, r.nextAt], [true, 1, at(21, 9).toISOString()]);
  await service.tick();
  assert.equal(w.started.length, 0, 'not yet');
  w.time = at(21, 9, 1);
  await service.tick();
  assert.equal(w.started.length, 1);
  assert.equal(w.started[0]!.scheduled, true);
  assert.match(w.counted[0]!, /^Save it \| Your routine for 09:00 .* Esc skips it$/);
  assert.equal((await get(r.id)).running, true);
  await service.tick();
  assert.equal(w.started.length, 1, 'not twice');
  await w.end!({});
  const done = await get(r.id);
  assert.deepEqual([done.running, done.last?.state, done.last?.used, done.last?.seen, done.nextAt], [false, 'done', 'steps', true, at(22, 9).toISOString()]);
  w.time = at(22, 9, 0);
  w.go = false;
  await service.tick();
  assert.equal(w.started.length, 1, 'skipped');
  assert.equal((await get(r.id)).last?.state, 'skipped');
  await service.tick();
  assert.equal(w.counted.length, 2, 'and not asked again');
});

test('it waits while you are busy, away from a locked PC, or using the mouse', async () => {
  const { w, service, get } = setup();
  const r = service.add({ task: 'write the report', when: DAILY });
  w.time = at(21, 9);
  w.busy = true;
  await service.tick();
  assert.equal((await get(r.id)).waiting, 'busy');
  w.busy = false;
  w.session = { locked: true, idleMs: 0 };
  await service.tick();
  assert.equal((await get(r.id)).waiting, 'locked');
  w.session = { locked: false, idleMs: 200 };
  await service.tick();
  assert.equal((await get(r.id)).waiting, 'using');
  assert.equal(w.counted.length, 0);
  w.time = at(21, 9, 6);
  await service.tick();
  assert.equal(w.started.length, 1, 'after five minutes it asks, with the countdown');
  assert.equal((await get(r.id)).waiting, null);
});

test('missed times: caught up for a few hours, only reported after that', async () => {
  const { w, service, get } = setup();
  const r = service.add({ task: 'write the report', when: DAILY });
  w.time = at(21, 14);
  await service.tick();
  assert.equal(w.started.length, 1, 'five hours late');
  await w.end!({});
  w.time = at(23, 20);
  await service.tick();
  assert.equal(w.started.length, 1);
  const v = await get(r.id);
  assert.deepEqual([v.last?.state, v.last?.at, v.last?.seen], ['missed', at(23, 9).toISOString(), false]);
  assert.equal(service.update(r.id, { seen: true }).last?.seen, true);
});

test('a new time or switching it on never runs an earlier one', async () => {
  const { w, service, get } = setup();
  w.time = at(21, 12);
  const r = service.add({ task: 'write the report', when: DAILY });
  await service.tick();
  service.update(r.id, { when: { days: [1], at: '11:00' } });
  await service.tick();
  service.update(r.id, { on: false });
  assert.equal((await get(r.id)).nextAt, null);
  w.time = at(28, 11, 30);
  await service.tick();
  service.update(r.id, { on: true });
  await service.tick();
  assert.equal(w.started.length, 0);
});

test('two routines at the same time run one after the other', async () => {
  const { w, service } = setup();
  service.add({ task: 'second', when: { ...DAILY, at: '09:01' } });
  service.add({ task: 'first', when: DAILY });
  w.time = at(21, 9, 2);
  await service.tick();
  await service.tick();
  assert.deepEqual(w.started.map((s) => s.r.task), ['first']);
  await w.end!({});
  await service.tick();
  assert.deepEqual(w.started.map((s) => s.r.task), ['first', 'second']);
});

test('steps learned with the AI are offered, never taken over silently', async () => {
  const { w, service, get } = setup();
  const r = service.add({ task: 'press ctrl s' });
  assert.throws(() => service.update(r.id, { how: 'steps' }), /no saved steps yet/);
  await service.run(r.id);
  await w.end!({}, STEPS);
  let v = await get(r.id);
  assert.deepEqual([v.how, v.offer?.kind, v.last?.used], ['ai', 'learned', 'ai']);
  v = service.update(r.id, { accept: true });
  assert.deepEqual([v.how, v.offer, v.steps.length], ['steps', null, 1]);
  // A step stopped fitting and the AI finished it.
  await service.run(r.id);
  await w.end!({ repeat: 'helped' }, OTHER);
  v = await get(r.id);
  assert.deepEqual([v.offer?.kind, v.last?.used, v.steps.join()], ['changed', 'helped', 'Press Ctrl+S']);
  assert.equal(service.update(r.id, { accept: false }).steps.join(), 'Press Ctrl+S');
  // New words, so the old steps go.
  v = service.update(r.id, { task: 'press ctrl p' });
  assert.deepEqual([v.how, v.steps.length], ['ai', 0]);
  await service.run(r.id);
  await w.end!({}, STEPS);
  service.update(r.id, { accept: false });
  await service.run(r.id);
  await w.end!({}, STEPS);
  assert.equal((await get(r.id)).offer, null, 'one no is enough');
});

test('what went wrong is kept, in words, until you have seen it', async () => {
  const { w, service, get } = setup();
  const r = service.add({ task: 'write the report', when: DAILY });
  w.failStart = 'Connect an AI first.';
  w.time = at(21, 9);
  await service.tick();
  let v = await get(r.id);
  assert.deepEqual([v.last?.state, v.last?.summary, v.last?.seen], ['failed', 'Connect an AI first.', false]);
  await service.tick();
  assert.equal(w.counted.length, 1, 'no retry loop');
  w.failStart = null;
  await service.run(r.id);
  await assert.rejects(service.run(r.id), /already running/);
  assert.throws(() => service.remove(r.id), /running/);
  // The app closes now: the next start reads this from the file.
  const later = setup({}, w.file);
  v = await later.get(r.id);
  assert.deepEqual([v.last?.state, v.last?.summary], ['stopped', 'Pipdo closed before it finished.']);
  await w.end!({ state: 'failed', summary: 'x' });
  service.remove(r.id);
  assert.equal((await service.view()).routines.length, 0);
});

test('a full disk or a wrong clock does not get a routine stuck', async () => {
  const { w, service, get } = setup();
  const r = service.add({ task: 'write the report', when: DAILY });
  // Writing fails from here on: the place for the new file is taken by a folder.
  mkdirSync(`${w.file}.tmp`);
  assert.throws(() => service.add({ task: 'another' }));
  assert.equal((await service.view()).routines.length, 1, 'what could not be saved is not shown as saved');
  w.time = at(21, 9);
  await service.tick();
  assert.equal(w.started.length, 1);
  await w.end!({});
  let v = await get(r.id);
  assert.deepEqual([v.running, v.last?.state], [false, 'done']);
  // The PC believed it was 2031 for a while.
  w.time = new Date(2031, 0, 1, 9, 0);
  await service.tick();
  await w.end!({});
  w.time = at(22, 8);
  await service.tick();
  v = await get(r.id);
  assert.equal(v.nextAt, at(22, 9).toISOString());
  const n = w.started.length;
  w.time = at(22, 9);
  await service.tick();
  assert.equal(w.started.length, n + 1);
});

test('checks on what is saved', () => {
  const { service } = setup();
  assert.throws(() => service.add({ task: ' ' }), /Missing task/);
  assert.throws(() => service.add({ task: 'x', how: 'steps' }), /no longer kept/);
  assert.throws(() => service.add({ task: 'x', mode: 'background' }), /which window/);
  assert.throws(() => service.add({ task: 'x', when: { days: [], at: '09:00' } }), /at least one day/);
  assert.throws(() => service.update('nope', {}), /gone/);
  for (let i = 0; i < 50; i++) service.add({ task: `t${i}` });
  assert.throws(() => service.add({ task: 'x' }), /up to 50/);
});

test('without its own window nothing starts by itself', async () => {
  const { w, service, get } = setup({ startup: null });
  const r = service.add({ task: 'write the report', when: DAILY });
  w.time = at(21, 9);
  await service.tick();
  assert.equal(w.started.length, 0);
  assert.equal((await get(r.id)).nextAt, null);
  assert.equal((await service.view()).startsWithWindows, null);
});

test('the file: a broken routine loses only its broken part, a broken file is set aside', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmj-routines-'));
  const file = join(dir, 'routines.json');
  const ok = { id: 'a', name: 'A', task: 'do a', handledTo: at(21, 8).toISOString(), createdAt: at(21, 8).toISOString() };
  writeFileSync(file, JSON.stringify([{ ...ok, how: 'steps', saved: { steps: [{ do: 'run' }] }, when: { days: [1], at: '99:00' } }, { id: 'b' }, null]));
  const s = new RoutineStore(file);
  assert.deepEqual(s.list.map((r) => [r.id, r.how, r.saved, r.when]), [['a', 'ai', null, null]]);
  writeFileSync(file, '{"broken');
  const t = new RoutineStore(file);
  assert.equal(t.list.length, 0);
  assert.ok(t.damaged && readFileSync(t.damaged, 'utf8') === '{"broken');
  t.save();
  assert.equal(readdirSync(dir).filter((f) => f.includes('damaged')).length, 1);
});

test('starting with Windows: written to and removed from the startup list', { skip: process.platform !== 'win32' }, async () => {
  // A key of our own, so your real startup list is never touched.
  const key = `HKCU\\Software\\PipdoTest-${process.pid}`;
  try {
    const approved = `${key}\\Approved`;
    const s = new Startup(() => process.execPath, key, approved);
    assert.equal(await s.on(), false);
    assert.equal(await s.set(false), false);
    assert.equal(await s.set(true), true);
    assert.match(execFileSync('reg.exe', ['query', key, '/v', 'Pipdo'], { encoding: 'utf8' }), /"[^"]+node\.exe" --quiet/i);
    // Switched off in Windows Settings: shown as off, and Pipdo does not overrule it.
    execFileSync('reg.exe', ['add', approved, '/v', 'Pipdo', '/t', 'REG_BINARY', '/d', '030000001122334455667788', '/f'], { stdio: 'ignore' });
    assert.equal(await s.on(), false);
    await assert.rejects(s.set(true), /switched off in Windows/);
    execFileSync('reg.exe', ['add', approved, '/v', 'Pipdo', '/t', 'REG_BINARY', '/d', '020000000000000000000000', '/f'], { stdio: 'ignore' });
    assert.equal(await s.on(), true);
    assert.equal(await s.set(false), false);
    await assert.rejects(new Startup(() => 'C:\\nowhere\\Pipdo.exe', key).set(true), /installed Pipdo/);
  } finally {
    try {
      execFileSync('reg.exe', ['delete', key, '/f'], { stdio: 'ignore' });
    } catch {
      /* never made */
    }
  }
});
