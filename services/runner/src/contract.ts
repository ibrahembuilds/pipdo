import { createHash } from 'node:crypto';
import { parseCsv } from './csv.ts';
import { isIsoDate } from './dates.ts';
import { parseCount, parseDecimal } from './decimal.ts';

/** What a valid daily campaign report must look like. Checked before any number is used. */
export interface ReportContract {
  /** Header names in the CSV for each field (matched case-insensitively). */
  columns: { date: string; campaign: string; spend: string; leads: string };
  minRows: number;
}

export type ProblemCode = 'empty_file' | 'missing_column' | 'bad_date' | 'date_mismatch' | 'bad_number' | 'duplicate_row' | 'too_few_rows';

export interface Problem {
  code: ProblemCode;
  message: string;
  /** 1-based CSV line number when the problem is on one row. */
  line?: number;
}

export interface ReportRow {
  date: string;
  campaign: string;
  spend: bigint;
  leads: bigint;
  line: number;
}

export interface VerifiedReport {
  ok: boolean;
  problems: Problem[];
  rows: ReportRow[];
  header: string[];
  /** sha256 of the normalised header. A change means the portal changed its export. */
  schemaHash: string;
}

const norm = (s: string) => s.trim().toLowerCase();

export function schemaHash(header: string[]): string {
  return createHash('sha256').update(header.map(norm).join('|')).digest('hex').slice(0, 16);
}

/**
 * Check a CSV export against the contract and the expected report date.
 * Fails closed: any problem means the numbers are not used.
 */
export function verifyReport(csvText: string, contract: ReportContract, expectedDate: string): VerifiedReport {
  const problems: Problem[] = [];
  const table = parseCsv(csvText);
  const header = (table[0] ?? []).map((h) => h.trim());
  const result = (rows: ReportRow[]): VerifiedReport => ({ ok: problems.length === 0, problems, rows, header, schemaHash: schemaHash(header) });
  if (!table.length || !header.length) {
    problems.push({ code: 'empty_file', message: 'The export is empty.' });
    return result([]);
  }

  const idx: Record<keyof ReportContract['columns'], number> = { date: -1, campaign: -1, spend: -1, leads: -1 };
  for (const key of Object.keys(idx) as (keyof ReportContract['columns'])[]) {
    idx[key] = header.findIndex((h) => norm(h) === norm(contract.columns[key]));
    if (idx[key] < 0) {
      problems.push({ code: 'missing_column', message: `Column "${contract.columns[key]}" is missing. The export has: ${header.join(', ')}.` });
    }
  }
  if (problems.length) return result([]);

  const rows: ReportRow[] = [];
  const seen = new Map<string, number>();
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const cell = (k: keyof ReportContract['columns']) => (cells[idx[k]] ?? '').trim();
    const date = cell('date');
    const campaign = cell('campaign');
    const spend = parseDecimal(cell('spend'));
    const leads = parseCount(cell('leads'));
    if (!isIsoDate(date)) {
      problems.push({ code: 'bad_date', message: `Line ${line}: "${date}" is not a YYYY-MM-DD date.`, line });
      return;
    }
    if (date !== expectedDate) {
      problems.push({ code: 'date_mismatch', message: `Line ${line}: dated ${date}, but the report must cover ${expectedDate} only.`, line });
    }
    if (spend === undefined || spend < 0n) problems.push({ code: 'bad_number', message: `Line ${line}: spend "${cell('spend')}" is not a valid amount.`, line });
    if (leads === undefined) problems.push({ code: 'bad_number', message: `Line ${line}: leads "${cell('leads')}" is not a whole number.`, line });
    const key = `${date}|${campaign.toLowerCase()}`;
    if (seen.has(key)) {
      problems.push({ code: 'duplicate_row', message: `Line ${line}: campaign "${campaign}" already appears on line ${seen.get(key)}.`, line });
    } else seen.set(key, line);
    if (spend !== undefined && leads !== undefined) rows.push({ date, campaign, spend, leads, line });
  });
  if (rows.length < contract.minRows && !problems.some((p) => p.code === 'date_mismatch')) {
    problems.push({ code: 'too_few_rows', message: `Expected at least ${contract.minRows} campaign row(s), found ${rows.length}.` });
  }
  return result(rows);
}
