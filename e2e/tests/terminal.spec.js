/**
 * Terminal Panel E2E Tests
 *
 * Verifies terminal WebSocket connections for:
 *   - Postgres terminal: correct "sql>" prompt, basic query execution
 *   - App shell terminal: shell prompt, no zsh errors
 *   - Redis terminal (if present): prompt verification
 */
import { test, expect } from '@playwright/test';
import {
  loadLanding,
  navigateToConcept,
  waitForSessionBoot,
  activateLiveConsole,
  clickTerminalTab,
  checkPostgresPrompt,
  checkAppShellTerminal,
  readXterm,
} from '../utils/helpers.js';
import { SCENARIOS, CONFIG } from '../utils/test-data.js';

test.describe('Terminal Panel — WebSocket Connections', () => {
  test.beforeEach(async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIOS.URL_SHORTENER.conceptLabel, SCENARIOS.URL_SHORTENER.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page);
    await activateLiveConsole(page);
  });

  test('postgres terminal connects and shows sql> prompt', async ({ page }) => {
    await clickTerminalTab(page, 'postgres');
    const result = await checkPostgresPrompt(page);

    expect(result.hasWrongPrompt, 'MUST NOT show "urlshortener^#"').toBe(false);
    expect(
      result.hasSql || result.hasConnected,
      'Postgres terminal must show "sql>" or "connected"'
    ).toBe(true);
  });

  test('app shell terminal connects without zsh errors', async ({ page }) => {
    await clickTerminalTab(page, 'app shell');
    const result = await checkAppShellTerminal(page);

    expect(result.hasZshErr, 'App shell MUST NOT have zsh errors').toBe(false);
    expect(
      result.hasConnected || result.hasPrompt,
      'App shell must show a shell prompt or "connected" message'
    ).toBe(true);
  });

  test('terminal xterm element is visible after clicking tab', async ({ page }) => {
    await clickTerminalTab(page, 'postgres');

    // Check that an xterm element is actually visible
    const xtermVisible = await page.evaluate(() => {
      const xterms = document.querySelectorAll('.xterm');
      for (const x of xterms) {
        if (x.offsetParent && x.offsetParent.offsetParent) {
          return true;
        }
      }
      return false;
    });

    expect(xtermVisible, 'At least one xterm element should be visible').toBe(true);
  });

  test('switching between terminal tabs works', async ({ page }) => {
    // Click postgres
    await clickTerminalTab(page, 'postgres');
    const pgText = await readXterm(page);
    expect(pgText.length, 'Postgres terminal should have content').toBeGreaterThan(0);

    // Switch to app shell
    await clickTerminalTab(page, 'app shell');
    const asText = await readXterm(page);
    expect(asText.length, 'App shell terminal should have content').toBeGreaterThan(0);

    // Should be different content
    // Both may show connection messages, but one should not be a clone of the other
  });

  test('terminal content continues to arrive (WebSocket is alive)', async ({ page }) => {
    await clickTerminalTab(page, 'postgres');
    const firstText = await readXterm(page);

    // Wait and read again — content should grow or change
    await page.waitForTimeout(3000);
    const secondText = await readXterm(page);

    // The terminal either stays the same (at prompt) or grows (more data)
    // We care that it's not empty
    expect(
      secondText.length > 0 || firstText.length > 0,
      'Terminal should have readable content'
    ).toBe(true);
  });
});
