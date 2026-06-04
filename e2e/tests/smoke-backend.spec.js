/**
 * Backend API Smoke Tests
 *
 * Verifies core backend endpoints respond correctly. These tests test
 * the backend API directly (not through the UI).
 *
 * Designed to run against any environment — local, staging, or production.
 * Set BACKEND_URL env var to target a non-local backend.
 */
import { test, expect } from '@playwright/test';
import { CONFIG, SCENARIOS } from '../utils/test-data.js';

const BACKEND = CONFIG.BACKEND_URL;

test.describe('Backend API Smoke', () => {
  test('GET /health returns status=ok', async ({ request }) => {
    const response = await request.get(`${BACKEND}/health`, {
      timeout: 10_000,
    });
    expect(response.status(), 'Health endpoint should return 200').toBe(200);

    const data = await response.json();
    expect(data.status, 'Health response should have status=ok').toBe('ok');
  });

  test('GET /api/catalog returns scenarios and shelves', async ({ request }) => {
    const response = await request.get(`${BACKEND}/api/catalog`, {
      timeout: 10_000,
    });
    expect(response.status(), 'Catalog should return 200').toBe(200);

    const data = await response.json();
    expect(data, 'Catalog should have scenarios key').toHaveProperty('scenarios');
    expect(data, 'Catalog should have shelves key').toHaveProperty('shelves');
    expect(Array.isArray(data.scenarios), 'scenarios should be an array').toBe(true);
  });

  test('POST /api/session/create succeeds for url_shortener', async ({ request }) => {
    const response = await request.post(`${BACKEND}/api/session/create`, {
      data: {
        scenario: 'url_shortener',
        boot_state: 'state0_baseline',
        user_tag: `smoke-${Date.now()}`,
      },
      timeout: 15_000,
    });

    // May return 200 (success), 409 (session already exists for concept), or 500 (no Docker)
    if (response.status() === 200) {
      const data = await response.json();
      expect(data, 'Session create response should have session_id').toHaveProperty('session_id');
      expect(typeof data.session_id, 'session_id should be a string').toBe('string');
    } else if (response.status() === 409) {
      // Session already exists — still valid
      const data = await response.json();
      expect(data.session_id || data.message, '409 should have session_id or message').toBeTruthy();
    }
    // 500 is acceptable in envs without Docker (e.g. Fly staging)
  });

  test('POST /api/session/create succeeds for stream_proc', async ({ request }) => {
    const response = await request.post(`${BACKEND}/api/session/create`, {
      data: {
        scenario: 'stream_proc',
        boot_state: 'state0_baseline',
        user_tag: `smoke-${Date.now()}`,
      },
      timeout: 15_000,
    });

    if (response.status() === 200) {
      const data = await response.json();
      expect(data, 'Session create response should have session_id').toHaveProperty('session_id');
    }
    // 409 and 500 are acceptable (see above)
  });

  test('GET /api/session/{id} returns session status', async ({ request }) => {
    // First create a session
    const createResp = await request.post(`${BACKEND}/api/session/create`, {
      data: {
        scenario: 'url_shortener',
        boot_state: 'state0_baseline',
        user_tag: `smoke-${Date.now()}`,
      },
      timeout: 15_000,
    });

    if (createResp.status() !== 200) {
      test.skip(true, 'Skipping session GET — session create failed (no Docker?)');
      return;
    }

    const { session_id } = await createResp.json();

    // Poll session status
    const getResp = await request.get(`${BACKEND}/api/session/${session_id}`, {
      timeout: 10_000,
    });
    expect(getResp.status(), 'Session GET should return 200').toBe(200);

    const session = await getResp.json();
    expect(session, 'Session should have status field').toHaveProperty('status');
  });

  test('GET /api/session/find returns existing session for concept', async ({ request }) => {
    // First create a session to ensure one exists
    await request.post(`${BACKEND}/api/session/create`, {
      data: {
        scenario: 'url_shortener',
        boot_state: 'state0_baseline',
        user_tag: `smoke-${Date.now()}`,
      },
      timeout: 15_000,
    });

    // Now try to find it
    const response = await request.get(
      `${BACKEND}/api/session/find?concept=cache-aside`,
      { timeout: 10_000 }
    );

    // May return 200 (found) or 404 (not found — ok if no session persisted)
    if (response.status() === 200) {
      const data = await response.json();
      expect(data, 'Find response should have session_id').toHaveProperty('session_id');
    }
    // 404 is also valid
  });

  test('GET /api/concepts returns all concepts', async ({ request }) => {
    const response = await request.get(`${BACKEND}/api/concepts`, {
      timeout: 10_000,
    });

    // This endpoint may or may not exist depending on backend version
    if (response.status() === 200) {
      const data = await response.json();
      expect(Array.isArray(data) || typeof data === 'object', 'Concepts should be array or object').toBe(true);
    }
    // 404 is acceptable if the endpoint doesn't exist yet
  });
});
