import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { exportReport, openProfile, sha256File } from './browser.ts';
import { verifyReport } from './contract.ts';
import { resolveDate } from './dates.ts';
import { formatUnits, parseDecimal } from './decimal.ts';
import { StepError } from './errors.ts';
import { sha256Text, writeFileAtomic } from './files.ts';
import type { RunMode, RunRecord } from './store.ts';
import { RunStore } from './store.ts';
import { fillTemplate, summarize, summaryText, templateVars } from './summary.ts';
import { showInNotepad } from './windows.ts';
import type { Workflow } from './workflow.ts';
import { fileName, resolveHome } from './workflow.ts';

export interface RunOptions {
  workflow: Workflow;
  /** "yesterday", "today" or YYYY-MM-DD. */
  date: string;
  mode: RunMode;
  /** Root for relative paths and the .data folder. */
  home: string;
  headless?: boolean;
  /** Open the summary in Notepad and verify it (default: the workflow's display setting; off in rehearsal). */
  display?: boolean;
  /** Steps to redo even if already done, e.g. ["export"] to download again. */
  redo?: string[];
  now?: Date;
  log?: (line: string) => void;
  /** Live progress for a UI: called once the run is claimed, and as each step starts, finishes or is reused. */
  onEvent?: (e: RunEvent) => void;
  /** Stop between steps (and close the browser mid-export). The run ends as cancelled and can be resumed. */
  signal?: AbortSignal;
  /** Resume this parked run (by id): its own date, mode and key are used, and `date`/`mode` are ignored. */
  resume?: string;
}

export type RunEvent =
  | { type: 'claimed'; run: RunRecord; resumed: boolean; already: boolean }
  | { type: 'step'; runId: string; step: string; phase: 'start' | 'done' | 'reused'; at: string; ms?: number };

/** Step order, shared by the runner and any UI that shows the plan. */
export const RUN_STEPS = ['export', 'verify', 'summary', 'draft', 'display', 'receipt'] as const;

export interface RunOutcome {
  run: RunRecord;
  /** The verified run for this date already existed; nothing was done again. */
  already: boolean;
  resumed: boolean;
  reusedSteps: string[];
  receiptPath?: string;
  needsYou?: { code: string; reason: string; action?: string };
  /** Stopped by the user (signal). Finished steps stay checkpointed. */
  cancelled?: boolean;
}

export function workspaceDir(home: string, workspace: string): string {
  return join(home, '.data', 'workspaces', workspace);
}

export function openStore(home: string, workspace: string): RunStore {
  return new RunStore(join(workspaceDir(home, workspace), 'runs.sqlite'));
}

interface Artifact {
  path: string;
  sha256: string;
}

const artifactIntact = (a: Artifact | undefined) => !!a && existsSync(a.path) && sha256File(a.path) === a.sha256;

/**
 * Run (or resume) one workflow for one report date.
 * Steps: export → verify → summary → draft → display → receipt. Each finished step is checkpointed
 * in SQLite with its artifacts' hashes; on resume, intact artifacts are reused, so a crash never
 * causes a second download or a duplicate file. No AI model is called anywhere in this path.
 */
export async function runWorkflow(o: RunOptions): Promise<RunOutcome> {
  const wf = o.workflow;
  const log = o.log ?? (() => {});
  const store = openStore(o.home, wf.workspace);
  // Resuming a parked run by id keeps its key, date and mode (a rehearsal's key is random, so this is the only way back to it).
  const prior = o.resume ? store.get(o.resume) : undefined;
  if (o.resume && (!prior || prior.workflow_id !== wf.id)) {
    store.close();
    throw new Error(`No run ${o.resume} for workflow ${wf.id} to resume.`);
  }
  const reportDate = prior ? prior.report_date : resolveDate(o.date, wf.timezone, o.now);
  const mode: RunMode = prior ? prior.mode : o.mode;
  const key = prior ? prior.run_key : mode === 'run' ? `${wf.id}:${reportDate}` : `rehearsal:${wf.id}:${reportDate}:${randomUUID()}`;
  const claim = store.claim({ key, workflowId: wf.id, revision: wf.revision, reportDate, mode, reopen: (o.redo?.length ?? 0) > 0 });
  const run = claim.run;
  const emit = o.onEvent ?? (() => {});
  emit({ type: 'claimed', run, resumed: claim.resumed, already: claim.already });
  if (claim.already) {
    log(`Already verified for ${reportDate} (run ${run.id}). Nothing to do.`);
    store.close();
    return { run, already: true, resumed: false, reusedSteps: [], receiptPath: run.receipt_path ?? undefined };
  }
  log(`${claim.resumed ? 'Resuming' : 'Starting'} ${mode} ${run.id} for ${reportDate}`);
  for (const s of o.redo ?? []) store.forgetStep(run.id, s);

  const outDir = mode === 'run' ? resolveHome(o.home, wf.output.folder) : join(resolveHome(o.home, wf.output.folder), 'rehearsal', run.id);
  const roots = wf.permissions.folders.map((f) => resolveHome(o.home, f));
  const reused: string[] = [];
  let context: BrowserContext | undefined;
  const crashAfter = process.env.CMJ_CRASH_AFTER; // test hook: simulate a crash right after a checkpoint

  const stopped = () => new StepError('cancelled', 'Stopped by you.', { action: 'Run it again to continue from the last finished step.' });
  const onAbort = () => void context?.close().catch(() => {});
  o.signal?.addEventListener('abort', onAbort, { once: true });

  async function step<T>(id: string, fn: () => Promise<T>, stillValid: (prev: T) => boolean = () => true): Promise<T> {
    if (o.signal?.aborted) throw stopped();
    const prev = store.step(run.id, id);
    if (prev) {
      const out = JSON.parse(prev.outcome) as T;
      if (stillValid(out)) {
        reused.push(id);
        log(`  ${id}: reused from checkpoint`);
        emit({ type: 'step', runId: run.id, step: id, phase: 'reused', at: new Date().toISOString() });
        return out;
      }
      store.forgetStep(run.id, id);
      log(`  ${id}: checkpoint no longer matches the files; redoing`);
    }
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    log(`  ${id}: running`);
    emit({ type: 'step', runId: run.id, step: id, phase: 'start', at: startedAt });
    const out = await fn();
    if (o.signal?.aborted) throw stopped();
    store.saveStep(run.id, id, startedAt, out);
    emit({ type: 'step', runId: run.id, step: id, phase: 'done', at: new Date().toISOString(), ms: Date.now() - t0 });
    if (crashAfter === id) {
      log(`  (test) simulating a crash after ${id}`);
      process.exit(86);
    }
    return out;
  }

  try {
    const exported = await step(
      'export',
      async () => {
        context = await openProfile(join(workspaceDir(o.home, wf.workspace), 'browser-profile'), { headless: o.headless ?? true });
        const r = await exportReport(context, {
          source: wf.source,
          reportDate,
          allowedOrigins: wf.permissions.origins,
          downloadTo: join(outDir, fileName(wf.output.csv, reportDate)),
        });
        return { csv: { path: r.csvPath, sha256: r.sha256 } as Artifact, displayedTotal: r.displayedTotal ?? null, bytes: r.bytes };
      },
      (prev) => artifactIntact(prev.csv),
    );
    await context?.close();
    context = undefined;

    const verified = await step('verify', async () => {
      const v = verifyReport(readFileSync(exported.csv.path, 'utf8'), wf.contract, reportDate);
      if (!v.ok) {
        const missing = v.problems.some((p) => p.code === 'missing_column');
        throw new StepError('report_invalid', v.problems.slice(0, 4).map((p) => p.message).join(' '), {
          action: missing
            ? 'If the portal renamed a column, update the column mapping in the workflow (as a new revision), then resume.'
            : 'Check the export on the portal. Resume with --redo export to download it again.',
        });
      }
      const t = summarize(v.rows, wf.rules);
      if (exported.displayedTotal !== null) {
        const shown = parseDecimal(exported.displayedTotal);
        if (shown === undefined || shown !== t.spend) {
          throw new StepError('total_mismatch', `The portal shows total spend ${exported.displayedTotal}, but the CSV adds up to ${formatUnits(t.spend)}.`, {
            action: 'The export may be incomplete. Resume with --redo export to download it again.',
          });
        }
      }
      return {
        rows: v.rows.length,
        schemaHash: v.schemaHash,
        totals: { spend: formatUnits(t.spend), leads: String(t.leads), cpl: t.cpl === null ? null : formatUnits(t.cpl) },
        flagged: t.campaigns.filter((c) => c.flags.length).map((c) => `${c.campaign}: ${c.flags.join('; ')}`),
        reconciledWithScreen: exported.displayedTotal !== null,
      };
    });

    // Recompute the text from the verified CSV (pure and cheap); checkpoints hold only small facts.
    const totals = summarize(verifyReport(readFileSync(exported.csv.path, 'utf8'), wf.contract, reportDate).rows, wf.rules);
    const summaryBody = summaryText({ title: wf.name, reportDate, currency: wf.currency, totals, sourceFile: exported.csv.path });
    const summary = await step(
      'summary',
      async () => writeFileAtomic(join(outDir, fileName(wf.output.summary, reportDate)), summaryBody, roots),
      (prev) => artifactIntact(prev) && prev.sha256 === sha256Text(summaryBody),
    );

    const draftBody = fillTemplate(wf.draftTemplate, templateVars({ reportDate, currency: wf.currency, totals })).replace(/\r?\n/g, '\r\n');
    const draft = await step(
      'draft',
      async () => writeFileAtomic(join(outDir, fileName(wf.output.draft, reportDate)), draftBody, roots),
      (prev) => artifactIntact(prev) && prev.sha256 === sha256Text(draftBody),
    );

    const wantDisplay = o.display ?? (mode === 'run' && wf.display.notepad);
    const display = await step('display', async () => {
      if (!wantDisplay) return { verified: false, skipped: true, reason: mode === 'rehearsal' ? 'Rehearsal: not shown.' : 'Display turned off.' };
      const r = await showInNotepad(summary.path, summaryBody);
      return { ...r, skipped: false };
    });

    const receiptPath = join(outDir, fileName(wf.output.receipt, reportDate));
    const check = (ok: boolean, text: string) => `- ${ok ? '✓' : '⚠'} ${text}`;
    const receipt = [
      `# Run receipt · ${wf.name}`,
      '',
      `- Run: \`${run.id}\` (${mode}${claim.resumed ? ', resumed' : ''}) · workflow \`${wf.id}\` revision ${wf.revision}`,
      `- Report date: **${reportDate}** (${wf.timezone})`,
      `- Finished: ${new Date().toISOString()}`,
      '',
      '## Results',
      '',
      `- Total spend: **${wf.currency} ${verified.totals.spend}**`,
      `- Total leads: **${verified.totals.leads}**`,
      `- Cost per lead: **${verified.totals.cpl === null ? 'N/A (no leads)' : `${wf.currency} ${verified.totals.cpl}`}**`,
      `- Flagged: ${verified.flagged.length ? verified.flagged.join(' · ') : 'none'}`,
      '',
      '## Checks',
      '',
      check(true, `Export covers exactly ${reportDate}: all ${verified.rows} rows dated ${reportDate}`),
      check(true, `Required columns present (schema ${verified.schemaHash}); numbers valid; no duplicate campaigns`),
      check(verified.reconciledWithScreen, verified.reconciledWithScreen ? `Total matches the portal's on-screen total (${exported.displayedTotal})` : 'Portal shows no total to reconcile against'),
      check(true, `Summary saved: ${summary.path} (sha256 ${summary.sha256.slice(0, 12)}…)`),
      check(true, `Client update draft saved, not sent: ${draft.path}`),
      check(display.verified, display.verified ? 'Shown in Notepad; UI Automation read back the exact text' : `Not shown in Notepad: ${display.reason ?? 'unknown'}`),
      '',
      '## Evidence',
      '',
      `- CSV: ${exported.csv.path} (sha256 ${exported.csv.sha256.slice(0, 12)}…, ${exported.bytes} bytes)`,
      `- Steps reused from checkpoints: ${reused.length ? reused.join(', ') : 'none'}`,
      '- AI calls: **0**. This workflow has no AI steps.',
      '',
    ].join('\n');
    const written = await step(
      'receipt',
      async () => writeFileAtomic(receiptPath, receipt, roots),
      (prev) => artifactIntact(prev),
    );
    store.finish(run.id, 'verified', written.path);
    log(`Verified. Receipt: ${written.path}`);
    return { run: store.get(run.id) as RunRecord, already: false, resumed: claim.resumed, reusedSteps: reused, receiptPath: written.path };
  } catch (e) {
    if (o.signal?.aborted) {
      store.finish(run.id, 'cancelled');
      log('Stopped by you. Finished steps are kept; run again to continue.');
      return { run: store.get(run.id) as RunRecord, already: false, resumed: claim.resumed, reusedSteps: reused, cancelled: true };
    }
    const err = e instanceof StepError ? e : new StepError('internal', (e as Error).message, { action: 'This looks like a bug. Resume to retry; report it if it repeats.' });
    store.park(run.id, err.code, err.message, err.action);
    log(`Needs you (${err.code}): ${err.message}${err.action ? `\n  Next: ${err.action}` : ''}`);
    return { run: store.get(run.id) as RunRecord, already: false, resumed: claim.resumed, reusedSteps: reused, needsYou: { code: err.code, reason: err.message, action: err.action } };
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
    await context?.close().catch(() => {});
    store.close();
  }
}
