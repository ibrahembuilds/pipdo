const $ = selector => document.querySelector(selector);
const menu = $('#menu');
const nav = $('#navigation');
menu.hidden = false;
document.documentElement.classList.add('enhanced');

function toggleMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  nav.classList.toggle('open', open);
}

menu.addEventListener('click', () => toggleMenu(!nav.classList.contains('open')));
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) toggleMenu(false);
});

function openSection() {
  if (['#safety', '#mcp'].includes(location.hash)) {
    const section = $(location.hash);
    if (section) section.open = true;
  }
}
window.addEventListener('hashchange', openSection);
openSection();

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const motionButton = $('.motion-toggle');
const skipMotion = () => reduced.matches || root.classList.contains('motion-paused');
const wait = ms => new Promise(resolve => setTimeout(resolve, skipMotion() ? 0 : ms));

// Show each section once. The default page stays visible without JS or observers.
if ('IntersectionObserver' in window) {
  const entrances = new IntersectionObserver(entries => {
    let delay = 0;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const item = entry.target;
      entrances.unobserve(item);
      if (skipMotion() || entry.boundingClientRect.top < 0) continue;
      item.style.setProperty('--delay', Math.min(delay, 200) + 'ms');
      item.classList.add('reveal');
      item.addEventListener('animationend', () => item.classList.remove('reveal'), {once:true});
      delay += 65;
    }
  }, { rootMargin: '0px 0px -5% 0px' });
  document.querySelectorAll([
    '.models h2', '#uses h2', '.chapter',
    '.split > div:first-child', '.benefits li', '#how figure',
    '.stop', '.connections details', '.queue', '.faq details',
    '#downloads .split > div:last-child', '#compare h2', '.comparison table',
    'body.comparison main h2', '.choices dd'
  ].join(',')).forEach(item => entrances.observe(item));
}

// Top demo: one task, four ways to run it. Everything is pretend: no files, screen, keyboard or accounts are touched.
const demo = $('#demo');
const HINT = {
  background: 'Works inside the Expenses window. Your pointer and keyboard stay yours.',
  drive: 'Moves the pointer and types, so you can watch. Move your mouse to pause.',
  watch: 'Points at each field. You do the typing.',
  ask: 'Reads the screen and answers. It won’t click or type.'
};
const FIELDS = [['date', 'Date'], ['merchant', 'Merchant'], ['category', 'Category'], ['amount', 'Amount'], ['notes', 'Notes']];
const STOPPED = new Error('stopped');
let mode = 'drive';
let run = 0;
let playing = false;
let paused = false;
let autoPlay;
let started = 0;
let pausedSince = 0;
let pausedFor = 0;
let clock;

const field = f => demo.querySelector(`[data-f="${f}"]`);
const box = f => field(f).querySelector('.xin');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Wait, but time spent paused does not count; Stop or a new run ends the wait. */
async function hold(id, ms) {
  if (skipMotion() && !paused) {
    if (id !== run) throw STOPPED;
    return;
  }
  let left = ms;
  while (left > 0 || paused) {
    if (id !== run) throw STOPPED;
    await sleep(40);
    if (!paused) left -= 40;
  }
  if (id !== run) throw STOPPED;
}

function setState(text, s) {
  $('#state').textContent = text;
  $('#state').dataset.s = s;
}

function setSteps(list) {
  $('#steps').replaceChildren(...list.map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
}
const mark = (i, s) => { const li = $('#steps').children[i]; if (li) li.dataset.s = s; };

function showControls(live) {
  $('#play').hidden = live;
  $('#pause').hidden = !live || mode === 'ask';
  $('#stop').hidden = !live;
}

function tick() {
  const now = paused ? pausedSince : Date.now();
  const s = Math.max(0, Math.floor((now - started - pausedFor) / 1000));
  $('#timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function clearScreen() {
  demo.querySelectorAll('.xin').forEach(x => { x.textContent = ''; x.className = x.className.replace(/ ?(focus|flash|caret)/g, ''); });
  demo.querySelectorAll('.ring').forEach(x => x.classList.remove('ring'));
  demo.querySelectorAll('.tip').forEach(x => x.remove());
  demo.querySelectorAll('.receipt .seen').forEach(x => x.classList.remove('seen'));
  $('.agent-pointer').hidden = true;
  $('.your-pointer').hidden = true;
  $('#answer').hidden = true;
}

function pickMode(m) {
  mode = m;
  demo.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  $('#hint').textContent = HINT[m];
}

function resetDemo(note = 'Ready to start') {
  run++;
  playing = false;
  paused = false;
  clearInterval(clock);
  clearTimeout(autoPlay);
  $('.quick').classList.remove('paused');
  $('#pause').classList.remove('resume');
  $('#pause span').textContent = 'Pause';
  setState('Ready', 'ready');
  $('#status').textContent = note;
  showControls(false);
}

function stopDemo() {
  if (!playing) return;
  const li = [...$('#steps').children].find(x => x.dataset.s === 'run' || x.dataset.s === 'wait');
  if (li) li.dataset.s = 'stop';
  clearScreen();
  resetDemo('Stopped by you');
  $('#play span').textContent = 'Start again';
}

function togglePause() {
  if (!playing) return;
  paused = !paused;
  if (paused) pausedSince = Date.now(); else pausedFor += Date.now() - pausedSince;
  $('.quick').classList.toggle('paused', paused);
  $('#pause').classList.toggle('resume', paused);
  $('#pause span').textContent = paused ? 'Continue' : 'Pause';
  setState(paused ? 'Paused' : 'Working', paused ? 'paused' : 'working');
  $('#status').textContent = paused ? 'Paused. Nothing moves until you continue.' : statusText();
  tick();
}

const statusText = () => mode === 'background' ? 'Working in the background' : mode === 'watch' ? 'Showing you each step' : mode === 'ask' ? 'Reading the receipt' : 'Filling in the form';

/** Move the pretend pointer to the middle of an element, then click. */
async function pointAt(id, el, label) {
  const pointer = $('.agent-pointer');
  const work = $('.work').getBoundingClientRect();
  const r = el.getBoundingClientRect();
  pointer.hidden = false;
  pointer.querySelector('span').textContent = label;
  pointer.style.transform = `translate(${r.left - work.left + Math.min(r.width / 2, 70) - 4}px,${r.top - work.top + r.height / 2 - 3}px)`;
  await hold(id, 600);
  pointer.classList.remove('click');
  void pointer.offsetWidth;
  pointer.classList.add('click');
}

async function type(id, el, text) {
  el.classList.add('focus', 'caret');
  for (const ch of text) {
    await hold(id, 32);
    el.textContent += ch;
  }
  el.classList.remove('caret');
}

function tipOn(el, text) {
  const t = document.createElement('span');
  t.className = 'tip';
  t.textContent = text;
  el.append(t);
  return t;
}

async function readReceipt(id) {
  for (const p of demo.querySelectorAll('.receipt p:not(.r-sub)')) {
    p.classList.add('seen');
    await hold(id, 140);
    if (!p.classList.contains('r-total')) p.classList.remove('seen');
  }
}

async function playDemo(m = mode) {
  resetDemo();
  clearScreen();
  pickMode(m);
  const id = run;
  playing = true;
  started = Date.now();
  pausedFor = 0;
  clock = setInterval(tick, 250);
  tick();
  setState('Working', 'working');
  $('#status').textContent = statusText();
  showControls(true);
  const names = FIELDS.map(([, n]) => n);
  if (m === 'ask') setSteps(['Look at the screen', 'Read the receipt', 'Answer you']);
  else if (m === 'watch') setSteps(['Read the receipt', ...names.map(n => `Show ${n}`), 'Show Submit']);
  else setSteps(['Read the receipt', ...names.map(n => n === 'Category' ? 'Choose Meals' : `Fill in ${n}`), 'Wait for you to press Submit']);
  try {
    if (m === 'background') $('.your-pointer').hidden = false;
    mark(0, 'run');
    if (m === 'ask') { await hold(id, 500); mark(0, 'done'); mark(1, 'run'); }
    await readReceipt(id);
    mark(m === 'ask' ? 1 : 0, 'done');
    if (m === 'ask') {
      mark(2, 'run');
      await hold(id, 500);
      $('#answer').textContent = 'Harbor & Pine Café, Dec 18, 2026. Total $48.20, paid by Visa ending 4417. I didn’t change anything.';
      $('#answer').hidden = false;
      mark(2, 'done');
    } else {
      for (const [i, [f, name]] of FIELDS.entries()) {
        const el = box(f);
        const value = el.dataset.v;
        mark(i + 1, 'run');
        if (m === 'drive') {
          await pointAt(id, el, f === 'category' ? 'Choosing Meals' : `Typing in ${name}`);
          if (f === 'category') { el.classList.add('focus'); await hold(id, 350); el.textContent = value; }
          else await type(id, el, value);
          el.classList.remove('focus');
        } else if (m === 'background') {
          await hold(id, 420);
          el.textContent = value;
          el.classList.add('flash');
        } else {
          field(f).classList.add('ring');
          const tip = tipOn(field(f), f === 'category' ? 'Choose Meals' : `Type ${value}`);
          await hold(id, 1150);
          field(f).classList.remove('ring');
          tip.remove();
        }
        mark(i + 1, 'done');
      }
      const submit = field('submit');
      const last = FIELDS.length + 1;
      if (m === 'drive') await pointAt(id, submit, 'Your turn');
      submit.classList.add('ring');
      tipOn(submit.parentElement, m === 'watch' ? 'Then press Submit' : 'Check it, then press Submit');
      mark(last, m === 'watch' ? 'done' : 'wait');
    }
    clearInterval(clock);
    tick();
    playing = false;
    showControls(false);
    $('#play span').textContent = 'Replay';
    setState(m === 'ask' ? 'Answered' : 'Done', 'ready');
    $('#status').textContent = m === 'ask' ? 'Answered' : m === 'watch' ? 'Shown. You stay in control.' : 'Ready for you to submit';
  } catch (e) {
    if (e !== STOPPED) throw e;
  }
}

function syncMotion() {
  const pausedAnimations = root.classList.contains('motion-paused');
  if (motionButton) {
    motionButton.hidden = reduced.matches;
    motionButton.title = pausedAnimations ? 'Resume animations' : 'Pause animations';
    motionButton.setAttribute('aria-label', motionButton.title);
  }
  if (skipMotion()) {
    clearTimeout(autoPlay);
    document.querySelectorAll('.reveal').forEach(item => item.classList.remove('reveal'));
  }
}

if (motionButton) {
  motionButton.onclick = () => {
    root.classList.toggle('motion-paused');
    syncMotion();
  };
}
reduced.addEventListener('change', syncMotion);
syncMotion();

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (nav.classList.contains('open')) {
    toggleMenu(false);
    menu.focus();
  } else stopDemo();
});

if (demo) {
  demo.querySelectorAll('[data-mode]').forEach(button => {
    button.onclick = () => playDemo(button.dataset.mode);
  });
  $('#play').onclick = () => playDemo(mode);
  $('#pause').onclick = togglePause;
  $('#stop').onclick = stopDemo;
  if (!reduced.matches && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        if (!playing && !skipMotion()) autoPlay = setTimeout(() => { if (!playing) playDemo('drive'); }, 1400);
      }
    }, { threshold: .45 });
    observer.observe(demo);
  }
}

// Demos that change as you scroll: the chapter in the middle of the screen picks the scene.
{
  const stage = $('.stage');
  const chapters = [...document.querySelectorAll('.chapter')];
  const scenes = stage ? [...stage.querySelectorAll('[class^=scene-]')] : [];
  const tasks = ['Organize my desktop', 'Edit my video', 'Find and play a video'];
  // Draw the audio waveform under each clip (speech: uneven bars, never flat).
  let seed = 7;
  stage?.querySelectorAll('.seg .a').forEach(a => {
    const bars = [];
    for (let k = 0; k < 26; k++) {
      seed = (seed * 9301 + 49297) % 233280;
      const b = document.createElement('b');
      b.style.height = `${18 + Math.round((seed / 233280) * 70 * (0.55 + 0.45 * Math.sin(k / 2.3) ** 2))}%`;
      bars.push(b);
    }
    a.append(...bars);
  });
  let shown = -1;
  let doneTimer;
  const show = i => {
    if (!stage || i === shown) return;
    shown = i;
    chapters.forEach((c, k) => c.toggleAttribute('aria-current', k === i));
    stage.dataset.scene = String(i);
    $('.stage-task').textContent = tasks[i];
    $('.stage-state').textContent = 'Working';
    // Put every scene back to its first frame at once, then play only this one.
    scenes.forEach(s => { s.classList.add('reset'); s.classList.remove('go'); });
    stage.classList.remove('run', 'done');
    clearTimeout(doneTimer);
    void stage.offsetWidth;
    scenes.forEach(s => s.classList.remove('reset'));
    const finish = () => {
      if (shown !== i) return;
      stage.classList.add('done');
      $('.stage-state').textContent = 'Done';
    };
    // "Done" shows when the scene's last step has really finished, not after a guessed time.
    const last = scenes[i].querySelector('.desk-done, .export, .player');
    const onEnd = e => { if (e.target === last && e.propertyName === 'opacity') { last.removeEventListener('transitionend', onEnd); finish(); } };
    last?.addEventListener('transitionend', onEnd);
    doneTimer = setTimeout(() => {
      if (shown !== i) return;
      scenes[i].classList.add('go');
      stage.classList.add('run');
      if (skipMotion() || !last) finish();
    }, 40);
  };
  if (stage && 'IntersectionObserver' in window) {
    const middle = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) show(chapters.indexOf(e.target));
    // On phones the demo sits at the top, so the chapter text is read in the lower part of the screen.
    }, { rootMargin: matchMedia('(max-width: 875px)').matches ? '-72% 0px -18% 0px' : '-45% 0px -45% 0px' });
    chapters.forEach(c => middle.observe(c));
    // Start the first scene when the stage comes into view.
    new IntersectionObserver((entries, o) => {
      if (entries.some(e => e.isIntersecting)) { o.disconnect(); if (shown < 0) show(0); }
    }, { threshold: .35 }).observe(stage);
  } else if (stage) show(0);
  chapters.forEach((c, k) => c.addEventListener('click', () => {
    c.scrollIntoView({ block: 'center', behavior: skipMotion() ? 'auto' : 'smooth' });
    shown = -1;
    show(k);
  }));
}

// How to use: a copy of the app that plays as you scroll (desktop), or once when seen (phones).
{
  const win = $('.ac-win');
  const track = $('.how-track');
  if (win && track) {
    const TASK = 'Rename the photos in Downloads by the date they were taken';
    const NOTE = {
      drive: 'Moves the pointer and types, so you can watch. Move your mouse to pause.',
      background: 'Works inside one window. Your pointer and keyboard stay yours.'
    };
    const q = s => win.querySelector(s);
    const input = q('.ac-input');
    const typed = q('.ac-typed');
    const card = q('.ac-card');
    const stamp = q('.ac-stamp');
    const pauseBtn = q('.ac-pause');
    const goBtn = q('.ac-go');
    const steps = [...win.querySelectorAll('.ac-steps li')];
    const modes = [...win.querySelectorAll('.ac-modes span')];
    const pointer = q('.ac-pointer');
    const howSteps = [...document.querySelectorAll('.how-steps li')];
    const clamp = v => Math.min(1, Math.max(0, v));
    const span = (p, a, b) => clamp((p - a) / (b - a));
    // Where the pointer is at each moment: [progress, element].
    const path = [[0, '.ac-input'], [0.2, '.ac-input'], [0.27, '.ac-modes [data-m=background]'], [0.33, '.ac-go'], [0.45, '.ac-steps'], [0.55, '.ac-pause'], [0.69, '.ac-pause'], [0.8, '.ac-steps'], [1, '.ac-head']];
    const centre = sel => {
      const r = q(sel).getBoundingClientRect();
      const w = win.getBoundingClientRect();
      return [r.left - w.left + Math.min(r.width / 2, 60), r.top - w.top + r.height / 2];
    };
    let last = -1;
    const render = p => {
      if (Math.abs(p - last) < 0.002) return;
      last = p;
      const chars = Math.round(span(p, 0.02, 0.2) * TASK.length);
      typed.textContent = TASK.slice(0, chars);
      input.classList.toggle('has', chars > 0);
      const mode = p < 0.27 ? 'drive' : 'background';
      modes.forEach(m => m.classList.toggle('on', m.dataset.m === mode));
      q('.ac-note').textContent = NOTE[mode];
      goBtn.classList.toggle('press', p >= 0.31 && p < 0.34);
      card.classList.toggle('show', p >= 0.34);
      // Work done so far: it stops while paused.
      const work = span(p, 0.34, 0.56) * 0.5 + span(p, 0.7, 0.9) * 0.5;
      const paused = p >= 0.56 && p < 0.7;
      const done = p >= 0.9;
      steps.forEach((li, k) => {
        li.className = work * 4 >= k + 1 || done ? 'done' : Math.floor(work * 4) === k && p >= 0.34 ? 'run' : '';
      });
      const renamed = Math.round(clamp(work * 4 - 2) * 12);
      steps[2].textContent = renamed > 0 && !done ? `Rename photos (${renamed} of 12)` : 'Rename photos';
      const secs = Math.round(work * 19);
      stamp.textContent = done ? `Done · 0:${String(secs).padStart(2, '0')}` : paused ? `Paused · 0:${String(secs).padStart(2, '0')}` : `Working · 0:${String(secs).padStart(2, '0')}`;
      stamp.className = `ac-stamp${done ? ' done' : paused ? ' paused' : ''}`;
      card.classList.toggle('paused', paused);
      card.classList.toggle('done', done);
      pauseBtn.textContent = paused ? 'Continue' : 'Pause';
      pauseBtn.classList.toggle('resume', paused);
      pauseBtn.classList.toggle('press', (p >= 0.54 && p < 0.56) || (p >= 0.68 && p < 0.7));
      q('.ac-count').textContent = done ? '3' : '2';
      const step = p < 0.22 ? 0 : p < 0.34 ? 1 : p < 0.9 ? 2 : 3;
      howSteps.forEach((li, k) => li.classList.toggle('on', k === step));
      // Move the pointer between the points on its path.
      let i = path.findIndex(([at]) => at > p);
      if (i < 0) i = path.length - 1;
      const [a0, s0] = path[Math.max(0, i - 1)];
      const [a1, s1] = path[i];
      const t = a1 > a0 ? clamp((p - a0) / (a1 - a0)) : 1;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const [x0, y0] = centre(s0);
      const [x1, y1] = centre(s1);
      pointer.style.transform = `translate(${x0 + (x1 - x0) * e}px,${y0 + (y1 - y0) * e}px)`;
    };
    const wide = matchMedia('(min-width: 876px)');
    let playing = 0;
    const onScroll = () => {
      if (!wide.matches || skipMotion()) return;
      const r = track.getBoundingClientRect();
      render(clamp(-r.top / Math.max(1, r.height - innerHeight)));
    };
    // Phones: play it once, start to finish, when it comes into view.
    const playOnce = () => {
      if (playing) return;
      const start = performance.now();
      const frame = now => {
        const p = clamp((now - start) / 12000);
        render(p);
        playing = p < 1 ? requestAnimationFrame(frame) : 0;
      };
      playing = requestAnimationFrame(frame);
    };
    if (reduced.matches || !('IntersectionObserver' in window)) render(1);
    else {
      render(0);
      let listening = false;
      new IntersectionObserver(entries => {
        const seen = entries.some(e => e.isIntersecting);
        if (wide.matches) {
          if (seen && !listening) addEventListener('scroll', onScroll, { passive: true });
          if (!seen && listening) removeEventListener('scroll', onScroll);
          listening = seen;
          if (seen) onScroll();
        } else if (seen) playOnce();
      }, { threshold: 0.25 }).observe(win);
    }
  }
  // "Pick how it runs": play that way in the demo at the top.
  document.querySelectorAll('[data-try]').forEach(button => button.addEventListener('click', () => {
    $('#demo').scrollIntoView({ block: 'center', behavior: skipMotion() ? 'auto' : 'smooth' });
    playDemo(button.dataset.try);
  }));
}

// Pause the never-ending animations while their section is off screen.
if ('IntersectionObserver' in window) {
  const idle = new IntersectionObserver(entries => entries.forEach(e => e.target.classList.toggle('idle', !e.isIntersecting)));
  document.querySelectorAll('.scene, #demo, .models, #how').forEach(el => idle.observe(el));
}

// The install road map fills in once it is on screen.
{
  const road = $('.road');
  if (road && 'IntersectionObserver' in window) {
    new IntersectionObserver((entries, o) => {
      if (entries.some(e => e.isIntersecting)) { road.classList.add('reached'); o.disconnect(); }
    }, { threshold: .3 }).observe(road);
  } else road?.classList.add('reached');
}

// Copy the terminal steps.
document.querySelectorAll('[data-copy]').forEach(button => button.addEventListener('click', async () => {
  const text = $(button.dataset.copy)?.innerText.trim() ?? '';
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Select and copy';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 1800);
}));
