import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { StepError } from './errors.ts';

/** How to reach and export the report, using accessible names (role + label), not brittle CSS. */
export interface PortalSource {
  url: string;
  /** Label of the date input, e.g. "Report date". */
  dateLabel: string;
  /** Accessible name of the button that applies the date, e.g. "Apply". */
  applyButton: string;
  /** Accessible name of the export button, e.g. "Export CSV". */
  exportButton: string;
  /** Optional data-testid of the on-screen total, used to reconcile against the CSV. */
  totalTestId?: string;
  /** Path that means "you are signed out", e.g. "/login". A password field also counts. */
  signInPath?: string;
}

export interface ExportResult {
  csvPath: string;
  sha256: string;
  bytes: number;
  displayedTotal?: string;
  finalUrl: string;
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * Open the workflow's own browser profile (separate from the user's everyday browser).
 * Uses the Edge already installed on Windows: no browser download.
 */
export async function openProfile(profileDir: string, opts: { headless: boolean }): Promise<BrowserContext> {
  mkdirSync(profileDir, { recursive: true });
  // Loaded here because it is large and only reports need it: Pipdo opens faster without it.
  const { chromium } = await import('playwright-core');
  return chromium.launchPersistentContext(profileDir, {
    channel: 'msedge',
    headless: opts.headless,
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  });
}

function assertOrigin(page: Page, allowed: string[]): void {
  const origin = new URL(page.url()).origin;
  if (!allowed.includes(origin)) {
    throw new StepError('origin_not_allowed', `The page moved to ${origin}, which this workflow is not allowed to use.`, {
      action: 'Check the portal address. If the new site is correct, approve it as a new workflow revision.',
    });
  }
}

async function onSignInPage(page: Page, source: PortalSource): Promise<boolean> {
  if (source.signInPath && new URL(page.url()).pathname.startsWith(source.signInPath)) return true;
  return (await page.locator('input[type="password"]').count()) > 0;
}

/**
 * Export the report CSV for one date.
 * Never types a password: a sign-in page stops the step with signin_required.
 */
export async function exportReport(
  context: BrowserContext,
  o: { source: PortalSource; reportDate: string; allowedOrigins: string[]; downloadTo: string; timeoutMs?: number },
): Promise<ExportResult> {
  const timeout = o.timeoutMs ?? 30_000;
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(timeout);
  const start = new URL(o.source.url);
  if (!o.allowedOrigins.includes(start.origin)) {
    throw new StepError('origin_not_allowed', `${start.origin} is not in this workflow's allowed sites.`);
  }

  try {
    const res = await page.goto(o.source.url, { waitUntil: 'domcontentloaded' });
    if (res && res.status() >= 500) {
      throw new StepError('portal_unreachable', `The portal answered ${res.status()} (${res.statusText() || 'server error'}).`, {
        action: 'Try again later. Nothing was downloaded.',
      });
    }
  } catch (e) {
    if (e instanceof StepError) throw e;
    throw new StepError('portal_unreachable', `Could not open the portal: ${(e as Error).message.split('\n')[0]}`, {
      action: 'Check the internet connection or whether the portal is down, then resume.',
    });
  }
  assertOrigin(page, o.allowedOrigins);
  if (await onSignInPage(page, o.source)) {
    throw new StepError('signin_required', 'The portal is asking you to sign in.', {
      action: 'Press Sign in and sign in yourself in the window that opens. Pipdo never types your password.',
    });
  }

  const find = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch {
      throw new StepError('target_not_found', `Could not find ${what} on the page.`, {
        action: 'The portal may have changed. Use Fix This Step to point at the right control.',
      });
    }
  };

  // Set the date and apply it, then verify the page really shows that date.
  const dateInput = page.getByLabel(o.source.dateLabel, { exact: true });
  await find(`the "${o.source.dateLabel}" field`, () => dateInput.fill(o.reportDate, { timeout }));
  await find(`the "${o.source.applyButton}" button`, async () => {
    // Most portals reload on Apply; single-page apps may not, so a missing navigation is not an error.
    const nav = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: Math.min(timeout, 8_000) }).catch(() => null);
    await page.getByRole('button', { name: o.source.applyButton, exact: true }).click({ timeout });
    await nav;
  });
  assertOrigin(page, o.allowedOrigins);
  if (await onSignInPage(page, o.source)) {
    throw new StepError('signin_required', 'The portal asked you to sign in while loading the report.', { action: 'Sign in, then resume.' });
  }
  const shown = await page.getByLabel(o.source.dateLabel, { exact: true }).inputValue().catch(() => '');
  if (shown !== o.reportDate) {
    throw new StepError('target_not_found', `The report page shows "${shown || 'no date'}" instead of ${o.reportDate}.`, {
      action: 'Check the date control on the portal.',
    });
  }

  let displayedTotal: string | undefined;
  if (o.source.totalTestId) {
    displayedTotal = (await find('the on-screen total', () => page.getByTestId(o.source.totalTestId as string).innerText({ timeout }))).trim();
  }

  // Download, then move into place atomically so a half-written file never looks finished.
  const download = await find(`the "${o.source.exportButton}" button`, async () => {
    const [d] = await Promise.all([page.waitForEvent('download', { timeout }), page.getByRole('button', { name: o.source.exportButton, exact: true }).click({ timeout })]);
    return d;
  });
  const dlOrigin = new URL(download.url()).origin;
  if (!o.allowedOrigins.includes(dlOrigin)) {
    await download.cancel();
    throw new StepError('origin_not_allowed', `The download came from ${dlOrigin}, which is not an allowed site.`);
  }
  const failure = await download.failure();
  if (failure) throw new StepError('download_failed', `The download failed: ${failure}`, { action: 'Resume to try again.' });
  mkdirSync(dirname(o.downloadTo), { recursive: true });
  const tmp = `${o.downloadTo}.part`;
  rmSync(tmp, { force: true });
  await download.saveAs(tmp);
  renameSync(tmp, o.downloadTo);
  const bytes = readFileSync(o.downloadTo).length;
  return { csvPath: o.downloadTo, sha256: sha256File(o.downloadTo), bytes, displayedTotal, finalUrl: page.url() };
}

/** Open the profile in a visible window at the sign-in page and wait until the user has signed in. */
export async function interactiveSignIn(profileDir: string, source: PortalSource, timeoutMs = 10 * 60_000): Promise<boolean> {
  const context = await openProfile(profileDir, { headless: false });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(source.url);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!(await onSignInPage(page, source).catch(() => true))) return true;
      await page.waitForTimeout(1000);
    }
    return false;
  } finally {
    await context.close();
  }
}
