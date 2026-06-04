/**
 * Shared helpers for all e2e tests.
 *
 * These are reusable Playwright-based utility functions that encapsulate
 * common operations like session creation, boot-waiting, metrics validation,
 * terminal interaction, and traffic control.
 */
import { expect } from '@playwright/test';
import { CONFIG, IGNORED_CONSOLE_PATTERNS } from './test-data.js';

// ── Console error capture ────────────────────────────────────────────────

/**
 * Attach console + page-error listeners to a page.
 * Returns { errors, warnings } arrays the caller can inspect later.
 */
export function captureConsole(page) {
  const errors = [];
  const warnings = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
    else if (msg.type() === 'warning') warnings.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return { errors, warnings };
}

/**
 * Return significant errors (excluding favicon, sourcemap, etc.).
 */
export function significantErrors(errors) {
  return errors.filter((text) =>
    !IGNORED_CONSOLE_PATTERNS.some((pat) => pat.test(text))
  );
}

// ── Navigation ────────────────────────────────────────────────────────────

/**
 * Navigate to the landing page and verify it loads.
 */
export async function loadLanding(page) {
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(2000);
  const title = await page.title();
  expect(title, 'Page title should contain SystemCraft').toContain('SystemCraft');
}

/**
 * Navigate to a concept page via landing click or direct URL.
 */
export async function navigateToConcept(page, conceptLabel, conceptSlug) {
  // Try clicking the concept link on the landing page first
  const link = page.getByText(conceptLabel, { exact: false }).first();
  if (await link.count() > 0) {
    await link.click();
  } else {
    await page.goto(`/concept/${conceptSlug}`, {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
  }
  await page.waitForTimeout(3000);
}

/**
 * Navigate directly to an existing session page.
 */
export async function navigateToSession(page, sessionId) {
  await page.goto(`/session/${sessionId}`, {
    waitUntil: 'domcontentloaded',
    timeout: 15_000,
  });
  await page.waitForTimeout(2000);
}

// ── Session boot ──────────────────────────────────────────────────────────

/**
 * Wait for the session to fully boot. Polls page text for boot-completion
 * signals: no more "health checks..." text AND real metric values present.
 *
 * Returns true if boot completed, false if it timed out.
 */
export async function waitForSessionBoot(page, timeoutMs = CONFIG.BOOT_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let booted = false;

  while (Date.now() < deadline) {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // Boot is done when:
    // 1. "health checks..." and "launching" are no longer visible
    // 2. Real metric values (digits followed by ms or %) are visible
    const bootMessagesGone =
      !bodyText.includes('health checks...') &&
      !bodyText.includes('launching') &&
      !bodyText.includes('app server...');

    const hasMetricValues = /\d+ms/.test(bodyText) || /\d+%/.test(bodyText);
    const hasP99Label = bodyText.includes('P99 LATENCY');

    if (bootMessagesGone && hasMetricValues && hasP99Label) {
      booted = true;
      break;
    }

    await page.waitForTimeout(CONFIG.METRICS_POLL_MS);
  }

  return booted;
}

/**
 * Wait for a specific text to appear or disappear in the page body.
 */
export async function waitForBodyText(page, text, options = {}) {
  const { shouldContain = true, timeoutMs = 30_000 } = options;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const found = bodyText.includes(text);
    if (found === shouldContain) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

// ── Metrics validation ────────────────────────────────────────────────────

/**
 * Check that all expected metric labels are present in the page.
 */
export async function checkMetricLabels(page, labels) {
  const bodyText = await page.evaluate(() => document.body?.innerText || '');
  const results = {};
  for (const label of labels) {
    results[label] = bodyText.includes(label);
  }
  return results;
}

/**
 * Extract metric values from the page body using regex.
 */
export async function extractMetrics(page) {
  const bodyText = await page.evaluate(() => document.body?.innerText || '');
  return {
    p99: (bodyText.match(/P99 LATENCY\s+([\d.]+)\s*ms/) || [])[1] || null,
    errorRate: (bodyText.match(/ERROR RATE\s+([\d.]+)\s*%/) || [])[1] || null,
    dbConnCurrent: (bodyText.match(/DB CONN\s+(\d+)\s*\/\s*(\d+)/) || [])[1] || null,
    dbConnMax: (bodyText.match(/DB CONN\s+(\d+)\s*\/\s*(\d+)/) || [])[2] || null,
    cacheHit: (bodyText.match(/CACHE HIT\s+([\d.]+)\s*%/) || [])[1] || null,
    dbCpu: (bodyText.match(/DB CPU\s+([\d.]+)\s*%/) || [])[1] || null,
  };
}

// ── Live Console activation ──────────────────────────────────────────────

/**
 * Click the Live Console dockview tab to make inner terminal tabs visible.
 */
export async function activateLiveConsole(page) {
  // Try clicking the dockview tab by its class
  const clicked = await page.evaluate(() => {
    const tabs = document.querySelectorAll('.dv-tab');
    for (const tab of tabs) {
      if (tab.textContent.includes('Live Console')) {
        tab.click();
        return 'clicked dv-tab';
      }
    }
    return 'not found';
  });

  if (clicked === 'not found') {
    // Fallback: click the numbered span
    try {
      await page.click('span:has-text("①")', { timeout: 5_000 });
    } catch {
      // Some versions use different selectors
      await page.locator('.dv-tab').first().click();
    }
  }

  await page.waitForTimeout(1500);

  // Return which inner tabs are now visible
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => b.offsetParent)
      .map((b) => b.textContent.trim().substring(0, 20))
  );
}

// ── Terminal helpers ──────────────────────────────────────────────────────

/**
 * Click a terminal inner tab button.
 */
export async function clickTerminalTab(page, tabName) {
  const selector =
    tabName === 'postgres'
      ? 'button:has-text("postgres"):not(:has-text("app"))'
      : `button:has-text("${tabName}")`;

  const btn = page.locator(selector).first();
  await btn.waitFor({ state: 'visible', timeout: 10_000 });
  await btn.click();
  await page.waitForTimeout(CONFIG.TERMINAL_WAIT_MS);
}

/**
 * Read the visible xterm content. Returns trimmed text or empty string.
 */
export async function readXterm(page) {
  return page.evaluate(() => {
    const xterms = document.querySelectorAll('.xterm');
    for (const x of xterms) {
      if (x.offsetParent && x.offsetParent.offsetParent) {
        const rows = x.querySelector('.xterm-rows');
        return rows ? rows.innerText?.substring(0, 500) || '' : x.innerText?.substring(0, 500) || '';
      }
    }
    return '';
  });
}

/**
 * Verify postgres terminal shows the correct "sql>" prompt.
 */
export async function checkPostgresPrompt(page) {
  const text = await readXterm(page);
  const hasSql = text.includes('sql>');
  const hasWrong = text.includes('urlshortener');
  const hasConnected = text.includes('connected');

  return {
    ok: hasSql && !hasWrong,
    hasSql,
    hasWrongPrompt: hasWrong,
    hasConnected,
    preview: text.substring(0, 120),
  };
}

/**
 * Verify app shell terminal is connected without zsh errors.
 */
export async function checkAppShellTerminal(page) {
  const text = await readXterm(page);
  const hasZshErr =
    text.includes('zsh') &&
    (text.includes('not found') || text.includes('No such file') || text.includes('command not found'));
  const hasConnected = text.includes('connected');
  const hasPrompt = /[$#]/.test(text);

  return {
    ok: (hasConnected || hasPrompt) && !hasZshErr,
    hasZshErr,
    hasConnected,
    hasPrompt,
    preview: text.substring(0, 120),
  };
}

// ── Logs panel helpers ────────────────────────────────────────────────────

/**
 * Check that the logs panel toolbar is fully loaded.
 */
export async function checkLogsToolbar(page) {
  return page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input')).map(
      (i) => i.placeholder || ''
    );
    const btns = Array.from(document.querySelectorAll('button'))
      .filter((b) => b.offsetParent)
      .map((b) => ({
        title: b.getAttribute('title') || '',
        text: b.textContent.trim().substring(0, 20),
      }));

    const hasSearch = inputs.some((i) => i.includes('grep'));
    const pauseBtn = btns.find((b) => b.title === 'Pause');
    const hasPauseIcon = !!document.querySelector('svg[data-testid="PauseIcon"]');
    const hasPlayIcon = !!document.querySelector('svg[data-testid="PlayArrowIcon"]');

    return {
      hasSearch,
      hasPauseButton: !!pauseBtn || hasPauseIcon || hasPlayIcon,
      hasLinesCounter: document.body.innerText.includes('lines'),
      pauseTitle: pauseBtn ? 'Pause' : hasPlayIcon ? 'Resume' : null,
    };
  });
}

/**
 * Toggle the pause/resume button in the logs panel.
 * Returns true if a toggle happened successfully.
 */
export async function toggleLogsPause(page) {
  const pauseBtn = page.locator('button[title="Pause"]').first();
  const resumeBtn = page.locator('button[title="Resume"]').first();

  if ((await pauseBtn.count()) > 0) {
    await pauseBtn.click();
    await page.waitForTimeout(600);
    const newResume = page.locator('button[title="Resume"]').first();
    const toggled = (await newResume.count()) > 0;
    // Toggle back
    if (toggled) await newResume.click();
    await page.waitForTimeout(300);
    return toggled;
  }

  if ((await resumeBtn.count()) > 0) {
    await resumeBtn.click();
    await page.waitForTimeout(600);
    const newPause = page.locator('button[title="Pause"]').first();
    const toggled = (await newPause.count()) > 0;
    if (toggled) await newPause.click();
    await page.waitForTimeout(300);
    return toggled;
  }

  // Fallback: click via SVG icon
  const pauseIcon = page.locator('svg[data-testid="PauseIcon"]').first();
  if ((await pauseIcon.count()) > 0) {
    await pauseIcon.evaluate((el) => el.closest('button')?.click());
    await page.waitForTimeout(600);
    const playIcon = page.locator('svg[data-testid="PlayArrowIcon"]').first();
    const toggled = (await playIcon.count()) > 0;
    if (toggled) await playIcon.evaluate((el) => el.closest('button')?.click());
    await page.waitForTimeout(300);
    return toggled;
  }

  return false;
}

/**
 * Toggle the regex/case sensitivity checkboxes.
 * Returns { regexToggled, caseToggled }.
 */
export async function toggleRegexCase(page) {
  const regexSpan = page.locator('span:text(".*")').first();
  const caseSpan = page.locator('span:text("Aa")').first();

  let regexToggled = false;
  let caseToggled = false;

  if ((await regexSpan.count()) > 0) {
    const c1 = await regexSpan.evaluate((el) => getComputedStyle(el).color);
    await regexSpan.click();
    await page.waitForTimeout(300);
    const c2 = await regexSpan.evaluate((el) => getComputedStyle(el).color);
    regexToggled = c1 !== c2;
    await regexSpan.click();
    await page.waitForTimeout(200);
  }

  if ((await caseSpan.count()) > 0) {
    const c1 = await caseSpan.evaluate((el) => getComputedStyle(el).color);
    await caseSpan.click();
    await page.waitForTimeout(300);
    const c2 = await caseSpan.evaluate((el) => getComputedStyle(el).color);
    caseToggled = c1 !== c2;
    await caseSpan.click();
    await page.waitForTimeout(200);
  }

  return { regexToggled, caseToggled };
}

// ── Traffic control helpers ───────────────────────────────────────────────

/**
 * Start traffic by clicking the START button.
 * Returns true if the button changed to STOP state.
 */
export async function startTraffic(page, timeoutMs = 10_000) {
  const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();

  if ((await startBtn.count()) === 0) {
    // Traffic might already be running
    const stopBtn = page.locator('button').filter({ hasText: /■ stop/i }).first();
    return (await stopBtn.count()) > 0;
  }

  await startBtn.click({ force: true });

  // Wait for button to change to STOP
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const stopBtn = page.locator('button').filter({ hasText: /■ stop/i }).first();
    if ((await stopBtn.count()) > 0) return true;
    await page.waitForTimeout(1000);
  }

  return false;
}

/**
 * Stop traffic by clicking the STOP button.
 * Returns true if the button changed back to START state.
 */
export async function stopTraffic(page, timeoutMs = 10_000) {
  const stopBtn = page.locator('button').filter({ hasText: /■ stop/i }).first();

  if ((await stopBtn.count()) === 0) {
    // Traffic might already be stopped
    const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();
    return (await startBtn.count()) > 0;
  }

  await stopBtn.click({ force: true });

  // Wait for button to change back to START
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const startBtn = page.locator('button').filter({ hasText: /▶ start/i }).first();
    if ((await startBtn.count()) > 0) {
      // Also check pointer events are restored
      const state = await startBtn.evaluate((el) => {
        const s = window.getComputedStyle(el);
        return { opacity: s.opacity, pointerEvents: s.pointerEvents };
      });
      if (Number.parseFloat(state.opacity) > 0.5 && state.pointerEvents !== 'none') {
        return true;
      }
    }
    await page.waitForTimeout(1000);
  }

  return false;
}

// ── Backend API helpers (in-browser fetch) ────────────────────────────────

/**
 * Post to a backend API endpoint from within the browser context.
 */
export async function apiPost(page, path, body) {
  return page.evaluate(
    async ({ path, body }) => {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.text() };
    },
    { path, body }
  );
}

/**
 * GET a backend API endpoint from within the browser context.
 */
export async function apiGet(page, path) {
  return page.evaluate(
    async ({ path }) => {
      const r = await fetch(path);
      return { status: r.status, body: await r.text() };
    },
    { path }
  );
}

// ── Session management via API ────────────────────────────────────────────

/**
 * Create a session through the in-browser fetch API.
 */
export async function createSessionViaAPI(page, scenario, bootState) {
  const result = await apiPost(page, '/api/session/create', {
    scenario,
    boot_state: bootState,
    user_tag: `e2e-test-${Date.now()}`,
  });

  if (result.status !== 200) {
    throw new Error(`Session create failed: HTTP ${result.status} — ${result.body}`);
  }

  const data = JSON.parse(result.body);
  return data.session_id;
}
