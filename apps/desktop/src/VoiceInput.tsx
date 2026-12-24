import { useEffect, useRef } from 'react';
import { IconMic } from './icons.tsx';
import { useListen, useVoice, Wave } from './voice.tsx';

/** Speak on Home: your words appear in the task box as you say them, and wait there for you. */
export function VoiceInput({ disabled, onText, onLive, onBusy }: {
  disabled: boolean;
  onText: (text: string) => void;
  /** The words so far, while you are still speaking. */
  onLive: (text: string) => void;
  onBusy: (value: boolean) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const { phase, error, start, finish, cancel } = useListen(onText, onLive);
  const voice = useVoice();
  const busy = phase !== 'off';
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyM' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        if (!e.repeat) button.current?.click();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [cancel]);
  useEffect(() => { if (disabled) cancel(); }, [disabled, cancel]);

  return (
    <div className="voice-input">
      <button type="button" ref={button} className="voice-button" data-phase={phase} onClick={() => (phase === 'on' ? finish() : void start())} aria-pressed={busy}
        disabled={disabled} aria-keyshortcuts="Control+M" title="Say the task (Ctrl+M). Your words appear in the box before anything starts.">
        {busy ? <><Wave level={phase === 'on' ? (voice?.level ?? 0) : 0} /> {phase === 'starting' ? 'Starting…' : phase === 'ending' ? 'One moment…' : 'Done'}</> : <><IconMic /> Speak <kbd>Ctrl M</kbd></>}
      </button>
      {busy && <p role="status">{phase === 'starting' ? 'Opening the microphone' : 'Listening. Pause to finish, Esc cancels.'}</p>}
      {!busy && error && <p role="alert">{error}</p>}
    </div>
  );
}
