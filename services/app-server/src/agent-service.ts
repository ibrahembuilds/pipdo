import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildProvider, loadConfig, resolveDataDir } from '../../../packages/model-hub/src/config.ts';
import type { HubConfig, ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import { readConnections, writeConnections } from '../../../packages/model-hub/src/connections.ts';
import type { Connections } from '../../../packages/model-hub/src/connections.ts';
import { localDay, UsageLedger } from '../../../packages/model-hub/src/ledger.ts';
import { checkPolicy } from '../../../packages/model-hub/src/policy.ts';
import { resolveExecutable } from '../../../packages/model-hub/src/process.ts';
import { claudeFallbacks } from '../../../packages/model-hub/src/providers/claude-code.ts';
import { deleteSecret, hasSecret, readSecret, saveSecret } from '../../../packages/model-hub/src/secrets.ts';
import type { Provider } from '../../../packages/model-hub/src/types.ts';
import { agentEffort, agentModel, ClaudeSession, createBrain, EFFORTS } from '../../agent/src/brains.ts';
import type { Brain } from '../../agent/src/brains.ts';
import { runAgent } from '../../agent/src/agent.ts';
import type { AgentControl, AgentEvent, AgentResult, Example, HelperLike } from '../../agent/src/agent.ts';
import { windowFor } from '../../agent/src/saved.ts';
import { Helper } from '../../agent/src/helper.ts';
import type { HelperEvent, WindowInfo } from '../../agent/src/helper.ts';
import { instantCommands, SPOKEN_PHRASES } from '../../agent/src/instant.ts';
import { LIST_MAX, LIST_TASK_MAX } from '../../agent/src/tasklist.ts';
import type { ModelInfo } from '../../../packages/model-hub/src/models.ts';
import type { AgentListView, AgentMode, AgentTaskView, AgentView, AppWindowView, BrainChoice, ConnectionsView, ConnectionView, LogoKey, ModelOption, ModelSettings, ServerEvent } from './api-types.ts';
import { HttpError } from './http-error.ts';
import { createLive } from './live.ts';
import type { Live, LiveTask } from './live.ts';
import { LIST_MAX_AGE_MS, ModelLists } from './model-lists.ts';
import { createRoutineService } from './routine-service.ts';
import type { RoutineService } from './routine-service.ts';
import type { Routine } from './routines.ts';
import { Startup } from './startup.ts';
import { createSignIns, openConsole } from './signin.ts';
import type { SignInWindow } from './signin.ts';
import { tuckAway } from './tuck.ts';
import { SPOKEN_NOTE, spokenMode, SURE_ENOUGH, VOICE_DEFAULTS, voiceControl, voicePatch } from './voice.ts';
import type { VoiceSettings } from './voice.ts';

export { HttpError };

/** What the service needs from the screen helper, plus app icons and shutdown. */
export interface ScreenHelper extends HelperLike {
  icon(exe: string): Promise<string>;
  close(): void;
  readonly alive: boolean;
}

export interface AgentServiceOptions {
  home: string;
  hubConfig?: string;
  broadcast: (e: ServerEvent) => void;
  /** Tests pass a fake helper; the app starts the real one on first use. */
  startHelper?: () => Promise<ScreenHelper>;
  canOpenQuick?: () => boolean;
  /** Tests pass a fake brain. */
  makeBrain?: (pc: ProviderConfig, dataDir: string) => Brain;
  /** Pause between tasks in a list (tests shorten it). */
  listGapMs?: number;
  /** Turn off warming a Claude session in the background (tests). */
  warm?: boolean;
  /** Tests answer for the services; the app asks the real ones. */
  listModels?: ConstructorParameters<typeof ModelLists>[1];
  /** Tests set the clock and the waits, and keep Windows' own startup list out of it. */
  routines?: { now?: () => Date; countdownMs?: number; tickMs?: number; startup?: Startup };
  /** Tests answer for the official sign-in; the app opens the real one. */
  signIn?: { open?: (tool: string, args: string[], title: string, show?: boolean) => SignInWindow; ready?: (id: string) => Promise<boolean>; tool?: (id: string) => string | null; everyMs?: number; maxMs?: number; doneMs?: number };
  /** Tests shorten the ten quiet minutes after which Live turns the microphone off. */
  live?: { quietMs?: number; tickMs?: number };
}

export interface AgentService {
  view(): AgentView;
  setShortcut(body: Record<string, unknown>): Promise<void>;
  pin(body: Record<string, unknown>): string[];
  warm(): void;
  apps(): Promise<AppWindowView[]>;
  run(body: Record<string, unknown>): Promise<AgentTaskView>;
  /** Run an uploaded task list, one task after another. */
  runList(body: Record<string, unknown>): Promise<AgentListView>;
  /** Stop the task or list. `by` names the AI app that asked, when it was not you. */
  stop(by?: string): boolean;
  /** Pause after the current step, or continue. */
  pause(on: boolean, by?: string): Promise<void>;
  steer(text: string): void;
  /** The microphone is open. */
  listening(): boolean;
  /** Open the microphone for the app's Speak button, or close it (keep: use the words so far). */
  listen(body: Record<string, unknown>): Promise<void>;
  setVoice(body: Record<string, unknown>): Promise<void>;
  connections(refresh: boolean): Promise<ConnectionsView>;
  update(id: string, body: Record<string, unknown>): Promise<void>;
  /** Ask the connected services which models they have now. Lists younger than `maxAgeMs` are kept. */
  refreshModels(maxAgeMs?: number): Promise<boolean>;
  setPaid(on: boolean): void;
  /** Let MCP clients hand tasks to Pipdo (or not). */
  setMcp(on: boolean): void;
  test(id: string): Promise<{ ok: boolean; ms?: number; text?: string; model?: string; error?: string }>;
  signIn(id: string, body?: Record<string, unknown>): { command: string };
  routines: RoutineService;
  /** You and Pipdo working together, talking as it goes. */
  live: Pick<Live, 'on' | 'start' | 'change' | 'said' | 'end' | 'view'>;
  /** Windows opened Pipdo at sign-in: put its window on the taskbar, out of your way. */
  tuckAway(): Promise<void>;
  close(): void;
}

/** The MCP server that Claude Code or Codex starts; it talks to this app. */
export const MCP_SCRIPT = resolve(import.meta.dirname, '..', '..', 'mcp', 'src', 'server.ts');

const MODEL_NAME = /^[\w.:/@+\-]{1,120}$/;
const EXAMPLES_MAX = 6;
const EXAMPLE_TEXT_MAX = 20_000;
const EXAMPLE_IMAGE_MAX = 3 * 1024 * 1024;

/** Check the examples sent with a task: up to 6 PNG/JPEG pictures (3 MB each) or texts (20,000 characters). */
export function readExamples(raw: unknown): Example[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, 'Examples must be a list.');
  if (raw.length > EXAMPLES_MAX) throw new HttpError(400, `Attach up to ${EXAMPLES_MAX} examples.`);
  return raw.map((x, i): Example => {
    const e = (x ?? {}) as Record<string, unknown>;
    const name =
      typeof e.name === 'string' && e.name.trim()
        ? e.name
            .trim()
            .replace(/[\r\n]+/g, ' ')
            .slice(0, 120)
        : `example ${i + 1}`;
    if (e.kind === 'text') {
      if (typeof e.data !== 'string' || !e.data.trim()) throw new HttpError(400, `${name} is empty.`);
      if (e.data.length > EXAMPLE_TEXT_MAX) throw new HttpError(400, `${name} is too long. Text examples can be up to 20,000 characters.`);
      return { name, kind: 'text', data: e.data };
    }
    if (e.kind === 'image') {
      const m = typeof e.data === 'string' ? /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(e.data) : null;
      if (!m?.[1]) throw new HttpError(400, `${name}: pictures must be PNG or JPEG.`);
      if (Math.floor((m[1].length * 3) / 4) > EXAMPLE_IMAGE_MAX) throw new HttpError(400, `${name} is too large. Pictures can be up to 3 MB.`);
      const head = Buffer.from(m[1].slice(0, 12), 'base64');
      const png = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
      const jpg = head[0] === 0xff && head[1] === 0xd8;
      if (!png && !jpg) throw new HttpError(400, `${name}: pictures must be PNG or JPEG.`);
      return { name, kind: 'image', data: m[1], mime: png ? 'image/png' : 'image/jpeg' };
    }
    throw new HttpError(400, 'Examples are pictures or text.');
  });
}

/** Offered until a service has told us its own list. These names always mean the newest version. */
const SUGGESTED: Partial<Record<LogoKey, string[]>> = {
  claude: ['sonnet', 'haiku', 'opus', 'fable'],
  gemini: ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest'],
  openrouter: ['openrouter/auto'],
  ollama: ['qwen2.5vl:7b', 'gemma3:4b', 'llava:7b'],
};

let codexDefaultsCache: { at: number; model: string | null; effort: string | null } | null = null;

/** Codex's own default model and effort, from the model lines of its config.toml (nothing else is read). */
export function codexDefaults(file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')): { model: string | null; effort: string | null } {
  if (codexDefaultsCache && Date.now() - codexDefaultsCache.at < 60_000) return codexDefaultsCache;
  let model: string | null = null;
  let effort: string | null = null;
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break; // only top-level keys; tables come after
      const m = /^\s*(model|model_reasoning_effort)\s*=\s*"([^"]{1,120})"/.exec(line);
      if (m?.[1] === 'model') model = m[2] ?? null;
      if (m?.[1] === 'model_reasoning_effort') effort = m[2] ?? null;
    }
  } catch {
    /* no Codex config */
  }
  codexDefaultsCache = { at: Date.now(), model, effort };
  return codexDefaultsCache;
}

/** Most models to send to the window at once; OpenRouter alone has hundreds. */
const OPTIONS_MAX = 200;

/** What the screen agent uses with a connection, worked out from your choice and the service's own list. */
export function screenChoice(pc: ProviderConfig, lists?: ModelLists) {
  const list = lists?.models(pc) ?? [];
  const canSee = (m: ModelInfo) => m.images ?? seesImages(pc, m.id);
  // A connection marked free never offers a model that costs money.
  const offered = list.filter((m) => canSee(m) && (pc.billing !== 'free' || m.free === true));
  const auto = ((): string | null => {
    // "sonnet" always means the newest Sonnet: quick enough for one look per step, and it sees well.
    if (pc.type === 'claude-code') return agentModel({ ...pc, agentModel: null });
    if (pc.type === 'codex') return offered.find((m) => m.isDefault)?.id ?? codexDefaults().model;
    const own = pc.model ?? null;
    if (!list.length || (own && offered.some((m) => m.id === own))) return own;
    // The usual model is gone or cannot see. Take one that can, but only where it costs nothing.
    if (!pc.local && pc.billing !== 'free') return own;
    const family = /gemma|qwen|llava|gemini|nemotron/i.exec(own ?? '')?.[0].toLowerCase();
    return (offered.find((m) => family && m.id.toLowerCase().includes(family)) ?? offered[0])?.id ?? own;
  })();
  const model = pc.agentModel || auto;
  const info = list.find((m) => m.id === model);
  const efforts = info?.efforts ?? EFFORTS[pc.type] ?? [];
  const wanted = agentEffort(pc);
  const effort = wanted && efforts.includes(wanted) ? wanted : null;
  return { list, offered, auto, model, info, efforts, effort, sees: info ? canSee(info) : seesImages(pc, model) };
}

/** The model and effort the screen agent uses with a connection, and the choices to offer. */
export function screenSettings(pc: ProviderConfig, lists?: ModelLists): ModelSettings {
  const c = screenChoice(pc, lists);
  const option = (id: string): ModelOption => {
    const m = c.list.find((x) => x.id === id);
    return { id, name: m?.name ?? (SUGGESTED.claude?.includes(id) && pc.type === 'claude-code' ? id.charAt(0).toUpperCase() + id.slice(1) : id), note: m?.note ?? '', older: !!m?.older, isNew: !!m && !!lists?.isNew(pc, m), free: !!m?.free };
  };
  const ids = c.offered.length ? c.offered.map((m) => m.id) : (SUGGESTED[logoFor(pc)] ?? []).filter((m) => seesImages(pc, m));
  const extra = [pc.agentModel || null, c.auto].filter((m): m is string => !!m && !ids.includes(m) && (m === pc.agentModel || seesImages(pc, m)));
  const defaultEffort = pc.type === 'codex' ? (codexDefaults().effort ?? c.info?.defaultEffort ?? null) : (c.info?.defaultEffort ?? null);
  return {
    model: pc.agentModel || null,
    effort: c.effort,
    defaultModel: c.auto,
    defaultEffort,
    modelName: c.model ? option(c.model).name : null,
    models: [...extra, ...ids].slice(0, OPTIONS_MAX).map(option),
    efforts: c.efforts,
    checkedAt: lists?.checkedAt(pc) ?? null,
  };
}
const RECENT_MAX = 40;
/** Pause between tasks in a list, so each starts from a settled screen. */
const LIST_GAP_MS = 1500;
/** Time to read a spoken task before it starts. */
const COUNTDOWN_MS = 2200;

/** Models that can look at a screenshot. Claude and Codex always can; others go by name. */
export function seesImages(pc: ProviderConfig, model: string | null): boolean {
  if (pc.type === 'claude-code' || pc.type === 'codex') return true;
  if (!model) return false;
  return /gemini|gemma-?[3-9]|gpt-4o|gpt-4\.1|gpt-[5-9]|claude|[-_.]vl\b|-vl[-:]|vl:|vision|llava|pixtral|qwen2\.5-?vl|qwen3-?vl|llama-?4|mistral-small-3|minicpm-v|moondream|openrouter\/auto/i.test(model);
}

export function logoFor(pc: ProviderConfig): LogoKey {
  const m = `${pc.model ?? ''} ${pc.agentModel ?? ''}`.toLowerCase();
  if (pc.type === 'claude-code') return 'claude';
  if (pc.type === 'codex') return 'codex';
  if (pc.type === 'opencode') return m.includes('gemma') ? 'gemma' : m.includes('deepseek') ? 'deepseek' : m.includes('gemini') ? 'gemini' : 'opencode';
  const u = (pc.baseUrl ?? '').toLowerCase();
  const name = `${pc.id} ${pc.label ?? ''}`.toLowerCase();
  if (u.includes('openrouter') || name.includes('openrouter')) return 'openrouter';
  if (u.includes('generativelanguage') || name.includes('gemini') || m.includes('gemini')) return 'gemini';
  if (u.includes(':11434') || name.includes('ollama')) return 'ollama';
  if (u.includes(':1234') || /lm ?studio/.test(name)) return 'lmstudio';
  if (u.includes('openai.com')) return 'openai';
  return 'generic';
}

const SHORT: Record<LogoKey, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  gemma: 'Gemma',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  opencode: 'OpenCode',
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  generic: 'Local model',
};

/** The official app or page behind each service: what to install, and where to get it or a key. */
const OFFICIAL: Record<string, { app: string; url: string }> = {
  'claude-code': { app: 'Claude Code', url: 'https://claude.com/product/claude-code' },
  codex: { app: 'Codex', url: 'https://openai.com/codex/' },
  opencode: { app: 'OpenCode', url: 'https://opencode.ai' },
  ollama: { app: 'Ollama', url: 'https://ollama.com/download' },
  lmstudio: { app: 'LM Studio', url: 'https://lmstudio.ai' },
  openrouter: { app: 'OpenRouter', url: 'https://openrouter.ai/keys' },
  gemini: { app: 'Google AI Studio', url: 'https://aistudio.google.com/apikey' },
};
const official = (pc: ProviderConfig) => OFFICIAL[pc.type] ?? OFFICIAL[logoFor(pc)] ?? null;
const notInstalled = (pc: ProviderConfig) => `${official(pc)?.app ?? SHORT[logoFor(pc)]} isn’t on this PC yet. Get it, and Pipdo notices when it’s there.`;

/** The service's own program, when it needs one. */
function toolPath(pc: ProviderConfig): string | null {
  const how = SIGN_IN[pc.type];
  if (!how) return null;
  return resolveExecutable(how.name, { explicit: pc.command, fallbacks: pc.type === 'claude-code' ? claudeFallbacks() : [] }).path ?? null;
}

/** Say what went wrong in plain words; the raw text is for logs, not for people. */
export function plainError(pc: ProviderConfig, raw: string): string {
  const name = official(pc)?.app ?? SHORT[logoFor(pc)];
  const m = raw.replace(/^\[[\w-]+\]\s*/, '').trim();
  if (/not found\b.*|not installed/i.test(m) && SIGN_IN[pc.type]) return notInstalled(pc);
  if (/not logged in|please run \/login|invalid authentication|not signed in/i.test(m)) return `${name} is installed but not signed in. Press Sign in and finish in your browser.`;
  if (/^no local server|request failed: fetch failed/i.test(m)) return pc.local ? `${name} isn’t running on this PC. Open it, then press Check again.` : `Could not reach ${name}. Check your internet connection and try again.`;
  if (/^missing [A-Z_]+$|^add your key/i.test(m)) return 'Add your key first.';
  if (/^HTTP 40[13]/.test(m)) return `${name} refused the key. Check that it is complete and still active.`;
  if (/^HTTP 402/.test(m)) return `${name} says this account has no credit left.`;
  if (/^HTTP 404/.test(m)) return `${name} does not have this model. Pick another one under Model and effort.`;
  if (/^HTTP 429/.test(m)) return `${name} is busy or this account’s allowance is used up. Try again later.`;
  if (/^HTTP 5\d\d/.test(m)) return `${name} has a problem on its side. Try again later.`;
  if (/timed out|timeout/i.test(m)) return `${name} took too long to answer. Try again.`;
  return m;
}

function destination(pc: ProviderConfig): string {
  if (pc.local) return 'This PC';
  switch (pc.type) {
    case 'claude-code':
      return 'Anthropic, through the Claude Code app';
    case 'codex':
      return 'OpenAI, through the Codex app';
    case 'opencode':
      return 'OpenCode Zen or the model’s own service';
    default:
      try {
        return new URL(pc.baseUrl ?? '').hostname;
      } catch {
        return 'Unknown';
      }
  }
}

/** asks: it puts its questions in its own window, and can't tell whether you are signed in. */
const SIGN_IN: Record<string, { name: string; args: string[]; asks?: boolean }> = {
  'claude-code': { name: 'claude', args: ['auth', 'login'] },
  codex: { name: 'codex', args: ['login'] },
  opencode: { name: 'opencode', args: ['auth', 'login'], asks: true },
};

const str = (v: unknown, name: string, max = 2000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `Missing ${name}.`);
  if (v.length > max) throw new HttpError(400, `${name} is too long.`);
  return v.trim();
};

export function createAgentService(o: AgentServiceOptions): AgentService {
  const dataDirOf = (config: HubConfig) => resolveDataDir(config);
  const tasksFile = () => join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'tasks.json');

  let helperP: Promise<ScreenHelper> | null = null;
  let helperError: string | null = process.platform === 'win32' || o.startHelper ? null : 'The screen agent runs on Windows only.';
  const lists = new ModelLists(join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'models.json'), o.listModels);
  /** Asking starts the services' own programs, so tests that fake the AI leave it out unless they answer for it. */
  const asksForModels = !!o.listModels || (!o.makeBrain && o.warm !== false);
  /** The connection as the screen agent runs it: automatic choices filled in, efforts the model does not take left out. */
  const forScreen = (pc: ProviderConfig): ProviderConfig => {
    const c = screenChoice(pc, lists);
    return { ...pc, agentModel: c.model, agentEffort: c.effort };
  };
  const sees = (pc: ProviderConfig) => screenChoice(pc, lists).sees;
  let running: { view: AgentTaskView; ctl: AbortController; steering: string[]; control: AgentControl; helper: ScreenHelper; stoppedBy?: string } | null = null;
  let warmBrain: { key: string; brain: Brain } | null = null;
  let recent: AgentTaskView[] = [];
  let connCache: { at: number; view: ConnectionsView } | null = null;
  /** Counts changes, so an answer that was on its way during one is not kept. */
  let connChanges = 0;
  /** Health checks are slow (up to 20 s), so a settings change reuses them; "Check again" runs them fresh. */
  const health = new Map<string, { at: number; a: { ok: boolean; detail: string } }>();
  const iconCache = new Map<string, string | null>();
  let appHwnds: number[] = [];
  let closed = false;
  let quickKey = false;
  let listening = false;
  let listeningFrom = 'app';
  let counting: ((go: boolean) => void) | null = null;
  const voiceFile = () => join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'voice.json');
  const voice = { ...VOICE_DEFAULTS, canListen: false, language: '' };
  try {
    Object.assign(voice, voicePatch(JSON.parse(readFileSync(voiceFile(), 'utf8'))));
  } catch { /* use defaults */ }

  /** Tell the helper how the shortcut listens. It loads the words now, so the first press answers at once. */
  async function voiceToHelper(h: ScreenHelper, forLive = false): Promise<void> {
    // With "live" the shortcut only tells the app it was pressed, like "type".
    const r = await h.call<{ listen?: boolean; language?: string }>('voice', { how: voice.how === 'live' ? 'type' : voice.how, prepare: forLive || voice.how !== 'type', wait: forLive, phrases: SPOKEN_PHRASES });
    voice.canListen = r.listen === true;
    voice.language = r.language ?? '';
  }

  async function setVoice(body: Record<string, unknown>): Promise<void> {
    if (!o.canOpenQuick) throw new HttpError(409, 'Open the desktop version to change voice settings.');
    let patch: Partial<VoiceSettings>;
    try {
      patch = voicePatch(body);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const next: VoiceSettings = { how: voice.how, after: voice.after, replies: voice.replies, works: voice.works, ...patch };
    const f = voiceFile();
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(`${f}.tmp`, JSON.stringify(next, null, 2));
    renameSync(`${f}.tmp`, f);
    const how = voice.how;
    Object.assign(voice, next);
    if (next.how !== how) await voiceToHelper(await helper());
    o.broadcast({ type: 'connections' });
  }

  async function listen(body: Record<string, unknown>): Promise<void> {
    const on = body.on === true;
    if (on && live.on()) throw new HttpError(409, 'Live is already listening.');
    if (on && (running || list?.state === 'running')) throw new HttpError(409, 'Wait for the current task to finish.');
    if (on && listening) throw new HttpError(409, 'Already listening.');
    const h = await helper();
    if (on && !voice.canListen) await voiceToHelper(h);
    if (on && !voice.canListen) throw new HttpError(503, 'Install a speech language in Windows Settings, then try again.');
    const r = await h.call<{ on?: boolean }>('listen', { on, keep: body.keep === true });
    if (on && r.on !== true) throw new HttpError(409, 'The microphone is busy. Try again in a moment.');
  }

  const shortcutFile = () => join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'shortcut.json');
  let shortcut = 'Ctrl+Shift+Space';
  let changing = false;
  function binding(value: unknown) {
    if (value === 'Off') return { modifiers: 0, key: 0 };
    if (typeof value !== 'string' || !/^Ctrl\+(Alt|Shift)\+(Space|[A-Z0-9])$/.test(value) || value === 'Ctrl+Alt+P') {
      throw new HttpError(400, 'Choose another shortcut. Ctrl+Alt+P opens Pipdo.');
    }
    const key = value.split('+')[2]!;
    return { modifiers: value.includes('Alt') ? 3 : 6, key: key === 'Space' ? 32 : key.charCodeAt(0) };
  }
  try {
    const saved: unknown = JSON.parse(readFileSync(shortcutFile(), 'utf8'));
    if (typeof saved === 'string' && binding(saved)) shortcut = saved;
  } catch { /* use default */ }

  async function setShortcut(body: Record<string, unknown>) {
    if (!o.canOpenQuick) throw new HttpError(409, 'Open the desktop version to set a shortcut.');
    if (changing) throw new HttpError(409, 'Already changing the shortcut.');
    const value = body.shortcut;
    const next = binding(value);
    changing = true;
    try {
      const h = await helper();
      const path = shortcutFile();
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path + '.tmp', JSON.stringify(value));
      const result = await h.call<{ registered: boolean }>('shortcut', next);
      if (!result.registered) throw new HttpError(409, 'Windows could not reserve that shortcut. Try another combination.');
      try { renameSync(path + '.tmp', path); }
      catch (error) {
        await h.call('shortcut', binding(shortcut));
        throw error;
      }
      shortcut = String(value);
      quickKey = shortcut !== 'Off';
      o.broadcast({ type: 'connections' });
    } finally { changing = false; }
  }

  try {
    const saved = JSON.parse(readFileSync(tasksFile(), 'utf8')) as AgentTaskView[];
    if (Array.isArray(saved)) recent = saved.slice(0, RECENT_MAX);
  } catch {
    /* first run */
  }

  // Store only the user's saved wording, never attachments, execution mode or window handles.
  const pinFile = () => join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'pins.json');
  let pins: string[] = [];
  try {
    const data: unknown = JSON.parse(readFileSync(pinFile(), 'utf8'));
    if (Array.isArray(data)) pins = data.filter(t => typeof t === 'string' && t.length <= 2000).slice(0, 12);
  } catch { /* first use */ }

  function pin(body: Record<string, unknown>) {
    const text = str(body.task, 'task');
    if (typeof body.pinned !== 'boolean') throw new HttpError(400, 'Choose whether to pin this task.');
    const next = pins.filter(t => t !== text);
    if (body.pinned) next.unshift(text);
    if (next.length > 12) throw new HttpError(400, 'Unpin a task first. You can keep up to 12.');
    const path = pinFile();
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path + '.tmp', JSON.stringify(next));
    renameSync(path + '.tmp', path);
    pins = next;
    return pins;
  }

  const listFile = () => join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'list.json');
  /** The task list running now, or the last one. */
  let list: AgentListView | null = null;
  let listStop = false;
  try {
    const l = JSON.parse(readFileSync(listFile(), 'utf8')) as AgentListView;
    if (l && Array.isArray(l.items)) {
      // The app closed while it ran.
      if (l.state === 'running') {
        l.state = 'stopped';
        l.current = -1;
        for (const it of l.items) if (it.state === 'waiting' || it.state === 'running') it.state = 'skipped';
      }
      list = l;
    }
  } catch {
    /* none yet */
  }

  const saveJson = (f: string, data: unknown) => {
    try {
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 1));
      renameSync(`${f}.tmp`, f);
    } catch {
      /* the lists are a convenience; never fail a task over them */
    }
  };
  const saveRecent = () => saveJson(tasksFile(), recent);
  const publishList = () => {
    if (!list) return;
    saveJson(listFile(), list);
    o.broadcast({ type: 'list', list: structuredClone(list) });
  };

  /** Show the sentence with a short countdown. True when it runs out or you press Start now. */
  function countdown(h: ScreenHelper, text: string, hint: string, ms = COUNTDOWN_MS): Promise<boolean> {
    counting?.(false);
    return new Promise((resolve) => {
      const done = (go: boolean) => {
        clearTimeout(timer);
        if (counting === done) counting = null;
        resolve(go);
      };
      const timer = setTimeout(() => done(false), ms + 5000);
      timer.unref?.();
      counting = done;
      h.call('voiceBar', { state: 'count', text, hint, ms }).catch(() => done(false));
    });
  }

  /** You said something with the shortcut: a new task, or words for the one that is running. */
  async function spokenEvent(h: ScreenHelper, event: Extract<HelperEvent, { event: 'spoken' }>): Promise<void> {
    const text = event.text.trim().slice(0, 1000);
    const bar = (state: 'off' | 'sorry', words = '') => h.call('voiceBar', { state, text: words }).catch(() => {});
    if (!text) return void bar('off');
    const control = voiceControl(text);
    if (running || list?.state === 'running') {
      if (control === 'stop') stop();
      else if (!running) return void bar('sorry', 'Between two tasks. Say it again in a moment.');
      else if (control === 'pause') await pause(true, 'voice');
      else if (control === 'continue') await pause(false, 'voice');
      else {
        // Before the first await: the task reads its notes as soon as you stop speaking.
        const r = running;
        steer(text, true);
        if (r.view.pausedBy === 'mouse') await h.call('resume', { by: 'talk' }).catch(() => {});
      }
      return void bar('off');
    }
    if (control) return void bar('off');
    if (!o.canOpenQuick?.()) return void bar('sorry', 'Pipdo is busy with a routine. Try again when it is done.');
    const direct = instantCommands(text);
    if (event.sure < SURE_ENOUGH || (!direct && voice.after === 'check')) {
      void bar('off');
      await h.call('quick', { text: event.sure < SURE_ENOUGH ? 'I may have misheard. Fix the words, then press Enter.' : 'Check the words, then press Enter.', fill: text });
      return;
    }
    if (direct) {
      void bar('off');
      await runFrom(h, text, 'drive', event.hwnd, true);
      return;
    }
    const mode = spokenMode(text) ?? voice.works;
    const a = view();
    const b = a.brains.find((x) => x.id === a.brain);
    if (!b) return void bar('sorry', 'Connect an AI in Pipdo first. Short ones like “open notepad” work without it.');
    const doing = mode === 'ask' ? 'reads the screen and answers' : mode === 'watch' ? 'shows you where' : mode === 'background' ? 'works in this window' : 'uses the mouse';
    if (!(await countdown(h, text, `${b.name}${b.modelName ? ` · ${b.modelName}` : ''}   ·   ${doing}`))) return;
    await runFrom(h, text, mode, event.hwnd, true);
  }

  /** Start a task from the quick panel or your voice, in the window you were in. */
  async function runFrom(h: ScreenHelper, task: string, mode: AgentMode, hwnd: number, spoken = false): Promise<void> {
    const x: LaunchOptions = spoken ? { spoken, prompt: `${task}\n\n${SPOKEN_NOTE}` } : {};
    const direct = mode === 'drive' ? instantCommands(task) : null;
    if (direct?.length === 1 && direct[0]?.verb === 'open') {
      await run({ task, mode }, x);
      return;
    }
    const target = (await h.windows()).find((w) => w.hwnd === hwnd);
    if (hwnd && !target) throw new Error('The selected window closed. Try the shortcut again.');
    if (!o.canOpenQuick?.()) return;
    await run({ task, mode, hwnd: target && !isOurWindow(target) ? target.hwnd : null }, x);
  }

  async function quickEvent(h: ScreenHelper, event: HelperEvent) {
    if (closed) return;
    if (event.event === 'voice') {
      if (event.from === 'live') {
        // Live does not lock the app the way one sentence does.
        if (event.state === 'off') live.micClosed(event.problem ?? '');
        else live.hearing(event.text);
      } else {
        listening = event.state === 'listening';
        listeningFrom = event.from;
      }
      const { state, from, text, level, problem } = event;
      o.broadcast({ type: 'voice', state, from, text, level, problem: problem || undefined });
      return;
    }
    if (event.event === 'spoken' && event.live) return live.said(event.text, { spoken: true, sure: event.sure, also: event.also, hwnd: event.hwnd });
    if (event.event === 'live') {
      if (event.action === 'end') live.end();
      else await live.change({ mic: event.action === 'unmute' });
      return;
    }
    // A running task reads what you typed in the box itself.
    if (event.event === 'note' && !running) return live.said(event.text);
    if (!o.canOpenQuick) return;
    if (event.event === 'countdown') return counting?.(event.go);
    if (event.event === 'shortcut' && live.on()) {
      if (voice.how === 'live') live.end();
      else await h.call('note');
      return;
    }
    if (event.event === 'shortcut' && voice.how === 'live' && !running && list?.state !== 'running') {
      await live.start({});
      return;
    }
    if (event.event === 'spoken') return spokenEvent(h, event);
    if (event.event !== 'shortcut' && event.event !== 'quick') return;
    // While it works, a tap opens the box for telling it something.
    if (event.event === 'shortcut' && running && !running.view.question && running.view.mode !== 'ask') {
      await h.call('note');
      return;
    }
    if (running || list?.state === 'running' || !o.canOpenQuick()) return;
    if (event.event === 'shortcut') {
      const a = view();
      const name = a.brains.find(b => b.id === a.brain)?.name;
      await h.call('quick', { text: name ? 'Screen AI: ' + name + '   ·   Review before starting' : 'Local tasks only   ·   Connect an AI for screen questions' });
      return;
    }
    if (!event.text.trim()) return;
    await runFrom(h, event.text, event.mode, event.hwnd);
  }

  function helper(): Promise<ScreenHelper> {
    if (helperError && !o.startHelper) return Promise.reject(new HttpError(503, helperError));
    if (helperP) return helperP;
    const start = o.startHelper ?? (() => Helper.start(o.home) as Promise<ScreenHelper>);
    helperP = start().then(
      (h) => {
        helperError = null;
        (h as Partial<ScreenHelper>).on?.('event', e => {
          void quickEvent(h, e).catch(err => {
            o.broadcast({ type: 'error', message: err.message });
            void h.call('voiceBar', { state: 'off' }).catch(() => {});
            void h.pill('error', err.message).catch(() => {});
          });
        });
        if (o.canOpenQuick) {
          void voiceToHelper(h).then(() => o.broadcast({ type: 'connections' })).catch(() => {});
          void h.call<{ registered: boolean }>('shortcut', binding(shortcut)).then(r => {
            quickKey = r.registered && shortcut !== 'Off';
            o.broadcast({ type: 'connections' });
          }).catch(() => {});
        }
        (h as unknown as { on?: (e: string, f: () => void) => void }).on?.('exit', () => {
          quickKey = false;
          // Nothing hears you any more, so no window may keep waiting for words.
          live.end(true);
          if (listening) o.broadcast({ type: 'voice', state: 'off', from: listeningFrom, text: '', level: 0, problem: 'Listening stopped. Try again.' });
          listening = false;
          helperP = null;
        });
        return h;
      },
      (e: Error) => {
        helperP = null;
        helperError = `The screen helper did not start: ${e.message}`;
        throw new HttpError(503, helperError);
      },
    );
    return helperP;
  }

  const brainKey = (pc: ProviderConfig) => {
    const p = forScreen(pc);
    return `${p.id}|${p.agentModel ?? ''}|${p.agentEffort ?? ''}`;
  };

  /** Whether a service can be used at all: its program is on this PC, or its key is saved. Quick, so it does not ask the service. */
  const connectedCache = new Map<string, { at: number; ok: boolean }>();
  function isConnected(pc: ProviderConfig, dataDir: string): boolean {
    if (o.makeBrain) return true;
    const key = `${pc.id}|${pc.command ?? ''}`;
    const hit = connectedCache.get(key);
    if (hit && Date.now() - hit.at < 5000) return hit.ok;
    let ok = true;
    if (SIGN_IN[pc.type]) ok = toolPath(pc) !== null;
    else if (pc.apiKeyEnv) {
      try {
        ok = !!process.env[pc.apiKeyEnv] || hasSecret(dataDir, pc.id);
      } catch {
        ok = false;
      }
    }
    connectedCache.set(key, { at: Date.now(), ok });
    return ok;
  }

  /** The services that can drive the screen now. */
  const usable = (config: HubConfig, dataDir: string) => config.providers.filter((p) => p.enabled !== false && sees(p) && isConnected(p, dataDir));

  async function refreshModels(maxAgeMs = 0): Promise<boolean> {
    if (!asksForModels || closed) return false;
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const on = config.providers.filter((p) => p.enabled !== false && isConnected(p, dataDir));
    const changed = await lists.refresh(on, { maxAgeMs, keyFor: (p) => (p.apiKeyEnv ? process.env[p.apiKeyEnv] || readSecret(dataDir, p.id) || undefined : undefined) });
    if (changed && !closed) {
      connCache = null;
      o.broadcast({ type: 'connections' });
    }
    return changed;
  }

  /** Your pick, or else a plan you already have. Services that charge per use or may train are never picked for you. */
  function chosenBrain(config: HubConfig, conn: Connections): ProviderConfig | undefined {
    const on = usable(config, dataDirOf(config));
    const pick = conn.agentBrain ? on.find((p) => p.id === conn.agentBrain) : undefined;
    return pick ?? on.find((p) => p.type === 'claude-code') ?? on.find((p) => p.type === 'codex') ?? on.find((p) => p.local);
  }

  function newBrain(pc: ProviderConfig, dataDir: string): Brain {
    if (o.makeBrain) return o.makeBrain(forScreen(pc), dataDir);
    return createBrain(forScreen(pc), { dataDir, secret: (id) => readSecret(dataDir, id) });
  }

  function takeBrain(pc: ProviderConfig, dataDir: string): Brain {
    const key = brainKey(pc);
    if (warmBrain && warmBrain.key === key && (warmBrain.brain as ClaudeSession).fresh !== false) {
      const b = warmBrain.brain;
      warmBrain = null;
      return b;
    }
    if (warmBrain) {
      warmBrain.brain.close();
      warmBrain = null;
    }
    return newBrain(pc, dataDir);
  }

  /** Start Claude Code ahead of time so the first step does not wait for it to boot. */
  function warm(): void {
    if (o.warm === false || closed || running || process.platform !== 'win32') return;
    try {
      const { config } = loadConfig(o.hubConfig);
      const pc = chosenBrain(config, readConnections(dataDirOf(config)));
      if (!pc || pc.type !== 'claude-code') return;
      const key = brainKey(pc);
      if (warmBrain?.key === key && (warmBrain.brain as ClaudeSession).fresh) return;
      warmBrain?.brain.close();
      warmBrain = { key, brain: newBrain(pc, dataDirOf(config)) };
    } catch {
      warmBrain = null;
    }
  }

  const today = () => localDay();
  const tasksToday = () => recent.filter((t) => localDay(new Date(t.startedAt)) === today()).length + (running ? 1 : 0);

  function view(): AgentView {
    let brain: string | null = null;
    let brains: BrainChoice[] = [];
    try {
      const { config } = loadConfig(o.hubConfig);
      const dataDir = dataDirOf(config);
      const conn = readConnections(dataDir);
      brain = chosenBrain(config, conn)?.id ?? null;
      brains = usable(config, dataDir).map((p) => {
        const billing = p.billing ?? (p.local ? 'local' : p.type === 'openai-compatible' ? 'per-token' : 'subscription');
        const dataUse = p.dataUse ?? (p.local ? 'on-device' : 'standard');
        return {
          id: p.id,
          name: SHORT[logoFor(p)],
          logo: logoFor(p),
          ...screenSettings(p, lists),
          billing,
          dataUse,
          blocked: billing === 'per-token' && !config.policy.allowPaid ? 'paid' : dataUse === 'may-train' && !conn.screenConsent?.[p.id] ? 'consent' : null,
        };
      });
    } catch {
      /* no config */
    }
    return {
      available: !helperError,
      detail: helperError ?? 'Ready. Move your mouse to pause it; press Esc twice or click Stop to stop it.',
      running: running?.view ?? null,
      recent: recent.slice(0, 20).map((t) => ({ ...t, save: routines.saveView(t) })),
      pins,
      quickKey,
      shortcut: o.canOpenQuick ? shortcut : null,
      voice: o.canOpenQuick ? { ...voice } : null,
      brain,
      brains,
      tasksToday: tasksToday(),
      list,
      live: live.view(),
    };
  }

  async function iconFor(h: ScreenHelper, exe: string): Promise<string | null> {
    if (!exe) return null;
    if (iconCache.has(exe)) return iconCache.get(exe) ?? null;
    const png = await h.icon(exe).catch(() => '');
    const uri = png ? `data:image/png;base64,${png}` : null;
    iconCache.set(exe, uri);
    return uri;
  }

  const isOurWindow = (w: WindowInfo) => /(?:^| · )(?:Pipdo|Copy My Job)$/i.test(w.title) && /msedge|chrome|electron|copy/i.test(w.process);

  async function apps(): Promise<AppWindowView[]> {
    const h = await helper();
    const wins = (await h.windows()).filter((w) => w.title.trim() && !isOurWindow(w) && w.w > 80 && w.h > 60);
    const seen = new Set<string>();
    const out: AppWindowView[] = [];
    for (const w of wins) {
      const key = `${w.process}|${w.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ hwnd: w.hwnd, title: w.title.slice(0, 120), process: w.process, icon: await iconFor(h, w.exe), foreground: !!w.foreground });
      if (out.length >= 14) break;
    }
    return out;
  }

  function publish(): void {
    if (running) o.broadcast({ type: 'agent', task: { ...running.view, steps: [...running.view.steps], said: [...running.view.said], notes: [...running.view.notes] } });
  }

  function apply(v: AgentTaskView, e: AgentEvent): void {
    switch (e.type) {
      case 'start':
        v.instant = e.instant;
        if (e.instant) {
          v.brain = null;
          v.brainLabel = null;
          v.brainLogo = null;
          v.model = null;
        }
        v.phase = 'looking';
        break;
      case 'look':
        v.app = { process: e.app, title: e.title, exe: e.exe };
        v.turns = e.turn;
        v.phase = 'looking';
        break;
      case 'thinking':
        v.phase = 'thinking';
        break;
      case 'thought':
        v.firstMs = e.firstMs ?? e.ms;
        v.phase = 'acting';
        break;
      case 'step': {
        const i = v.steps.findIndex((s) => s.id === e.id);
        const s = { id: e.id, turn: e.turn, text: e.text, status: e.status, note: e.note, ms: e.ms };
        if (i >= 0) v.steps[i] = s;
        else v.steps.push(s);
        if (v.steps.length > 200) v.steps.splice(0, v.steps.length - 200);
        v.phase = 'acting';
        break;
      }
      case 'confirm':
        v.confirm = e.text;
        v.phase = 'confirm';
        break;
      case 'confirmed':
        v.confirm = null;
        v.phase = 'acting';
        break;
      case 'say':
        v.said.push(e.text.slice(0, 600));
        v.chat.push({ from: 'ai', kind: 'say', text: e.text.slice(0, 600), at: new Date().toISOString() });
        break;
      case 'pause':
        v.paused = e.on;
        v.pausedBy = e.on ? e.by : null;
        v.phase = e.on ? 'paused' : 'acting';
        break;
      case 'question':
        v.question = e.text.slice(0, 600);
        v.phase = 'asking';
        v.chat.push({ from: 'ai', kind: 'question', text: e.text.slice(0, 600), at: new Date().toISOString() });
        break;
      case 'answer':
        v.question = null;
        v.phase = 'thinking';
        if (e.text) v.chat.push({ from: 'you', kind: 'answer', text: e.text.slice(0, 1000), at: new Date().toISOString() });
        break;
      case 'heard':
        v.notes.push(e.text.slice(0, 1000));
        v.chat.push({ from: 'you', kind: 'note', text: e.text.slice(0, 1000), at: new Date().toISOString() });
        break;
      case 'handover': {
        // The saved steps stopped fitting, so an AI finishes the task.
        v.repeat = 'helped';
        const text = `A saved step did not fit any more: ${e.why}. ${v.brainLabel ?? 'The AI'} is finishing the task.`;
        v.said.push(text);
        v.chat.push({ from: 'ai', kind: 'say', text, at: new Date().toISOString() });
        v.phase = 'thinking';
        break;
      }
      case 'end':
        v.state = e.outcome;
        v.summary = e.summary;
        v.turns = e.turns;
        v.ms = e.ms;
        v.endedAt = new Date().toISOString();
        v.phase = 'ended';
        v.confirm = null;
        v.paused = false;
        v.pausedBy = null;
        if (e.outcome !== 'asked') v.question = null;
        break;
    }
  }

  async function hideApp(h: ScreenHelper): Promise<void> {
    const ours = (await h.windows()).filter(isOurWindow);
    appHwnds = ours.map((w) => w.hwnd);
    for (const w of ours.filter(w => !w.minimized)) await h.call('minimize', { hwnd: w.hwnd }).catch(() => {});
    if (ours.some(w => !w.minimized)) await new Promise((r) => setTimeout(r, 150));
  }

  async function showApp(h: ScreenHelper): Promise<void> {
    for (const hwnd of appHwnds) {
      await h.call('restore', { hwnd }).catch(() => {});
      await h.call('activate', { hwnd }).catch(() => {});
    }
  }

  interface LaunchOptions {
    /** Set for a task from a task list. */
    list?: NonNullable<AgentTaskView['list']>;
    /** What the AI is told, when it differs from the task shown. */
    prompt?: string;
    examples?: Example[];
    noInstant?: boolean;
    /** You said it instead of typing it. */
    spoken?: boolean;
    routine?: { r: Routine; scheduled: boolean };
    live?: LiveTask;
  }

  /** The AI for this task: checked against what is connected, allowed and left for today. */
  function pickBrain(wanted: string | null): ProviderConfig {
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    const pc = wanted ? config.providers.find((p) => p.id === wanted) : chosenBrain(config, conn);
    if (!pc) throw new HttpError(409, 'Connect an AI first. Open Connections to set up Claude or Codex, or add a key.');
    if (pc.enabled === false) throw new HttpError(409, `${SHORT[logoFor(pc)]} is turned off. Turn it on in Connections.`);
    if (!isConnected(pc, dataDir)) throw new HttpError(409, `${SHORT[logoFor(pc)]} is not connected yet. Set it up in Connections.`);
    const { model, sees: ok } = screenChoice(pc, lists);
    if (!ok) throw new HttpError(409, `${model ?? pc.id} cannot look at the screen. Pick a model that sees images for it in Connections.`);
    const prov = buildProvider(pc, dataDir);
    const pol = checkPolicy(prov, config.policy);
    if (!pol.ok) throw new HttpError(403, `${SHORT[logoFor(pc)]} is not allowed here: ${pol.reason}.`);
    if (prov.dataUse === 'may-train' && !conn.screenConsent?.[pc.id]) {
      throw new HttpError(403, `${SHORT[logoFor(pc)]} is a free tier that may train on what it sees. Agree to send it screenshots in Connections first, or pick another AI.`);
    }
    const cap = config.policy.subscriptionDailyCap;
    if (prov.billing === 'subscription' && cap !== undefined) {
      const used = new UsageLedger(join(dataDir, 'usage.json')).get(pc.id).calls;
      if (used >= cap) throw new HttpError(429, `Pipdo has used ${SHORT[logoFor(pc)]} for ${cap} tasks today and stops there to protect your plan. It starts again at midnight, or pick another AI.`);
    }
    return pc;
  }
  const brainView = (pc: ProviderConfig): Pick<AgentTaskView, 'brain' | 'brainLabel' | 'brainLogo' | 'model' | 'effort'> => {
    const ran = screenSettings(pc, lists);
    return { brain: pc.id, brainLabel: SHORT[logoFor(pc)], brainLogo: logoFor(pc), model: ran.modelName, effort: ran.effort ?? ran.defaultEffort };
  };

  async function run(body: Record<string, unknown>, x: LaunchOptions = {}): Promise<AgentTaskView> {
    if (list?.state === 'running') throw new HttpError(409, 'A task list is running. Stop it first, or wait for it to finish.');
    return (await launch(body, x)).v;
  }

  async function launch(body: Record<string, unknown>, x: LaunchOptions = {}): Promise<{ v: AgentTaskView; finished: Promise<AgentResult | null> }> {
    if (running) throw new HttpError(409, 'Already working on a task. Stop it first, or wait for it to finish.');
    const task = str(body.task, 'task', LIST_TASK_MAX);
    const mode = body.mode === 'ask' ? 'ask' : body.mode === 'watch' ? 'watch' : body.mode === 'background' ? 'background' : 'drive';
    const target = typeof body.hwnd === 'number' && Number.isFinite(body.hwnd) ? body.hwnd : null;
    const dataDir = dataDirOf(loadConfig(o.hubConfig).config);
    const examples = x.examples ?? readExamples(body.examples);
    const saved = x.routine?.r.how === 'steps' ? x.routine.r.saved : null;
    // Tasks from this app follow the voice settings; AI apps that use Pipdo over MCP stay silent unless they ask.
    const speak = typeof body.speak === 'boolean' ? body.speak : !!o.canOpenQuick && !body.via && voice.replies !== 'off';
    // Examples need an AI to read them.
    const instant = mode === 'ask' || examples.length || x.noInstant || saved ? null : instantCommands(task);

    let brain: Brain | null = null;
    const wanted = typeof body.brain === 'string' && body.brain ? body.brain : null;
    let pc: ProviderConfig | undefined = instant || saved ? undefined : pickBrain(wanted);

    const h = await helper();
    if (running || (!x.list && list?.state === 'running')) throw new HttpError(409, 'Pipdo is already working.');
    if (!instant && pc) {
      try {
        brain = takeBrain(pc, dataDir);
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
    }

    const v: AgentTaskView = {
      id: randomUUID(),
      task: task.slice(0, 2000),
      mode,
      ...(pc ? brainView(pc) : { brain: null, brainLabel: null, brainLogo: null, model: null, effort: null }),
      instant: !!instant,
      state: 'running',
      phase: 'starting',
      startedAt: new Date().toISOString(),
      endedAt: null,
      ms: null,
      app: null,
      turns: 0,
      steps: [],
      said: [],
      notes: [],
      confirm: null,
      summary: null,
      firstMs: null,
      paused: false,
      question: null,
      chat: [],
      examples: examples.map((e) => e.name),
      list: x.list ?? null,
      via: typeof body.via === 'string' && body.via ? body.via.slice(0, 40) : null,
      hwnd: mode === 'background' ? target : null,
      spoken: x.spoken || undefined,
      live: !!x.live || undefined,
      routine: x.routine ? { id: x.routine.r.id, name: x.routine.r.name, scheduled: x.routine.scheduled } : undefined,
      repeat: saved ? 'steps' : undefined,
    };
    const ctl = new AbortController();
    const steering: string[] = [];
    const control: AgentControl = { paused: false };
    running = { view: v, ctl, steering, control, helper: h };
    publish();

    let usedBrain = brain;
    const finished = runAgent(
      { task: instant ? task : x.prompt ?? task, mode, examples, speak, hwnd: mode === 'background' && target !== null ? target : undefined, saved: saved ?? undefined, ...(x.live ? { live: true, maxTurns: 60, maxMs: 20 * 60_000 } : {}) },
      {
        helper: h,
        brain: usedBrain,
        takeOver: () => {
          if (!x.routine?.r.help) return null;
          try {
            pc = pickBrain(wanted);
            usedBrain = takeBrain(pc, dataDir);
          } catch {
            // No AI is ready: it stops and says which step did not fit.
            return null;
          }
          Object.assign(v, brainView(pc));
          return usedBrain;
        },
        signal: ctl.signal,
        stoppedBy: () => running?.stoppedBy,
        steering,
        control,
        ownWindow: isOurWindow,
        onEvent: (e) => {
          apply(v, e);
          // Finalization below publishes the result once, including errors.
          if (e.type !== 'end') publish();
          x.live?.onEvent(e);
        },
        hideApp: async () => {
          await hideApp(h);
          if (target !== null) {
            await h.call('restore', { hwnd: target }).catch(() => {});
            await h.call('activate', { hwnd: target }).catch(() => {});
            await new Promise((r) => setTimeout(r, 200));
          }
        },
        showApp: () => showApp(h),
        onUsage: (u) => {
          if (!pc) return;
          const ledger = new UsageLedger(join(dataDir, 'usage.json'));
          ledger.record(pc.id, { providerId: pc.id, model: forScreen(pc).agentModel ?? 'default', text: '', ms: u.ms, usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens } }, u.ok, u.ms);
        },
      },
    )
      .then((r): AgentResult | null => {
        if (r.outcome === 'done' && !x.routine) routines.learn(v.id, { saved: r.saved, cannot: r.cannotRepeat });
        return r;
      })
      .catch((e: Error) => {
        apply(v, { type: 'end', outcome: 'failed', summary: e.message, turns: v.turns, steps: v.steps.length, ms: Date.now() - Date.parse(v.startedAt) });
        return null;
      })
      .finally(() => {
        if (v.state === 'running') apply(v, { type: 'end', outcome: 'failed', summary: 'The task ended without a result.', turns: v.turns, steps: v.steps.length, ms: Date.now() - Date.parse(v.startedAt) });
        v.save = routines.saveView(v);
        publish();
        // The steps stay in memory until you save them; the list of finished tasks on disk never holds them.
        delete v.save;
        running = null;
        usedBrain?.close();
        // You asked out loud, so it answers out loud.
        if (x.spoken && !x.live && voice.replies === 'all' && !v.instant && v.summary && !['stopped', 'takeover'].includes(v.state)) void h.call('speak', { text: v.summary.slice(0, 400) }).catch(() => {});
        recent.unshift(v);
        recent = recent.slice(0, RECENT_MAX);
        saveRecent();
        connCache = null;
        // In Live the next sentence can come any moment.
        if (list?.state !== 'running') setTimeout(() => warm(), x.live ? 20 : 400).unref?.();
        x.live?.ended(v, steering.splice(0));
      });
    return { v, finished };
  }

  /** Every task in the list, one after another. Stop (or taking over) ends the list; a task that fails does not. */
  async function runList(body: Record<string, unknown>): Promise<AgentListView> {
    if (body.mode === 'ask') throw new HttpError(400, 'Ask one question at a time.');
    if (running || list?.state === 'running') throw new HttpError(409, 'Already working. Stop it first, or wait for it to finish.');
    const name =
      typeof body.name === 'string' && body.name.trim()
        ? body.name
            .trim()
            .replace(/[\r\n]+/g, ' ')
            .slice(0, 120)
        : 'Task list';
    if (!Array.isArray(body.tasks)) throw new HttpError(400, 'Send the tasks as a list.');
    if (!body.tasks.length) throw new HttpError(400, 'The list has no tasks.');
    if (body.tasks.length > LIST_MAX) throw new HttpError(400, `Up to ${LIST_MAX} tasks in one list.`);
    const tasks = body.tasks.map((t, i) => str(t, `task ${i + 1}`, LIST_TASK_MAX));
    const shared = typeof body.shared === 'string' && body.shared.trim() ? str(body.shared, 'note', 1000) : null;
    const examples = readExamples(body.examples);
    const mode = body.mode === 'watch' ? 'watch' : body.mode === 'background' ? 'background' : 'drive';
    const lv: AgentListView = {
      id: randomUUID(),
      name,
      mode,
      shared,
      state: 'running',
      startedAt: new Date().toISOString(),
      endedAt: null,
      current: 0,
      items: tasks.map((task) => ({ task, state: 'waiting', taskId: null, summary: null, ms: null })),
    };
    const total = tasks.length;
    const start = (i: number) =>
      launch(
        { ...body, task: tasks[i] },
        {
          list: { id: lv.id, name, index: i, total },
          examples,
          noInstant: !!shared,
          prompt: [tasks[i], shared ? `For every task in this list: ${shared}` : '', total > 1 ? `(This is task ${i + 1} of ${total} from the list “${name}”. Do only this task; the others run separately.)` : '']
            .filter(Boolean)
            .join('\n\n'),
        },
      );
    // The first task starts now, so a missing AI or a closed helper shows up as an error here.
    let cur: Awaited<ReturnType<typeof launch>> | null = await start(0);
    list = lv;
    listStop = false;
    void (async () => {
      for (let i = 0; i < total; i++) {
        const item = lv.items[i] as AgentListView['items'][number];
        if (listStop) {
          item.state = 'skipped';
          continue;
        }
        if (!cur) {
          try {
            cur = await start(i);
          } catch (e) {
            // Setup problems (no AI, today's limit) would stop every task after it too.
            item.state = 'failed';
            item.summary = (e as Error).message;
            listStop = true;
            continue;
          }
        }
        lv.current = i;
        item.state = 'running';
        item.taskId = cur.v.id;
        publishList();
        await cur.finished;
        item.state = cur.v.state;
        item.summary = cur.v.summary;
        item.ms = cur.v.ms;
        if (cur.v.state === 'stopped' || cur.v.state === 'takeover') listStop = true;
        cur = null;
        publishList();
        if (!listStop && i + 1 < total) await new Promise((r) => setTimeout(r, o.listGapMs ?? LIST_GAP_MS));
      }
      lv.state = lv.items.some((it) => it.state === 'skipped' || it.state === 'stopped' || it.state === 'takeover') ? 'stopped' : 'done';
      lv.current = -1;
      lv.endedAt = new Date().toISOString();
      publishList();
      setTimeout(() => warm(), 400).unref?.();
    })();
    publishList();
    return lv;
  }

  function stop(by?: string): boolean {
    const listOn = list?.state === 'running';
    if (listOn) listStop = true;
    if (!running) return listOn;
    running.stoppedBy = by;
    running.ctl.abort();
    return true;
  }

  /** Pause: it finishes the step it is on, then waits. The bar on the screen shows Resume too. */
  async function pause(on: boolean, by = 'app'): Promise<void> {
    if (!running) throw new HttpError(409, 'Nothing is running.');
    const r = running;
    r.control.paused = on;
    // Continue also releases a pause from the mouse: the helper's Resume clears both.
    r.view.paused = on;
    r.view.pausedBy = on ? 'you' : null;
    if (on) r.view.phase = 'paused';
    else if (r.view.phase === 'paused') r.view.phase = 'acting';
    publish();
    await r.helper.call(on ? 'hold' : 'resume', { by }).catch(() => {});
  }

  /** tell: what the AI reads, when that is more than the words shown. */
  function steer(text: string, spoken = false, tell?: string): void {
    if (!running) throw new HttpError(409, 'Nothing is running.');
    const t = str(text, 'note', 1000);
    running.steering.push(tell ?? (spoken && !running.view.question ? `${t} (spoken; some words may be misheard)` : t));
    // While it waits on a question, what you type is the answer; it shows up as one.
    if (!running.view.question) {
      running.view.notes.push(t);
      running.view.chat.push({ from: 'you', kind: 'note', text: t, at: new Date().toISOString() });
    }
    publish();
  }

  // ---- live ----

  const live = createLive({
    call: async (cmd, args) => (await helper()).call(cmd, args),
    hear: async () => {
      await voiceToHelper(await helper(), true);
      return voice.canListen;
    },
    refuse: () => {
      if (running || list?.state === 'running') return 'Pipdo is working on something. Stop it or wait for it to finish, then start Live.';
      if (listening) return 'Finish voice input first.';
      if (o.canOpenQuick && !o.canOpenQuick()) return 'Wait for the current routine to finish.';
      pickBrain(null);
      return null;
    },
    run: async (task, x) => {
      // The window you were in, unless that was Pipdo itself or it has closed since.
      const w = x.hwnd ? (await (await helper()).windows()).find((i) => i.hwnd === x.hwnd) : undefined;
      return run({ task, mode: x.mode, hwnd: w && !isOurWindow(w) ? w.hwnd : null, speak: x.speak }, { prompt: x.prompt, spoken: x.spoken, live: x.live });
    },
    running: () => running?.view ?? null,
    steer: (shown, tell) => steer(shown, false, tell),
    stop: () => void stop(),
    pause: (on) => pause(on, 'voice'),
    voice,
    changed: (v) => o.broadcast({ type: 'live', live: v }),
    quietMs: o.live?.quietMs,
    tickMs: o.live?.tickMs,
  });

  // ---- routines ----

  const routines = createRoutineService({
    file: join(dataDirOf(loadConfig(o.hubConfig).config), 'agent', 'routines.json'),
    startup: o.canOpenQuick ? (o.routines?.startup ?? new Startup(() => [join(o.home, 'Pipdo.exe'), join(o.home, '.data', 'bin', 'Pipdo.exe')].find((f) => existsSync(f)) ?? join(o.home, 'Pipdo.exe'))) : null,
    busy: () => !!running || list?.state === 'running' || listening || live.on() || !!counting || !o.canOpenQuick?.(),
    session: async () => (await helper()).call<{ locked: boolean; idleMs: number }>('session'),
    countdown: async (text, hint, ms) => countdown(await helper(), text, hint, ms),
    start: async (r, scheduled) => {
      let hwnd: number | null = null;
      const first = r.saved?.steps[0];
      if (r.mode === 'background' && first) {
        hwnd = windowFor(first, (await (await helper()).windows()).filter((w) => !isOurWindow(w)))?.hwnd ?? null;
        if (hwnd === null) throw new HttpError(409, `“${first.title.slice(0, 60)}” is not open. Open it, then run this routine again.`);
      }
      if (list?.state === 'running') throw new HttpError(409, 'A task list is running. Stop it first, or wait for it to finish.');
      return launch({ task: r.task, mode: r.mode, hwnd }, { routine: { r, scheduled } });
    },
    changed: () => o.broadcast({ type: 'routines' }),
    now: o.routines?.now,
    countdownMs: o.routines?.countdownMs,
    tickMs: o.routines?.tickMs,
  });

  // ---- connections ----

  async function connections(refresh: boolean): Promise<ConnectionsView> {
    // How far a sign-in is changes every few seconds, so it is never taken from the saved answer.
    const now = (v: ConnectionsView): ConnectionsView => ({ ...v, providers: v.providers.map((p) => ({ ...p, signIn: signIns.view(p.id) })) });
    if (!refresh && connCache && Date.now() - connCache.at < 60_000) return now(connCache.view);
    const before = connChanges;
    if (refresh) {
      health.clear();
      connectedCache.clear();
      void refreshModels(60_000).catch(() => {});
    }
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    const ledger = new UsageLedger(join(dataDir, 'usage.json'));
    const role = (id: string): ConnectionView['councilRole'] => (config.council.chairman === id ? 'chairman' : config.council.seats.includes(id) ? 'seat' : null);
    const rows = await Promise.all(
      config.providers.map(async (pc): Promise<ConnectionView> => {
        const logo = logoFor(pc);
        const am = forScreen(pc).agentModel ?? null;
        const u = ledger.get(pc.id);
        const keyEnv = pc.apiKeyEnv ?? null;
        const keyFromEnv = !!(keyEnv && process.env[keyEnv]);
        let saved = false;
        try {
          saved = keyEnv ? hasSecret(dataDir, pc.id) : false;
        } catch {
          saved = false;
        }
        const canDrive = sees(pc);
        const get = official(pc);
        const base: Omit<ConnectionView, 'status' | 'detail' | 'billing' | 'dataUse' | 'leavesDevice' | 'model'> = {
          id: pc.id,
          label: pc.label ?? pc.id,
          name: SHORT[logo],
          logo,
          type: pc.type,
          how: pc.local ? 'local' : keyEnv ? 'key' : 'signin',
          enabled: pc.enabled !== false,
          agentModel: am,
          screen: screenSettings(pc, lists),
          destination: destination(pc),
          hasKey: saved,
          keyEnv,
          keyFromEnv,
          installed: SIGN_IN[pc.type] ? toolOf(pc) !== null : true,
          signIn: null,
          getName: get?.app ?? null,
          getUrl: get?.url ?? null,
          canDrive,
          consentAt: conn.screenConsent?.[pc.id] ?? null,
          needsConsent: false,
          usageToday: { calls: u.calls, failures: u.failures },
          councilRole: role(pc.id),
        };
        let p: Provider;
        try {
          p = buildProvider(pc, dataDir);
        } catch (e) {
          return { ...base, model: pc.model ?? 'default', billing: pc.billing ?? 'free', dataUse: pc.dataUse ?? 'standard', leavesDevice: !pc.local, status: 'not-ready', detail: plainError(pc, (e as Error).message) };
        }
        const info = { model: p.model, billing: p.billing, dataUse: p.dataUse, leavesDevice: p.leavesDevice };
        const needsConsent = canDrive && p.dataUse === 'may-train' && !base.consentAt;
        if (pc.enabled === false) return { ...base, ...info, needsConsent, status: 'off', detail: 'Turned off.' };
        const hit = health.get(pc.id);
        const a =
          hit && Date.now() - hit.at < 5 * 60_000
            ? hit.a
            : await Promise.race([
                p.available().catch((e: Error) => ({ ok: false, detail: e.message })),
                new Promise<{ ok: boolean; detail: string }>((r) => setTimeout(() => r({ ok: false, detail: 'Did not answer within 20 s.' }), 20_000).unref()),
              ]);
        if (a !== hit?.a) health.set(pc.id, { at: Date.now(), a });
        const pol = checkPolicy(p, config.policy);
        if (!a.ok) return { ...base, ...info, needsConsent, status: 'not-ready', detail: plainError(pc, a.detail) };
        if (!pol.ok) return { ...base, ...info, needsConsent, status: 'blocked', detail: `Not allowed: ${pol.reason}.` };
        return { ...base, ...info, needsConsent, status: 'ready', detail: a.detail };
      }),
    );
    const agentBrain = chosenBrain(config, conn)?.id ?? null;
    const view: ConnectionsView = {
      providers: rows,
      agentBrain,
      allowPaid: config.policy.allowPaid,
      policy: config.policy,
      mcp: { on: conn.mcpAccess === true, node: process.execPath, script: MCP_SCRIPT },
      checkedAt: new Date().toISOString(),
    };
    if (before === connChanges) connCache = { at: Date.now(), view };
    return now(view);
  }

  function changed(): void {
    connChanges++;
    connCache = null;
    connectedCache.clear();
    o.broadcast({ type: 'connections' });
  }

  async function update(id: string, b: Record<string, unknown>): Promise<void> {
    const { config } = loadConfig(o.hubConfig);
    const pc = config.providers.find((p) => p.id === id);
    if (!pc) throw new HttpError(404, 'No such connection.');
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    const ch = (conn.providers ??= {})[id] ?? {};

    if (typeof b.key === 'string') {
      if (!pc.apiKeyEnv) throw new HttpError(400, `${SHORT[logoFor(pc)]} does not use a key.`);
      const key = b.key.trim();
      if (key.length < 8 || key.length > 400 || /\s/.test(key)) throw new HttpError(400, 'That does not look like an API key.');
      await saveSecret(dataDir, id, key);
    }
    if (b.removeKey === true) deleteSecret(dataDir, id);
    if (typeof b.enabled === 'boolean') ch.enabled = b.enabled;
    for (const k of ['model', 'agentModel'] as const) {
      if (b[k] === null || b[k] === '') ch[k] = null;
      else if (typeof b[k] === 'string') {
        if (!MODEL_NAME.test(b[k] as string)) throw new HttpError(400, 'Model names use letters, numbers and . : / @ + - _ only.');
        ch[k] = b[k] as string;
      }
    }
    if (b.agentEffort === null || b.agentEffort === '') ch.agentEffort = null;
    else if (typeof b.agentEffort === 'string') {
      const ok = screenChoice({ ...pc, agentModel: ch.agentModel ?? null }, lists).efforts;
      if (!ok.includes(b.agentEffort)) throw new HttpError(400, `${SHORT[logoFor(pc)]} takes these effort levels: ${ok.join(', ')}.`);
      ch.agentEffort = b.agentEffort;
    }
    if (typeof b.baseUrl === 'string') {
      if (!pc.local) throw new HttpError(400, 'Only local services take an address.');
      let u: URL;
      try {
        u = new URL(b.baseUrl);
      } catch {
        throw new HttpError(400, 'That is not an address.');
      }
      if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new HttpError(400, 'Local services must be on this PC (http://127.0.0.1:…).');
      ch.baseUrl = u.toString().replace(/\/$/, '');
    }
    conn.providers[id] = ch;
    if (b.useForAgent === true) {
      const next = { ...pc, ...Object.fromEntries(Object.entries(ch).filter(([, v]) => v !== undefined)) } as ProviderConfig;
      if (!sees(next)) throw new HttpError(400, `${screenChoice(next, lists).model ?? id} cannot look at the screen. Set a model that sees images first.`);
      conn.agentBrain = id;
    }
    // Model, effort and screen choices do not change whether the service answers; keys and switches can.
    if (Object.keys(b).some((k) => !['agentModel', 'agentEffort', 'useForAgent', 'consent'].includes(k))) health.delete(id);
    if (b.consent === true) (conn.screenConsent ??= {})[id] = new Date().toISOString();
    if (b.consent === false && conn.screenConsent) delete conn.screenConsent[id];
    writeConnections(dataDir, conn);
    if (warmBrain && !warmBrain.key.startsWith(`${conn.agentBrain ?? ''}|`)) {
      warmBrain.brain.close();
      warmBrain = null;
    }
    changed();
    // A new key, address or switch can bring new models with it.
    if (typeof b.key === 'string' || typeof b.baseUrl === 'string' || b.enabled === true) void refreshModels(LIST_MAX_AGE_MS).catch(() => {});
  }

  function setMcp(on: boolean): void {
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    conn.mcpAccess = on;
    writeConnections(dataDir, conn);
    changed();
  }

  function setPaid(on: boolean): void {
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    conn.allowPaid = on;
    writeConnections(dataDir, conn);
    changed();
  }

  const testing = new Set<string>();
  async function test(id: string) {
    const { config } = loadConfig(o.hubConfig);
    const pc = config.providers.find((p) => p.id === id);
    if (!pc) throw new HttpError(404, 'No such connection.');
    if (pc.enabled === false) throw new HttpError(409, 'Turn it on first.');
    const p = buildProvider(pc, dataDirOf(config));
    const pol = checkPolicy(p, config.policy);
    if (!pol.ok) throw new HttpError(403, `Not allowed: ${pol.reason}.`);
    if (SIGN_IN[pc.type] && !toolPath(pc)) return { ok: false, error: notInstalled(pc) };
    if (testing.has(id)) throw new HttpError(409, 'Already testing this one.');
    testing.add(id);
    try {
      const ledger = new UsageLedger(join(dataDirOf(config), 'usage.json'));
      const started = Date.now();
      try {
        const r = await p.ask({ prompt: 'Reply with exactly one word: READY', timeoutMs: 120_000 });
        ledger.record(id, r, true, Date.now() - started);
        return { ok: true, ms: r.ms, text: r.text.trim().slice(0, 80), model: r.model };
      } catch (e) {
        const error = plainError(pc, (e as Error).message);
        // A local service that is not running was never used.
        if (!pc.local) ledger.record(id, undefined, false, Date.now() - started);
        return { ok: false, error };
      }
    } finally {
      testing.delete(id);
      changed();
    }
  }

  const providerOf = (id: string) => loadConfig(o.hubConfig).config.providers.find((p) => p.id === id);
  const toolOf = (pc: ProviderConfig): string | null => (o.signIn?.tool ? o.signIn.tool(pc.id) : toolPath(pc));
  const signIns = createSignIns({
    everyMs: o.signIn?.everyMs,
    maxMs: o.signIn?.maxMs,
    doneMs: o.signIn?.doneMs,
    installed: (id) => {
      const pc = providerOf(id);
      return !!pc && toolOf(pc) !== null;
    },
    ready: async (id) => {
      if (o.signIn?.ready) return o.signIn.ready(id);
      const { config } = loadConfig(o.hubConfig);
      const pc = config.providers.find((p) => p.id === id);
      return !!pc && (await buildProvider(pc, dataDirOf(config)).available()).ok;
    },
    changed: (id) => {
      health.delete(id);
      changed();
    },
    done: () => {
      warm();
      void backToFront().catch(() => {});
    },
  });

  /** You were in the browser: bring Pipdo's own window back. */
  async function backToFront(): Promise<void> {
    if (running) return;
    const h = await helper();
    const w = (await h.windows()).find(isOurWindow);
    if (w) await h.call('activate', { hwnd: w.hwnd });
  }

  /** Open the service's own sign-in. The official app handles the account in your browser; we never see it. */
  function signIn(id: string, body: Record<string, unknown> = {}): { command: string } {
    const { config } = loadConfig(o.hubConfig);
    const pc = config.providers.find((p) => p.id === id);
    if (!pc) throw new HttpError(404, 'No such connection.');
    const how = SIGN_IN[pc.type];
    if (!how) throw new HttpError(400, `${SHORT[logoFor(pc)]} connects with a key, not a sign-in.`);
    if (body.cancel === true) {
      signIns.cancel(id);
      return { command: '' };
    }
    const tool = toolOf(pc);
    if (body.getting === true) {
      if (!tool) signIns.getting(id);
      return { command: '' };
    }
    if (!tool) throw new HttpError(404, notInstalled(pc));
    const wasReady = connCache?.view.providers.find((p) => p.id === id)?.status === 'ready';
    const title = `Sign in to ${SHORT[logoFor(pc)]}`;
    signIns.signIn(id, (o.signIn?.open ?? openConsole)(tool, how.args, title, how.asks), { where: how.asks ? 'window' : 'browser', title, untilClosed: wasReady || !!how.asks });
    return { command: `${how.name} ${how.args.join(' ')}` };
  }

  // New models come out while the app is open: ask shortly after it starts, then a few times a day.
  const modelTimer = asksForModels ? setInterval(() => void refreshModels(LIST_MAX_AGE_MS).catch(() => {}), 1800_000) : null;
  modelTimer?.unref();
  if (asksForModels && !o.listModels) setTimeout(() => void refreshModels(LIST_MAX_AGE_MS).catch(() => {}), 2500).unref();

  function close(): void {
    closed = true;
    if (modelTimer) clearInterval(modelTimer);
    routines.close();
    live.close();
    signIns.close();
    listStop = true;
    running?.ctl.abort();
    warmBrain?.brain.close();
    warmBrain = null;
    const hp = helperP;
    helperP = null;
    void hp?.then((h) => h.close()).catch(() => {});
  }

  if (o.canOpenQuick) void helper().catch(() => {});
  return { view, pin, setShortcut, setVoice, listen, listening: () => listening, warm, apps, run, runList, stop, pause, steer, connections, update, refreshModels, setPaid, setMcp, test, signIn, routines, live, tuckAway: async () => tuckAway(await helper(), { ours: isOurWindow, closed: () => closed }), close };
}
