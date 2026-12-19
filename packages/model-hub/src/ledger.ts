import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AskRequest, AskResult, Provider } from './types.ts';
import { ProviderError } from './types.ts';

interface DayEntry {
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
}

type LedgerData = Record<string, Record<string, DayEntry>>; // day -> providerId -> entry

/** Local day (YYYY-MM-DD) so caps reset at the user's midnight. */
export function localDay(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Per-day usage per provider, saved to a JSON file. The SQLite run store (M3) replaces it later.
 * It feeds the daily cap now and the model scoreboard later.
 */
export class UsageLedger {
  file: string;
  data: LedgerData;

  constructor(file: string) {
    this.file = file;
    try {
      this.data = JSON.parse(readFileSync(file, 'utf8')) as LedgerData;
    } catch {
      this.data = {};
    }
  }

  get(providerId: string, day: string = localDay()): DayEntry {
    return this.data[day]?.[providerId] ?? { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, ms: 0 };
  }

  record(providerId: string, result: AskResult | undefined, ok: boolean, ms: number, day: string = localDay()): void {
    const today = (this.data[day] ??= {});
    const e = (today[providerId] ??= { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, ms: 0 });
    e.calls++;
    if (!ok) e.failures++;
    e.ms += ms;
    e.inputTokens += result?.usage?.inputTokens ?? 0;
    e.outputTokens += result?.usage?.outputTokens ?? 0;
    e.costUsd += result?.usage?.costUsd ?? 0;
    this.save();
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}

/** Wrap a provider so every call is recorded, and subscription CLIs stop at a daily cap. */
export function withLedger(p: Provider, ledger: UsageLedger, dailyCap?: number): Provider {
  return {
    ...p,
    async ask(req: AskRequest): Promise<AskResult> {
      if (p.billing === 'subscription' && dailyCap !== undefined && ledger.get(p.id).calls >= dailyCap) {
        throw new ProviderError(p.id, `daily cap of ${dailyCap} subscription calls reached; raise subscriptionDailyCap or wait until tomorrow`);
      }
      const started = Date.now();
      try {
        const r = await p.ask(req);
        ledger.record(p.id, r, true, Date.now() - started);
        return r;
      } catch (e) {
        ledger.record(p.id, undefined, false, Date.now() - started);
        throw e;
      }
    },
  };
}
