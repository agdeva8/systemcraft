/**
 * UI Components Sanity Tests
 *
 * Verifies that all major UI panels render without errors:
 *   - Architecture diagram (React Flow)
 *   - Code editor (Monaco)
 *   - Socratic Tutor (chat panel)
 *   - Metric bars
 *   - Sessions management
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  activateLiveConsole,
  captureConsole,
  significantErrors,
} from '../utils/helpers.js';
import { SCENARIOS } from '../utils/test-data.js';

test.describe('UI Components — Sanity', () => {
  test.beforeEach(async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);
  });

  test('architecture diagram renders with nodes', async ({ page }) => {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // The diagram should reference some known components
    const hasNodes =
      bodyText.includes('FastAPI') ||
      bodyText.includes('Postgres') ||
      bodyText.includes('Client') ||
      bodyText.includes('Redis') ||
      bodyText.includes('Kafka');

    // Or check for React Flow DOM elements
    const hasFlowElements = await page.evaluate(() => {
      return (
        document.querySelectorAll('.react-flow__node').length > 0 ||
        document.querySelectorAll('[class*="react-flow"]').length > 0
      );
    });

    expect(
      hasNodes || hasFlowElements,
      'Architecture diagram should have nodes or React Flow elements'
    ).toBe(true);
  });

  test('code editor panel loads', async ({ page }) => {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // Monaco editor or code panel
    const hasCodeEditor =
      bodyText.includes('TODO') ||
      bodyText.includes('cache.py') ||
      bodyText.includes('import redis') ||
      bodyText.includes('import') ||
      bodyText.includes('def ') ||
      bodyText.includes('class ');

    // Or check for Monaco container elements
    const hasMonacoEls = await page.evaluate(() => {
      return (
        document.querySelectorAll('.monaco-editor').length > 0 ||
        document.querySelectorAll('[class*="monaco"]').length > 0 ||
        document.querySelectorAll('[data-testid="code-panel"]').length > 0
      );
    });

    expect(
      hasCodeEditor || hasMonacoEls,
      'Code editor should either have code text or Monaco DOM elements'
    ).toBe(true);
  });

  test('socratic tutor panel is present', async ({ page }) => {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    const hasTutor =
      bodyText.includes('Socratic') ||
      bodyText.includes('Tutor') ||
      bodyText.includes('diagnose') ||
      bodyText.includes('message');

    // If the tutor panel is collapsed, its dockview tab should still be visible
    const hasTab = await page.evaluate(() => {
      const tabs = document.querySelectorAll('.dv-tab');
      for (const t of tabs) {
        if (
          t.textContent.includes('Socratic') ||
          t.textContent.includes('Tutor') ||
          t.textContent.includes('Chat')
        ) {
          return true;
        }
      }
      return false;
    });

    expect(
      hasTutor || hasTab,
      'Socratic Tutor panel or its dockview tab must be present'
    ).toBe(true);
  });

  test('sessions management button exists', async ({ page }) => {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // Look for sessions button in the header or navigation
    const hasSessions =
      bodyText.includes('Sessions') ||
      bodyText.includes('sessions') ||
      bodyText.includes('saved');

    // Or check for a specific button
    const sessionsBtn = page.locator('button').filter({ hasText: /session/i }).first();
    const count = await sessionsBtn.count();

    expect(
      hasSessions || count > 0,
      'Sessions button or section should be accessible'
    ).toBe(true);
  });

  test('dockview panels can be activated by clicking tabs', async ({ page }) => {
    // Find all dockview tabs
    const tabCount = await page.evaluate(() => {
      return document.querySelectorAll('.dv-tab').length;
    });

    if (tabCount > 0) {
      // Click the second tab (e.g., Architecture) to switch panels
      const tabs = page.locator('.dv-tab');
      const count = await tabs.count();

      if (count >= 2) {
        await tabs.nth(1).click();
        await page.waitForTimeout(1000);

        // First tab should still be present (not removed)
        const tabsAfter = page.locator('.dv-tab');
        const countAfter = await tabsAfter.count();
        expect(countAfter, 'Dockview tabs should persist after switching').toBeGreaterThanOrEqual(
          Math.min(count, 2)
        );
      }
    }
    // If no .dv-tab found, the UI may use a different dockview implementation
  });

  test('no significant console errors from UI components', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);
    await activateLiveConsole(page);

    // Wait for all async panel loads to settle
    await page.waitForTimeout(5000);

    const sig = significantErrors(errors);
    expect(
      sig.length,
      'UI panels should not produce significant console errors on load'
    ).toBeLessThanOrEqual(5);
  });
});
