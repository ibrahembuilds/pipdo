/** How you talk to Pipdo: what the shortcut does, what happens to your words, and what is said back. */
export interface VoiceSettings {
  /** hold: keep the shortcut down while you speak (a tap opens the typing panel). press: once to start, again (or a pause) to send. live: starts and ends Live. */
  how: 'hold' | 'press' | 'live' | 'type';
  /** go: start after a short countdown. check: put the words in the typing panel first. */
  after: 'go' | 'check';
  /** What Windows reads aloud. "all" adds the result of tasks you asked for by voice. */
  replies: 'all' | 'questions' | 'off';
  /** Where a spoken task works. Spoken questions only read the screen. */
  works: 'drive' | 'background';
}

export const VOICE_DEFAULTS: VoiceSettings = { how: 'hold', after: 'go', replies: 'all', works: 'drive' };

const CHOICES: { [K in keyof VoiceSettings]: readonly VoiceSettings[K][] } = {
  how: ['hold', 'press', 'live', 'type'],
  after: ['go', 'check'],
  replies: ['all', 'questions', 'off'],
  works: ['drive', 'background'],
};

/** Only known settings with known values; throws on anything else you ask for. */
export function voicePatch(value: unknown): Partial<VoiceSettings> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((value ?? {}) as Record<string, unknown>)) {
    const allowed = (CHOICES as Record<string, readonly string[]>)[k];
    if (!allowed || typeof v !== 'string' || !allowed.includes(v)) throw new Error(`Unknown voice setting: ${k.slice(0, 40)}.`);
    out[k] = v;
  }
  return out as Partial<VoiceSettings>;
}

/** Below this, Windows was mostly guessing: you check the words before anything runs. */
export const SURE_ENOUGH = 0.4;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[.,!?]+/g, '')
    .replace(/^(ok |okay |hey )?(pipdo )?(please )?/, '')
    .replace(/ (please|pipdo|now)$/, '')
    .trim();

/** Words that steer a running task instead of adding to it. */
export function voiceControl(text: string): 'stop' | 'pause' | 'continue' | null {
  const t = plain(text);
  if (/^(stop|cancel|quit|abort|never ?mind|forget it)( (it|that|this|the task|everything))?$/.test(t)) return 'stop';
  if (/^(pause|wait|hold on|hang on)( (it|that|this|the task|a (second|minute|moment)))?$/.test(t)) return 'pause';
  if (/^(continue|resume|go on|carry on|keep going)( (it|that|the task))?$/.test(t)) return 'continue';
  return null;
}

/** Words that end Live. "Stop" on its own only stops the task. */
export function liveEnds(text: string): boolean {
  return /^((end|stop|close|leave|turn off) (live( mode)?|listening|the microphone)|that s all|thats all|that's all( for (now|today))?)$/.test(plain(text));
}

/** "What does this mean?" is answered, "show me how" is shown, and everything else is done. */
export function spokenMode(text: string): 'ask' | 'watch' | null {
  const t = plain(text).replace(/^(can|could) you /, '');
  if (/^show me (how|where|what|which)\b/.test(t)) return 'watch';
  // "What does this say" is a question; "what I need is a new folder" is not.
  if (/^(what|whats|what's|why|who|whos|who's|whose|which|when|where|wheres|where's|how) (?!i need|i want|we need)/.test(t)) return 'ask';
  if (/^(is|are|was|were|does|did|has|have) (it|this|that|these|those|there|the|my|any|i|we|you)\b/.test(t)) return 'ask';
  // "Do I need this?" asks; "do the list" is a job.
  if (/^do (i|we|you|they|these|those) /.test(t)) return 'ask';
  if (/^(explain|summari[sz]e|describe|read|tell me)\b/.test(t) && !/\b(and|then) (write|send|save|put|copy|open|reply|paste|email|make|create)\b/.test(t)) return 'ask';
  return null;
}

/** What the AI is told with a spoken task: the words may not be exactly what you said. */
export const SPOKEN_NOTE = '(This was spoken, and written down by speech recognition, so some words may be misheard. Go by what makes sense on this screen. If it could mean two different things, ask before acting.)';
