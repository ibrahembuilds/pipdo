import { useRef, useState } from 'react';
import { post } from './api.ts';
import { IconCode, IconExternal, IconFolder, IconX } from './icons.tsx';

const groups = [
  ['Libraries and tools', [
    ['React', 'User interface', 'MIT', 'https://github.com/react/react'],
    ['Playwright', 'Browser automation', 'Apache 2.0', 'https://github.com/microsoft/playwright'],
    ['TypeScript', 'Application language', 'Apache 2.0', 'https://github.com/microsoft/TypeScript'],
    ['Vite', 'Desktop build', 'MIT', 'https://github.com/vitejs/vite'],
  ]],
  ['Icons and fonts', [
    ['Lobe Icons', 'AI service logos', 'MIT', 'https://github.com/lobehub/lobe-icons'],
    ['Archivo', 'Headings', 'OFL 1.1', 'https://github.com/Omnibus-Type/Archivo'],
    ['IBM Plex Mono', 'Numbers and shortcuts', 'OFL 1.1', 'https://github.com/IBM/plex'],
  ]],
  ['Design references', [
    ['freefall', 'Task controls and live steps', 'GitHub', 'https://github.com/walidboulanouar/freefall'],
    ['OpenDive', 'Screen updates and steering', 'GitHub', 'https://github.com/zicojiao/opendive'],
  ]],
] as const;

export function Sources() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const reveal = async () => {
    setError('');
    try {
      await post('/api/source-folder');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <button type="button" className="source-trigger" aria-label="Open source" title="Open source" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <IconCode /> <span>Open source</span>
      </button>
      <a className="github-star" href="https://github.com/ibrahembuilds/pipdo" target="_blank" rel="noopener noreferrer" aria-label="Star Pipdo on GitHub">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="m12 2 3.1 6.4 7 .97-5.1 4.95 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-4.95 7-.97Z"/></svg>
        <span>Star on GitHub</span>
      </a>
      <dialog className="source-dialog" ref={dialog} aria-labelledby="source-title">
        <header>
          <h2 className="page-title" id="source-title">Open source</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => dialog.current?.close()}><IconX /></button>
        </header>
        <a href="https://github.com/ibrahembuilds/pipdo" target="_blank" rel="noopener noreferrer"><strong>Star Pipdo</strong><span>Explore the code on GitHub</span><small>MIT</small><IconExternal /></a>
        <div className="local-code">
          <div>
            <strong>Pipdo</strong>
            <p>Find the interface in <code>apps/desktop/src</code> and the agent in <code>services/agent/src</code>.</p>
          </div>
          <button type="button" className="btn" onClick={reveal}><IconFolder /> Open project folder</button>
        </div>
        {error && <p role="alert">{error}</p>}
        {groups.map(([title, entries]) => (
          <section key={title}>
            <h3 className="section-title">{title}</h3>
            {entries.map(([name, detail, license, url]) => (
              <a key={name} href={url} target="_blank" rel="noopener noreferrer">
                <strong>{name}</strong><span>{detail}</span><small>{license}</small><IconExternal />
              </a>
            ))}
          </section>
        ))}
      </dialog>
    </>
  );
}
