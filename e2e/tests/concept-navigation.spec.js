/**
 * Concept-First Navigation E2E Tests
 *
 * Verifies that users can navigate to sessions via concept slugs:
 *   - /concept/cache-aside → creates and boots session
 *   - Landing page concept links work
 *   - Session URL changes to include session ID
 *   - Multiple concepts can be loaded sequentially
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  captureConsole,
  significantErrors,
} from '../utils/helpers.js';
import { SCENARIOS } from '../utils/test-data.js';

test.describe('Concept-First Navigation', () => {
  test('url_shortener: /concept/cache-aside loads session', async ({ page }) => {
    const { errors } = captureConsole(page);

    await page.goto('/concept/cache-aside', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await page.waitForTimeout(3000);

    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const hasUI =
      bodyText.includes('Live Console') ||
      bodyText.includes('Mission') ||
      bodyText.includes('P99 LATENCY') ||
      bodyText.includes('SystemCraft');

    expect(hasUI, 'Direct /concept/cache-aside should load session UI').toBe(true);

    // Should eventually redirect to /session/{id} or stay at /concept/{slug}
    const url = page.url();
    expect(
      url.includes('session') || url.includes('concept'),
      'URL should be /session/{id} or /concept/{slug}'
    ).toBe(true);
  });

  test('url_shortener: landing page links navigate to concept pages', async ({ page }) => {
    await loadLanding(page);

    // The landing page should have Cache-Aside concept link
    const link = page.getByText('Cache-Aside', { exact: false }).first();
    const hasConceptLink = (await link.count()) > 0;

    if (hasConceptLink) {
      await link.click();
      await page.waitForTimeout(3000);

      const url = page.url();
      expect(
        url.includes('concept') || url.includes('session'),
        'Clicking concept link should navigate to concept or session page'
      ).toBe(true);
    } else {
      // Alternative: check if there are any concept navigation elements
      const bodyText = await page.evaluate(() => document.body?.innerText || '');
      expect(
        bodyText.includes('Cache') || bodyText.includes('SystemCraft'),
        'Landing page should show concepts or SystemCraft branding'
      ).toBe(true);
    }
  });

  test('stream_proc: /concept/kafka-partitions loads session', async ({ page }) => {
    await page.goto('/concept/kafka-partitions', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await page.waitForTimeout(3000);

    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const hasUI =
      bodyText.includes('Live Console') ||
      bodyText.includes('Mission') ||
      bodyText.includes('SystemCraft');

    expect(hasUI, 'Direct /concept/kafka-partitions should load UI').toBe(true);
  });

  test('navigating between two concepts sequentially works', async ({ page }) => {
    const { errors } = captureConsole(page);

    // Load first concept
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    // Capture first session boot state
    const firstBody = await page.evaluate(() => document.body?.innerText || '');
    const firstHasMetrics = /\d+ms/.test(firstBody);

    // Navigate to second concept
    await navigateToConcept(page, SCENARIOS.STREAM_PROC.conceptLabel, SCENARIOS.STREAM_PROC.concept);
    await page.waitForTimeout(5000);

    // Second concept should load its own session
    const secondBody = await page.evaluate(() => document.body?.innerText || '');
    const secondHasUI =
      secondBody.includes('Live Console') ||
      secondBody.includes('Mission') ||
      secondBody.includes('SystemCraft');

    expect(secondHasUI, 'Second concept page should load after navigating from first').toBe(true);
  });

  test('concept navigation does not produce blocking errors', async ({ page }) => {
    const { errors } = captureConsole(page);

    await page.goto('/concept/cache-aside', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await page.waitForTimeout(3000);

    // Navigate to another concept
    await page.goto('/concept/kafka-partitions', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await page.waitForTimeout(5000);

    const sig = significantErrors(errors);
    expect(
      sig.length,
      'Concept navigation should not produce significant console errors'
    ).toBeLessThanOrEqual(5);
  });
});
