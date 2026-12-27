import { ANALYTICS_ENDPOINT, APP_VERSION } from '../config';
import { useAnalyticsStore } from '../state/analyticsStore';

export type AnalyticsConsent = 'unknown' | 'granted' | 'denied';

export interface AnalyticsEventItem {
  name: string;
  ts: number;
  sessionId?: string;
  props?: Record<string, string | number | boolean>;
}

interface QueuedEvent extends AnalyticsEventItem {
  id: string;
}

const QUEUE_KEY = 'collagen-analytics-queue';
const MAX_QUEUE = 300;
const BATCH_SIZE = 50;
const HEARTBEAT_MS = 120_000;
const FETCH_TIMEOUT_MS = 12_000;

let initialized = false;
let started = false;
let sessionId: string | null = null;
let activeMs = 0;
let lastTick: number | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let eventCounter = 0;
const firedThisSession = new Set<string>();
let infoPromise: Promise<{ platform: string; arch: string }> | null = null;

function hasWindow(): boolean {
  return typeof window !== 'undefined';
}

function loadQueue(): QueuedEvent[] {
  if (!hasWindow()) return [];
  try {
    const raw = window.localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is QueuedEvent =>
        !!e && typeof e.id === 'string' && typeof e.name === 'string' && typeof e.ts === 'number',
    );
  } catch {
    return [];
  }
}

let queue: QueuedEvent[] = loadQueue();

function saveQueue(): void {
  if (!hasWindow()) return;
  try {
    if (queue.length === 0) window.localStorage.removeItem(QUEUE_KEY);
    else window.localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* storage unavailable / quota — analytics must never break the app */
  }
}

function clearQueue(): void {
  queue = [];
  saveQueue();
}

function apiUrl(path: string): string {
  return `${ANALYTICS_ENDPOINT}${path}`;
}

/** fetch с таймаутом: сетевое зависание не должно копить очереди аналитики. */
function fetchWithTimeout(input: string, init: RequestInit): Promise<Response> {
  if (typeof AbortController === 'undefined') return fetch(input, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export function isAnalyticsConfigured(): boolean {
  return !!ANALYTICS_ENDPOINT;
}

export function analyticsTargetLabel(): string {
  if (!ANALYTICS_ENDPOINT) return '';
  try {
    return new URL(ANALYTICS_ENDPOINT).host;
  } catch {
    return ANALYTICS_ENDPOINT;
  }
}

function tauriRuntime(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

function getTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unknown';
  } catch {
    return 'Unknown';
  }
}

function fetchSystemInfo(): Promise<{ platform: string; arch: string }> {
  if (infoPromise) return infoPromise;
  infoPromise = (async () => {
    if (tauriRuntime()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const info = await invoke<{ platform?: string; arch?: string }>('get_system_info');
        if (info && typeof info.platform === 'string') {
          return { platform: info.platform, arch: info.arch || 'unknown' };
        }
      } catch {
        /* fall through to UA heuristics */
      }
    }
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    let platform = 'unknown';
    if (/Windows/i.test(ua)) platform = 'windows';
    else if (/Android/i.test(ua)) platform = 'android';
    else if (/Mac OS|Macintosh/i.test(ua)) platform = 'macos';
    else if (/Linux|X11/i.test(ua)) platform = 'linux';
    let arch = 'unknown';
    if (/aarch64|arm64|armv8/i.test(ua)) arch = 'aarch64';
    else if (/x86_64|Win64|x64/i.test(ua)) arch = 'x86_64';
    return { platform, arch };
  })();
  return infoPromise;
}

function sanitizeProps(
  props: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> | undefined {
  if (!props) return undefined;
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(props)) {
    if (count >= 16) break;
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(key)) continue;
    if (typeof value === 'string') {
      out[key] = value.slice(0, 120);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = Math.round(value * 1000) / 1000;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    } else {
      continue;
    }
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function newSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `sess_${crypto.randomUUID()}`;
    }
  } catch {
    /* ignore */
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Queues an anonymous analytics event. No-op until the user has granted consent. */
export function trackEvent(
  name: string,
  props?: Record<string, string | number | boolean>,
): void {
  if (useAnalyticsStore.getState().consent !== 'granted') return;
  if (!isAnalyticsConfigured()) return;
  if (!name || name.length > 64) return;
  const item: QueuedEvent = {
    id: `${Date.now().toString(36)}_${(eventCounter += 1).toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 7)}`,
    name,
    ts: Date.now(),
    sessionId: sessionId ?? undefined,
    props: sanitizeProps(props),
  };
  queue.push(item);
  if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
  saveQueue();
  useAnalyticsStore.getState().touchLastSeen();
  scheduleFlush(2500);
}

/** Fires an event at most once per app session (useful for feature-adoption counters). */
export function trackEventOnce(
  key: string,
  name: string,
  props?: Record<string, string | number | boolean>,
): void {
  if (useAnalyticsStore.getState().consent !== 'granted') return;
  if (firedThisSession.has(key)) return;
  firedThisSession.add(key);
  trackEvent(name, props);
}

function scheduleFlush(delayMs: number): void {
  if (!hasWindow()) return;
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushAnalytics();
  }, delayMs);
}

function scheduleRetry(): void {
  if (!hasWindow() || retryTimer !== null) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushAnalytics();
  }, 30_000);
}

function payloadOf(events: QueuedEvent[]): string {
  const installationId = useAnalyticsStore.getState().installationId;
  return JSON.stringify({
    installationId,
    events: events.map(({ name, ts, sessionId: sid, props }) => ({
      name,
      ts,
      ...(sid ? { sessionId: sid } : {}),
      ...(props ? { props } : {}),
    })),
  });
}

/** Sends a small batch of queued events. Failures are silent and never affect the UI. */
export async function flushAnalytics(): Promise<void> {
  if (flushing || queue.length === 0) return;
  if (!isAnalyticsConfigured()) return;
  if (useAnalyticsStore.getState().consent !== 'granted') return;
  if (typeof fetch === 'undefined') return;
  flushing = true;
  const batch = queue.slice(0, BATCH_SIZE);
  const body = payloadOf(batch);
  try {
    const res = await fetchWithTimeout(apiUrl('/v1/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      // keepalive ограничен ~64 КБ на браузер; большие батчи шлём обычным fetch.
      keepalive: body.length < 60_000,
    });
    if (!res.ok) {
      // 4xx (кроме 429) — постоянная ошибка (валидация, часы, формат):
      // сбрасываем батч, чтобы он не блокировал остальную очередь.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        const sent = new Set(batch.map((e) => e.id));
        queue = queue.filter((e) => !sent.has(e.id));
        saveQueue();
        if (queue.length > 0) scheduleFlush(1200);
        return;
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const sent = new Set(batch.map((e) => e.id));
    queue = queue.filter((e) => !sent.has(e.id));
    saveQueue();
    if (queue.length > 0) scheduleFlush(1200);
  } catch {
    if (queue.length > 0) scheduleRetry();
  } finally {
    flushing = false;
  }
}

function flushWithBeacon(): void {
  if (queue.length === 0 || !isAnalyticsConfigured() || typeof navigator === 'undefined') return;
  if (useAnalyticsStore.getState().consent !== 'granted') return;
  try {
    if (typeof navigator.sendBeacon !== 'function') {
      void flushAnalytics();
      return;
    }
    const batch = queue.slice(0, BATCH_SIZE);
    // text/plain — CORS-safelisted тип, поэтому sendBeacon не требует preflight;
    // сервер всё равно разбирает тело как JSON.
    const blob = new Blob([payloadOf(batch)], { type: 'text/plain;charset=UTF-8' });
    const ok = navigator.sendBeacon(apiUrl('/v1/events'), blob);
    if (ok) {
      const sent = new Set(batch.map((e) => e.id));
      queue = queue.filter((e) => !sent.has(e.id));
      saveQueue();
    }
  } catch {
    /* ignore */
  }
}

function accumulateActive(): number {
  if (lastTick === null) return 0;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const delta = Math.max(0, now - lastTick);
  lastTick = now;
  activeMs += delta;
  return delta;
}

function onHeartbeat(): void {
  if (!started || !sessionId) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  const delta = accumulateActive();
  trackEvent('session_heartbeat', {
    activeSeconds: Math.round(delta / 1000),
    durationSec: Math.round(activeMs / 1000),
  });
}

function onVisibilityChange(): void {
  if (!started) return;
  if (document.visibilityState === 'hidden') {
    const delta = accumulateActive();
    lastTick = null;
    trackEvent('session_heartbeat', {
      activeSeconds: Math.round(delta / 1000),
      durationSec: Math.round(activeMs / 1000),
    });
    flushWithBeacon();
  } else {
    lastTick = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }
}

function onPageHide(): void {
  if (!started) return;
  const delta = accumulateActive();
  lastTick = null;
  trackEvent('session_end', {
    durationSec: Math.round(activeMs / 1000),
    lastChunkSeconds: Math.round(delta / 1000),
  });
  flushWithBeacon();
}

function startSession(): void {
  if (started) return;
  if (useAnalyticsStore.getState().consent !== 'granted') return;
  started = true;
  firedThisSession.clear();
  sessionId = newSessionId();
  activeMs = 0;
  lastTick =
    hasWindow() && document.visibilityState === 'visible'
      ? typeof performance !== 'undefined'
        ? performance.now()
        : Date.now()
      : null;
  useAnalyticsStore.getState().noteSessionStart();

  void fetchSystemInfo().then((info) => {
    trackEvent('app_open', {
      version: APP_VERSION,
      platform: info.platform,
      arch: info.arch,
      tz: getTimeZone(),
    });
  });

  if (hasWindow()) {
    heartbeatTimer = setInterval(onHeartbeat, HEARTBEAT_MS);
  }
}

function stopSession(clearPending: boolean): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  started = false;
  sessionId = null;
  activeMs = 0;
  lastTick = null;
  firedThisSession.clear();
  if (clearPending) clearQueue();
}

/** Initializes consent-driven analytics. Must be called once from the app root. */
export function initAnalytics(): void {
  if (initialized) return;
  initialized = true;
  if (hasWindow()) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
  }
  useAnalyticsStore.subscribe((state, prev) => {
    if (state.consent === prev.consent) return;
    if (state.consent === 'granted') {
      stopSession(false);
      startSession();
    } else {
      stopSession(true);
    }
  });
  if (useAnalyticsStore.getState().consent === 'granted') {
    startSession();
  }
}

export async function sendRating(input: {
  rating: number;
  review?: string;
}): Promise<{ ok: boolean; error?: 'not_configured' | 'network' | 'rejected' }> {
  if (!isAnalyticsConfigured()) return { ok: false, error: 'not_configured' };
  const st = useAnalyticsStore.getState();
  // Без явного согласия на аналитику не отправляем ничего, включая оценки.
  if (st.consent !== 'granted') return { ok: false, error: 'rejected' };
  if (!Number.isFinite(input.rating)) return { ok: false, error: 'rejected' };
  const rating = Math.max(1, Math.min(5, Math.round(input.rating)));
  const review = (input.review ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  const info = await fetchSystemInfo();
  try {
    const res = await fetchWithTimeout(apiUrl('/v1/ratings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: st.installationId,
        rating,
        ...(review ? { review: review.slice(0, 2000) } : {}),
        version: APP_VERSION,
        platform: info.platform,
        tz: getTimeZone(),
        ts: Date.now(),
      }),
    });
    if (!res.ok) return { ok: false, error: 'rejected' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network' };
  }
}

/** Generates a new anonymous installation ID and drops any still-queued events. */
export function resetAnalyticsIdentity(): void {
  clearQueue();
  firedThisSession.clear();
  useAnalyticsStore.getState().resetInstallationId();
}

/** Exposed for tests. */
export function __resetAnalyticsForTests(): void {
  stopSession(true);
  initialized = false;
  flushing = false;
  infoPromise = null;
}
