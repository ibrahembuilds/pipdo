import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * How an MCP client finds the running app. The app writes this file only while you have
 * "Let Claude Code and Codex use Pipdo" switched on, and deletes it when you switch it off or quit.
 * It sits in your own Windows profile, so only programs running as you can read it.
 */
export interface McpEndpoint {
  /** http://127.0.0.1:<port> of the running app. */
  url: string;
  /** Per-launch secret for the MCP routes only. It cannot reach keys, connections or settings. */
  token: string;
  pid: number;
  startedAt: string;
}

export function endpointFile(): string {
  if (process.env.PIPDO_MCP_ENDPOINT) return process.env.PIPDO_MCP_ENDPOINT;
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(local, 'Pipdo', 'mcp-endpoint.json');
}

export function readEndpoint(file = endpointFile()): McpEndpoint | null {
  try {
    const e = JSON.parse(readFileSync(file, 'utf8')) as Partial<McpEndpoint>;
    if (typeof e.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(e.url) || typeof e.token !== 'string' || e.token.length < 20) return null;
    return { url: e.url, token: e.token, pid: Number(e.pid) || 0, startedAt: String(e.startedAt ?? '') };
  } catch {
    return null;
  }
}
