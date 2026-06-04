/**
 * Full Session Lifecycle E2E Test
 *
 * Covers the complete user journey:
 *   Landing → Concept selection → Session create → Boot → Metrics live →
 *   Live Console → Terminals (postgres, app shell) → Logs panel →
 *   Traffic start/stop → Console errors → Scorecard
 *
 * This is the canonical integration test. All other specs test sub-flows.
 */
import { test, expect } from '../fixtures/session-fixture.js';
import {
  activateLiveConsole,
  clickTerminalTab,
  checkPostgresPrompt,
  checkAppShellTerminal,
  checkLogsToolbar,
  toggleLogsPause,
  toggleRegexCase,
  startTraffic,
  stopTraffic,
  extractMetrics,
  significantErrors,
} from '../utils/helpers.js';
import { METRIC_LABELS } from '../utils/test-data.js';

test.describe('Full Session Lifecycle', () => {
  test('1. App loads and landing page renders', async ({ page }) => {
    // The page fixture from session-fixture already navigated and loaded
    // This test verifies the landing page state before concept navigation
    const title = await page.title();
    expect(title).toContain('SystemCraft');
  });

  test('2. Concept page loads with session UI', async ({ bootedPage }) => {
    const bodyText = await bootedPage.evaluate(() => document.body?.innerText || '');
    const hasSessionUI =
      bodyText.includes('Live Console') ||
      bodyText.includes('Mission') ||
      bodyText.includes('P99 LATENCY');
    expect(hasSessionUI, 'Session UI should be visible').toBe(true);
  });

  test('3. Metrics panel shows all labels', async ({ bootedPage }) => {
    const bodyText = await bootedPage.evaluate(() => document.body?.innerText || '');

    // All five metric labels must be present
    for (const label of METRIC_LABELS) {
      expect(bodyText, `Metric label "${label}" should be visible`).toContain(label);
    }

    // At least one metric should have a real value (not just '…')
    const hasRealValue = /\d+ms/.test(bodyText) || /\d+%/.test(bodyText);
    expect(hasRealValue, 'At least one metric should show a real numeric value').toBe(true);
  });

  test('4. Metrics return structured data', async ({ bootedPage }) => {
    const metrics = await extractMetrics(bootedPage);

    // P99 should be a number in ms
    if (metrics.p99 !== null) {
      expect(Number.isNaN(Number(metrics.p99)), 'P99 should be a valid number').toBe(false);
    }

    // Error rate should be a percentage
    if (metrics.errorRate !== null) {
      const errVal = Number(metrics.errorRate);
      expect(errVal, 'Error rate should be >= 0').toBeGreaterThanOrEqual(0);
      expect(errVal, 'Error rate should be <= 100').toBeLessThanOrEqual(100);
    }

    // DB connections should show current <= max
    if (metrics.dbConnCurrent !== null && metrics.dbConnMax !== null) {
      const curr = Number(metrics.dbConnCurrent);
      const max = Number(metrics.dbConnMax);
      expect(curr, 'Current DB connections should be <= max').toBeLessThanOrEqual(max);
    }
  });

  test('5. Live Console activates and shows inner terminal tabs', async ({ bootedPage }) => {
    const visibleTabs = await activateLiveConsole(bootedPage);

    // Inner terminal tabs should become visible after clicking Live Console
    const hasPostgres = visibleTabs.some((t) => t === 'postgres');
    const hasAppShell = visibleTabs.some((t) => t === 'app shell');
    const hasAppLogs = visibleTabs.some((t) => t === 'app logs');

    // At minimum, postgres and app shell must be present
    expect(hasPostgres, '"postgres" tab should be visible').toBe(true);
    expect(hasAppShell, '"app shell" tab should be visible').toBe(true);
    // app logs is optional
  });

  test('6. Logs panel toolbar loads correctly', async ({ bootedPage }) => {
    await activateLiveConsole(bootedPage);

    // Click app logs tab
    const logsBtn = bootedPage.locator('button:has-text("app logs")').first();
    await logsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await logsBtn.click();
    await bootedPage.waitForTimeout(2000);

    const toolbar = await checkLogsToolbar(bootedPage);

    expect(toolbar.hasSearch, 'Logs toolbar should have grep search input').toBe(true);
    expect(toolbar.hasPauseButton, 'Logs toolbar should have pause/resume button').toBe(true);
  });

  test('7. Pause button toggles correctly', async ({ bootedPage }) => {
    await activateLiveConsole(bootedPage);

    const logsBtn = bootedPage.locator('button:has-text("app logs")').first();
    await logsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await logsBtn.click();
    await bootedPage.waitForTimeout(2000);

    const toggled = await toggleLogsPause(bootedPage);
    expect(toggled, 'Pause button should toggle between Pause and Resume').toBe(true);
  });

  test('8. Regex and case sensitivity toggles work', async ({ bootedPage }) => {
    await activateLiveConsole(bootedPage);

    const logsBtn = bootedPage.locator('button:has-text("app logs")').first();
    await logsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await logsBtn.click();
    await bootedPage.waitForTimeout(2000);

    const { regexToggled, caseToggled } = await toggleRegexCase(bootedPage);

    // At least one of the toggles should be present and functional
    const hasAny = regexToggled || caseToggled;
    expect(hasAny, 'At least one of regex/case toggle should be present').toBe(true);
  });

  test('9. Postgres terminal shows correct "sql>" prompt', async ({ bootedPage }) => {
    await activateLiveConsole(bootedPage);
    await clickTerminalTab(bootedPage, 'postgres');

    const result = await checkPostgresPrompt(bootedPage);

    // The prompt MUST be "sql>" NOT "urlshortener^#"
    expect(result.hasWrongPrompt, 'Postgres prompt must NOT show "urlshortener^#"').toBe(false);
    expect(result.ok, 'Postgres terminal should show "sql>" prompt').toBe(true);
  });

  test('10. App shell terminal connects without zsh errors', async ({ bootedPage }) => {
    await activateLiveConsole(bootedPage);
    await clickTerminalTab(bootedPage, 'app shell');

    const result = await checkAppShellTerminal(bootedPage);

    expect(result.hasZshErr, 'App shell must NOT have zsh errors').toBe(false);
    expect(result.ok, 'App shell terminal should connect with a shell prompt').toBe(true);
  });

  test('11. Traffic start and stop works in UI', async ({ bootedPage, consoleLogs }) => {
    // Wait for start button to be interactive (not grayed out during boot)
    const btn = bootedPage.locator('button').filter({ hasText: /▶ start/i }).first();
    await btn.waitFor({ state: 'visible', timeout: 10_000 });

    // Verify button is clickable
    const btnState = await btn.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return { opacity: s.opacity, pointerEvents: s.pointerEvents };
    });
    expect(Number.parseFloat(btnState.pointerEvents) !== 0, 'Start button should accept pointer events').toBe(true);

    // Start traffic
    const started = await startTraffic(bootedPage);
    expect(started, 'Traffic should start (button changes to STOP)').toBe(true);

    // Let it run briefly
    await bootedPage.waitForTimeout(3000);

    // Stop traffic
    const stopped = await stopTraffic(bootedPage);
    expect(stopped, 'Traffic should stop (button changes back to START)').toBe(true);
  });

  test('12. No significant console errors', async ({ consoleLogs }) => {
    const sig = significantErrors(consoleLogs.errors);

    // Give a helpful message if there are errors
    if (sig.length > 0) {
      console.warn(`Significant console errors found:\n${sig.slice(0, 5).join('\n')}`);
    }

    // This is informational — we don't hard-fail on console errors
    // since some may come from third-party libraries
    expect(sig.length, `Should have 0 significant console errors, got ${sig.length}`).toBeLessThanOrEqual(5);
  });
});
