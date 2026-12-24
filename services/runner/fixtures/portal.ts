/**
 * Fixture campaign-report portal for tests and rehearsals. Never a real client system.
 *
 *   node services/runner/fixtures/portal.ts [--port 4777]
 *
 * Pages: /login (fixture account demo / demo), /reports/campaigns?date=YYYY-MM-DD, Export CSV download.
 * Test controls (loopback only): POST /__admin/state with JSON
 *   { "down": true }                     every page returns 503
 *   { "renameColumn": ["Leads","Conversions"] }
 *   { "expireSessions": true }           next visit needs sign-in
 *   { "totalOffset": "1.00" }            on-screen total disagrees with the CSV
 *   { "reset": true }
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

interface State {
  down: boolean;
  renameColumn?: [string, string];
  totalOffset?: string;
  sessions: Set<string>;
  exports: number;
}

const CAMPAIGNS = ['Search - Brand', 'Search - Generic', 'Social, Retargeting', 'Display - Prospecting', 'Video - Awareness'];

/** Deterministic numbers per date, so tests can assert exact totals. */
export function fixtureRows(date: string): { campaign: string; spend: string; leads: number }[] {
  let seed = [...date].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  return CAMPAIGNS.map((campaign, i) => {
    const cents = Math.floor(rnd() * 40_000) + 1_000;
    const leads = i === 2 ? 0 : Math.floor(rnd() * 25);
    return { campaign, spend: (cents / 100).toFixed(2), leads };
  });
}

function sumSpend(rows: { spend: string }[]): string {
  const cents = rows.reduce((a, r) => a + Math.round(Number(r.spend) * 100), 0);
  return (cents / 100).toFixed(2);
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  return (req.headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)?.[1];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px system-ui;margin:2rem;max-width:56rem}table{border-collapse:collapse;margin:1rem 0}td,th{border:1px solid #ccc;padding:.3rem .6rem;text-align:left}.fixture{color:#a15c00}</style>
</head><body><p class="fixture">Fixture portal for Pipdo tests. Not a real client system.</p>${body}</body></html>`;
}

export function startPortal(port = 4777): Promise<{ server: Server; url: string; state: State }> {
  const state: State = { down: false, sessions: new Set(), exports: 0 };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const send = (status: number, html: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
      res.end(html);
    };

    if (url.pathname === '/__admin/state' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const patch = JSON.parse(body || '{}') as Record<string, unknown>;
      if (patch.reset) {
        state.down = false;
        state.renameColumn = undefined;
        state.totalOffset = undefined;
      }
      if (typeof patch.down === 'boolean') state.down = patch.down;
      if (Array.isArray(patch.renameColumn)) state.renameColumn = patch.renameColumn as [string, string];
      if (typeof patch.totalOffset === 'string') state.totalOffset = patch.totalOffset;
      if (patch.expireSessions) state.sessions.clear();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ down: state.down, renameColumn: state.renameColumn, exports: state.exports, sessions: state.sessions.size }));
      return;
    }
    if (url.pathname === '/__admin/stats') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ exports: state.exports }));
      return;
    }
    if (state.down) return send(503, page('Unavailable', '<h1>Service unavailable</h1>'));

    if (url.pathname === '/login') {
      if (req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const form = new URLSearchParams(body);
        if (form.get('username') === 'demo' && form.get('password') === 'demo') {
          const token = randomBytes(12).toString('hex');
          state.sessions.add(token);
          const next = form.get('next') || '/reports/campaigns';
          // Persistent like a "remember me" login. Session-only cookies are dropped when the browser closes,
          // so portals that use them need sign-in on every run (see BUILD_PLAN known issues).
          res.writeHead(303, { location: next, 'set-cookie': `fx_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400` });
          res.end();
          return;
        }
        return send(401, page('Sign in', '<h1>Sign in</h1><p role="alert">Wrong username or password.</p>'));
      }
      const next = esc(url.searchParams.get('next') ?? '/reports/campaigns');
      return send(
        200,
        page(
          'Sign in',
          `<h1>Sign in</h1><form method="post" action="/login"><input type="hidden" name="next" value="${next}">
<label>Username <input name="username" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>`,
        ),
      );
    }

    const signedIn = state.sessions.has(cookie(req, 'fx_session') ?? '');
    if (url.pathname.startsWith('/reports') && !signedIn) {
      res.writeHead(302, { location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` });
      res.end();
      return;
    }

    if (url.pathname === '/reports/campaigns') {
      const date = url.searchParams.get('date') ?? '';
      const rows = /^\d{4}-\d{2}-\d{2}$/.test(date) ? fixtureRows(date) : [];
      let shownTotal = sumSpend(rows);
      if (state.totalOffset) shownTotal = (Number(shownTotal) + Number(state.totalOffset)).toFixed(2);
      const table = rows.length
        ? `<table><thead><tr><th>Campaign</th><th>Spend (RM)</th><th>Leads</th></tr></thead><tbody>${rows
            .map((r) => `<tr><td>${esc(r.campaign)}</td><td>${r.spend}</td><td>${r.leads}</td></tr>`)
            .join('')}</tbody></table>
<p>Total spend: RM <span data-testid="total-spend">${shownTotal}</span></p>
<button type="button" onclick="location.href='/reports/campaigns/export.csv?date=${date}'">Export CSV</button>`
        : '<p>Choose a report date.</p>';
      return send(
        200,
        page(
          'Campaign report',
          `<h1>Campaign report</h1><form method="get" action="/reports/campaigns">
<label>Report date <input type="date" name="date" value="${esc(date)}"></label> <button type="submit">Apply</button></form>
<p>Showing: <span data-testid="shown-date">${esc(date || 'none')}</span></p>${table}`,
        ),
      );
    }

    if (url.pathname === '/reports/campaigns/export.csv') {
      const date = url.searchParams.get('date') ?? '';
      const header = ['Date', 'Campaign', 'Spend', 'Leads'].map((h) => (state.renameColumn && h === state.renameColumn[0] ? state.renameColumn[1] : h));
      const lines = [header.join(','), ...fixtureRows(date).map((r) => [date, `"${r.campaign.replace(/"/g, '""')}"`, r.spend, r.leads].join(','))];
      state.exports++;
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="campaigns-${date}.csv"` });
      res.end(lines.join('\r\n') + '\r\n');
      return;
    }

    send(404, page('Not found', '<h1>Not found</h1>'));
  };

  const server = createServer((req, res) => {
    handler(req, res).catch((e: Error) => {
      res.writeHead(500);
      res.end(e.message);
    });
  });
  return new Promise((resolve, reject) => {
    // Without this, a port that is already taken would leave the caller waiting forever.
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const actual = (server.address() as { port: number }).port;
      resolve({ server, url: `http://127.0.0.1:${actual}`, state });
    });
  });
}

if (import.meta.main) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 4777;
  startPortal(port).then(({ url }) => process.stdout.write(`Fixture portal on ${url}/reports/campaigns (sign in: demo / demo)\n`));
}
