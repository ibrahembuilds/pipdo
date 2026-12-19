import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
import type { AgentEvent, Example, HelperLike } from '../../agent/src/agent.ts';
import { Helper } from '../../agent/src/helper.ts';
import type { HelperEvent, WindowInfo } from '../../agent/src/helper.ts';
import { instantCommands } from '../../agent/src/instant.ts';
import { LIST_MAX, LIST_TASK_MAX } from '../../agent/src/tasklist.ts';
import type { AgentListView, AgentTaskView, AgentView, AppWindowView, BrainChoice, ConnectionsView, ConnectionView, LogoKey, ModelSettings, ServerEvent } from './api-types.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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
  stop(): boolean;
  steer(text: string): void;
  connections(refresh: boolean): Promise<ConnectionsView>;
  update(id: string, body: Record<string, unknown>): Promise<void>;
  setPaid(on: boolean): void;
  test(id: string): Promise<{ ok: boolean; ms?: number; text?: string; model?: string; error?: string }>;
  signIn(id: string): { command: string };
  close(): void;
}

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

/** Models worth offering for the screen, by service. All of them look at images. */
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

/** The model and effort the screen agent uses with a connection, and the choices to offer. */
export function screenSettings(pc: ProviderConfig): ModelSettings {
  // What you set, apart from what runs when nothing is set (Claude uses sonnet; Codex its own config).
  const model = pc.agentModel || null;
  const effort = agentEffort(pc);
  const codex = pc.type === 'codex' ? codexDefaults() : { model: null, effort: null };
  const defaultModel = agentModel({ ...pc, agentModel: null }) ?? codex.model;
  const logo = logoFor(pc);
  const models = [...new Set([model, defaultModel, ...(SUGGESTED[logo] ?? [])].filter((m): m is string => !!m))].filter(
    (m) => pc.type === 'claude-code' || pc.type === 'codex' || seesImages({ ...pc, model: m, agentModel: m }, m),
  );
  return { model, effort, defaultModel, defaultEffort: codex.effort, models, efforts: EFFORTS[pc.type] ?? [] };
}
const RECENT_MAX = 40;
/** Pause between tasks in a list, so each starts from a settled screen. */
const LIST_GAP_MS = 1500;

/** Models that can look at a screenshot. Claude and Codex always can; others go by name. */
export function seesImages(pc: ProviderConfig, model: string | null): boolean {
  if (pc.type === 'claude-code' || pc.type === 'codex') return true;
  if (!model) return false;
  return /gemini|gemma-?[34]|gemma[34]|gpt-4o|gpt-4\.1|gpt-5|claude|[-_.]vl\b|-vl[-:]|vl:|vision|llava|pixtral|qwen2\.5-?vl|qwen3-?vl|llama-?4|mistral-small-3|minicpm-v|moondream|openrouter\/auto/i.test(model);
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

function destination(pc: ProviderConfig): string {
  if (pc.local) return 'This laptop';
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

const SIGN_IN: Record<string, { name: string; args: string[] }> = {
  'claude-code': { name: 'claude', args: ['auth', 'login'] },
  codex: { name: 'codex', args: ['login'] },
  opencode: { name: 'opencode', args: ['auth', 'login'] },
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
  let running: { view: AgentTaskView; ctl: AbortController; steering: string[] } | null = null;
  let warmBrain: { key: string; brain: Brain } | null = null;
  let recent: AgentTaskView[] = [];
  let connCache: { at: number; view: ConnectionsView } | null = null;
  /** Health checks are slow (up to 20 s), so a settings change reuses them; "Check again" runs them fresh. */
  const health = new Map<string, { at: number; a: { ok: boolean; detail: string } }>();
  const iconCache = new Map<string, string | null>();
  let appHwnds: number[] = [];
  let closed = false;
  let quickKey = false;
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

  async function quickEvent(h: ScreenHelper, event: HelperEvent) {
    if (closed || !o.canOpenQuick || (event.event !== 'shortcut' && event.event !== 'quick')) return;
    if (running || list?.state === 'running' || !o.canOpenQuick()) return;
    if (event.event === 'shortcut') {
      const a = view();
      const name = a.brains.find(b => b.id === a.brain)?.name;
      await h.call('quick', { text: name ? 'Screen AI: ' + name + '   ·   Review before starting' : 'Local tasks only   ·   Connect an AI for screen questions' });
      return;
    }
    if (!event.text.trim()) return;
    const direct = event.mode === 'drive' ? instantCommands(event.text) : null;
    if (direct?.length === 1 && direct[0]?.verb === 'open') {
      await run({ task: event.text, mode: event.mode });
      return;
    }
    const target = (await h.windows()).find(w => w.hwnd === event.hwnd);
    if (event.hwnd && !target) throw new Error('The selected window closed. Try the shortcut again.');
    if (!o.canOpenQuick()) return;
    await run({ task: event.text, mode: event.mode, hwnd: target && !isOurWindow(target) ? target.hwnd : null });
  }

  function helper(): Promise<ScreenHelper> {
    if (helperError && !o.startHelper) return Promise.reject(new HttpError(503, helperError));
    if (helperP) return helperP;
    const start = o.startHelper ?? (() => Helper.start(o.home) as Promise<ScreenHelper>);
    helperP = start().then(
      (h) => {
        helperError = null;
        if (o.canOpenQuick) {
          h.on('event', e => {
            void quickEvent(h, e).catch(err => {
              o.broadcast({ type: 'error', message: err.message });
              void h.pill('error', err.message).catch(() => {});
            });
          });
          void h.call<{ registered: boolean }>('shortcut', binding(shortcut)).then(r => {
            quickKey = r.registered && shortcut !== 'Off';
            o.broadcast({ type: 'connections' });
          }).catch(() => {});
        }
        (h as unknown as { on?: (e: string, f: () => void) => void }).on?.('exit', () => {
          quickKey = false;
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

  const brainKey = (pc: ProviderConfig) => `${pc.id}|${agentModel(pc) ?? ''}|${agentEffort(pc) ?? ''}`;

  function chosenBrain(config: HubConfig, conn: Connections): ProviderConfig | undefined {
    const on = config.providers.filter((p) => p.enabled !== false);
    const pick = conn.agentBrain ? on.find((p) => p.id === conn.agentBrain) : undefined;
    return pick ?? on.find((p) => p.type === 'claude-code') ?? on.find((p) => seesImages(p, agentModel(p)));
  }

  function newBrain(pc: ProviderConfig, dataDir: string): Brain {
    if (o.makeBrain) return o.makeBrain(pc, dataDir);
    return createBrain(pc, { dataDir, secret: (id) => readSecret(dataDir, id) });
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
      brain = chosenBrain(config, readConnections(dataDirOf(config)))?.id ?? null;
      brains = config.providers
        .filter((p) => p.enabled !== false && seesImages(p, agentModel(p)))
        .map((p) => ({
          id: p.id,
          name: SHORT[logoFor(p)],
          logo: logoFor(p),
          ...screenSettings(p),
          billing: p.billing ?? (p.local ? 'local' : p.type === 'openai-compatible' ? 'per-token' : 'subscription'),
          dataUse: p.dataUse ?? (p.local ? 'on-device' : 'standard'),
        }));
    } catch {
      /* no config */
    }
    return {
      available: !helperError,
      detail: helperError ?? 'Ready. Move your mouse to pause it; press Esc twice or click Stop to stop it.',
      running: running?.view ?? null,
      recent: recent.slice(0, 20),
      pins,
      quickKey,
      shortcut: o.canOpenQuick ? shortcut : null,
      brain,
      brains,
      tasksToday: tasksToday(),
      list,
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
      case 'end':
        v.state = e.outcome;
        v.summary = e.summary;
        v.turns = e.turns;
        v.ms = e.ms;
        v.endedAt = new Date().toISOString();
        v.phase = 'ended';
        v.confirm = null;
        v.paused = false;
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
  }

  async function run(body: Record<string, unknown>): Promise<AgentTaskView> {
    if (list?.state === 'running') throw new HttpError(409, 'A task list is running. Stop it first, or wait for it to finish.');
    return (await launch(body)).v;
  }

  async function launch(body: Record<string, unknown>, x: LaunchOptions = {}): Promise<{ v: AgentTaskView; finished: Promise<void> }> {
    if (running) throw new HttpError(409, 'Already working on a task. Stop it first, or wait for it to finish.');
    const task = str(body.task, 'task', LIST_TASK_MAX);
    const mode = body.mode === 'ask' ? 'ask' : body.mode === 'watch' ? 'watch' : 'drive';
    const target = typeof body.hwnd === 'number' && Number.isFinite(body.hwnd) ? body.hwnd : null;
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    const examples = x.examples ?? readExamples(body.examples);
    const speak = body.speak === true;
    // Examples need an AI to read them.
    const instant = mode === 'ask' || examples.length || x.noInstant ? null : instantCommands(task);

    let pc: ProviderConfig | undefined;
    let prov: Provider | undefined;
    let brain: Brain | null = null;
    if (!instant) {
      const wanted = typeof body.brain === 'string' && body.brain ? body.brain : null;
      pc = wanted ? config.providers.find((p) => p.id === wanted) : chosenBrain(config, conn);
      if (!pc) throw new HttpError(409, 'Connect an AI first: open Connections and sign in to Claude, or add a key.');
      if (pc.enabled === false) throw new HttpError(409, `${pc.label ?? pc.id} is turned off. Turn it on in Connections.`);
      const model = agentModel(pc);
      if (!seesImages(pc, model)) throw new HttpError(409, `${model ?? pc.id} cannot look at the screen. Pick a model that sees images for it in Connections.`);
      prov = buildProvider(pc, dataDir);
      const pol = checkPolicy(prov, config.policy);
      if (!pol.ok) throw new HttpError(403, `${SHORT[logoFor(pc)]} is not allowed here: ${pol.reason}.`);
      if (prov.dataUse === 'may-train' && !conn.screenConsent?.[pc.id]) {
        throw new HttpError(403, `${SHORT[logoFor(pc)]} is a free tier that may train on what it sees. Agree to send it screenshots in Connections first, or pick another AI.`);
      }
      const cap = config.policy.subscriptionDailyCap;
      if (prov.billing === 'subscription' && cap !== undefined) {
        const used = new UsageLedger(join(dataDir, 'usage.json')).get(pc.id).calls;
        if (used >= cap) throw new HttpError(429, `Today’s limit of ${cap} ${SHORT[logoFor(pc)]} uses is reached. It resets at midnight, or raise it in the model settings.`);
      }
    }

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
      brain: pc?.id ?? null,
      brainLabel: pc ? SHORT[logoFor(pc)] : null,
      brainLogo: pc ? logoFor(pc) : null,
      model: pc ? (agentModel(pc) ?? (pc.type === 'codex' ? codexDefaults().model : null)) : null,
      effort: pc ? (agentEffort(pc) ?? (pc.type === 'codex' ? codexDefaults().effort : null)) : null,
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
    };
    const ctl = new AbortController();
    const steering: string[] = [];
    running = { view: v, ctl, steering };
    publish();

    const usedBrain = brain;
    const finished = runAgent(
      { task: instant ? task : x.prompt ?? task, mode, examples, speak },
      {
        helper: h,
        brain: usedBrain,
        signal: ctl.signal,
        steering,
        onEvent: (e) => {
          apply(v, e);
          // Finalization below publishes the result once, including errors.
          if (e.type !== 'end') publish();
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
          ledger.record(pc.id, { providerId: pc.id, model: agentModel(pc) ?? 'default', text: '', ms: u.ms, usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens } }, u.ok, u.ms);
        },
      },
    )
      .catch((e: Error) => {
        apply(v, { type: 'end', outcome: 'failed', summary: e.message, turns: v.turns, steps: v.steps.length, ms: Date.now() - Date.parse(v.startedAt) });
      })
      .finally(() => {
        if (v.state === 'running') apply(v, { type: 'end', outcome: 'failed', summary: 'The task ended without a result.', turns: v.turns, steps: v.steps.length, ms: Date.now() - Date.parse(v.startedAt) });
        publish();
        running = null;
        usedBrain?.close();
        recent.unshift(v);
        recent = recent.slice(0, RECENT_MAX);
        saveRecent();
        connCache = null;
        if (list?.state !== 'running') setTimeout(() => warm(), 400).unref?.();
      })
      .then(() => {});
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
    const mode = body.mode === 'watch' ? 'watch' : 'drive';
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

  function stop(): boolean {
    const listOn = list?.state === 'running';
    if (listOn) listStop = true;
    if (!running) return listOn;
    running.ctl.abort();
    return true;
  }

  function steer(text: string): void {
    if (!running) throw new HttpError(409, 'Nothing is running.');
    const t = str(text, 'note', 1000);
    running.steering.push(t);
    // While it waits on a question, what you type is the answer; it shows up as one.
    if (!running.view.question) {
      running.view.notes.push(t);
      running.view.chat.push({ from: 'you', kind: 'note', text: t, at: new Date().toISOString() });
    }
    publish();
  }

  // ---- connections ----

  async function connections(refresh: boolean): Promise<ConnectionsView> {
    if (!refresh && connCache && Date.now() - connCache.at < 60_000) return connCache.view;
    if (refresh) health.clear();
    const { config } = loadConfig(o.hubConfig);
    const dataDir = dataDirOf(config);
    const conn = readConnections(dataDir);
    const ledger = new UsageLedger(join(dataDir, 'usage.json'));
    const role = (id: string): ConnectionView['councilRole'] => (config.council.chairman === id ? 'chairman' : config.council.seats.includes(id) ? 'seat' : null);
    const rows = await Promise.all(
      config.providers.map(async (pc): Promise<ConnectionView> => {
        const logo = logoFor(pc);
        const am = agentModel(pc);
        const u = ledger.get(pc.id);
        const keyEnv = pc.apiKeyEnv ?? null;
        const keyFromEnv = !!(keyEnv && process.env[keyEnv]);
        let saved = false;
        try {
          saved = keyEnv ? hasSecret(dataDir, pc.id) : false;
        } catch {
          saved = false;
        }
        const canDrive = seesImages(pc, am);
        const base: Omit<ConnectionView, 'status' | 'detail' | 'billing' | 'dataUse' | 'leavesDevice' | 'model'> = {
          id: pc.id,
          label: pc.label ?? pc.id,
          name: SHORT[logo],
          logo,
          type: pc.type,
          how: pc.local ? 'local' : keyEnv ? 'key' : 'signin',
          enabled: pc.enabled !== false,
          agentModel: am,
          screen: screenSettings(pc),
          destination: destination(pc),
          hasKey: saved,
          keyEnv,
          keyFromEnv,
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
          return { ...base, model: pc.model ?? 'default', billing: pc.billing ?? 'free', dataUse: pc.dataUse ?? 'standard', leavesDevice: !pc.local, status: 'not-ready', detail: (e as Error).message };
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
                new Promise<{ ok: boolean; detail: string }>((r) => setTimeout(() => r({ ok: false, detail: 'Did not answer within 20 s.' }), 20_000)),
              ]);
        if (a !== hit?.a) health.set(pc.id, { at: Date.now(), a });
        const pol = checkPolicy(p, config.policy);
        if (!a.ok) return { ...base, ...info, needsConsent, status: 'not-ready', detail: a.detail };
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
      checkedAt: new Date().toISOString(),
    };
    connCache = { at: Date.now(), view };
    return view;
  }

  function changed(): void {
    connCache = null;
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
      const ok = EFFORTS[pc.type] ?? [];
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
      if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new HttpError(400, 'Local services must be on this laptop (http://127.0.0.1:…).');
      ch.baseUrl = u.toString().replace(/\/$/, '');
    }
    conn.providers[id] = ch;
    if (b.useForAgent === true) {
      const next = { ...pc, ...Object.fromEntries(Object.entries(ch).filter(([, v]) => v !== undefined)) } as ProviderConfig;
      if (!seesImages(next, agentModel(next))) throw new HttpError(400, `${agentModel(next) ?? id} cannot look at the screen. Set a model that sees images first.`);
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
        ledger.record(id, undefined, false, Date.now() - started);
        return { ok: false, error: (e as Error).message };
      }
    } finally {
      testing.delete(id);
      changed();
    }
  }

  /** Open the service's own sign-in in a console window. The official app handles the account; we never see it. */
  function signIn(id: string): { command: string } {
    const { config } = loadConfig(o.hubConfig);
    const pc = config.providers.find((p) => p.id === id);
    if (!pc) throw new HttpError(404, 'No such connection.');
    const how = SIGN_IN[pc.type];
    if (!how) throw new HttpError(400, `${SHORT[logoFor(pc)]} connects with a key, not a sign-in.`);
    const r = resolveExecutable(how.name, { explicit: pc.command, fallbacks: pc.type === 'claude-code' ? claudeFallbacks() : [] });
    if (!r.path) throw new HttpError(404, `${SHORT[logoFor(pc)]} is not installed on this laptop.`);
    // detached gives the console program its own window, where you finish signing in.
    const child = spawn(r.path, how.args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    setTimeout(changed, 15_000).unref?.();
    return { command: `${how.name} ${how.args.join(' ')}` };
  }

  function close(): void {
    closed = true;
    listStop = true;
    running?.ctl.abort();
    warmBrain?.brain.close();
    warmBrain = null;
    const hp = helperP;
    helperP = null;
    void hp?.then((h) => h.close()).catch(() => {});
  }

  if (o.canOpenQuick) void helper().catch(() => {});
  return { view, pin, setShortcut, warm, apps, run, runList, stop, steer, connections, update, setPaid, test, signIn, close };
}
