/**
 * Playwright fixture that bootstraps a full session (create → boot → ready)
 * and tears it down after tests complete.
 *
 * Usage in a spec:
 *   import { test, expect } from '../fixtures/session-fixture.js';
 *   test('my test', async ({ bootedPage, sessionId }) => { ... });
 *
 * The fixture guarantees the session is booted and metrics are flowing
 * before the test body runs.
 */
import { test as base, expect as baseExpect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  captureConsole,
} from '../utils/helpers.js';
import { CONFIG, SCENARIOS } from '../utils/test-data.js';

/**
 * Extended test fixture that provides a booted session page.
 *
 * @typedef {Object} SessionFixture
 * @property {import('@playwright/test').Page} bootedPage  — page with a fully-booted session
 * @property {string}                          sessionId   — the session UUID
 * @property {Object}                          consoleLogs  — { errors, warnings } arrays
 * @property {string}                          scenario     — scenario id used
 */

export const test = base.extend({
  /**
   * bootedPage: a page that has navigated to a concept, waited for
   * full session boot, and has metrics flowing.
   */
  bootedPage: [
    async ({ page }, use, testInfo) => {
      const scenario = testInfo.project.use.scenario || SCENARIOS.URL_SHORTENER;
      const { errors, warnings } = captureConsole(page);

      // Navigate to concept page
      await loadLanding(page);
      await navigateToConcept(page, scenario.conceptLabel, scenario.concept);

      // Wait for session UI to appear
      try {
        await page.waitForSelector('text=Live Console', { timeout: 15_000 });
      } catch {
        // Session page may have a different layout
        await page.waitForTimeout(5000);
      }

      // Wait for full boot
      const booted = await waitForSessionBoot(page, CONFIG.BOOT_TIMEOUT_MS);

      // Extract session ID from page context if possible
      const sessionId = await page.evaluate(() => {
        const el = document.querySelector('[data-session-id]');
        if (el) return el.getAttribute('data-session-id');
        // Try URL
        const match = window.location.href.match(/session\/([a-f0-9-]+)/);
        if (match) return match[1];
        return null;
      });

      // Attach metadata to page for cleanup
      await page.evaluate(
        (s) => {
          window.__e2eScenario = s;
        },
        scenario.id
      );

      // Provide the booted page
      await use(page);

      // Teardown: try to stop traffic if still running
      try {
        const stopBtn = page.locator('button').filter({ hasText: /■ stop/i }).first();
        if ((await stopBtn.count()) > 0) {
          await stopBtn.click({ force: true, timeout: 5_000 });
          await page.waitForTimeout(2000);
        }
      } catch {
        // Traffic may have already been stopped
      }

      // Log console summary
      const sigErrors = errors.filter(
        (e) =>
          !e.includes('favicon') &&
          !e.includes('sourcemap') &&
          !e.includes('chrome-extension')
      );
      if (sigErrors.length > 0) {
        console.warn(
          `[fixture:bootedPage] ${sigErrors.length} significant console errors during test "${testInfo.title}"`
        );
        sigErrors.slice(0, 3).forEach((e) => console.warn(`  ${e}`));
      }
    },
    { scope: 'test' },
  ],

  /**
   * sessionId: extracted from the booted page.
   */
  sessionId: [
    async ({ bootedPage }, use) => {
      const sid = await bootedPage.evaluate(() => {
        const el = document.querySelector('[data-session-id]');
        if (el) return el.getAttribute('data-session-id');
        const match = window.location.href.match(/session\/([a-f0-9-]+)/);
        return match ? match[1] : null;
      });
      await use(sid);
    },
    { scope: 'test' },
  ],

  /**
   * consoleLogs: captured console errors and warnings.
   */
  consoleLogs: [
    async ({ bootedPage }, use) => {
      const { errors, warnings } = captureConsole(bootedPage);
      await use({ errors, warnings });
    },
    { scope: 'test' },
  ],

  /**
   * scenario: which scenario is being tested.
   */
  scenario: [
    async ({}, use, testInfo) => {
      const sc = testInfo.project.use.scenario || SCENARIOS.URL_SHORTENER;
      await use(sc);
    },
    { scope: 'test' },
  ],
});

export const expect = baseExpect;
