const $ = selector => document.querySelector(selector);
document.documentElement.classList.add('enhanced');

// the menu on small screens
const menu = $('#menu');
const nav = $('#navigation');
menu.hidden = false;
const toggleMenu = open => {
  nav.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
};
menu.addEventListener('click', () => toggleMenu(!nav.classList.contains('open')));
document.addEventListener('click', event => {
  if (!event.target.closest('#menu') && (!event.target.closest('#navigation') || event.target.closest('a'))) toggleMenu(false);
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && nav.classList.contains('open')) { toggleMenu(false); menu.focus(); } });

// a link to a closed answer opens it
const openAnswer = behavior => {
  const target = location.hash.length > 1 && document.getElementById(location.hash.slice(1));
  if (target?.tagName !== 'DETAILS') return;
  target.open = true;
  target.scrollIntoView({ block: 'start', behavior });
};
addEventListener('hashchange', () => openAnswer());
document.addEventListener('click', event => { if (event.target.closest('a[href*="#"]')) setTimeout(openAnswer); });
openAnswer('instant');

// set it up: pick a step, see its picture
document.querySelectorAll('.step-list button').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.step-list button').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
}));

document.querySelectorAll('[data-copy]').forEach(button => button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($(button.dataset.copy).textContent);
    button.textContent = 'Copied';
  } catch {
    getSelection().selectAllChildren($(button.dataset.copy));
    button.textContent = 'Press Ctrl+C';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 2000);
}));

// The real Pipdo screen in a frame, and the poster it works on.
const box = $('.try');
if (box) {
  const poster = $('.poster');
  const hand = poster.querySelector('.hand');
  const start = box.querySelector('.try-start');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const at = name => poster.querySelector(`[data-f="${name === 'size' ? 'title' : name === 'color' ? 'color' : name}"]`) ?? poster.querySelector('.awning');
  let frame = null;
  let typing = 0;
  let size = 1;
  let shown = false;

  const post = message => frame?.contentWindow.postMessage(message, location.origin);
  const say = text => post({ pipdo: 'say', text });

  // It shows once what it can do: start a task, then change it halfway. Your first word or click takes over.
  let film = [];
  const yours = () => { film.forEach(clearTimeout); film = []; };
  function play() {
    if (shown) return;
    shown = true;
    film = [[900, 'Call it Winter Market'], [2900, 'No, call it Summer Market and make it orange']].map(([ms, text]) => setTimeout(say, ms, text));
  }
  addEventListener('blur', () => { if (document.activeElement === frame) yours(); });
  box.closest('.hero').querySelectorAll('[data-say]').forEach(button => button.addEventListener('click', () => { yours(); say(button.dataset.say); }));

  function load() {
    if (frame) return;
    start.hidden = true;
    frame = document.createElement('iframe');
    frame.title = 'Pipdo, to try on this page';
    frame.src = 'try/try.html';
    box.append(frame);
  }

  function point(name) {
    const target = at(name);
    poster.querySelectorAll('.target').forEach(x => x.classList.remove('target'));
    if (target.dataset.f) target.classList.add('target');
    hand.hidden = false;
    // Measured inside the poster, so its small tilt does not matter.
    hand.style.transform = `translate(${target.offsetLeft + Math.min(target.offsetWidth * 0.55, 150)}px, ${target.offsetTop + target.offsetHeight * 0.5}px)`;
  }

  function set({ field, value, ms }) {
    clearInterval(typing);
    if (field === 'color') return void (poster.dataset.color = value);
    if (field === 'size') {
      size = Math.min(1.3, Math.max(0.7, size + (value === 'smaller' ? -0.15 : 0.15)));
      return poster.style.setProperty('--k', size);
    }
    const target = at(field);
    if (calm.matches) return void (target.textContent = value);
    const begun = performance.now();
    typing = setInterval(() => {
      const n = Math.ceil(value.length * Math.min(1, (performance.now() - begun) / (ms * 0.85)));
      target.textContent = value.slice(0, n);
      if (n >= value.length) clearInterval(typing);
    }, 40);
  }

  addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin || !event.data?.pipdo) return;
    const message = event.data;
    if (message.do === 'ready') {
      box.classList.add('on');
      box.closest('.hero').querySelector('.says').hidden = false;
      if (!calm.matches) new IntersectionObserver((seen, watch) => { if (seen.some(x => x.isIntersecting)) { watch.disconnect(); play(); } }, { threshold: 0.4 }).observe(box);
    }
    if (message.do === 'go') point(message.field);
    if (message.do === 'set') set(message);
    if (message.do === 'rest') {
      poster.querySelectorAll('.target').forEach(x => x.classList.remove('target'));
      setTimeout(() => { if (!poster.querySelector('.target')) hand.hidden = true; }, 900);
    }
  });

  // Your hands on the poster: Pipdo waits, as in the app.
  for (const kind of ['pointerdown', 'keydown']) poster.addEventListener(kind, () => { yours(); post({ pipdo: 'touch' }); });
  poster.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); event.target.blur(); } });
  poster.addEventListener('input', event => post({ pipdo: 'edited', field: event.target.dataset.f, value: event.target.textContent.trim() }));

  // On a computer it starts by itself once the page is there. On a phone, or to save data, it waits for a tap.
  start.addEventListener('click', load);
  if (matchMedia('(min-width: 900px)').matches && !navigator.connection?.saveData) {
    const soon = () => (window.requestIdleCallback ?? setTimeout)(load, { timeout: 1500 });
    if (document.readyState === 'complete') soon();
    else addEventListener('load', soon);
  } else start.hidden = false;
}
