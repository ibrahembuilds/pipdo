import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { PortalSource } from './browser.ts';
import type { ReportContract } from './contract.ts';
import type { Rules } from './summary.ts';

/**
 * A hand-written, versioned workflow (the recorder will generate these later).
 * Everything the run may touch is declared here; nothing outside it is allowed.
 */
export interface Workflow {
  id: string;
  revision: number;
  name: string;
  /** Workspace = one client or account: its own browser profile, run store and folders. */
  workspace: string;
  /** IANA zone used for "yesterday", so schedules survive travel. */
  timezone: string;
  currency: string;
  source: PortalSource;
  permissions: { origins: string[]; folders: string[]; apps: string[] };
  contract: ReportContract;
  rules: Rules;
  output: { folder: string; csv: string; summary: string; draft: string; receipt: string };
  display: { notepad: boolean };
  draftTemplate: string;
}

const need = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Invalid workflow: ${msg}`);
};

export function validateWorkflow(w: Workflow, home: string): void {
  need(/^[a-z0-9-]+$/.test(w.id ?? ''), 'id must be lowercase letters, digits and dashes');
  need(Number.isInteger(w.revision) && w.revision > 0, 'revision must be a positive whole number');
  need(/^[a-z0-9-]+$/.test(w.workspace ?? ''), 'workspace must be lowercase letters, digits and dashes');
  try {
    new Intl.DateTimeFormat('en', { timeZone: w.timezone });
  } catch {
    need(false, `unknown time zone "${w.timezone}"`);
  }
  need(w.source?.url && w.source.dateLabel && w.source.applyButton && w.source.exportButton, 'source needs url, dateLabel, applyButton and exportButton');
  need(w.permissions?.origins?.includes(new URL(w.source.url).origin), 'the source site must be listed in permissions.origins');
  need(Array.isArray(w.permissions.folders) && w.permissions.folders.length > 0, 'permissions.folders must list at least one folder');
  const out = resolveHome(home, w.output.folder);
  need(
    w.permissions.folders.some((f) => {
      const rel = relative(resolveHome(home, f), out);
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    }),
    'output.folder must be inside one of permissions.folders',
  );
  if (w.display?.notepad) need(w.permissions.apps?.includes('notepad.exe'), 'display.notepad needs notepad.exe in permissions.apps');
  for (const k of ['date', 'campaign', 'spend', 'leads'] as const) need(w.contract?.columns?.[k], `contract.columns.${k} is required`);
}

export function resolveHome(home: string, p: string): string {
  return isAbsolute(p) ? p : resolve(join(home, p));
}

export function loadWorkflow(path: string, home: string): Workflow {
  const w = JSON.parse(readFileSync(path, 'utf8')) as Workflow;
  validateWorkflow(w, home);
  return w;
}

/** Fill {{reportDate}} in a file name pattern. */
export function fileName(pattern: string, reportDate: string): string {
  return pattern.replace(/\{\{\s*reportDate\s*\}\}/g, reportDate);
}
