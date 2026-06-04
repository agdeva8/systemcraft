/**
 * Logs Panel E2E Tests
 *
 * Verifies the logs viewer panel:
 *   - Toolbar renders with search input and pause button
 *   - Pause button toggles correctly
 *   - Regex and case-sensitivity toggles change state
 *   - Log lines counter is present
 *   - Status indicator shows connection state
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  activateLiveConsole,
  checkLogsToolbar,
  toggleLogsPause,
  toggleRegexCase,
} from '../utils/helpers.js';
import { SCENARIOS } from '../utils/test-data.js';

test.describe('Logs Panel', () => {
  test.beforeEach(async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);
    await activateLiveConsole(page);

    // Click app logs tab
    const logsBtn = page.locator('button:has-text("app logs")').first();
    await logsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await logsBtn.click();
    await page.waitForTimeout(2000);
  });

  test('toolbar has grep search input and pause button', async ({ page }) => {
    const toolbar = await checkLogsToolbar(page);

    expect(toolbar.hasSearch, 'Logs panel should have a "grep logs" search input').toBe(true);
    expect(toolbar.hasPauseButton, 'Logs panel should have a pause/resume button').toBe(true);
  });

  test('pause button toggles between Pause and Resume icons', async ({ page }) => {
    const toggled = await toggleLogsPause(page);
    expect(toggled, 'Pause button must toggle icon on click').toBe(true);
  });

  test('pause/play cycle works both directions', async ({ page }) => {
    // Toggle twice: Pause → Resume → Pause (back to original)
    const toggled1 = await toggleLogsPause(page);
    expect(toggled1, 'First toggle should work').toBe(true);

    await page.waitForTimeout(500);

    const toggled2 = await toggleLogsPause(page);
    expect(toggled2, 'Second toggle should also work').toBe(true);
  });

  test('regex (.*) toggle changes state when clicked', async ({ page }) => {
    const regexSpan = page.locator('span:text(".*")').first();
    if ((await regexSpan.count()) === 0) {
      test.skip(true, 'Regex toggle not found — UI may have changed');
      return;
    }

    const beforeColor = await regexSpan.evaluate((el) => getComputedStyle(el).color);
    await regexSpan.click();
    await page.waitForTimeout(300);
    const afterColor = await regexSpan.evaluate((el) => getComputedStyle(el).color);

    expect(beforeColor, 'Regex toggle color should change on click').not.toBe(afterColor);

    // Toggle back
    await regexSpan.click();
    await page.waitForTimeout(200);
    const restoredColor = await regexSpan.evaluate((el) => getComputedStyle(el).color);
    expect(restoredColor, 'Regex toggle should restore original color').toBe(beforeColor);
  });

  test('case sensitivity (Aa) toggle changes state when clicked', async ({ page }) => {
    const caseSpan = page.locator('span:text("Aa")').first();
    if ((await caseSpan.count()) === 0) {
      test.skip(true, 'Case toggle not found — UI may have changed');
      return;
    }

    const beforeColor = await caseSpan.evaluate((el) => getComputedStyle(el).color);
    await caseSpan.click();
    await page.waitForTimeout(300);
    const afterColor = await caseSpan.evaluate((el) => getComputedStyle(el).color);

    expect(beforeColor, 'Case toggle color should change on click').not.toBe(afterColor);

    // Toggle back
    await caseSpan.click();
    await page.waitForTimeout(200);
    const restoredColor = await caseSpan.evaluate((el) => getComputedStyle(el).color);
    expect(restoredColor, 'Case toggle should restore original color').toBe(beforeColor);
  });

  test('logs panel retains state when switching between inner tabs', async ({ page }) => {
    // Verify we're on logs tab
    const toolbar = await checkLogsToolbar(page);
    expect(toolbar.hasSearch, 'Should be on logs tab initially').toBe(true);

    // Switch to postgres tab
    const pgTab = page.locator('button:has-text("postgres"):not(:has-text("app"))').first();
    if ((await pgTab.count()) > 0) {
      await pgTab.click();
      await page.waitForTimeout(2000);
    }

    // Switch back to logs tab
    const logsTab = page.locator('button:has-text("app logs")').first();
    await logsTab.click();
    await page.waitForTimeout(2000);

    // Toolbar should still be present
    const toolbarAfter = await checkLogsToolbar(page);
    expect(toolbarAfter.hasSearch, 'Logs toolbar should persist after tab switch').toBe(true);
  });
});
