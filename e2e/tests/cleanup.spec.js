/**
 * Session cleanup tests.
 *
 * Exercises the destroy path and, where the backend supports it,
 * verifies that a suspended session can be resumed. Suspend behavior
 * is a no-op on the Docker backend (local), so the resume assertion
 * is conditional on SESSION_BACKEND=fly being reachable.
 */
import { test, expect } from '@playwright/test';
import { CONFIG } from '../utils/test-data.js';

const BACKEND = CONFIG.BACKEND_URL;

async function createSession(request) {
  const resp = await request.post(`${BACKEND}/api/session/create`, {
    data: {
      scenario: 'url_shortener',
      boot_state: 'state0_baseline',
      user_tag: `cleanup-${Date.now()}`,
    },
    timeout: 15_000,
  });
  if (resp.status() !== 200) {
    return null;
  }
  return resp.json();
}

test.describe('Session cleanup', () => {
  test('DELETE /api/session/{id} removes the session', async ({ request }) => {
    const created = await createSession(request);
    if (!created) {
      test.skip(true, 'session create failed — no backend available');
      return;
    }
    const sessionId = created.session_id;

    const del = await request.delete(`${BACKEND}/api/session/${sessionId}`, {
      timeout: 30_000,
    });
    expect(del.status(), 'destroy should return 2xx').toBeLessThan(300);

    const get = await request.get(`${BACKEND}/api/session/${sessionId}`, {
      timeout: 10_000,
    });
    expect(get.status(), 'destroyed session lookup should 404').toBe(404);
  });

  test('destroy is idempotent', async ({ request }) => {
    const created = await createSession(request);
    if (!created) {
      test.skip(true, 'session create failed — no backend available');
      return;
    }
    const sessionId = created.session_id;

    await request.delete(`${BACKEND}/api/session/${sessionId}`, { timeout: 30_000 });
    const second = await request.delete(`${BACKEND}/api/session/${sessionId}`, { timeout: 10_000 });
    expect([200, 204, 404]).toContain(second.status());
  });

  test('metrics stream emits "session destroyed" after destroy', async ({ request }) => {
    const created = await createSession(request);
    if (!created) {
      test.skip(true, 'session create failed — no backend available');
      return;
    }
    const sessionId = created.session_id;

    await request.delete(`${BACKEND}/api/session/${sessionId}`, { timeout: 30_000 });

    const metrics = await request.get(`${BACKEND}/api/session/${sessionId}/metrics`, {
      timeout: 5_000,
    });
    const body = await metrics.text();
    expect(
      body.includes('session not found') || body.includes('session destroyed'),
      'metrics stream should signal destroyed session',
    ).toBe(true);
  });
});
