#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildHub, loadConfig, repoRoot } from './config.ts';
import { councilReport, runChair, runCouncil } from './council.ts';
import type { CouncilResult } from './council.ts';
import { checkPolicy } from './policy.ts';
import type { Provider } from './types.ts';

const HELP = `Pipdo · Model Hub

Usage:
  hub status                         Show every provider, whether it works here, and whether policy allows it
  hub ask <provider> <text...>       Ask one provider (or --file prompt.md)
  hub council --file question.md     Run a council (seats and chairman from config, or --seats a,b,c --chairman x)
              [--context file.md] [--out folder]
  hub rechair <folder> --chairman x  Re-run only the final synthesis of a saved council with another chairman
  hub usage                          Today's calls, tokens and time per provider

Options:
  --config <path>   Config file (default: config/models.json, else config/models.example.json)
`;

function fail(msg: string): never {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n - 1) + '…' : s + ' '.repeat(n - s.length);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      file: { type: 'string' },
      context: { type: 'string' },
      seats: { type: 'string' },
      chairman: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const cmd = positionals[0];
  if (!cmd || values.help) {
    process.stdout.write(HELP);
    return;
  }
  const { config, path: configPath } = loadConfig(values.config);
  const { providers, ledger } = buildHub(config);
  const allowed = (p: Provider) => checkPolicy(p, config.policy);

  if (cmd === 'status') {
    process.stdout.write(`Config: ${configPath}\nPolicy: ${JSON.stringify(config.policy)}\n\n`);
    const rows = await Promise.all(
      [...providers.values()].map(async (p) => {
        const a = await p.available().catch((e: Error) => ({ ok: false, detail: e.message }));
        const pol = allowed(p);
        return { p, a, pol };
      }),
    );
    for (const { p, a, pol } of rows) {
      const state = !a.ok ? 'NOT READY' : pol.ok ? 'READY' : 'BLOCKED';
      process.stdout.write(`${pad(p.id, 15)} ${pad(state, 10)} ${pad(p.billing, 13)} ${pad(p.dataUse, 10)} ${p.model}\n`);
      process.stdout.write(`${' '.repeat(16)}${a.detail}\n`);
      if (!pol.ok) process.stdout.write(`${' '.repeat(16)}policy: ${pol.reason}\n`);
    }
    return;
  }

  if (cmd === 'usage') {
    const day = ledger.data[Object.keys(ledger.data).sort().pop() ?? ''] ?? {};
    for (const [id, e] of Object.entries(day)) {
      process.stdout.write(`${pad(id, 15)} calls ${e.calls} (failed ${e.failures})  in ${e.inputTokens}  out ${e.outputTokens}  ${(e.ms / 1000).toFixed(0)} s\n`);
    }
    return;
  }

  if (cmd === 'ask') {
    const id = positionals[1] ?? fail('Which provider? Run `hub status` to see ids.');
    const p = providers.get(id) ?? fail(`Unknown provider "${id}".`);
    const pol = allowed(p);
    if (!pol.ok) fail(`Policy blocks ${id}: ${pol.reason}`);
    const prompt = values.file ? readFileSync(values.file, 'utf8') : positionals.slice(2).join(' ');
    if (!prompt.trim()) fail('Nothing to ask.');
    const r = await p.ask({ prompt });
    process.stdout.write(`${r.text}\n`);
    process.stderr.write(`\n[${r.providerId} · ${r.model} · ${(r.ms / 1000).toFixed(1)} s · in ${r.usage?.inputTokens ?? '?'} / out ${r.usage?.outputTokens ?? '?'} tokens]\n`);
    return;
  }

  if (cmd === 'council') {
    if (!values.file) fail('Give the question with --file question.md');
    const question = readFileSync(values.file, 'utf8').trim();
    const context = values.context ? readFileSync(values.context, 'utf8') : undefined;
    const seatIds = values.seats ? values.seats.split(',').map((s) => s.trim()).filter(Boolean) : config.council.seats;
    const chairId = values.chairman ?? config.council.chairman;
    const pick = (id: string): Provider => {
      const p = providers.get(id) ?? fail(`Unknown or disabled provider "${id}".`);
      const pol = allowed(p);
      if (!pol.ok) fail(`Policy blocks ${id}: ${pol.reason}`);
      return p;
    };
    const seats = seatIds.map(pick);
    const chairman = pick(chairId);
    const outDir = values.out ?? join(repoRoot(), 'runs', `council-${stamp()}`);
    mkdirSync(outDir, { recursive: true });
    process.stderr.write(`Council: seats ${seatIds.join(', ')} · chairman ${chairId}\nWriting to ${outDir}\n`);
    const t0 = Date.now();
    const result = await runCouncil({
      question,
      context,
      seats,
      chairman,
      timeoutMs: config.council.timeoutMs,
      onEvent: (e) => {
        const at = `${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`;
        const extra = e.status === 'done' && e.ms !== undefined ? ` (${(e.ms / 1000).toFixed(1)} s)` : e.error ? ` — ${e.error}` : '';
        process.stderr.write(`${at}  ${pad(e.stage, 7)} ${pad(e.providerId, 15)} ${e.status}${extra}\n`);
      },
    });
    writeFileSync(join(outDir, 'transcript.json'), JSON.stringify(result, null, 2));
    writeFileSync(join(outDir, 'report.md'), councilReport(result));
    const dis = result.disagreement === null ? 'n/a' : `${Math.round(result.disagreement * 100)}%`;
    process.stderr.write(`\nDone in ${((Date.now() - t0) / 1000).toFixed(0)} s · winner ${result.winner?.providerId ?? 'n/a'} · disagreement ${dis}\n`);
    process.stdout.write(`${join(outDir, 'report.md')}\n`);
    return;
  }

  if (cmd === 'rechair') {
    const dir = positionals[1] ?? fail('Give the council output folder: hub rechair <folder> --chairman <id>');
    const chairId = values.chairman ?? fail('Choose a chairman with --chairman <id>.');
    const p = providers.get(chairId) ?? fail(`Unknown or disabled provider "${chairId}".`);
    const pol = allowed(p);
    if (!pol.ok) fail(`Policy blocks ${chairId}: ${pol.reason}`);
    const result = JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8')) as CouncilResult;
    const context = values.context ? readFileSync(values.context, 'utf8') : result.context;
    const t0 = Date.now();
    process.stderr.write(`Re-running only the chairman step with ${chairId}...\n`);
    const chair = await runChair({
      question: result.question,
      context,
      answers: result.answers,
      reviews: result.reviews,
      scores: result.scores,
      disagreement: result.disagreement,
      chairs: [p],
      timeoutMs: config.council.timeoutMs,
    });
    if (chair.failures.length) fail(`Chairman failed: ${chair.failures.map((f) => f.error).join(' | ')}`);
    result.final = chair.final;
    result.context = context;
    result.failures.push({ stage: 'chair', providerId: chairId, error: `(note) synthesis re-run with ${chairId} at ${new Date().toISOString()}` });
    writeFileSync(join(dir, 'transcript.json'), JSON.stringify(result, null, 2));
    writeFileSync(join(dir, 'report.md'), councilReport(result));
    process.stderr.write(`Done in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
    process.stdout.write(`${join(dir, 'report.md')}\n`);
    return;
  }

  fail(`Unknown command "${cmd}".\n\n${HELP}`);
}

main().catch((e: Error) => fail(e.name === 'ProviderError' ? `${e.message}${(e as { detail?: string }).detail ? `\n${(e as { detail?: string }).detail}` : ''}` : (e.stack ?? e.message)));
