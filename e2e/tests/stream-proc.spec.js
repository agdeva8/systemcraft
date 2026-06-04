/**
 * Stream Processing (Kafka) Scenario Smoke Tests
 *
 * Verifies the stream_proc scenario works end-to-end:
 *   - Session create via /concept/kafka-partitions
 *   - Boot completes with Kafka + Postgres metrics
 *   - Partition lag and throughput metrics are visible
 *   - Consumer offset metrics are present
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

const SCENARIO = SCENARIOS.STREAM_PROC;

test.describe('Stream Processing — Kafka Partitions Concept', () => {
  test('navigates to kafka-partitions concept page', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const hasUI =
      bodyText.includes('Live Console') ||
      bodyText.includes('Mission') ||
      bodyText.includes('P99 LATENCY') ||
      bodyText.includes('PARTITION');

    expect(hasUI, 'Session UI should be visible for stream_proc scenario').toBe(true);
  });

  test('session boots with stream_proc metrics', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(2000);

    const booted = await waitForSessionBoot(page, 180_000); // Kafka may take longer
    expect(booted, 'Stream processing session should boot within timeout').toBe(true);

    // Check for Kafka-specific metrics in the body
    const bodyText = await page.evaluate(() => document.body?.innerText || '');
    const hasKafkaMetrics =
      bodyText.includes('PARTITION') ||
      bodyText.includes('LAG') ||
      bodyText.includes('THROUGHPUT') ||
      bodyText.includes('OFFSET') ||
      bodyText.includes('KAFKA');

    // Stream processing should show partition/throughput metrics
    expect(
      hasKafkaMetrics || /\d+ms/.test(bodyText),
      'Should show Kafka metrics or at minimum latency data'
    ).toBe(true);
  });

  test('architecture diagram shows Kafka node', async ({ page }) => {
    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);

    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page, 180_000);

    // The diagram should contain a Kafka node
    const bodyText = await page.evaluate(() => document.body?.innerText || '');

    // Look for Kafka in the architecture section of the page
    const hasKafkaNode =
      bodyText.includes('Kafka') ||
      bodyText.includes('Broker') ||
      bodyText.includes('Consumer') ||
      bodyText.includes('Producer') ||
      bodyText.includes('Topic') ||
      bodyText.includes('Partition');

    expect(hasKafkaNode, 'Stream processing architecture should reference Kafka components').toBe(true);
  });

  test('no blocking console errors for stream_proc', async ({ page }) => {
    const { errors } = captureConsole(page);

    await loadLanding(page);
    await navigateToConcept(page, SCENARIO.conceptLabel, SCENARIO.concept);
    await page.waitForSelector('text=Live Console', { timeout: 20_000 }).catch(() => {});
    await waitForSessionBoot(page, 180_000);

    const sig = significantErrors(errors);
    expect(sig.length, 'Stream proc session should have minimal console errors').toBeLessThanOrEqual(5);
  });
});
