#!/usr/bin/env node
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createAppServer, findEdge, repoHome } from './server.ts';

/**
 * npm run app: start the local server and open the app in its own Edge app window
 * (no tabs or address bar, separate profile). No Rust or installer needed; Tauri can wrap the same UI later.
 */
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.CMJ_PORT ?? '0' },
    'no-window': { type: 'boolean', default: false },
    headed: { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
    // Pipdo.exe started this and talks to it over stdin: "open" asks for a window, the end of stdin means stop.
    launcher: { type: 'boolean', default: false },
    dev: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  process.stdout.write(`Pipdo · desktop app

  npm run app                  Start and open the app window
  npm run app -- --no-window   Start only; prints a link to open
  npm run app -- --quiet       Open with the window on the taskbar
  npm run app -- --headed      Show the browser while it downloads reports
  npm run app -- --dev http://localhost:5173   Allow the Vite dev server (npm run app:dev)
`);
  process.exit(0);
}

const home = process.env.CMJ_HOME ? resolve(process.env.CMJ_HOME) : repoHome();
const token = randomBytes(24).toString('base64url');
const app = await createAppServer({ home, token, port: Number(values.port), practice: true, shortcuts: !values['no-window'] && !values.dev, quiet: values.quiet, headed: values.headed, devOrigins: values.dev ? [values.dev] : [] });
// The token travels in the URL fragment, which the browser never sends to any server.
const link = `${values.dev ?? app.url}/#t=${token}`;

process.stdout.write(`Pipdo is running on ${app.url}\n`);
if (app.practiceUrl) process.stdout.write(`Practice portal on ${app.practiceUrl} (test data; practice sign-in: demo / demo)\n`);

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

const edge = findEdge();
if (values['no-window'] || values.dev || !edge) {
  process.stdout.write(`${edge ? '' : 'Microsoft Edge was not found. '}Open this link in Edge or Chrome:\n  ${link}\nCtrl+C stops the app.\n`);
} else {
  let child: ChildProcess;
  const openWindow = () => {
    const started = Date.now();
    const mine = (child = spawn(
      edge,
      [`--app=${link}`, `--user-data-dir=${join(home, '.data', 'app-window')}`, '--window-size=1280,860', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-mode'],
      { stdio: 'ignore' },
    ));
    mine.on('error', (e) => process.stdout.write(`Could not open the window (${e.message}). Open:\n  ${link}\n`));
    mine.on('exit', () => {
      // You opened Pipdo again while this window was still closing.
      if (mine !== child) return;
      // A quick exit means an Edge from an earlier launch, perhaps still closing, took the link. Its window isn't
      // ours to wait for: Pipdo.exe watches for it, and in a terminal Ctrl+C is there.
      if (Date.now() - started > 5000) void shutdown();
      else process.stdout.write('The window opened in an existing app window. Ctrl+C stops the app.\n');
    });
  };
  openWindow();
  if (values.launcher) {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => void (/^open$/m.test(d) && openWindow()));
    process.stdin.on('end', () => {
      child.kill();
      void shutdown();
    });
  }
  process.stdout.write('The app window is open. Closing it stops the app.\n');
}
