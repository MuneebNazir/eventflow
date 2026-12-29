#!/usr/bin/env node
// Drives the dashboard in headless Chromium: clicks "Downstream failure",
// waits for the new row to be DEAD, clicks Replay, waits for SUCCEEDED, and
// saves a screenshot at each state into docs/screenshots. Reports every
// browser console error and page error, and exits 1 if there was any.
//
//   node scripts/dashboard-check.mjs [--url http://localhost:3000] [--out docs/screenshots]
//
// Needs the compose stack (web, api, worker, n8n) and Chromium:
//   pnpm exec playwright install chromium
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    out: { type: 'string', default: 'docs/screenshots' },
    timeout: { type: 'string', default: '45000' },
  },
});
const timeout = Number(values.timeout);
const outDir = path.resolve(values.out);
await mkdir(outDir, { recursive: true });

const problems = [];
const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);

// Resolve localhost to IPv4, where Docker publishes the ports. Another local
// dev server listening on [::1]:3000 would otherwise answer for localhost,
// and the page origin must stay http://localhost:3000 (WEB_ORIGIN, CORS).
const browser = await chromium.launch({
  args: ['--host-resolver-rules=MAP localhost 127.0.0.1'],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: 'light',
});
const page = await context.newPage();
page.on('console', (message) => {
  if (message.type() === 'error') {
    problems.push(`console.error: ${message.text()}`);
  }
});
page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
page.on('requestfailed', (request) => {
  // The EventSource is torn down when the page closes; that is not a failure.
  if (!request.url().endsWith('/api/stream')) {
    problems.push(`request failed: ${request.method()} ${request.url()} ${request.failure()?.errorText}`);
  }
});

async function shot(name, { top = true } = {}) {
  // Clicking a row lower in the table scrolls the page; the cards and the
  // simulate bar belong in every table screenshot.
  if (top) await page.evaluate(() => window.scrollTo(0, 0));
  // Badges use transition-all; without a pause a fresh status is captured
  // mid-fade (e.g. Retrying still sky-blue from Processing).
  await page.waitForTimeout(500);
  const file = path.join(outDir, name);
  await page.screenshot({ path: file });
  log(`screenshot ${path.relative(process.cwd(), file)}`);
}

try {
  await page.goto(values.url, { waitUntil: 'networkidle' });
  await page.locator('[data-stream-status="live"]').waitFor({ timeout });
  log('dashboard loaded, stream Live');
  await shot('01-dashboard-live.png');

  // The simulate response names the new event; read it off the network.
  const simulated = page.waitForResponse(
    (response) => response.url().endsWith('/api/simulate') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Downstream failure' }).click();
  const response = await simulated;
  const body = await response.json();
  log(`POST /api/simulate -> ${response.status()} ${JSON.stringify(body)}`);
  if (response.status() !== 202 || !body.eventId) {
    throw new Error('simulate did not return 202 with an event id');
  }
  const row = page.locator(`tr[data-event-id="${body.eventId}"]`);
  await row.waitFor({ timeout });
  log(`row ${body.eventId} is in the table (${await row.getAttribute('data-status')})`);

  await page.locator(`tr[data-event-id="${body.eventId}"][data-status="RETRYING"]`).waitFor({ timeout });
  log('row is RETRYING');
  await shot('02-retrying.png');

  await page.locator(`tr[data-event-id="${body.eventId}"][data-status="DEAD"]`).waitFor({ timeout });
  log('row is DEAD');
  await page.waitForTimeout(1200); // let the stats message update the cards
  await shot('03-dead.png');

  // The drawer with the attempt timeline and the dead letter.
  await row.locator('td').first().click();
  await page.getByText('Dead letter', { exact: true }).waitFor({ timeout });
  await page.locator('details summary').first().click();
  await page.waitForTimeout(400);
  await shot('04-dead-letter-drawer.png', { top: false });
  await page.keyboard.press('Escape');
  await page.getByText('Dead letter', { exact: true }).waitFor({ state: 'hidden', timeout });

  const replayed = page.waitForResponse(
    (r) => r.url().endsWith(`/api/events/${body.eventId}/replay`) && r.request().method() === 'POST',
  );
  await row.getByRole('button', { name: 'Replay' }).click();
  const replayResponse = await replayed;
  log(`POST /api/events/${body.eventId}/replay -> ${replayResponse.status()} ${await replayResponse.text()}`);

  await page.locator(`tr[data-event-id="${body.eventId}"][data-status="SUCCEEDED"]`).waitFor({ timeout });
  log('row is SUCCEEDED');
  await page.waitForTimeout(1200);
  await shot('05-succeeded.png');

  await row.locator('td').first().click();
  await page.getByText('Result', { exact: true }).waitFor({ timeout });
  await page.waitForTimeout(400);
  await shot('06-succeeded-drawer.png', { top: false });
  await page.keyboard.press('Escape');

  // Dark mode, same page.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(400);
  await shot('07-dark-mode.png');
} catch (error) {
  problems.push(`check failed: ${error.message}`);
  await shot('error.png', { top: false }).catch(() => undefined);
} finally {
  await browser.close();
}

if (problems.length === 0) {
  log('console errors: none');
} else {
  log(`problems (${problems.length}):`);
  for (const problem of problems) console.log(`  - ${problem}`);
  process.exitCode = 1;
}
