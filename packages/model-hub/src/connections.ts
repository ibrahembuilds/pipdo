import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HubConfig, ProviderConfig } from './config.ts';

/**
 * Choices made in the app's Connections screen, kept apart from config/models*.json so the
 * shipped example is never edited: which services are on, which model each uses, which one
 * drives the screen agent, and which free tiers you agreed may see screenshots.
 */
export interface ProviderChoice {
  enabled?: boolean;
  model?: string | null;
  /** Model the screen agent uses with this service (fast and able to see images). */
  agentModel?: string | null;
  /** Effort the screen agent asks for with this service. */
  agentEffort?: string | null;
  baseUrl?: string;
}

export interface Connections {
  providers?: Record<string, ProviderChoice>;
  /** Provider id that drives the screen agent. */
  agentBrain?: string;
  /** Provider id -> when you agreed it may receive screenshots (free tiers that may train). */
  screenConsent?: Record<string, string>;
  /** You switched on services that charge per use (OpenRouter, a paid Gemini key). */
  allowPaid?: boolean;
  /** You let MCP clients (Claude Code, Codex) hand tasks to Pipdo. Off unless you switch it on. */
  mcpAccess?: boolean;
}

export function connectionsFile(dataDir: string): string {
  return join(dataDir, 'connections.json');
}

export function readConnections(dataDir: string): Connections {
  try {
    const c = JSON.parse(readFileSync(connectionsFile(dataDir), 'utf8')) as Connections;
    return c && typeof c === 'object' ? c : {};
  } catch {
    return {};
  }
}

export function writeConnections(dataDir: string, c: Connections): void {
  const f = connectionsFile(dataDir);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(c, null, 2)}\n`);
  renameSync(tmp, f);
}

export function applyConnections(config: HubConfig, c: Connections): HubConfig {
  const providers: ProviderConfig[] = config.providers.map((p) => {
    const ch = c.providers?.[p.id];
    if (!ch) return p;
    const next: ProviderConfig = { ...p };
    if (ch.enabled !== undefined) next.enabled = ch.enabled;
    if (ch.model !== undefined) next.model = ch.model;
    if (ch.agentModel !== undefined) next.agentModel = ch.agentModel;
    if (ch.agentEffort !== undefined) next.agentEffort = ch.agentEffort;
    if (ch.baseUrl && p.local) next.baseUrl = ch.baseUrl;
    return next;
  });
  const policy = c.allowPaid === undefined ? config.policy : { ...config.policy, allowPaid: c.allowPaid };
  return { ...config, policy, providers };
}
