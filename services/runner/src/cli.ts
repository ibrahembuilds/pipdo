#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { interactiveSignIn } from './browser.ts';
import { openStore, runWorkflow, workspaceDir } from './runner.ts';
import { loadWorkflow } from './workflow.ts';

const HELP = `Pipdo · runner

  cmj run <workflow.json> [--date yesterday|today|YYYY-MM-DD] [--rehearsal] [--headed] [--no-display] [--redo export,verify]
        Run or resume the workflow for one date. A date that is already verified is never run twice.
  cmj inbox <workflow.json>     Runs that need you, with the reason and what to do
  cmj runs <workflow.json>      Recent runs
  cmj signin <workflow.json>    Open the workflow's own browser window so you can sign in yourself
  cmj portal [--port 4777]      Start the fixture portal (test data only)

Exit codes: 0 verified · 2 needs you · 1 error
`;

function home(): string {
  if (process.env.CMJ_HOME) return resolve(process.env.CMJ_HOME);
  let dir = import.meta.dirname;
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && Array.isArray((JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown }).workspaces)) return dir;
    const up = dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      date: { type: 'string', default: 'yesterday' },
      rehearsal: { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      'no-display': { type: 'boolean', default: false },
      redo: { type: 'string' },
      port: { type: 'string', default: '4777' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, file] = positionals;
  if (!cmd || values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === 'portal') {
    const { startPortal } = await import('../fixtures/portal.ts');
    const p = await startPortal(Number(values.port));
    process.stdout.write(`Fixture portal on ${p.url}/reports/campaigns (fixture sign-in: demo / demo). Ctrl+C to stop.\n`);
    await new Promise(() => {});
  }
  if (!file) {
    process.stderr.write('Which workflow? e.g. workflows/campaign-daily.fixture.json\n');
    return 1;
  }
  const h = home();
  const wf = loadWorkflow(resolve(file), h);

  if (cmd === 'run') {
    const out = await runWorkflow({
      workflow: wf,
      date: values.date,
      mode: values.rehearsal ? 'rehearsal' : 'run',
      home: h,
      headless: !values.headed,
      display: values['no-display'] ? false : undefined,
      redo: values.redo?.split(',').map((s) => s.trim()).filter(Boolean),
      log: (l) => process.stdout.write(`${l}\n`),
    });
    if (out.receiptPath) process.stdout.write(`\n${readFileSync(out.receiptPath, 'utf8')}\n`);
    return out.needsYou ? 2 : 0;
  }
  if (cmd === 'inbox' || cmd === 'runs') {
    const store = openStore(h, wf.workspace);
    const rows = cmd === 'inbox' ? store.needsYou() : store.list(20);
    if (!rows.length) process.stdout.write(cmd === 'inbox' ? 'Nothing needs you.\n' : 'No runs yet.\n');
    for (const r of rows) {
      process.stdout.write(`${r.report_date}  ${r.state.padEnd(9)}  ${r.mode.padEnd(9)}  ${r.id}\n`);
      if (r.state === 'needs_you') process.stdout.write(`    ${r.needs_code}: ${r.needs_reason}\n    Next: ${r.needs_action ?? '-'}\n`);
    }
    store.close();
    return 0;
  }
  if (cmd === 'signin') {
    process.stdout.write('A browser window is opening with this workflow’s own profile. Sign in yourself; it closes when you are signed in.\n');
    const ok = await interactiveSignIn(join(workspaceDir(h, wf.workspace), 'browser-profile'), wf.source);
    process.stdout.write(ok ? 'Signed in. Resume the run.\n' : 'Timed out waiting for sign-in.\n');
    return ok ? 0 : 1;
  }
  process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (e: Error) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  },
);
