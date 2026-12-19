import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyReport } from '../src/contract.ts';
import type { ReportContract } from '../src/contract.ts';
import { parseCsv } from '../src/csv.ts';
import { resolveDate, todayIn } from '../src/dates.ts';
import { costPerLead, divRound, formatUnits, parseCount, parseDecimal } from '../src/decimal.ts';
import { fillTemplate, summarize, summaryText, templateVars } from '../src/summary.ts';

const contract: ReportContract = { columns: { date: 'Date', campaign: 'Campaign', spend: 'Spend', leads: 'Leads' }, minRows: 1 };

test('decimals are exact: 0.1 + 0.2 is 0.30, thousands separators, rounding half up', () => {
  assert.equal(formatUnits((parseDecimal('0.1') ?? 0n) + (parseDecimal('0.2') ?? 0n)), '0.30');
  assert.equal(parseDecimal('1,234.5'), 12_345_000n);
  assert.equal(formatUnits(12_345_000n), '1,234.50');
  assert.equal(formatUnits(parseDecimal('2.345') ?? 0n), '2.35');
  assert.equal(formatUnits(parseDecimal('-2.345') ?? 0n), '-2.35');
  assert.equal(parseDecimal('RM 12'), undefined);
  assert.equal(parseDecimal('1e3'), undefined);
  assert.equal(parseDecimal('1.23456'), undefined);
  assert.equal(parseCount('12'), 12n);
  assert.equal(parseCount('1.5'), undefined);
  assert.equal(divRound(5n, 2n), 3n);
  assert.equal(divRound(-5n, 2n), -3n);
});

test('cost per lead is N/A (null) with zero leads, never 0 or Infinity', () => {
  assert.equal(costPerLead(1_000_000n, 0n), null);
  assert.equal(formatUnits(costPerLead(parseDecimal('100') ?? 0n, 3n) ?? 0n), '33.33');
});

test('CSV parser handles quotes, embedded commas and newlines, CRLF and BOM', () => {
  const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n1,2,3');
  assert.deepEqual(rows, [
    ['a', 'b', 'c'],
    ['x, y', 'he said "hi"', 'line1\nline2'],
    ['1', '2', '3'],
  ]);
});

test('dates: yesterday is computed in the workflow time zone, not the laptop zone', () => {
  // 2026-12-15 01:30 in Kuala Lumpur is still 2026-12-14 in UTC.
  const now = new Date('2026-12-14T17:30:00Z');
  assert.equal(todayIn('Asia/Kuala_Lumpur', now), '2026-12-15');
  assert.equal(resolveDate('yesterday', 'Asia/Kuala_Lumpur', now), '2026-12-14');
  assert.equal(resolveDate('yesterday', 'UTC', now), '2026-12-13');
  assert.equal(resolveDate('2026-02-28', 'UTC', now), '2026-02-28');
  assert.throws(() => resolveDate('2026-02-30', 'UTC', now), /Not a date/);
});

const good = 'Date,Campaign,Spend,Leads\n2026-12-14,Search - Brand,120.50,10\n2026-12-14,"Social, Retargeting",80.00,0\n2026-12-14,Display,300.00,4\n';

test('a valid export passes and totals are exact', () => {
  const v = verifyReport(good, contract, '2026-12-14');
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  const t = summarize(v.rows, { cplAbove: '50' });
  assert.equal(formatUnits(t.spend), '500.50');
  assert.equal(t.leads, 14n);
  assert.equal(formatUnits(t.cpl ?? 0n), '35.75');
  const social = t.campaigns.find((c) => c.campaign === 'Social, Retargeting');
  assert.equal(social?.cpl, null);
  assert.deepEqual(social?.flags, ['spend with zero leads']);
  assert.deepEqual(t.campaigns.find((c) => c.campaign === 'Display')?.flags, ['cost per lead above 50.00']);
  assert.equal(t.campaigns[0]?.campaign, 'Display', 'sorted by spend, highest first');
});

test('a renamed column fails closed and names what the export has', () => {
  const v = verifyReport(good.replace('Leads', 'Conversions'), contract, '2026-12-14');
  assert.equal(v.ok, false);
  assert.equal(v.problems[0]?.code, 'missing_column');
  assert.match(v.problems[0]?.message ?? '', /"Leads" is missing.*Conversions/);
  assert.notEqual(v.schemaHash, verifyReport(good, contract, '2026-12-14').schemaHash);
});

test('wrong date, bad numbers, duplicates and empty files are all caught', () => {
  assert.equal(verifyReport(good, contract, '2026-12-13').problems[0]?.code, 'date_mismatch');
  const bad = 'Date,Campaign,Spend,Leads\n2026-12-14,A,abc,1\n2026-12-14,B,1.00,2.5\n2026-12-14,a,1.00,1\n14/12/2026,C,1,1\n';
  const codes = verifyReport(bad, contract, '2026-12-14').problems.map((p) => p.code);
  assert.deepEqual(codes, ['bad_number', 'bad_number', 'duplicate_row', 'bad_date']);
  assert.equal(verifyReport('', contract, '2026-12-14').problems[0]?.code, 'empty_file');
  assert.equal(verifyReport('Date,Campaign,Spend,Leads\n', contract, '2026-12-14').problems[0]?.code, 'too_few_rows');
});

test('summary text and template draft use the verified numbers; unknown placeholders are refused', () => {
  const t = summarize(verifyReport(good, contract, '2026-12-14').rows);
  const text = summaryText({ title: 'Campaign report', reportDate: '2026-12-14', currency: 'RM', totals: t, sourceFile: 'x.csv' });
  assert.match(text, /Total spend: {4}RM 500\.50/);
  assert.match(text, /No AI was used/);
  const vars = templateVars({ reportDate: '2026-12-14', currency: 'RM', totals: t });
  assert.equal(fillTemplate('Spend {{currency}} {{ totalSpend }}, CPL {{costPerLead}}', vars), 'Spend RM 500.50, CPL 35.75');
  assert.throws(() => fillTemplate('{{totalSpnd}}', vars), /not defined/);
});
