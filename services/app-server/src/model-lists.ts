import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import { listModels } from '../../../packages/model-hub/src/models.ts';
import type { AskOptions, ModelInfo } from '../../../packages/model-hub/src/models.ts';

/** Ask again after this long, so a model that came out today is offered today. */
export const LIST_MAX_AGE_MS = 6 * 3600_000;
/** How long a newly released model carries a "New" label. */
const NEW_FOR_MS = 14 * 86_400_000;

interface Saved {
  /** What was asked; a changed address or program makes the list out of date. */
  key: string;
  at: string;
  models: ModelInfo[];
  /** Exact version -> when it first appeared. Empty for the ones that were there the first time. */
  seen: Record<string, string>;
}

const keyOf = (pc: ProviderConfig) => [pc.type, pc.baseUrl ?? '', pc.command ?? ''].join('|');
const versionOf = (m: ModelInfo) => m.resolved ?? m.id;

/** The models each connection offers, kept on this PC so the menus open at once and work offline. */
export class ModelLists {
  private saved: Record<string, Saved> = {};
  private errors = new Map<string, string>();
  private asking = new Map<string, Promise<boolean>>();
  /** Two connections can share one program (OpenCode has two); it is asked once. */
  private answers = new Map<string, Promise<ModelInfo[]>>();
  private readonly file: string;
  private readonly ask: (pc: ProviderConfig, o: AskOptions) => Promise<ModelInfo[]>;

  constructor(file: string, ask: (pc: ProviderConfig, o: AskOptions) => Promise<ModelInfo[]> = listModels) {
    this.file = file;
    this.ask = ask;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Saved>;
      for (const [id, s] of Object.entries(raw ?? {})) if (s && typeof s.key === 'string' && Array.isArray(s.models)) this.saved[id] = { ...s, seen: s.seen ?? {} };
    } catch {
      /* first run */
    }
  }

  private entry(pc: ProviderConfig): Saved | null {
    const s = this.saved[pc.id];
    return s && s.key === keyOf(pc) ? s : null;
  }

  models(pc: ProviderConfig): ModelInfo[] {
    return this.entry(pc)?.models ?? [];
  }

  find(pc: ProviderConfig, id: string | null): ModelInfo | undefined {
    return id ? this.models(pc).find((m) => m.id === id) : undefined;
  }

  checkedAt(pc: ProviderConfig): string | null {
    return this.entry(pc)?.at ?? null;
  }

  error(pc: ProviderConfig): string | null {
    return this.errors.get(pc.id) ?? null;
  }

  /** Came out after this PC first saw the list, in the last two weeks. */
  isNew(pc: ProviderConfig, m: ModelInfo): boolean {
    const at = this.entry(pc)?.seen[versionOf(m)];
    return !!at && Date.now() - Date.parse(at) < NEW_FOR_MS;
  }

  /** Ask the services whose list is older than `maxAgeMs`. Resolves to true when any list changed. */
  async refresh(pcs: ProviderConfig[], o: { maxAgeMs: number; keyFor: (pc: ProviderConfig) => string | undefined }): Promise<boolean> {
    const due = pcs.filter((pc) => {
      const at = this.entry(pc)?.at;
      return !at || Date.now() - Date.parse(at) >= o.maxAgeMs;
    });
    const changed = await Promise.all(
      due.map((pc) => {
        const going = this.asking.get(pc.id);
        if (going) return going;
        const p = this.one(pc, o.keyFor(pc)).finally(() => this.asking.delete(pc.id));
        this.asking.set(pc.id, p);
        return p;
      }),
    );
    return changed.some(Boolean);
  }

  private async one(pc: ProviderConfig, key: string | undefined): Promise<boolean> {
    const workDir = join(dirname(this.file), 'models');
    let models: ModelInfo[];
    try {
      mkdirSync(workDir, { recursive: true });
      const same = keyOf(pc);
      const answer = this.answers.get(same) ?? this.ask(pc, { workDir, key }).finally(() => this.answers.delete(same));
      this.answers.set(same, answer);
      models = await answer;
      if (!models.length) throw new Error('No models listed.');
    } catch (e) {
      // Offline, or an older app: keep the last list we got.
      this.errors.set(pc.id, (e as Error).message);
      return false;
    }
    this.errors.delete(pc.id);
    const before = this.entry(pc);
    const now = new Date().toISOString();
    const seen: Record<string, string> = {};
    for (const m of models) seen[versionOf(m)] = before ? (before.seen[versionOf(m)] ?? now) : '';
    this.saved[pc.id] = { key: keyOf(pc), at: now, models, seen };
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      /* the list is asked again next time */
    }
    return !before || JSON.stringify(before.models) !== JSON.stringify(models);
  }
}
