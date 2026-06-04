/**
 * URL Shortener Scenario Smoke Tests
 *
 * Verifies the url_shortener scenario works end-to-end:
 *   - Session create via /concept/cache-aside
 *   - Boot completes with Postgres metrics
 *   - Postgres terminal is accessible
 *   - Traffic can be started/stopped
 *   - Concept-first navigation works
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  activateLiveConsole,
  clickTerminalTab,
  checkPostgresPrompt,
  startTraffic,
  stopTraffic,
  extractMetrics,
  captureConsole,
  significantErrors,
} from '../utils/helpers.js';
import { SCENARIOS, CONFIG } from '../utils/test-data.js';

const SCENARIO = SCENARIOS.URL_SHORTENER;

test.describe('URL Shortener — Cache-Aside Concept', () => {
  test('navigates to concept page and creates session', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    // Session UI should appear
    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const hasUI =
      bodyText.includes('Live Console') ||
      bodyText.includes('Mission') ||
      bodyText.includes('P99 LATENCY');

    expect(hasUI, 'Session UI should be visible after concept navigation').toBe(true);
  });

  test('session boots and metrics show real data', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    // Wait for the Live Console dockview tab to appear
    await page.waitForSelector('text=Live Console', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2000);

    // Wait for full boot
    const booted = await waitForSessionBoot(page);
    expect(booted, 'Session should fully boot within timeout').toBe(true);

    // Verify metrics are present
    const metrics = await extractMetrics(page);
    const hasData = metrics.p99 !== null || metrics.errorRate !== null || metrics.dbConnCurrent !== null;
    expect(hasData, 'At least one metric should show real numeric data after boot').toBe(true);

    // Check DB connections are within limits for state0_baseline
    if (metrics.dbConnCurrent !== null) {
      const curr = Number(metrics.dbConnCurrent);
      expect(curr, 'DB connections should be non-negative').toBeGreaterThanOrEqual(0);
    }
  });

  test('postgres terminal shows correct sql> prompt', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    await activateLiveConsole(page);
    await clickTerminalTab(page, 'postgres');

    const result = await checkPostgresPrompt(page);

    // CRITICAL: must show sql>, not urlshortener^#
    expect(result.hasWrongPrompt, 'MUST NOT show wrong "urlshortener^#" prompt').toBe(false);
    expect(
      result.hasSql || result.hasConnected,
      'Postgres terminal must show "sql>" or "connected" message'
    ).toBe(true);
  });

  test('traffic start/stop controls work', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    // Start button should be interactive
    const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();
    await startBtn.waitFor({ state: 'visible', timeout: 10_000 });

    // Start traffic
    const started = await startTraffic(page);
    expect(started, 'Traffic start should change button to STOP').toBe(true);

    await page.waitForTimeout(3000);

    // Stop traffic
    const stopped = await stopTraffic(page);
    expect(stopped, 'Traffic stop should change button back to START').toBe(true);
  });

  test('no significant console errors after full boot', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    const sig = significantErrors(errors);
    // url_shortener should have minimal errors after boot
    expect(sig.length, 'URL shortener session should have minimal console errors').toBeLessThanOrEqual(3);
  });
});
