import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config', () => ({
  ANALYTICS_ENDPOINT: 'https://analytics.example.test',
  APP_VERSION: '0.3.0',
  APP_ID: 'io.github.ManHuman504.Collagen',
  APP_TITLE: 'Коллаген',
  DONATE_URL: '',
  PRIVACY_EMAIL: '',
  PRIVACY_DATE_ISO: '2026-12-25',
}));

import {
  __resetAnalyticsForTests,
  flushAnalytics,
  sendRating,
  trackEvent,
} from '../src/lib/analytics';
import { shouldShowRatingPrompt, useAnalyticsStore } from '../src/state/analyticsStore';

function jsonResponse(status: number, body: unknown = { ok: true }): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('analytics: согласие и отправка', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __resetAnalyticsForTests();
    useAnalyticsStore.setState({
      consent: 'unknown',
      projectsCreated: 0,
      exportsDone: 0,
      sessions: 0,
      ratingShownAt: null,
      ratingSnoozedUntil: null,
      ratedAt: null,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('оценка не отправляется без явного согласия на аналитику', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(204));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    useAnalyticsStore.setState({ consent: 'denied' });
    expect(await sendRating({ rating: 5, review: 'отлично' })).toEqual({ ok: false, error: 'rejected' });
    expect(await sendRating({ rating: 5 })).toEqual({ ok: false, error: 'rejected' });
    expect(fetchMock).not.toHaveBeenCalled();

    useAnalyticsStore.setState({ consent: 'unknown' });
    expect(await sendRating({ rating: 4 })).toEqual({ ok: false, error: 'rejected' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('при согласии отправляет оценку с installationId, версией, платформой и часовым поясом', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse(204);
    }) as unknown as typeof fetch;
    useAnalyticsStore.setState({ consent: 'granted', installationId: 'inst_test_123' });

    const res = await sendRating({ rating: 4, review: '  хорошо  ' });
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://analytics.example.test/v1/ratings');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      installationId: 'inst_test_123',
      rating: 4,
      review: 'хорошо',
      version: '0.3.0',
    });
    expect(typeof body.platform).toBe('string');
    expect(typeof body.tz).toBe('string');
    expect(typeof body.ts).toBe('number');
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('окно оценки не показывается после отказа от аналитики', () => {
    const base = {
      projectsCreated: 2,
      exportsDone: 2,
      sessions: 3,
      ratingShownAt: null,
      ratingSnoozedUntil: null,
      ratedAt: null,
    };
    expect(shouldShowRatingPrompt({ ...base, consent: 'granted' }, 1_000)).toBe(true);
    expect(shouldShowRatingPrompt({ ...base, consent: 'denied' }, 1_000)).toBe(false);
    expect(shouldShowRatingPrompt({ ...base, consent: 'unknown' }, 1_000)).toBe(false);
  });

  it('flushAnalytics отправляет очередь батчем и очищает её', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse(200);
    }) as unknown as typeof fetch;
    useAnalyticsStore.setState({ consent: 'granted', installationId: 'inst_queue' });

    trackEvent('motion_enabled');
    trackEvent('export_success', { format: 'mp4', width: 1920, height: 1080 });
    await flushAnalytics();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://analytics.example.test/v1/events');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.installationId).toBe('inst_queue');
    expect(body.events.map((e: { name: string }) => e.name)).toEqual([
      'motion_enabled',
      'export_success',
    ]);

    // Очередь пуста — повторный вызов ничего не шлёт.
    await flushAnalytics();
    expect(calls).toHaveLength(1);
  });

  it('без согласия события не ставятся в очередь', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    useAnalyticsStore.setState({ consent: 'denied' });
    trackEvent('project_created', { source: 'new' });
    await flushAnalytics();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('постоянная ошибка 400 сбрасывает батч и не блокирует следующие события', async () => {
    const bodies: string[] = [];
    let status = 400;
    globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return jsonResponse(status);
    }) as unknown as typeof fetch;
    useAnalyticsStore.setState({ consent: 'granted' });

    trackEvent('motion_enabled');
    await flushAnalytics();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('motion_enabled');

    // Батч сброшен: следующее событие отправляется без старого.
    trackEvent('shape_used', { shape: 'round' });
    status = 200;
    await flushAnalytics();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain('shape_used');
    expect(bodies[1]).not.toContain('motion_enabled');
  });

  it('временная ошибка 500 сохраняет батч для повтора', async () => {
    const bodies: string[] = [];
    let status = 500;
    globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return jsonResponse(status);
    }) as unknown as typeof fetch;
    useAnalyticsStore.setState({ consent: 'granted' });

    trackEvent('motion_enabled');
    await flushAnalytics();
    status = 200;
    await flushAnalytics();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain('motion_enabled');
  });
});
