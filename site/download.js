// One Download button that fits the visitor's computer, and a short guide once the download starts.
// Without JavaScript every button still downloads the Windows installer.
(() => {
  const WINDOWS = 'downloads/Pipdo-Setup-x64.exe';
  const ARROW = '<path d="M12 3v13m-6-6 6 6 6-6M4 21h16"/>';
  const SEND = '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4Z"/>';
  const GUIDE = 'https://github.com/ibrahembuilds/pipdo/tree/main/companion';

  /** windows, mac, linux or phone. Tablets and phones count as phone: Pipdo does not run there. */
  function detect({ userAgent = '', platform = '', maxTouchPoints = 0 }) {
    const p = platform.toLowerCase();
    if (/android|iphone|ipad|ipod|mobile/i.test(userAgent)) return 'phone';
    if (/mac/.test(p) || /macintosh/i.test(userAgent)) return maxTouchPoints > 1 ? 'phone' : 'mac';
    if (/win/.test(p) || /windows/i.test(userAgent)) return 'windows';
    if (/linux/.test(p) || /linux/i.test(userAgent)) return 'linux';
    return 'windows';
  }

  const companion = (name, file) => ({
    href: 'downloads/' + file,
    icon: ARROW,
    label: `Get the ${name} companion`,
    short: ` the ${name} companion`,
    note: `On ${name}, Pipdo reads a screenshot you choose and explains what to do. It doesn’t click or type: full control needs Windows. <a href="${WINDOWS}" download data-download="windows">Download for Windows</a>`,
  });
  const CHOICE = {
    mac: companion('Mac', 'Pipdo-Companion-macOS.zip'),
    linux: companion('Linux', 'Pipdo-Companion-Linux.tar.gz'),
    phone: {
      href: '#install',
      icon: SEND,
      label: 'Send the link to my PC',
      short: ' the link to my PC',
      note: 'Pipdo runs on Windows PCs. Send yourself this page, then open it there. Free, with no account needed to try it.',
    },
  };

  const os = detect({
    userAgent: navigator.userAgent,
    platform: navigator.userAgentData?.platform || navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
  const choice = CHOICE[os];

  if (choice) {
    document.querySelectorAll('[data-download="auto"]').forEach(link => {
      link.href = choice.href;
      link.dataset.download = os;
      if (os === 'phone') link.removeAttribute('download');
      const icon = link.querySelector('svg');
      if (icon) icon.innerHTML = choice.icon;
      if (link.classList.contains('top-download')) {
        link.childNodes.forEach(node => { if (node.nodeType === 3 && node.textContent.trim()) node.textContent = os === 'phone' ? ' Send' : ' Get'; });
        link.querySelector('span').textContent = choice.short;
      } else link.querySelector('.dl-label').textContent = choice.label;
    });
    const note = document.querySelector('[data-download-note]');
    if (note) { note.innerHTML = choice.note; note.hidden = false; }
  }

  const again = file => `<a href="${file}" download>Download again</a>`;
  const STEPS = {
    windows: {
      title: 'Your download is starting',
      steps: [
        'Chrome or Windows may warn you: Pipdo is new and not signed yet. <a href="index.html#safe">Check that you have the real file</a> first. If it isn’t, delete it.',
        'Open <strong>Pipdo-Setup-x64.exe</strong> and press <strong>Install</strong>.<img src="shot-setup.webp" width="340" height="224" alt="Pipdo Setup with an Install button">',
        'In Pipdo, type <strong>Open Calculator</strong>. It works without any account.',
      ],
      foot: `Nothing happening? ${again(WINDOWS)}`,
    },
    mac: {
      title: 'The Mac companion is downloading',
      steps: [
        'Install <a href="https://ollama.com/download">Ollama</a> and run <code>ollama pull gemma3:4b</code> in Terminal.',
        'Unzip the file, open Terminal in its folder and run <code>python3 pipdo.py</code>.',
        'Choose a screenshot and ask your question.',
      ],
      foot: `Nothing happening? ${again('downloads/Pipdo-Companion-macOS.zip')} · <a href="${GUIDE}">Setup guide</a>`,
    },
    linux: {
      title: 'The Linux companion is downloading',
      steps: [
        'Install <a href="https://ollama.com/download">Ollama</a> and run <code>ollama pull gemma3:4b</code>.',
        'Extract the archive and run <code>python3 pipdo.py</code> in its folder.',
        'Choose a screenshot and ask your question.',
      ],
      foot: `Nothing happening? ${again('downloads/Pipdo-Companion-Linux.tar.gz')} · <a href="${GUIDE}">Setup guide</a>`,
    },
    zip: {
      title: 'The portable ZIP is downloading',
      steps: ['Extract the whole ZIP to a folder.', 'Open <strong>Pipdo.exe</strong> in that folder.', 'Type <strong>Open Calculator</strong> to try it.'],
      foot: `Nothing happening? ${again('downloads/Pipdo-Windows-x64.zip')} · <a href="downloads/SHA256SUMS.txt">Check the file</a>`,
    },
  };

  let panel;
  let opener;
  function show(title, steps, foot) {
    if (!panel) {
      panel = document.createElement('aside');
      panel.className = 'started';
      panel.setAttribute('role', 'status');
      document.body.append(panel);
      panel.addEventListener('click', event => { if (event.target.closest('.started-close')) hide(); });
      document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) hide(); });
    }
    panel.innerHTML = `<button type="button" class="started-close" aria-label="Close">×</button><h2>${title}</h2>${steps.length ? `<ol>${steps.map(step => `<li>${step}</li>`).join('')}</ol>` : ''}${foot ? `<p>${foot}</p>` : ''}`;
    panel.hidden = false;
  }
  function hide() {
    panel.hidden = true;
    opener?.focus({ preventScroll: true });
  }

  async function sendLink() {
    const url = 'https://pipdo.site/';
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Pipdo for Windows', url });
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      show('Link copied', [], 'Paste it in a message to yourself, then open it on your Windows PC.');
    } catch {
      show('Open this on your PC', [], '<strong>pipdo.site</strong>');
    }
  }

  document.addEventListener('click', event => {
    const link = event.target.closest('[data-download]');
    if (!link) return;
    opener = link;
    const kind = link.dataset.download === 'auto' ? 'windows' : link.dataset.download;
    if (kind === 'phone') {
      event.preventDefault();
      sendLink();
      return;
    }
    const guide = STEPS[kind];
    if (guide) show(guide.title, guide.steps, guide.foot);
  });
})();
