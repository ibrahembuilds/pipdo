import { useEffect, useRef, useState } from 'react';
import { dictateTask } from './api.ts';
import { IconMic, IconStop } from './icons.tsx';

export function VoiceInput({ disabled, onText, onBusy }: {
  disabled: boolean;
  onText: (text: string) => void;
  onBusy: (value: boolean) => void;
}) {
  const session = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const toggle = async () => {
    if (session.current) {
      session.current.abort();
      return;
    }
    const ctl = new AbortController();
    session.current = ctl;
    setError('');
    setStatus('Starting microphone…');
    onBusy(true);
    try {
      const text = await dictateTask(ctl.signal, lang => setStatus('Listening · ' + lang + ' · Pause to finish'));
      if (!ctl.signal.aborted) onText(text);
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message);
    } finally {
      if (session.current === ctl) {
        session.current = null;
        setStatus('');
        onBusy(false);
      }
    }
  };

  useEffect(() => {
    const cancel = () => session.current?.abort();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyM' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        if (!e.repeat) button.current?.click();
      }
    };
    document.addEventListener('keydown', key);
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    return () => {
      cancel();
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
    };
  }, []);
  useEffect(() => { if (disabled) session.current?.abort(); }, [disabled]);

  return (
    <div className="voice-input">
      <button type="button" ref={button} className="voice-button" onClick={() => void toggle()} aria-pressed={!!status}
        disabled={disabled} aria-keyshortcuts="Control+M" title="Dictate one phrase with Windows speech (Ctrl+M). Review it before starting.">
        {status ? <><IconStop /> Cancel</> : <><IconMic /> Speak <kbd>Ctrl M</kbd></>}
      </button>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
