/**
 * UI Smoke Tests
 *
 * Fast, lightweight checks that the frontend loads and the core UI
 * renders correctly. Runs first in CI to fail fast.
 *
 * These tests do NOT require Docker or a backend session boot.
 * They only check that:
 *   1. Frontend is reachable
 *   2. Landing page renders key elements
 *   3. Navigation to concept pages works
 *   4. No JavaScript boot errors
 */
import { test, expect } from '@playwright/test';
import { captureConsole, significantErrors } from '../utils/helpers.js';

test.describe('UI Smoke', () => {
  test('frontend is reachable and returns HTML', async ({ page }) => {
    const response = await page.goto('/', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });

    expect(response.status(), 'Frontend should return HTTP 200').toBe(200);

    const contentType = response.headers()['content-type'] || '';
    expect(contentType, 'Response should be HTML').toContain('text/html');
  });

  test('landing page renders SystemCraft branding', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForTimeout(2000);

    const title = await page.title();
    expect(title, 'Page title should contain SystemCraft').toContain('SystemCraft');

    // Root element should have content
    const rootContent = await page.evaluate(() => {
      const root = document.getElementById('root');
      return root ? root.children.length : 0;
    });
    expect(rootContent, 'React root should have rendered children').toBeGreaterThan(0);
  });

  test('landing page shows concept links', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForTimeout(2000);

    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // Should show at least some concept names or scenario labels
    const hasConcepts =
      bodyText.includes('Cache') ||
      bodyText.includes('Kafka') ||
      bodyText.includes('Rate') ||
      bodyText.includes('Fan-out') ||
      bodyText.includes('Consistency') ||
      bodyText.includes('Stream') ||
      bodyText.includes('Search') ||
      bodyText.includes('Blob');

    expect(hasConcepts, 'Landing page should display concept/scenario links').toBe(true);
  });

  test('no JavaScript boot errors on landing page', async ({ page }) => {
    const { errors } = captureConsole(page);

    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForTimeout(3000);

    const sig = significantErrors(errors);
    expect(sig.length, 'Landing page should have no JavaScript boot errors').toBe(0);
  });

  test('/concept/cache-aside page loads without 404', async ({ page }) => {
    const response = await page.goto('/concept/cache-aside', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });

    expect(response.status(), '/concept/cache-aside should return 200').toBe(200);
  });

  test('/concept/kafka-partitions page loads without 404', async ({ page }) => {
    const response = await page.goto('/concept/kafka-partitions', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });

    expect(response.status(), '/concept/kafka-partitions should return 200').toBe(200);
  });
});
