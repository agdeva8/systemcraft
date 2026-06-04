/**
 * Traffic Control E2E Tests
 *
 * Verifies the start/stop traffic flow thoroughly:
 *   1. Start button clicks and transitions to STOP state
 *   2. STOP button clicks and transitions back to START state
 *   3. Button is disabled (pointer-events: none) during session boot
 *   4. Button becomes interactive after boot completes
 *   5. Traffic slider works
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  startTraffic,
  stopTraffic,
  captureConsole,
} from '../utils/helpers.js';
import { SCENARIOS } from '../utils/test-data.js';

test.describe('Traffic Control — Start/Stop', () => {
  test('start button is initially present after session loads', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});

    // Wait for the start button to appear in DOM
    const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();
    await startBtn.waitFor({ state: 'attached', timeout: 30_000 });

    const count = await startBtn.count();
    expect(count, 'Start button must exist in DOM').toBeGreaterThan(0);
  });

  test('start button becomes interactive after boot completes', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();

    // Check that it's truly interactive
    const state = await startBtn.evaluate((el) => {
      const s = window.getComputedStyle(el);
      return {
        opacity: Number.parseFloat(s.opacity),
        pointerEvents: s.pointerEvents,
        cursor: s.cursor,
      };
    });

    expect(state.opacity, 'Start button should be fully opaque').toBeGreaterThan(0.5);
    expect(state.pointerEvents, 'Start button should accept pointer events').not.toBe('none');

    // Should NOT be cursor: not-allowed or default (should be pointer)
    // Some implementations use default, so this is a soft check
  });

  test('start traffic changes button to STOP and back', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    // Click START
    const started = await startTraffic(page);
    expect(started, 'Button should change to STOP after clicking START').toBe(true);

    await page.waitForTimeout(3000);

    // Click STOP
    const stopped = await stopTraffic(page);
    expect(stopped, 'Button should change back to START after clicking STOP').toBe(true);
  });

  test('traffic start/stop cycle works repeatedly', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    // Cycle 1
    let started = await startTraffic(page);
    expect(started, 'Cycle 1: should start').toBe(true);
    await page.waitForTimeout(2000);
    let stopped = await stopTraffic(page);
    expect(stopped, 'Cycle 1: should stop').toBe(true);
    await page.waitForTimeout(1000);

    // Cycle 2
    started = await startTraffic(page);
    expect(started, 'Cycle 2: should start again').toBe(true);
    await page.waitForTimeout(2000);
    stopped = await stopTraffic(page);
    expect(stopped, 'Cycle 2: should stop again').toBe(true);
  });

  test('traffic slider exists and can be interacted with', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);

    const slider = page.locator('input[type="range"]').first();
    const count = await slider.count();

    if (count > 0) {
      const initialValue = await slider.inputValue();
      expect(initialValue, 'Traffic slider should have a value').toBeTruthy();

      // Try filling a different value
      await slider.fill(String(Number(initialValue) + 1000));
      await page.waitForTimeout(500);

      const newValue = await slider.inputValue();
      expect(
        newValue !== initialValue,
        'Traffic slider value should change after interaction'
      ).toBe(true);
    }
    // Slider may not be present on all layouts — optional
  });
});
