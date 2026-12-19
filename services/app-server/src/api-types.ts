/**
 * Shapes the app server sends to the desktop UI. Pure types and wording only: the UI imports this file too.
 */

export type RunState = 'running' | 'verified' | 'needs_you' | 'failed' | 'cancelled';
export type RunMode = 'run' | 'rehearsal';
export type StepState = 'todo' | 'running' | 'done' | 'reused' | 'skipped' | 'failed';

/** Plain words for each runner step, in run order. `{origin}` is filled with the portal's address. */
export const STEP_TEXT: Record<string, { label: string; detail: string }> = {
  export: { label: 'Download the report', detail: 'From {origin}, in this workflow’s own browser profile' },
  verify: { label: 'Check the numbers', detail: 'Date, columns, totals, and the total the portal shows' },
  summary: { label: 'Write the summary', detail: 'Saved in the output folder' },
  draft: { label: 'Draft the client update', detail: 'Saved as a draft. Never sent.' },
  display: { label: 'Show it in Notepad', detail: 'Then read it back with UI Automation' },
  receipt: { label: 'Save the receipt', detail: 'What ran, what was checked, and the evidence' },
};

export interface StepView {
  id: string;
  label: string;
  detail: string;
  state: StepState;
  ms: number | null;
}

export interface Totals {
  spend: string;
  leads: string;
  /** null when there were no leads (shown as N/A, never as zero). */
  cpl: string | null;
}

export type FileKind = 'csv' | 'summary' | 'draft' | 'receipt';

export interface RunView {
  id: string;
  workflowId: string;
  workflowName: string;
  currency: string;
  reportDate: string;
  mode: RunMode;
  state: RunState;
  createdAt: string;
  updatedAt: string;
  /** Time spent in steps, not counting time parked. */
  ms: number | null;
  steps: StepView[];
  totals: Totals | null;
  flagged: string[];
  rows: number | null;
  reconciled: boolean | null;
  displayVerified: boolean | null;
  needs: { code: string; reason: string; action: string | null; step: string | null } | null;
  files: { kind: FileKind; path: string }[];
}

export interface RunDetail extends RunView {
  receipt: string | null;
  events: { at: string; kind: string; message: string }[];
}

export interface WorkflowView {
  id: string;
  name: string;
  revision: number;
  workspace: string;
  timezone: string;
  currency: string;
  sourceUrl: string;
  sourceOrigin: string;
  permissions: { origins: string[]; folders: string[]; apps: string[] };
  steps: { id: string; label: string; detail: string }[];
  outputFolder: string;
  notepad: boolean;
  /** Points at the built-in practice portal, not a real client system. */
  practice: boolean;
  today: string;
  yesterday: string;
  lastVerified: RunView | null;
  cplAbove: string | null;
}

export interface ActiveView {
  runId: string | null;
  workflowId: string;
  workflowName: string;
  mode: RunMode;
  reportDate: string;
  startedAt: string;
  resumed: boolean;
  steps: StepView[];
  stopping: boolean;
}

export interface SignInView {
  workflowId: string;
  state: 'open' | 'done' | 'timeout' | 'failed';
  detail?: string;
}

export interface Overview {
  home: string;
  workflows: WorkflowView[];
  active: ActiveView | null;
  needsYou: RunView[];
  recent: RunView[];
  practicePortal: { url: string } | null;
  signIn: SignInView | null;
  aiCallsToday: number;
}

export type Billing = 'subscription' | 'per-token' | 'free' | 'local';
export type DataUse = 'standard' | 'may-train' | 'on-device';

export interface ProviderView {
  id: string;
  label: string;
  model: string;
  billing: Billing;
  dataUse: DataUse;
  leavesDevice: boolean;
  destination: string;
  status: 'ready' | 'not-ready' | 'blocked' | 'off';
  detail: string;
  usageToday: { calls: number; failures: number; ms: number };
  councilRole: 'chairman' | 'seat' | null;
}

export interface ModelsView {
  policy: { mode: string; allowPaid: boolean; allowMayTrain: boolean; subscriptionDailyCap?: number };
  council: { seats: string[]; chairman: string };
  providers: ProviderView[];
  configFile: string;
  checkedAt: string;
}

export interface DoctorCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

export type Intent =
  | { kind: 'run'; workflowId: string; date: string; mode: RunMode | null }
  | { kind: 'signin'; workflowId: string }
  | { kind: 'stop' }
  | { kind: 'go'; to: 'needs' | 'activity' | 'models' | 'trust' | 'workflows' | 'check' | 'routines' | 'connections' }
  | { kind: 'unknown'; text: string };

// ---- screen agent ----

export type AgentMode = 'drive' | 'watch' | 'ask';
export type AgentState = 'running' | 'done' | 'stopped' | 'takeover' | 'failed' | 'asked' | 'limit' | 'shown';
export type AgentStepStatus = 'running' | 'done' | 'skipped' | 'blocked' | 'declined' | 'failed' | 'shown';

export interface AgentStepView {
  id: number;
  turn: number;
  text: string;
  status: AgentStepStatus;
  note?: string;
  ms?: number;
}

export interface AgentTaskView {
  id: string;
  task: string;
  mode: AgentMode;
  /** Connection that drove it; null for instant tasks that need no AI. */
  brain: string | null;
  brainLabel: string | null;
  brainLogo: LogoKey | null;
  model: string | null;
  /** Effort it asked for; null is the service's default. */
  effort: string | null;
  instant: boolean;
  state: AgentState;
  /** What it is doing right now. */
  phase: 'starting' | 'looking' | 'thinking' | 'acting' | 'confirm' | 'paused' | 'asking' | 'ended';
  /** Waiting because you moved the mouse or are typing to it. */
  paused: boolean;
  /** The question it is waiting on you to answer, if any. */
  question: string | null;
  /** The conversation: what it said and asked, and what you told it. */
  chat: AgentChatLine[];
  /** Names of the examples you attached (the files themselves are not kept). */
  examples: string[];
  /** Set when the task came from a task list. */
  list?: { id: string; name: string; index: number; total: number } | null;
  startedAt: string;
  endedAt: string | null;
  ms: number | null;
  /** App in front at the last look. */
  app: { process: string; title: string; exe: string } | null;
  turns: number;
  steps: AgentStepView[];
  said: string[];
  /** Notes you typed while it worked. */
  notes: string[];
  confirm: string | null;
  summary: string | null;
  /** Seconds the AI took to start answering, last turn. */
  firstMs: number | null;
}

/** One task in an uploaded task list, and how it went. */
export interface AgentListItem {
  task: string;
  state: AgentState | 'waiting' | 'skipped';
  /** The task run, once it started. */
  taskId: string | null;
  summary: string | null;
  ms: number | null;
}

/** A task list: its tasks run one after another. Stop ends the list; a task that fails does not. */
export interface AgentListView {
  id: string;
  /** File name it came from. */
  name: string;
  mode: AgentMode;
  /** Said once, kept in mind for every task. */
  shared: string | null;
  state: 'running' | 'done' | 'stopped';
  startedAt: string;
  endedAt: string | null;
  /** Index of the task running now; -1 when none. */
  current: number;
  items: AgentListItem[];
}

export interface AgentChatLine {
  from: 'ai' | 'you';
  kind: 'say' | 'question' | 'answer' | 'note';
  text: string;
  at: string;
}

export interface AppWindowView {
  hwnd: number;
  title: string;
  process: string;
  /** PNG data URI of the app's icon, when Windows gives one. */
  icon: string | null;
  foreground: boolean;
}

export interface AgentView {
  /** False off Windows or when the screen helper cannot start. */
  available: boolean;
  detail: string;
  running: AgentTaskView | null;
  recent: AgentTaskView[];
  pins: string[];
  quickKey: boolean;
  shortcut: string | null;
  /** Connection the agent uses unless you pick another. */
  brain: string | null;
  /** Turned-on connections that can look at the screen (no health check; see Connections for that). */
  brains: BrainChoice[];
  tasksToday: number;
  /** The task list running now, or the last one. */
  list: AgentListView | null;
}

/** Model and effort the screen agent uses with a connection, and what you can pick. */
export interface ModelSettings {
  /** Model set for the screen; null uses the service's default. */
  model: string | null;
  /** Effort set for the screen; null uses the service's default. */
  effort: string | null;
  /** What the default is, when the app can tell (Codex reads its own config). */
  defaultModel: string | null;
  defaultEffort: string | null;
  /** Models to offer, the current one included. */
  models: string[];
  /** Effort levels this service accepts, lowest first. */
  efforts: string[];
}

export interface BrainChoice extends ModelSettings {
  id: string;
  name: string;
  logo: LogoKey;
  billing: Billing;
  dataUse: DataUse;
}

// ---- connections ----

export type LogoKey = 'claude' | 'codex' | 'gemini' | 'gemma' | 'openrouter' | 'ollama' | 'lmstudio' | 'opencode' | 'deepseek' | 'openai' | 'generic';

export interface ConnectionView {
  id: string;
  label: string;
  /** Short name for buttons and lists. */
  name: string;
  logo: LogoKey;
  type: 'claude-code' | 'codex' | 'opencode' | 'openai-compatible';
  /** How you connect it: sign in with the official app, paste a key, or run it on this laptop. */
  how: 'signin' | 'key' | 'local';
  enabled: boolean;
  model: string;
  /** Model the screen agent uses with this connection. */
  agentModel: string | null;
  /** Model and effort for the screen, with choices. */
  screen: ModelSettings;
  billing: Billing;
  dataUse: DataUse;
  leavesDevice: boolean;
  destination: string;
  status: 'ready' | 'not-ready' | 'blocked' | 'off';
  detail: string;
  /** A key is saved in the app (encrypted for your Windows account). */
  hasKey: boolean;
  /** The key comes from this environment variable instead. */
  keyEnv: string | null;
  keyFromEnv: boolean;
  /** Can look at screenshots and drive the screen agent. */
  canDrive: boolean;
  /** Free tiers that may train: when you agreed it may see screenshots. */
  consentAt: string | null;
  needsConsent: boolean;
  usageToday: { calls: number; failures: number };
  councilRole: 'chairman' | 'seat' | null;
}

export interface ConnectionsView {
  providers: ConnectionView[];
  agentBrain: string | null;
  /** You switched on services that charge per use. */
  allowPaid: boolean;
  policy: { mode: string; allowPaid: boolean; allowMayTrain: boolean; subscriptionDailyCap?: number };
  checkedAt: string;
}

export type ServerEvent =
  | { type: 'hello' }
  | { type: 'agent'; task: AgentTaskView }
  | { type: 'list'; list: AgentListView }
  | { type: 'connections' }
  | { type: 'active'; active: ActiveView | null }
  | { type: 'finished'; outcome: 'verified' | 'needs_you' | 'cancelled' | 'already'; run: RunView }
  | { type: 'error'; message: string }
  | { type: 'signin'; signIn: SignInView | null }
  | { type: 'changed' };
