import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type RunState = 'running' | 'verified' | 'needs_you' | 'failed' | 'cancelled';
export type RunMode = 'run' | 'rehearsal';

export interface RunRecord {
  id: string;
  run_key: string;
  workflow_id: string;
  revision: number;
  report_date: string;
  mode: RunMode;
  state: RunState;
  created_at: string;
  updated_at: string;
  lease_pid: number | null;
  lease_until: string | null;
  needs_code: string | null;
  needs_reason: string | null;
  needs_action: string | null;
  receipt_path: string | null;
}

export interface StepRecord {
  run_id: string;
  step_id: string;
  state: 'done' | 'failed';
  started_at: string;
  finished_at: string;
  outcome: string;
}

const LEASE_MS = 10 * 60_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Durable run state in SQLite: one row per run (unique run key), one row per completed step.
 * A run key is workflow + revision + report date, so the same day can never produce two runs.
 */
export class RunStore {
  db: DatabaseSync;

  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        run_key TEXT NOT NULL UNIQUE,
        workflow_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        report_date TEXT NOT NULL,
        mode TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        lease_pid INTEGER,
        lease_until TEXT,
        needs_code TEXT,
        needs_reason TEXT,
        needs_action TEXT,
        receipt_path TEXT
      );
      CREATE TABLE IF NOT EXISTS steps (
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_id TEXT NOT NULL,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        outcome TEXT NOT NULL,
        PRIMARY KEY (run_id, step_id)
      );
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        message TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  get(id: string): RunRecord | undefined {
    return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRecord | undefined;
  }

  byKey(key: string): RunRecord | undefined {
    return this.db.prepare('SELECT * FROM runs WHERE run_key = ?').get(key) as RunRecord | undefined;
  }

  list(limit = 20): RunRecord[] {
    return this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as RunRecord[];
  }

  needsYou(): RunRecord[] {
    return this.db.prepare("SELECT * FROM runs WHERE state = 'needs_you' ORDER BY updated_at DESC").all() as unknown as RunRecord[];
  }

  event(runId: string, kind: string, message: string): void {
    this.db.prepare('INSERT INTO events (run_id, at, kind, message) VALUES (?, ?, ?, ?)').run(runId, new Date().toISOString(), kind, message);
  }

  events(runId: string): { at: string; kind: string; message: string }[] {
    return this.db.prepare('SELECT at, kind, message FROM events WHERE run_id = ? ORDER BY rowid').all(runId) as unknown as { at: string; kind: string; message: string }[];
  }

  /**
   * Start a run for this key, or pick up the existing one.
   * - verified: returned as-is with `already: true` (no duplicate work, no duplicate files).
   * - needs_you / failed / interrupted: resumed under the same id.
   * - running with a live lease from another process: refused.
   */
  claim(o: { key: string; workflowId: string; revision: number; reportDate: string; mode: RunMode; reopen?: boolean }): { run: RunRecord; already: boolean; resumed: boolean } {
    const now = new Date();
    const iso = now.toISOString();
    const until = new Date(now.getTime() + LEASE_MS).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    let open = true;
    const end = (sql: 'COMMIT' | 'ROLLBACK') => {
      this.db.exec(sql);
      open = false;
    };
    try {
      const existing = this.byKey(o.key);
      // A verified run is final unless the user explicitly asks to redo named steps.
      if (existing?.state === 'verified' && !o.reopen) {
        end('COMMIT');
        return { run: existing, already: true, resumed: false };
      }
      if (existing?.state === 'running' && existing.lease_pid !== null && existing.lease_pid !== process.pid && pidAlive(existing.lease_pid) && (existing.lease_until ?? '') > iso) {
        end('ROLLBACK');
        throw new Error(`Run ${existing.id} for this date is already running in process ${existing.lease_pid}.`);
      }
      if (existing) {
        this.db
          .prepare("UPDATE runs SET state = 'running', lease_pid = ?, lease_until = ?, updated_at = ?, needs_code = NULL, needs_reason = NULL, needs_action = NULL WHERE id = ?")
          .run(process.pid, until, iso, existing.id);
        end('COMMIT');
        this.event(existing.id, 'resume', `Resumed (was ${existing.state}).`);
        return { run: this.get(existing.id) as RunRecord, already: false, resumed: true };
      }
      const id = randomUUID();
      this.db
        .prepare("INSERT INTO runs (id, run_key, workflow_id, revision, report_date, mode, state, created_at, updated_at, lease_pid, lease_until) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)")
        .run(id, o.key, o.workflowId, o.revision, o.reportDate, o.mode, iso, iso, process.pid, until);
      end('COMMIT');
      this.event(id, 'start', `Started ${o.mode} for ${o.reportDate}.`);
      return { run: this.get(id) as RunRecord, already: false, resumed: false };
    } catch (e) {
      if (open) this.db.exec('ROLLBACK');
      throw e;
    }
  }

  steps(runId: string): StepRecord[] {
    return this.db.prepare('SELECT * FROM steps WHERE run_id = ? ORDER BY started_at').all(runId) as unknown as StepRecord[];
  }

  step(runId: string, stepId: string): StepRecord | undefined {
    return this.db.prepare("SELECT * FROM steps WHERE run_id = ? AND step_id = ? AND state = 'done'").get(runId, stepId) as StepRecord | undefined;
  }

  saveStep(runId: string, stepId: string, startedAt: string, outcome: unknown): void {
    const iso = new Date().toISOString();
    this.db
      .prepare("INSERT INTO steps (run_id, step_id, state, started_at, finished_at, outcome) VALUES (?, ?, 'done', ?, ?, ?) ON CONFLICT(run_id, step_id) DO UPDATE SET state = 'done', started_at = excluded.started_at, finished_at = excluded.finished_at, outcome = excluded.outcome")
      .run(runId, stepId, startedAt, iso, JSON.stringify(outcome));
    this.db.prepare('UPDATE runs SET updated_at = ?, lease_until = ? WHERE id = ?').run(iso, new Date(Date.now() + LEASE_MS).toISOString(), runId);
    this.event(runId, 'step', `${stepId} done.`);
  }

  forgetStep(runId: string, stepId: string): void {
    this.db.prepare('DELETE FROM steps WHERE run_id = ? AND step_id = ?').run(runId, stepId);
  }

  finish(runId: string, state: 'verified' | 'failed' | 'cancelled', receiptPath?: string): void {
    this.db
      .prepare('UPDATE runs SET state = ?, updated_at = ?, lease_pid = NULL, lease_until = NULL, receipt_path = COALESCE(?, receipt_path) WHERE id = ?')
      .run(state, new Date().toISOString(), receiptPath ?? null, runId);
    this.event(runId, 'finish', `Run ${state}.`);
  }

  park(runId: string, code: string, reason: string, action?: string): void {
    this.db
      .prepare("UPDATE runs SET state = 'needs_you', updated_at = ?, lease_pid = NULL, lease_until = NULL, needs_code = ?, needs_reason = ?, needs_action = ? WHERE id = ?")
      .run(new Date().toISOString(), code, reason, action ?? null, runId);
    this.event(runId, 'needs_you', `${code}: ${reason}`);
  }
}
