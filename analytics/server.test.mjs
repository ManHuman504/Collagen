// Тесты Collagen Command Center: node --test analytics/server.test.mjs
// Часть 1 — юнит-тесты lib.mjs (валидация, хранилище, агрегаты, overview, prune).
// Часть 2 — интеграционные HTTP-тесты на случайном порту с временной папкой данных.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  AnalyticsStore,
  ValidationError,
  validateBatch,
  validateRating,
  sanitizeReview,
  computeSessionStarts,
  regionOf,
  computeRetention,
  DEFAULT_PERIOD,
  LIMITS,
  DAY_MS,
  MINUTE_MS,
  RAW_RETENTION_DAYS,
  INSTALLS_RETENTION_DAYS,
  RATINGS_RETENTION_DAYS,
  AGGREGATES_RETENTION_DAYS,
} from './lib.mjs';
import { createAnalyticsServer } from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED_SCRIPT = path.join(__dirname, 'seed.mjs');

// ---------------------------------------------------------------------------
// Помощники
// ---------------------------------------------------------------------------

const silentLogger = () => ({ info() {}, warn() {}, error() {} });

async function makeTempDir(t, prefix = 'collagen-analytics-test-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function makeStore(t, start = Date.UTC(2026, 5, 15, 12, 0, 0)) {
  const dir = await makeTempDir(t);
  const clock = { now: start };
  const store = new AnalyticsStore({ dataDir: dir, now: () => clock.now, logger: silentLogger() });
  await store.init();
  return { store, dir, clock };
}

const ev = (name, ts, props = {}, sessionId = undefined) => {
  const event = { name, ts };
  if (sessionId !== undefined) event.sessionId = sessionId;
  if (props && Object.keys(props).length) event.props = props;
  return event;
};

async function readJsonl(file) {
  const text = await fs.readFile(file, 'utf8');
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

const linuxAppOpen = (version, overrides = {}) => ({
  version,
  platform: 'linux',
  arch: 'x64',
  tz: 'Europe/Moscow',
  ...overrides,
});

// ===========================================================================
// 1. Валидация
// ===========================================================================

test('validateBatch: принимает корректный батч с app_open и session_end', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const { installationId, events } = validateBatch(
    {
      installationId: '11111111-2222-4333-8444-555555555555',
      events: [
        { name: 'app_open', ts: now - 1000, sessionId: 'sess-1', props: { version: '0.3.0', platform: 'linux', arch: 'x64', tz: 'Europe/Moscow' } },
        { name: 'session_end', ts: now - 500, sessionId: 'sess-1', props: { durationSec: 12.5 } },
      ],
    },
    now,
  );
  assert.equal(installationId, '11111111-2222-4333-8444-555555555555');
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { name: 'session_end', ts: now - 500, sessionId: 'sess-1', props: { durationSec: 12.5 } });
  // Без sessionId и props — допустимо.
  const minimal = validateBatch({ installationId: 'abc', events: [{ name: 'motion_enabled', ts: now }] }, now);
  assert.deepEqual(minimal.events[0], { name: 'motion_enabled', ts: now, sessionId: null, props: {} });
});

test('validateBatch: отбрасывает неизвестные props и нормализует значения', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const batch = validateBatch(
    {
      installationId: '11111111-2222-4333-8444-555555555555',
      events: [
        {
          name: 'app_open',
          ts: now - 1000.9,
          sessionId: 'sess-1',
          props: {
            version: '0.3.0',
            platform: ' Linux ',
            arch: 'X64',
            tz: 'Europe/Moscow',
            filename: '/home/user/secret-photo.png',
            extra: 42,
          },
        },
        { name: 'export_success', ts: now - 500, props: { format: 'PNG', width: 1920.7, height: 999999 } },
        { name: 'preset_applied', ts: now - 400, props: { preset: 'Bento', count: 2.9 } },
        { name: 'feature_used', ts: now - 300, props: { feature: 'Custom_Preset' } },
        { name: 'motion_enabled', ts: now - 200 },
        { name: 'shape_used', ts: now - 100, props: { shape: 'too-long-shape-name-0123456789012345678901234567890123456789' } },
      ],
    },
    now,
  );
  assert.equal(batch.installationId, '11111111-2222-4333-8444-555555555555');
  assert.equal(batch.events.length, 6);
  assert.deepEqual(batch.events[0], {
    name: 'app_open',
    ts: now - 1001,
    sessionId: 'sess-1',
    props: { version: '0.3.0', platform: 'linux', arch: 'x64', tz: 'Europe/Moscow' },
  });
  assert.equal(Object.hasOwn(batch.events[0].props, 'filename'), false);
  assert.deepEqual(batch.events[1].props, { format: 'png', width: 1920, height: 100000 });
  assert.deepEqual(batch.events[2].props, { preset: 'bento', count: 2 });
  assert.deepEqual(batch.events[3].props, { feature: 'custom_preset' });
  assert.deepEqual(batch.events[4].props, {});
  // Слишком длинное значение обрезается до 32 символов и проходит slug-шаблон.
  assert.equal(batch.events[5].props.shape.length, 32);

  // Длинная строка в описанном поле обрезается.
  const long = validateBatch(
    {
      installationId: 'abc',
      events: [{ name: 'app_open', ts: now, props: { version: 'x'.repeat(100), tz: 'Europe/Moscow' } }],
    },
    now,
  );
  assert.equal(long.events[0].props.version.length, 32);
});

test('validateBatch: отклоняет некорректные данные (400)', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const id = '11111111-2222-4333-8444-555555555555';
  const ok = (extra = {}) => ({ name: 'motion_enabled', ts: now, ...extra });
  const cases = [
    ['null', null],
    ['массив', []],
    ['лишнее поле верхнего уровня', { installationId: id, events: [ok()], ip: '1.2.3.4' }],
    ['пустой installationId', { installationId: '', events: [ok()] }],
    ['длинный installationId', { installationId: 'a'.repeat(65), events: [ok()] }],
    ['installationId с пробелом', { installationId: 'abc def', events: [ok()] }],
    ['installationId не строка', { installationId: 123, events: [ok()] }],
    ['events не массив', { installationId: id, events: {} }],
    ['events пустой', { installationId: id, events: [] }],
    ['events > 50', { installationId: id, events: Array.from({ length: 51 }, () => ok()) }],
    ['событие не объект', { installationId: id, events: ['app_open'] }],
    ['неизвестное имя события', { installationId: id, events: [{ name: 'file_uploaded', ts: now }] }],
    ['лишнее поле события (filename)', { installationId: id, events: [ok({ filename: 'secret.png' })] }],
    ['ts строкой', { installationId: id, events: [{ name: 'app_open', ts: String(now) }] }],
    ['ts слишком старый', { installationId: id, events: [{ name: 'app_open', ts: Date.UTC(2019, 0, 1) }] }],
    ['ts из будущего', { installationId: id, events: [{ name: 'app_open', ts: now + 11 * MINUTE_MS }] }],
    ['плохой sessionId', { installationId: id, events: [ok({ sessionId: 'a b' })] }],
    ['props не объект', { installationId: id, events: [ok({ props: ['x'] })] }],
    ['вложенный объект в props', { installationId: id, events: [ok({ props: { foo: { bar: 1 } } })] }],
    ['массив в props', { installationId: id, events: [ok({ props: { foo: [1, 2] } })] }],
    ['> 64 ключей props', { installationId: id, events: [ok({ props: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, 1])) })] }],
  ];
  for (const [label, payload] of cases) {
    assert.throws(() => validateBatch(payload, now), ValidationError, `должно падать: ${label}`);
  }
  // Границы, которые допустимы.
  assert.doesNotThrow(() => validateBatch({ installationId: 'a'.repeat(64), events: [ok()] }, now));
  assert.doesNotThrow(() =>
    validateBatch({ installationId: id, events: Array.from({ length: LIMITS.maxBatchEvents }, () => ok()) }, now),
  );
  assert.doesNotThrow(() => validateBatch({ installationId: id, events: [ok({ ts: now + 9 * MINUTE_MS })] }, now));
  assert.doesNotThrow(() =>
    validateBatch({ installationId: id, events: [ok({ props: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, 'v'])) })] }, now),
  );
});

test('sanitizeReview: убирает управляющие символы, сохраняет переносы строк', () => {
  const dirty = '  Привет\r\nМир\u0000!\u0007\tТаб\u2028Ещё\u202Eтекст\u200B  ';
  assert.equal(sanitizeReview(dirty), 'Привет\nМир!\tТаб\nЕщётекст');
  assert.equal(sanitizeReview('a\r\nb\r\n\r\nc\n\n\n\nd  \n'), 'a\nb\n\nc\n\nd');
  assert.equal(sanitizeReview('   '), '');
});

test('validateRating: rating 1..5, review ≤ 2000, только описанные поля', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const base = { installationId: 'inst-1', rating: 5, review: '  Отлично!\r\n\x00', version: '0.3.0', platform: 'Linux', tz: 'Europe/Moscow', ts: now - 1000 };

  const parsed = validateRating(base, now);
  assert.deepEqual(parsed, {
    ts: now - 1000,
    rating: 5,
    review: 'Отлично!',
    installationId: 'inst-1',
    version: '0.3.0',
    platform: 'linux',
    tz: 'Europe/Moscow',
  });
  // ts необязателен.
  assert.equal(validateRating({ installationId: 'inst-1', rating: 3 }, now).ts, now);
  // review необязателен, null допустим.
  assert.equal(validateRating({ installationId: 'inst-1', rating: 3, review: null }, now).review, '');
  // Ровно 2000 символов — можно.
  assert.equal(validateRating({ installationId: 'inst-1', rating: 4, review: 'я'.repeat(2000) }, now).review.length, 2000);

  const bad = [
    ['rating 0', { installationId: 'inst-1', rating: 0 }],
    ['rating 6', { installationId: 'inst-1', rating: 6 }],
    ['rating 3.5', { installationId: 'inst-1', rating: 3.5 }],
    ['rating строкой', { installationId: 'inst-1', rating: '5' }],
    ['нет installationId', { rating: 5 }],
    ['лишнее поле', { installationId: 'inst-1', rating: 5, ip: '1.2.3.4' }],
    ['review длиннее 2000', { installationId: 'inst-1', rating: 5, review: 'x'.repeat(2001) }],
    ['review не строка', { installationId: 'inst-1', rating: 5, review: 123 }],
    ['ts из будущего', { installationId: 'inst-1', rating: 5, ts: now + 11 * MINUTE_MS }],
    ['version не строка', { installationId: 'inst-1', rating: 5, version: 3 }],
  ];
  for (const [label, payload] of bad) {
    assert.throws(() => validateRating(payload, now), ValidationError, `должно падать: ${label}`);
  }
});

test('вспомогательные функции: регионы и сессии', () => {
  assert.equal(regionOf('Europe/Moscow'), 'Europe/Moscow');
  assert.equal(regionOf('Europe/Berlin'), 'Europe');
  assert.equal(regionOf('Asia/Almaty'), 'Asia');
  assert.equal(regionOf('America/New_York'), 'America');
  assert.equal(regionOf('Australia/Sydney'), 'Oceania');
  assert.equal(regionOf('UTC'), 'Other');
  assert.equal(regionOf(null), 'Other');

  const base = Date.UTC(2026, 0, 1, 12, 0, 0);
  const withInstall = (list) => list.map((item) => ({ installationId: 'inst-1', ...item }));
  const starts = computeSessionStarts(
    withInstall([
      ev('app_open', base, {}, 's1'),
      ev('session_heartbeat', base + MINUTE_MS, {}, 's1'),
      ev('session_end', base + 2 * MINUTE_MS, {}, 's1'),
      ev('app_open', base + 3 * MINUTE_MS, {}, 's1'), // после session_end — новая сессия, даже с тем же id
      ev('app_open', base + 10 * MINUTE_MS, {}, 's2'), // смена sessionId — новая сессия
      ev('app_open', base + 11 * MINUTE_MS, {}, 's2'), // та же сессия
      ev('app_open', base + 50 * MINUTE_MS, {}, 's2'), // разрыв > 30 минут — новая сессия
    ]),
  );
  assert.equal(starts.length, 4);

  const install = (firstSeen, lastSeen) => ({ firstSeen, lastSeen });
  // Окно когорты для k=7: [from-7d, to-7d] = [13d, 23d].
  const cohort = [
    install(15 * DAY_MS, 15 * DAY_MS + 8 * DAY_MS), // вернулась через 8 дней → удержана
    install(16 * DAY_MS, 16 * DAY_MS + 2 * DAY_MS), // вернулась через 2 дня → не удержана D7
    install(5 * DAY_MS, 5 * DAY_MS + 8 * DAY_MS), // вне когорты
    install(23 * DAY_MS, 23 * DAY_MS), // на границе окна, не вернулась
  ];
  const r7 = computeRetention(cohort, 20 * DAY_MS, 30 * DAY_MS, 7);
  assert.equal(r7.cohort, 3);
  assert.equal(r7.retained, 1);
  assert.equal(r7.rate, 0.333);
  const none = computeRetention([install(1 * DAY_MS, 9 * DAY_MS)], 20 * DAY_MS, 30 * DAY_MS, 7);
  assert.deepEqual(none, { rate: null, retained: 0, cohort: 0 });
});

// ===========================================================================
// 2. Хранилище: приём, дедупликация, агрегаты
// ===========================================================================

test('store: батч, дедупликация повторов, реестр установок и агрегаты', async (t) => {
  const { store, dir } = await makeStore(t);
  const id = '11111111-1111-4111-8111-111111111111';
  const now = store.now();
  const batch = {
    installationId: id,
    events: [
      ev('app_open', now - 60_000, { ...linuxAppOpen('0.3.0'), filename: 'secret.mov' }, 's1'),
      ev('session_heartbeat', now - 45_000, { activeSeconds: 30 }, 's1'),
      ev('project_created', now - 40_000, { source: 'import' }, 's1'),
      ev('preset_applied', now - 35_000, { preset: 'bento', count: 2 }, 's1'),
      ev('shape_used', now - 30_000, { shape: 'arch' }, 's1'),
      ev('export_success', now - 25_000, { format: 'png', width: 1920, height: 1080 }, 's1'),
      ev('feature_used', now - 20_000, { feature: 'rotate' }, 's1'),
      ev('session_end', now - 15_000, { durationSec: 45 }, 's1'),
    ],
  };

  const first = await store.ingestBatch(batch, now);
  assert.deepEqual(first, { accepted: 8, duplicates: 0 });

  // Повторная отправка того же батча (ретрай) не дублирует данные.
  const second = await store.ingestBatch(batch, now);
  assert.deepEqual(second, { accepted: 0, duplicates: 8 });

  const rawEvents = await readJsonl(path.join(dir, 'events.jsonl'));
  assert.equal(rawEvents.length, 8);
  assert.equal(Object.hasOwn(rawEvents[0].props, 'filename'), false, 'запрещённые поля не сохраняются');
  assert.deepEqual(rawEvents[0], {
    ts: now - 60_000,
    name: 'app_open',
    installationId: id,
    sessionId: 's1',
    props: { version: '0.3.0', platform: 'linux', arch: 'x64', tz: 'Europe/Moscow' },
  });
  assert.equal(rawEvents[7].name, 'session_end');

  const installs = await readJson(path.join(dir, 'installs.json'));
  assert.deepEqual(Object.keys(installs[id]), ['firstSeen', 'lastSeen', 'version', 'platform', 'arch', 'tz', 'sessions', 'activeSeconds']);
  assert.equal(installs[id].firstSeen, now - 60_000);
  assert.equal(installs[id].lastSeen, now - 15_000);
  assert.equal(installs[id].version, '0.3.0');
  assert.equal(installs[id].sessions, 1);
  assert.equal(installs[id].activeSeconds, 30);

  const aggregates = await readJson(path.join(dir, 'aggregates.json'));
  const day = aggregates[new Date(now - 60_000).toISOString().slice(0, 10)];
  assert.equal(day.events, 8);
  assert.equal(day.appOpens, 1);
  assert.equal(day.sessions, 1);
  assert.equal(day.activeSeconds, 30);
  assert.equal(day.newInstalls, 1);
  assert.equal(day.projectsCreated, 1);
  assert.deepEqual(day.projectSources, { import: 1 });
  assert.equal(day.presetApplied, 2);
  assert.deepEqual(day.presets, { bento: 2 });
  assert.deepEqual(day.shapes, { arch: 1 });
  assert.equal(day.exportsTotal, 1);
  assert.deepEqual(day.exports, { png: 1 });
  assert.deepEqual(day.featureUsage, { rotate: 1 });

  // Дедупликация работает и внутри одного батча (точные дубли).
  const withDup = await store.ingestBatch(
    { installationId: id, events: [ev('motion_enabled', now - 10_000, {}, 's1'), ev('motion_enabled', now - 10_000, {}, 's1')] },
    now,
  );
  assert.deepEqual(withDup, { accepted: 1, duplicates: 1 });
});

test('store: правила подсчёта сессий и активного времени', async (t) => {
  const { store, dir } = await makeStore(t);
  const now = store.now();
  const id = 'inst-sessions';

  // Сессия 1: app_open → heartbeat → heartbeat → session_end (2 часа назад).
  await store.ingestBatch(
    {
      installationId: id,
      events: [
        ev('app_open', now - 120 * MINUTE_MS, linuxAppOpen('0.3.0'), 's1'),
        ev('session_heartbeat', now - 119 * MINUTE_MS, { activeSeconds: 40 }, 's1'),
        ev('session_heartbeat', now - 118 * MINUTE_MS, { durationSec: 25 }, 's1'),
        ev('session_end', now - 117 * MINUTE_MS, { durationSec: 120, lastChunkSeconds: 8 }, 's1'),
      ],
    },
    now,
  );

  // Пауза 37 минут, затем новый app_open с новым sessionId → новая сессия (sessions = 2).
  await store.ingestBatch(
    { installationId: id, events: [ev('app_open', now - 80 * MINUTE_MS, linuxAppOpen('0.3.0'), 's2')] },
    now,
  );
  // Та же сессия s2, другой ts → не новая.
  await store.ingestBatch(
    { installationId: id, events: [ev('session_heartbeat', now - 79 * MINUTE_MS, { activeSeconds: 10 }, 's2')] },
    now,
  );
  // Разрыв 31 минута → новая сессия (sessions = 3).
  await store.ingestBatch(
    { installationId: id, events: [ev('session_heartbeat', now - 48 * MINUTE_MS, { activeSeconds: 5 }, 's2')] },
    now,
  );
  // Смена sessionId в пределах 30 минут → новая сессия (sessions = 4).
  await store.ingestBatch(
    { installationId: id, events: [ev('session_heartbeat', now - 40 * MINUTE_MS, { activeSeconds: 2 }, 's3')] },
    now,
  );

  const installs = await readJson(path.join(dir, 'installs.json'));
  assert.equal(installs[id].sessions, 4);
  assert.equal(installs[id].activeSeconds, 90); // 40 + 25 (durationSec как прирост) + 8 (lastChunkSeconds в session_end) + 10 + 5 + 2
  assert.equal(installs[id].lastSeen, now - 40 * MINUTE_MS);
});

test('store: невалидный батч отклоняется и ничего не пишет', async (t) => {
  const { store, dir } = await makeStore(t);
  const now = store.now();
  await assert.rejects(
    () => store.ingestBatch({ installationId: 'inst-1', events: [ev('app_open', now, { filename: 'x' }), { name: 'hack', ts: now }] }, now),
    ValidationError,
  );
  const files = await fs.readdir(dir);
  assert.equal(files.includes('events.jsonl'), false);
  assert.deepEqual(await readJson(path.join(dir, 'installs.json')), {});
  await assert.rejects(() => store.ingestRating({ installationId: 'inst-1', rating: 9 }, now), ValidationError);
  assert.equal((await fs.readdir(dir)).includes('ratings.jsonl'), false);
});

test('store: зарезервированные идентификаторы отклоняются, prototype pollution невозможна', async (t) => {
  const { store, dir } = await makeStore(t);
  const now = store.now();
  for (const badId of ['__proto__', 'constructor', 'prototype']) {
    await assert.rejects(
      () => store.ingestBatch({ installationId: badId, events: [ev('motion_enabled', now)] }, now),
      ValidationError,
    );
    await assert.rejects(
      () => store.ingestBatch({ installationId: 'inst-ok', events: [ev('motion_enabled', now, {}, badId)] }, now),
      ValidationError,
    );
    await assert.rejects(() => store.ingestRating({ installationId: badId, rating: 5 }, now), ValidationError);
  }
  assert.equal(Object.prototype.sessions, undefined);
  assert.equal(Object.prototype.version, undefined);
  assert.equal(Object.prototype.activeSeconds, undefined);
  assert.deepEqual(await store.getOverview('all', now).then((o) => o.audience.totalInstalls), 0);
  const files = await fs.readdir(dir);
  assert.equal(files.includes('events.jsonl'), false);
});

test('store: каталог данных 0700, файлы 0600', async (t) => {
  const { store, dir } = await makeStore(t);
  const now = store.now();
  await store.ingestBatch({ installationId: 'inst-perm', events: [ev('app_open', now, linuxAppOpen('0.3.0'))] }, now);
  await store.ingestRating({ installationId: 'inst-perm', rating: 5, review: 'ок' }, now);
  const mode = async (p) => (await fs.stat(p)).mode & 0o777;
  assert.equal(await mode(dir), 0o700);
  for (const name of ['events.jsonl', 'ratings.jsonl', 'installs.json', 'aggregates.json', 'meta.json']) {
    assert.equal(await mode(path.join(dir, name)), 0o600, name);
  }
});

test('HTTP: встроенная Basic Auth для панели и /api при ANALYTICS_ADMIN_PASSWORD', async (t) => {
  const { baseUrl } = await startServer(t, { adminUser: 'admin', adminPassword: 's3cret' });
  const auth = 'Basic ' + Buffer.from('admin:s3cret').toString('base64');
  const bad = 'Basic ' + Buffer.from('admin:wrong').toString('base64');
  for (const route of ['/', '/api/overview', '/assets/app.js']) {
    const anon = await fetch(`${baseUrl}${route}`);
    assert.equal(anon.status, 401, route);
    assert.match(anon.headers.get('www-authenticate') || '', /Basic realm=/);
    assert.equal(anon.headers.get('access-control-allow-origin'), null);
    const wrong = await fetch(`${baseUrl}${route}`, { headers: { Authorization: bad } });
    assert.equal(wrong.status, 401, route);
    const ok = await fetch(`${baseUrl}${route}`, { headers: { Authorization: auth } });
    assert.equal(ok.status, 200, route);
  }
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  const id = 'inst-auth';
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const post = await fetch(`${baseUrl}/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installationId: id, events: [ev('motion_enabled', now)] }),
  });
  assert.equal(post.status, 200);
  assert.equal(post.headers.get('access-control-allow-origin'), '*');
});

// ===========================================================================
// 3. Overview за разные периоды
// ===========================================================================

async function setupScenario(t) {
  const T = Date.UTC(2026, 5, 15, 12, 0, 0); // 15 июня 2026, 12:00 UTC
  const { store, dir, clock } = await makeStore(t, T);
  const h = 3_600_000;
  const d = DAY_MS;
  const at = (daysAgo, hours = 0) => T - daysAgo * d + hours * h;

  const linux = (version, overrides = {}) => linuxAppOpen(version, overrides);

  // A: установлена 60 дней назад; активна 20 дней назад и прямо сейчас.
  await store.ingestBatch(
    {
      installationId: 'inst-a',
      events: [
        ev('app_open', at(60, 2), linux('0.2.0'), 'a1'),
        ev('session_heartbeat', at(60, 2) + MINUTE_MS, { activeSeconds: 30 }, 'a1'),
        ev('export_success', at(60, 2) + 2 * MINUTE_MS, { format: 'png' }, 'a1'),
        ev('app_open', at(20, 3), linux('0.2.0'), 'a2'),
        ev('project_created', at(20, 3) + MINUTE_MS, { source: 'import' }, 'a2'),
        ev('export_success', at(20, 3) + 2 * MINUTE_MS, { format: 'mp4' }, 'a2'),
        ev('app_open', T - MINUTE_MS, linux('0.3.0'), 'a3'),
        ev('session_heartbeat', T - 50_000, { activeSeconds: 45 }, 'a3'),
        ev('motion_enabled', T - 40_000, {}, 'a3'),
        ev('export_success', T - 30_000, { format: 'png' }, 'a3'),
      ],
    },
    T,
  );

  // B: новая 20 дней назад, последняя активность 10 дней назад.
  await store.ingestBatch(
    {
      installationId: 'inst-b',
      events: [
        ev('app_open', at(20, 1), linux('0.2.0', { tz: 'Europe/Berlin' }), 'b1'),
        ev('project_created', at(20, 1) + MINUTE_MS, { source: 'new' }, 'b1'),
        ev('export_success', at(20, 1) + 2 * MINUTE_MS, { format: 'mp4' }, 'b1'),
        ev('app_open', at(10, 1), linux('0.3.0', { tz: 'Europe/Berlin' }), 'b2'),
        ev('session_heartbeat', at(10, 1) + MINUTE_MS, { activeSeconds: 100 }, 'b2'),
        ev('shape_used', at(10, 1) + 2 * MINUTE_MS, { shape: 'arch' }, 'b2'),
      ],
    },
    T,
  );

  // C: новая 2 минуты назад.
  await store.ingestBatch(
    {
      installationId: 'inst-c',
      events: [
        ev('app_open', T - 2 * MINUTE_MS, linux('0.3.0', { arch: 'arm64', tz: 'Asia/Almaty' }), 'c1'),
        ev('project_created', T - 90_000, { source: 'preset' }, 'c1'),
      ],
    },
    T,
  );

  // D: установлена 50 дней назад, больше не возвращалась.
  await store.ingestBatch(
    {
      installationId: 'inst-d',
      events: [
        ev('app_open', at(50, 1), { version: '0.1.0', platform: 'windows', arch: 'x64', tz: 'America/New_York' }, 'd1'),
        ev('export_success', at(50, 1) + MINUTE_MS, { format: 'gif' }, 'd1'),
      ],
    },
    T,
  );

  // E: установлена 200 дней назад, последняя активность 100 дней назад (вне сырых 90 дней).
  await store.ingestBatch(
    {
      installationId: 'inst-e',
      events: [
        ev('app_open', at(200, 1), { version: '0.2.0', platform: 'macos', arch: 'arm64', tz: 'Asia/Tokyo' }, 'e1'),
      ],
    },
    T,
  );
  await store.ingestBatch(
    {
      installationId: 'inst-e',
      events: [
        ev('app_open', at(100, 1), { version: '0.2.0', platform: 'macos', arch: 'arm64', tz: 'Asia/Tokyo' }, 'e2'),
        ev('export_success', at(100, 1) + MINUTE_MS, { format: 'webm' }, 'e2'),
      ],
    },
    T,
  );

  // Оценки: 2 часа назад, 10 дней назад, 40 дней назад, 300 дней назад.
  await store.ingestRating(
    { installationId: 'inst-a', rating: 5, review: '  Отлично!\r\n\x00Спасибо\u2028за пресеты  ', version: '0.3.0', platform: 'Linux', tz: 'Europe/Moscow', ts: T - 2 * h },
    T,
  );
  await store.ingestRating({ installationId: 'inst-b', rating: 3, review: 'Норм', version: '0.2.0', platform: 'linux', tz: 'Europe/Berlin', ts: at(10) }, T);
  await store.ingestRating({ installationId: 'inst-c', rating: 4, version: '0.1.0', platform: 'linux', ts: at(40) }, T);
  await store.ingestRating({ installationId: 'inst-d', rating: 5, review: 'Старый отзыв', version: '0.1.0', platform: 'windows', ts: at(300) }, T);

  return { store, dir, clock, T };
}

test('overview: 24 часа — точные метрики, часовой ряд, рейтинги', async (t) => {
  const { store, T } = await setupScenario(t);
  const ov = await store.getOverview('24h', T);

  assert.equal(ov.period.id, '24h');
  assert.equal(ov.period.label, '24 часа');
  assert.equal(ov.period.from, new Date(T - DAY_MS).toISOString());
  assert.equal(ov.period.to, new Date(T).toISOString());
  assert.equal(ov.generatedAt, new Date(T).toISOString());

  assert.deepEqual(ov.active, { now: 2, day: 2, week: 2, month: 3, activeInPeriod: 2, windowMinutes: 5 });
  assert.equal(ov.audience.totalInstalls, 5);
  assert.equal(ov.audience.newInstalls, 1);
  assert.equal(ov.audience.returningInstalls, 1);
  assert.equal(ov.audience.activeInPeriod, 2);
  assert.equal(ov.audience.retention.approximate, true);

  assert.equal(ov.usage.approximate, false);
  assert.equal(ov.usage.source, 'events');
  assert.equal(ov.usage.events, 6);
  assert.equal(ov.usage.appOpens, 2);
  assert.equal(ov.usage.sessions, 2);
  assert.equal(ov.usage.activeSeconds, 45);
  assert.equal(ov.usage.projectsCreated, 1);
  assert.deepEqual(ov.usage.projectSources, { preset: 1 });
  assert.equal(ov.usage.exportsTotal, 1);
  assert.deepEqual(ov.usage.exportsByFormat, { png: 1 });
  assert.equal(ov.usage.motionEnabled, 1);
  assert.equal(ov.usage.motionInstalls, 1);
  assert.equal(ov.usage.liveImports, 0);

  assert.deepEqual(ov.platforms, { linux: 2 });
  assert.deepEqual(ov.versions, { '0.3.0': 2 });
  assert.equal(ov.timezones.length, 2);
  assert.deepEqual(ov.regions.map((r) => r.id).sort(), ['Asia', 'Europe/Moscow']);

  assert.equal(ov.timeseries.length, 24);
  assert.equal(ov.timeseries[0].start, new Date(T - DAY_MS).toISOString());
  assert.equal(ov.timeseries[23].start, new Date(T - 3_600_000).toISOString());
  assert.equal(ov.timeseries.reduce((sum, p) => sum + p.exports, 0), 1);
  assert.equal(ov.timeseries.reduce((sum, p) => sum + p.projectsCreated, 0), 1);
  assert.equal(ov.timeseries.every((p) => typeof p.activeInstalls === 'number'), true);

  assert.equal(ov.ratings.count, 1);
  assert.equal(ov.ratings.average, 5);
  assert.deepEqual(ov.ratings.distribution, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 });
  assert.equal(ov.ratings.recent.length, 1);
  assert.deepEqual(ov.ratings.recent[0], {
    rating: 5,
    review: 'Отлично!\nСпасибо\nза пресеты',
    version: '0.3.0',
    platform: 'linux',
    ts: new Date(T - 2 * 3_600_000).toISOString(),
  });
  assert.equal(Object.hasOwn(ov.ratings.recent[0], 'installationId'), false);
  assert.deepEqual(ov.ratings.allTime, { average: 4.25, count: 4, distribution: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2 } });
  assert.equal(ov.ratings.hasAny, true);

  assert.equal(ov.meta.approximate.geography, true);
  assert.equal(ov.meta.approximate.retention, true);
  assert.equal(ov.meta.approximate.usage, false);
});

test('overview: 7d, 30d, 90d — сырые события, удержание, платформы и версии', async (t) => {
  const { store, T } = await setupScenario(t);

  // --- 7 дней ---
  const ov7 = await store.getOverview('7d', T);
  assert.equal(ov7.active.activeInPeriod, 2);
  assert.equal(ov7.audience.newInstalls, 1);
  assert.equal(ov7.audience.returningInstalls, 1);
  assert.equal(ov7.usage.events, 6);
  assert.equal(ov7.usage.source, 'events');
  assert.equal(ov7.audience.retention.d1.rate, null);
  assert.equal(ov7.audience.retention.d1.cohort, 0);
  assert.equal(ov7.timeseries.length, 8); // с 8 июня (день from) по 15 июня
  assert.equal(ov7.timeseries.at(-1).key, '2026-06-15');

  // --- 30 дней ---
  const ov30 = await store.getOverview('30d', T);
  assert.equal(DEFAULT_PERIOD, '30d');
  assert.equal(ov30.active.activeInPeriod, 3);
  assert.equal(ov30.audience.newInstalls, 2);
  assert.equal(ov30.audience.returningInstalls, 1);
  assert.equal(ov30.usage.approximate, false);
  assert.equal(ov30.usage.source, 'events');
  assert.equal(ov30.usage.events, 15); // A2, A3, B1, B2, C1
  assert.equal(ov30.usage.appOpens, 5);
  assert.equal(ov30.usage.sessions, 5);
  assert.equal(ov30.usage.activeSeconds, 145);
  assert.equal(ov30.usage.projectsCreated, 3);
  assert.deepEqual(ov30.usage.projectSources, { import: 1, new: 1, preset: 1 });
  assert.equal(ov30.usage.exportsTotal, 3);
  assert.deepEqual(ov30.usage.exportsByFormat, { mp4: 2, png: 1 });
  assert.deepEqual(ov30.usage.shapes, { arch: 1 });
  assert.equal(ov30.usage.motionEnabled, 1);
  assert.equal(ov30.usage.motionInstalls, 1);

  // Удержание (оценочное): D1 = 1/1 (B), D7 = 1/1 (B), D30 = 1/2 (A вернулась, D — нет).
  assert.deepEqual(ov30.audience.retention.d1, { rate: 1, retained: 1, cohort: 1 });
  assert.deepEqual(ov30.audience.retention.d7, { rate: 1, retained: 1, cohort: 1 });
  assert.deepEqual(ov30.audience.retention.d30, { rate: 0.5, retained: 1, cohort: 2 });

  // Активные за 30 дней: A, B, C (все linux), версии — последние известные (0.3.0).
  assert.deepEqual(ov30.platforms, { linux: 3 });
  assert.deepEqual(ov30.versions, { '0.3.0': 3 });
  assert.deepEqual(
    ov30.timezones.map((r) => r.tz),
    ['Asia/Almaty', 'Europe/Berlin', 'Europe/Moscow'],
  );
  assert.deepEqual(
    ov30.regions.map((r) => r.id),
    ['Asia', 'Europe', 'Europe/Moscow'],
  );
  assert.equal(ov30.regions.every((r) => r.installs === 1 && r.label), true);

  // Ряд по дням: 31 точка, без null (сырые события покрывают период).
  assert.equal(ov30.timeseries.length, 31);
  assert.equal(ov30.timeseries[0].key, '2026-05-16');
  assert.equal(ov30.timeseries.every((p) => typeof p.activeInstalls === 'number'), true);
  assert.equal(ov30.timeseries.reduce((sum, p) => sum + p.exports, 0), 3);
  assert.equal(ov30.timeseries.reduce((sum, p) => sum + p.projectsCreated, 0), 3);
  const today = ov30.timeseries.at(-1);
  assert.equal(today.key, '2026-06-15');
  assert.equal(today.activeInstalls, 2); // A и C
  assert.equal(today.newInstalls, 1); // C
  const day20 = ov30.timeseries.find((p) => p.key === '2026-05-26');
  assert.equal(day20.activeInstalls, 2); // A2 и B1
  assert.equal(day20.exports, 2);

  // Оценки за 30 дней: 5 и 3 → 4.0.
  assert.equal(ov30.ratings.count, 2);
  assert.equal(ov30.ratings.average, 4);
  assert.deepEqual(ov30.ratings.distribution, { 1: 0, 2: 0, 3: 1, 4: 0, 5: 1 });
  assert.deepEqual(ov30.ratings.recent.map((r) => r.rating), [5, 3]);

  // --- 90 дней ---
  const ov90 = await store.getOverview('90d', T);
  assert.equal(ov90.active.activeInPeriod, 4);
  assert.equal(ov90.audience.newInstalls, 4);
  assert.equal(ov90.audience.returningInstalls, 0);
  assert.equal(ov90.usage.approximate, false); // период ровно с границы хранения сырых событий
  assert.equal(ov90.usage.source, 'events');
  assert.equal(ov90.usage.events, 20); // все, кроме событий E (100 и 200 дней назад)
  assert.equal(ov90.usage.appOpens, 7);
  assert.equal(ov90.usage.sessions, 7);
  assert.equal(ov90.usage.projectsCreated, 3);
  assert.equal(ov90.usage.exportsTotal, 5);
  assert.deepEqual(ov90.usage.exportsByFormat, { gif: 1, mp4: 2, png: 2 });
  assert.equal(ov90.usage.motionInstalls, 1);
  assert.deepEqual(ov90.platforms, { linux: 3, windows: 1 });
  assert.deepEqual(ov90.versions, { '0.1.0': 1, '0.3.0': 3 });
  assert.deepEqual(ov90.regions.map((r) => [r.id, r.installs]), [
    ['America', 1],
    ['Asia', 1],
    ['Europe', 1],
    ['Europe/Moscow', 1],
  ]);
  assert.equal(ov90.regions.find((r) => r.id === 'Asia').label, 'Азия');
  assert.equal(ov90.timeseries.length, 91);
  // Первый день начинается раньше границы сырых событий → null, остальные — числа.
  assert.equal(ov90.timeseries[0].activeInstalls, null);
  assert.equal(ov90.timeseries.slice(1).every((p) => typeof p.activeInstalls === 'number'), true);
  assert.equal(ov90.ratings.count, 3); // оценки 2 часа, 10 дней и 40 дней назад
  assert.equal(ov90.ratings.average, 4);
});

test('overview: 6m, 1y, all — агрегаты, приблизительность, месячный ряд', async (t) => {
  const { store, T } = await setupScenario(t);

  // --- 6 месяцев ---
  const ov6 = await store.getOverview('6m', T);
  assert.equal(ov6.period.from, new Date(T - 183 * DAY_MS).toISOString());
  assert.equal(ov6.active.activeInPeriod, 5); // A, B, C, D и E (lastSeen 100 дней назад)
  assert.equal(ov6.audience.newInstalls, 4); // A, B, C, D
  assert.equal(ov6.audience.returningInstalls, 1); // E
  assert.equal(ov6.usage.approximate, true);
  assert.equal(ov6.usage.source, 'aggregates');
  assert.equal(ov6.meta.approximate.usage, true);
  assert.equal(ov6.usage.events, 22); // все события, кроме E1 (200 дней назад, вне периода)
  assert.equal(ov6.usage.appOpens, 8);
  assert.equal(ov6.usage.sessions, 8);
  assert.equal(ov6.usage.projectsCreated, 3);
  assert.equal(ov6.usage.exportsTotal, 6);
  assert.deepEqual(ov6.usage.exportsByFormat, { gif: 1, mp4: 2, png: 2, webm: 1 });
  assert.equal(ov6.usage.motionEnabled, 1);
  assert.equal(ov6.usage.motionInstalls, null); // в агрегатах нет уникальных установок
  assert.equal(ov6.timeseries.length, 184);
  assert.equal(ov6.timeseries.filter((p) => p.activeInstalls === null).length, 94); // дни до границы сырых событий

  // Платформы/версии по активным за 6m: A, B, C, D, E.
  assert.deepEqual(ov6.platforms, { linux: 3, macos: 1, windows: 1 });
  assert.deepEqual(ov6.versions, { '0.1.0': 1, '0.2.0': 1, '0.3.0': 3 });
  assert.deepEqual(
    ov6.regions.map((r) => [r.id, r.installs]),
    [
      ['Asia', 2],
      ['America', 1],
      ['Europe', 1],
      ['Europe/Moscow', 1],
    ],
  );
  assert.equal(ov6.ratings.count, 3); // 2 часа, 10 дней и 40 дней назад
  assert.equal(ov6.ratings.average, 4);
  assert.equal(ov6.ratings.allTime.count, 4);
  assert.equal(ov6.ratings.allTime.average, 4.25);

  // --- год ---
  const ov1y = await store.getOverview('1y', T);
  assert.equal(ov1y.active.activeInPeriod, 5);
  assert.equal(ov1y.audience.newInstalls, 5);
  assert.equal(ov1y.audience.returningInstalls, 0);
  assert.equal(ov1y.usage.approximate, true);
  assert.equal(ov1y.usage.events, 23);
  assert.equal(ov1y.usage.appOpens, 9);
  assert.equal(ov1y.usage.sessions, 9);
  assert.equal(ov1y.usage.exportsTotal, 6);
  assert.equal(ov1y.timeseries.length, 366);
  assert.equal(ov1y.ratings.count, 4);
  assert.equal(ov1y.ratings.average, 4.25);
  assert.equal(ov1y.ratings.recent.length, 4);
  assert.deepEqual(ov1y.ratings.recent.map((r) => r.rating), [5, 3, 4, 5]);

  // --- всё время ---
  const ovAll = await store.getOverview('all', T);
  assert.equal(ovAll.period.id, 'all');
  assert.equal(ovAll.period.from, new Date(T - 300 * DAY_MS).toISOString()); // самая ранняя запись — оценка 300-дневной давности
  assert.equal(ovAll.active.activeInPeriod, 5);
  assert.equal(ovAll.audience.newInstalls, 5);
  assert.equal(ovAll.audience.returningInstalls, 0);
  assert.equal(ovAll.usage.events, 23);
  assert.equal(ovAll.usage.exportsTotal, 6);
  assert.equal(ovAll.usage.approximate, true); // from < rawStart, несмотря на то что реальные события старше 90 дней не удалялись
  // Месяцы: с августа 2025 (300 дней назад) по июнь 2026 → 11 точек.
  assert.equal(ovAll.timeseries.length, 11);
  assert.deepEqual(ovAll.timeseries.map((p) => p.key), ['2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  assert.equal(ovAll.timeseries[0].appOpens, 0); // август 2025 — только старая оценка, событий нет
  assert.equal(ovAll.timeseries[3].appOpens, 1); // E1 в ноябре 2025
  assert.equal(ovAll.timeseries[3].activeInstalls, null); // месяц старше сырых событий
  assert.equal(ovAll.timeseries.at(-1).key, '2026-06');
  assert.equal(ovAll.timeseries.at(-1).activeInstalls, 3); // A, B (B2) и C — события июня в сырых данных
  assert.equal(ovAll.timeseries.at(-1).exports, 1); // A3 png (15 июня)
  // Удержание за всё время: D7 = 3/4 (A, B, E вернулись; D — нет; C слишком новая), D30 = 2/3 (A, E).
  assert.deepEqual(ovAll.audience.retention.d7, { rate: 0.75, retained: 3, cohort: 4 });
  assert.deepEqual(ovAll.audience.retention.d30, { rate: 0.667, retained: 2, cohort: 3 });
  // Часовые пояса и регионы по всем 5 установкам.
  assert.deepEqual(ovAll.regions.map((r) => [r.id, r.installs]), [
    ['Asia', 2],
    ['America', 1],
    ['Europe', 1],
    ['Europe/Moscow', 1],
  ]);
  assert.equal(ovAll.meta.retention.eventsDays, 90);
  assert.equal(ovAll.meta.retention.aggregatesDays, 730);
});

test('overview: неизвестный период → ValidationError; даты и границы корректны', async (t) => {
  const { store, T } = await setupScenario(t);
  await assert.rejects(() => store.getOverview('2w', T), ValidationError);
  const empty = await store.getOverview('30d', T); // просто проверка, что вызов не падает
  assert.equal(empty.period.id, '30d');
});

test('overview: не больше 50 последних отзывов, новые первыми', async (t) => {
  const { store } = await makeStore(t);
  const T = store.now();
  for (let i = 0; i < 55; i++) {
    await store.ingestRating({ installationId: 'inst-many', rating: (i % 5) + 1, review: `Отзыв ${i}`, ts: T - (55 - i) * MINUTE_MS }, T);
  }
  const ov = await store.getOverview('24h', T);
  assert.equal(ov.ratings.count, 55);
  assert.equal(ov.ratings.recent.length, 50);
  assert.equal(ov.ratings.recent[0].review, 'Отзыв 54');
  assert.equal(ov.ratings.recent[49].review, 'Отзыв 5');
  assert.equal(ov.ratings.average, 3);
});

test('overview: пустая база возвращает нули и пустые состояния без ошибок', async (t) => {
  const { store, clock } = await makeStore(t);
  const T = clock.now;
  const ov = await store.getOverview('all', T);
  assert.equal(ov.period.from, new Date(T).toISOString());
  assert.equal(ov.audience.totalInstalls, 0);
  assert.equal(ov.usage.events, 0);
  assert.equal(ov.ratings.average, null);
  assert.equal(ov.ratings.count, 0);
  assert.equal(ov.ratings.hasAny, false);
  assert.deepEqual(ov.timeseries, []);
  assert.deepEqual(ov.timezones, []);
  assert.deepEqual(ov.regions, []);
  assert.equal(ov.active.now, 0);
  for (const id of ['24h', '7d', '30d', '90d', '6m', '1y', 'all']) {
    const o = await store.getOverview(id, T);
    assert.equal(o.period.id, id);
  }
});

// ===========================================================================
// 4. Prune / retention
// ===========================================================================

test('prune: удаляет старые события, установки, агрегаты и оценки по срокам хранения', async (t) => {
  const T = Date.UTC(2028, 0, 15, 12, 0, 0);
  const { store, dir, clock } = await makeStore(t, T);
  const d = DAY_MS;

  // Старая установка (800 дней назад) — её события и агрегат старше 730 дней.
  await store.ingestBatch(
    {
      installationId: 'inst-old',
      events: [
        ev('app_open', T - 800 * d, linuxAppOpen('0.1.0'), 'o1'),
        ev('export_success', T - 800 * d + MINUTE_MS, { format: 'png' }, 'o1'),
      ],
    },
    T,
  );
  // Установка 100 дней назад: сырые события старше 90 дней, но реестр и агрегаты ещё живы.
  await store.ingestBatch(
    {
      installationId: 'inst-old2',
      events: [
        ev('app_open', T - 100 * d, linuxAppOpen('0.2.0'), 'p1'),
        ev('export_success', T - 100 * d + MINUTE_MS, { format: 'mp4' }, 'p1'),
      ],
    },
    T,
  );
  // Средняя установка: 40 и 20 дней назад.
  await store.ingestBatch(
    {
      installationId: 'inst-mid',
      events: [
        ev('app_open', T - 40 * d, linuxAppOpen('0.3.0'), 'm1'),
        ev('session_heartbeat', T - 20 * d, { activeSeconds: 10 }, 'm1'),
      ],
    },
    T,
  );
  // Новая установка.
  await store.ingestBatch(
    {
      installationId: 'inst-new',
      events: [
        ev('app_open', T - 3_600_000, linuxAppOpen('0.3.0'), 'n1'),
        ev('project_created', T - 3_500_000, { source: 'new' }, 'n1'),
      ],
    },
    T,
  );

  // Оценки: 800, 100 и 1 день назад.
  await store.ingestRating({ installationId: 'inst-old', rating: 1, review: 'Очень старый', ts: T - 800 * d }, T);
  await store.ingestRating({ installationId: 'inst-old2', rating: 4, review: 'Средний', ts: T - 100 * d }, T);
  await store.ingestRating({ installationId: 'inst-new', rating: 5, review: 'Свежий', ts: T - d }, T);

  const result = await store.prune(T);
  assert.deepEqual(result, { eventsRemoved: 4, installsRemoved: 1, daysRemoved: 1, ratingsRemoved: 1 });

  // Сырые события: остались только mid (2) и new (2).
  const rawEvents = await readJsonl(path.join(dir, 'events.jsonl'));
  assert.equal(rawEvents.length, 4);
  assert.equal(rawEvents.every((e) => e.installationId === 'inst-mid' || e.installationId === 'inst-new'), true);

  // Реестр: старая установка удалена, остальные на месте.
  const installs = await readJson(path.join(dir, 'installs.json'));
  assert.deepEqual(Object.keys(installs).sort(), ['inst-mid', 'inst-new', 'inst-old2']);

  // Агрегаты: день 800-дневной давности удалён, 100-дневной — остался.
  const aggregates = await readJson(path.join(dir, 'aggregates.json'));
  const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);
  assert.equal(aggregates[dayKey(T - 800 * d)], undefined);
  assert.equal(aggregates[dayKey(T - 100 * d)].events, 2);
  assert.equal(aggregates[dayKey(T - 40 * d)].events, 1);
  assert.equal(aggregates[dayKey(T - 20 * d)].activeSeconds, 10);
  assert.equal(aggregates[dayKey(T - 3_600_000)].events, 2);

  // Оценки: старейшая удалена.
  const ratings = await readJsonl(path.join(dir, 'ratings.jsonl'));
  assert.deepEqual(ratings.map((r) => r.rating), [4, 5]);

  // Мета: граница сырых событий сдвинута.
  const meta = await readJson(path.join(dir, 'meta.json'));
  assert.equal(meta.rawStart, T - RAW_RETENTION_DAYS * d);
  assert.equal(meta.lastPruneAt, T);

  // Overview за 30 дней: точные данные по сырым событиям (mid + new).
  const ov30 = await store.getOverview('30d', T);
  assert.equal(ov30.active.activeInPeriod, 2);
  assert.equal(ov30.usage.approximate, false);
  assert.equal(ov30.usage.events, 3); // heartbeat mid (20 дней назад) + 2 события new
  assert.equal(ov30.usage.exportsTotal, 0);

  // Overview за 6 месяцев: сырых событий за 100 дней уже нет, но агрегаты помнят inst-old2.
  const ov6 = await store.getOverview('6m', T);
  assert.equal(ov6.active.activeInPeriod, 3); // old2, mid, new
  assert.equal(ov6.usage.approximate, true);
  assert.equal(ov6.usage.source, 'aggregates');
  assert.equal(ov6.usage.events, 6); // 2 (old2, 100 дней) + 2 (mid) + 2 (new)
  assert.equal(ov6.usage.exportsTotal, 1); // old2 mp4 (100 дней назад); export старой установки вне периода
  assert.equal(ov6.audience.newInstalls, 3); // old2 (100 дней), mid (40 дней) и new — все впервые в периоде
  assert.equal(ov6.audience.returningInstalls, 0);
  assert.equal(ov6.audience.retention.d7.rate, 0.5); // когорта 100..7 дней: old2 (вернулась?) и mid
  assert.equal(ov6.platforms.linux, 3);

  // Ещё через 700 дней: old2 и её агрегаты/оценка уходят по 24-месячному retention.
  const T3 = T + 700 * d;
  clock.now = T3;
  const result3 = await store.prune(T3);
  assert.deepEqual(result3, { eventsRemoved: 4, installsRemoved: 1, daysRemoved: 2, ratingsRemoved: 1 });

  const installs3 = await readJson(path.join(dir, 'installs.json'));
  assert.deepEqual(Object.keys(installs3).sort(), ['inst-mid', 'inst-new']);
  const aggregates3 = await readJson(path.join(dir, 'aggregates.json'));
  assert.equal(aggregates3[dayKey(T - 100 * d)], undefined);
  assert.equal(aggregates3[dayKey(T - 40 * d)], undefined);
  assert.equal(aggregates3[dayKey(T - 20 * d)].events, 1);
  assert.equal(aggregates3[dayKey(T - 3_600_000)].events, 2);
  const ratings3 = await readJsonl(path.join(dir, 'ratings.jsonl'));
  assert.deepEqual(ratings3.map((r) => r.rating), [5]);
  const rawEvents3 = await readJsonl(path.join(dir, 'events.jsonl'));
  assert.equal(rawEvents3.length, 0);

  const ovAfter = await store.getOverview('6m', T3);
  assert.equal(ovAfter.active.activeInPeriod, 0);
  assert.equal(ovAfter.audience.totalInstalls, 2);
  assert.equal(ovAfter.usage.events, 0);
  assert.equal(ovAfter.usage.approximate, true);
  assert.equal(ovAfter.ratings.count, 0);
  assert.equal(ovAfter.ratings.allTime.count, 1);

  // Константы retention соответствуют документации.
  assert.equal(RAW_RETENTION_DAYS, 90);
  assert.equal(INSTALLS_RETENTION_DAYS, 730);
  assert.equal(AGGREGATES_RETENTION_DAYS, 730);
  assert.equal(RATINGS_RETENTION_DAYS, 730);
});

test('store: состояние сессий и дедупликация переживают перезапуск (init)', async (t) => {
  const start = Date.UTC(2026, 5, 15, 12, 0, 0);
  const dir = await makeTempDir(t);
  const clock = { now: start };
  const id = 'inst-restart';

  const store1 = new AnalyticsStore({ dataDir: dir, now: () => clock.now, logger: silentLogger() });
  await store1.init();
  const batch = {
    installationId: id,
    events: [
      ev('app_open', start - 60_000, linuxAppOpen('0.3.0'), 's1'),
      ev('session_heartbeat', start - 30_000, { activeSeconds: 15 }, 's1'),
    ],
  };
  assert.deepEqual(await store1.ingestBatch(batch, start), { accepted: 2, duplicates: 0 });
  await store1.flush();

  // «Перезапуск»: новый экземпляр читает те же файлы.
  const store2 = new AnalyticsStore({ dataDir: dir, now: () => clock.now, logger: silentLogger() });
  await store2.init();
  // Повторный батч после перезапуска по-прежнему распознаётся как дубль.
  assert.deepEqual(await store2.ingestBatch(batch, start), { accepted: 0, duplicates: 2 });
  // Продолжение той же сессии (s1) через 1 минуту не создаёт новую сессию.
  assert.deepEqual(
    await store2.ingestBatch({ installationId: id, events: [ev('session_heartbeat', start + 30_000, { activeSeconds: 5 }, 's1')] }, start),
    { accepted: 1, duplicates: 0 },
  );
  const installs = await readJson(path.join(dir, 'installs.json'));
  assert.equal(installs[id].sessions, 1);
  assert.equal(installs[id].activeSeconds, 20);
});

test('store: повреждённые JSON-файлы не роняют инициализацию', async (t) => {
  const dir = await makeTempDir(t);
  await fs.writeFile(path.join(dir, 'installs.json'), '{не json', 'utf8');
  await fs.writeFile(path.join(dir, 'aggregates.json'), '[]', 'utf8');
  await fs.writeFile(path.join(dir, 'events.jsonl'), '{"ts":1,"name":"app_open","installationId":"x"}\nбитая строка\n', 'utf8');
  const start = Date.UTC(2026, 5, 15, 12, 0, 0);
  const store = new AnalyticsStore({ dataDir: dir, now: () => start, logger: silentLogger() });
  await store.init();
  const ov = await store.getOverview('30d', start);
  assert.equal(ov.audience.totalInstalls, 0);
  const files = await fs.readdir(dir);
  assert.equal(files.some((f) => f.startsWith('installs.json.corrupt-')), true);
  assert.equal(files.some((f) => f.startsWith('aggregates.json.corrupt-')), true);
});

// ===========================================================================
// 5. HTTP-интеграция
// ===========================================================================

async function startServer(t, { dataDir, clock, adminUser, adminPassword } = {}) {
  const dir = dataDir || (await makeTempDir(t, 'collagen-analytics-http-'));
  const fakeClock = clock || { now: Date.UTC(2026, 5, 15, 12, 0, 0) };
  const logs = [];
  const logger = {
    info: (line) => logs.push(String(line)),
    warn: (line) => logs.push(String(line)),
    error: (line) => logs.push(String(line)),
  };
  const { server, store, close } = await createAnalyticsServer({
    dataDir: dir,
    now: () => fakeClock.now,
    logger,
    publicDir: path.join(__dirname, 'public'),
    ...(adminUser !== undefined ? { adminUser } : {}),
    ...(adminPassword !== undefined ? { adminPassword } : {}),
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await close();
  });
  return { baseUrl, port, dir, store, logs, clock: fakeClock };
}

function postChunked(baseUrl, pathname, chunks) {
  return new Promise((resolve) => {
    const url = new URL(pathname, baseUrl);
    let responded = false;
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } },
      (res) => {
        responded = true;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
      },
    );
    req.on('error', () => {
      if (!responded) resolve({ status: 0, body: '', headers: {} });
    });
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('HTTP: health, CORS/OPTIONS, приём событий, рейтинги и приватность', async (t) => {
  const { baseUrl, dir, logs, clock } = await startServer(t);
  const now = clock.now;
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  // --- /health ---
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  // CORS — только для публичного /v1/*, панель и API не отдают CORS-заголовки.
  assert.equal(health.headers.get('access-control-allow-origin'), null);
  assert.equal(health.headers.get('cache-control'), 'no-store');

  // --- OPTIONS preflight ---
  for (const route of ['/v1/events', '/v1/ratings']) {
    const pre = await fetch(`${baseUrl}${route}`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://tauri.localhost', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    assert.equal(pre.status, 204, `OPTIONS ${route}`);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.equal(pre.headers.get('access-control-allow-methods'), 'POST, GET, OPTIONS');
    assert.equal(pre.headers.get('access-control-allow-headers'), 'Content-Type');
    assert.equal(await pre.text(), '');
  }
  for (const route of ['/api/overview', '/anything-else']) {
    const pre = await fetch(`${baseUrl}${route}`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(pre.status, 204, `OPTIONS ${route}`);
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
  }

  // --- POST /v1/events ---
  const batch = {
    installationId: id,
    events: [
      ev('app_open', now - 60_000, { ...linuxAppOpen('0.3.0'), filename: 'private.mov' }, 's1'),
      ev('session_heartbeat', now - 50_000, { activeSeconds: 40 }, 's1'),
      ev('project_created', now - 45_000, { source: 'new' }, 's1'),
      ev('export_success', now - 40_000, { format: 'mp4', width: 1920, height: 1080 }, 's1'),
    ],
  };
  const post = await fetch(`${baseUrl}/v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'SecretAgent/9.9',
      'X-Forwarded-For': '203.0.113.77',
    },
    body: JSON.stringify(batch),
  });
  assert.equal(post.status, 200);
  assert.equal(post.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await post.json(), { ok: true, accepted: 4, duplicates: 0 });

  // Повтор → дубли.
  const retry = await fetch(`${baseUrl}/v1/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch) });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { ok: true, accepted: 0, duplicates: 4 });

  // --- POST /v1/ratings ---
  const ratingRes = await fetch(`${baseUrl}/v1/ratings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SecretAgent/9.9' },
    body: JSON.stringify({
      installationId: id,
      rating: 5,
      review: '  Очень удобно!\r\n\x00Спасибо  ',
      version: '0.3.0',
      platform: 'linux',
      tz: 'Europe/Moscow',
      ts: now - 20_000,
    }),
  });
  assert.equal(ratingRes.status, 204);
  assert.equal(await ratingRes.text(), '');
  assert.equal(ratingRes.headers.get('access-control-allow-origin'), '*');

  // Файлы: только описанные поля, без IP/User-Agent.
  const eventsText = await fs.readFile(path.join(dir, 'events.jsonl'), 'utf8');
  const installsText = await fs.readFile(path.join(dir, 'installs.json'), 'utf8');
  const aggregatesText = await fs.readFile(path.join(dir, 'aggregates.json'), 'utf8');
  const ratingsText = await fs.readFile(path.join(dir, 'ratings.jsonl'), 'utf8');
  const allStored = eventsText + installsText + aggregatesText + ratingsText;
  assert.equal(eventsText.includes('private.mov'), false);
  assert.equal(eventsText.includes('filename'), false);
  for (const needle of ['203.0.113.77', 'SecretAgent', 'User-Agent', 'user-agent', 'X-Forwarded-For']) {
    assert.equal(allStored.includes(needle), false, `в данных не должно быть «${needle}»`);
  }
  const rawEvents = await readJsonl(path.join(dir, 'events.jsonl'));
  assert.equal(rawEvents.length, 4);
  assert.deepEqual(Object.keys(rawEvents[0]).sort(), ['installationId', 'name', 'props', 'sessionId', 'ts']);
  const ratings = await readJsonl(path.join(dir, 'ratings.jsonl'));
  assert.equal(ratings.length, 1);
  assert.equal(ratings[0].review, 'Очень удобно!\nСпасибо');
  assert.deepEqual(Object.keys(ratings[0]).sort(), ['installationId', 'platform', 'rating', 'review', 'ts', 'tz', 'version']);

  // Логи не содержат IP и User-Agent.
  const logText = logs.join('\n');
  assert.equal(logText.includes('203.0.113.77'), false);
  assert.equal(logText.includes('SecretAgent'), false);
  assert.equal(logText.includes('127.0.0.1'), false);
  assert.equal(logText.includes('POST /v1/events'), true);

  // Cookie не выставляются.
  assert.equal(post.headers.get('set-cookie'), null);
  assert.equal(ratingRes.headers.get('set-cookie'), null);
});

test('HTTP: валидация, битый JSON, лимит размера тела, 404/405', async (t) => {
  const { baseUrl, logs } = await startServer(t);
  const now = (await fetch(`${baseUrl}/api/overview`).then((r) => r.json())).period.to;
  const id = 'inst-http-errors';

  const postJson = (route, body, headers = {}) =>
    fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });

  // Битый JSON → 400.
  for (const broken of ['{bad json', '', '   ']) {
    const r = await postJson('/v1/events', broken);
    assert.equal(r.status, 400, `body=${JSON.stringify(broken)}`);
    const json = await r.json();
    assert.equal(json.ok, false);
    assert.equal(typeof json.error, 'string');
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
  }

  // Семантические ошибки → 400.
  const badBodies = [
    { installationId: '', events: [ev('motion_enabled', now)] },
    { installationId: id, events: [] },
    { installationId: id, events: [{ name: 'unknown_event', ts: now }] },
    { installationId: id, events: [{ name: 'motion_enabled', ts: now, filename: 'a.png' }] },
    { installationId: id, events: Array.from({ length: 51 }, () => ev('motion_enabled', now)) },
  ];
  for (const body of badBodies) {
    const r = await postJson('/v1/events', JSON.stringify(body));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).ok, false);
  }

  // Рейтинги: невалидные → 400, корректный → 204.
  for (const body of [
    { installationId: id, rating: 0 },
    { installationId: id, rating: 6 },
    { installationId: id, rating: '5' },
    { installationId: id, rating: 5, review: 'x'.repeat(2001) },
    { installationId: id, rating: 5, ip: '1.2.3.4' },
    {},
  ]) {
    const r = await postJson('/v1/ratings', JSON.stringify(body));
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.equal((await postJson('/v1/ratings', JSON.stringify({ installationId: id, rating: 1 }))).status, 204);

  // Слишком большое тело: 413 (Content-Length).
  const huge = JSON.stringify({ installationId: id, events: [ev('motion_enabled', now)], pad: 'x'.repeat(LIMITS.maxBodyBytes + 1024) });
  const tooBig = await postJson('/v1/events', huge);
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.headers.get('connection'), 'close');
  assert.equal((await tooBig.json()).ok, false);

  // Слишком большое тело без Content-Length (chunked) → 413.
  const chunk = 'x'.repeat(100 * 1024);
  const chunked = await postChunked(baseUrl, '/v1/events', [`{"pad":"`, chunk, chunk, chunk, `"}`]);
  assert.equal(chunked.status, 413);
  assert.equal(chunked.headers['access-control-allow-origin'], '*');

  // Тело на границе лимита (ровно 256 КБ) обрабатывается как обычный JSON.
  const prefix = `{"installationId":"${id}","events":[{"name":"motion_enabled","ts":${now}}],"pad":"`;
  const suffix = '"}';
  const padLength = LIMITS.maxBodyBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  const padded = prefix + 'x'.repeat(padLength) + suffix;
  assert.equal(Buffer.byteLength(padded), LIMITS.maxBodyBytes);
  const atLimit = await postJson('/v1/events', padded);
  // Лишнее поле pad → 400 (тело дочитано, лимит не превышен).
  assert.equal(atLimit.status, 400);

  // 404, 405.
  const notFound = await fetch(`${baseUrl}/nope`);
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${baseUrl}/api/overview/extra`)).status, 404);

  const wrongMethod = await fetch(`${baseUrl}/v1/events`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST, OPTIONS');
  assert.equal((await fetch(`${baseUrl}/v1/ratings`, { method: 'GET' })).status, 405);
  assert.equal((await fetch(`${baseUrl}/api/overview`, { method: 'POST', body: '{}' })).status, 405);
  assert.equal((await fetch(`${baseUrl}/health`, { method: 'POST' })).status, 405);

  // В логах нет тел запросов и персональных данных.
  const logText = logs.join('\n');
  assert.equal(logText.includes('xxxxx'), false);
  assert.equal(logText.includes('pad'), false);
});

test('HTTP: /api/overview за все периоды, статика и защита от обхода путей', async (t) => {
  const { baseUrl, clock } = await startServer(t);
  const now = clock.now;
  const id = 'inst-http-overview';

  await fetch(`${baseUrl}/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      installationId: id,
      events: [
        ev('app_open', now - 30_000, linuxAppOpen('0.3.0', { tz: 'Europe/Moscow' }), 's1'),
        ev('project_created', now - 25_000, { source: 'preset' }, 's1'),
        ev('preset_applied', now - 20_000, { preset: 'bento', count: 1 }, 's1'),
        ev('shape_used', now - 15_000, { shape: 'heart' }, 's1'),
        ev('motion_enabled', now - 10_000, {}, 's1'),
        ev('live_imported', now - 8_000, { source: 'ios' }, 's1'),
        ev('crop_used', now - 6_000, { fill: 'cover' }, 's1'),
        ev('feature_used', now - 4_000, { feature: 'keyframe' }, 's1'),
        ev('rating_shown', now - 3_000, {}, 's1'),
        ev('rating_dismissed', now - 2_000, {}, 's1'),
        ev('export_success', now - 1_000, { format: 'webm' }, 's1'),
        ev('session_end', now - 500, { durationSec: 30 }, 's1'),
      ],
    }),
  });
  await fetch(`${baseUrl}/v1/ratings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installationId: id, rating: 5, review: 'Класс', version: '0.3.0', platform: 'linux', tz: 'Europe/Moscow', ts: now - 1_000 }),
  });

  // По умолчанию — 30d.
  const def = await fetch(`${baseUrl}/api/overview`);
  assert.equal(def.status, 200);
  assert.equal(def.headers.get('access-control-allow-origin'), null);
  assert.equal(def.headers.get('cache-control'), 'no-store');
  const defJson = await def.json();
  assert.equal(defJson.period.id, '30d');
  assert.deepEqual(defJson.active, { now: 1, day: 1, week: 1, month: 1, activeInPeriod: 1, windowMinutes: 5 });
  assert.equal(defJson.audience.totalInstalls, 1);
  assert.equal(defJson.audience.newInstalls, 1);
  assert.equal(defJson.audience.returningInstalls, 0);
  assert.equal(defJson.usage.projectsCreated, 1);
  assert.equal(defJson.usage.exportsTotal, 1);
  assert.deepEqual(defJson.usage.exportsByFormat, { webm: 1 });
  assert.equal(defJson.usage.motionEnabled, 1);
  assert.equal(defJson.usage.liveImports, 1);
  assert.deepEqual(defJson.usage.featureUsage, { keyframe: 1 });
  assert.deepEqual(defJson.usage.presets, { bento: 1 });
  assert.deepEqual(defJson.usage.shapes, { heart: 1 });
  assert.equal(defJson.usage.cropUsed, 1);
  assert.equal(defJson.usage.ratingShown, 1);
  assert.equal(defJson.usage.ratingDismissed, 1);
  assert.equal(defJson.usage.sessions, 1);
  assert.equal(defJson.ratings.count, 1);
  assert.equal(defJson.ratings.average, 5);

  // Все периоды доступны и валидны.
  const expectedLengths = { '24h': 24, '7d': 8, '30d': 31, '90d': 91, '6m': 184, '1y': 366, all: 1 };
  for (const [period, len] of Object.entries(expectedLengths)) {
    const r = await fetch(`${baseUrl}/api/overview?period=${period}`);
    assert.equal(r.status, 200, period);
    const json = await r.json();
    assert.equal(json.period.id, period);
    assert.equal(json.generatedAt, new Date(now).toISOString());
    assert.equal(json.period.to, new Date(now).toISOString());
    // Для «all» начало периода — самая ранняя запись: день дневного агрегата (00:00 UTC).
    assert.equal(
      json.period.from,
      period === 'all'
        ? new Date(Date.UTC(2026, 5, 15, 0, 0, 0)).toISOString()
        : new Date(now - { '24h': 1, '7d': 7, '30d': 30, '90d': 90, '6m': 183, '1y': 365 }[period] * DAY_MS).toISOString(),
    );
    assert.ok(Array.isArray(json.timeseries));
    if (period !== 'all') assert.equal(json.timeseries.length, len, `точек в ${period}`);
    else {
      // «Всё время»: месячные бакеты, данные только в последнем (июнь 2026).
      assert.equal(json.timeseries.length, 1);
      assert.equal(json.timeseries[0].key, '2026-06');
      assert.equal(json.timeseries[0].activeInstalls, 1);
    }
    // Структура ответа.
    for (const key of ['generatedAt', 'period', 'active', 'audience', 'usage', 'platforms', 'versions', 'timezones', 'regions', 'ratings', 'timeseries', 'meta']) {
      assert.equal(Object.hasOwn(json, key), true, `${period}: нет поля ${key}`);
    }
    assert.equal(json.usage.events, 12, `${period}: события`);
    assert.equal(json.usage.exportsTotal, 1);
    assert.equal(json.ratings.count, 1);
    // 6m и 1y начинаются раньше 90-дневной границы сырых событий → агрегаты (приблизительно);
    // остальные периоды (включая all, т.к. данные молодые) считаются по сырым событиям.
    if (period === '6m' || period === '1y') {
      assert.equal(json.usage.approximate, true, period);
      assert.equal(json.usage.source, 'aggregates', period);
    } else {
      assert.equal(json.usage.approximate, false, period);
      assert.equal(json.usage.source, 'events', period);
    }
  }

  // Неизвестный период → 400.
  const bad = await fetch(`${baseUrl}/api/overview?period=2w`);
  assert.equal(bad.status, 400);
  const badJson = await bad.json();
  assert.equal(badJson.ok, false);
  assert.match(badJson.error, /Unknown period/);

  // --- статика ---
  const index = await fetch(`${baseUrl}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
  const html = await index.text();
  assert.match(html, /Collagen Command Center/);
  assert.match(html, /Анонимная статистика · без содержимого проектов/);
  assert.equal(/https?:\/\/(?!127\.0\.0\.1)/.test(html), false, 'никаких внешних CDN в HTML');

  for (const [file, type] of [
    ['/assets/app.js', /javascript/],
    ['/assets/styles.css', /text\/css/],
    ['/assets/logo.png', /image\/png/],
    ['/assets/fonts/manrope-cyrillic-wght-normal.woff2', /font\/woff2/],
  ]) {
    const r = await fetch(`${baseUrl}${file}`);
    assert.equal(r.status, 200, file);
    assert.match(r.headers.get('content-type'), type, file);
    assert.ok((await r.arrayBuffer()).byteLength > 100, file);
  }

  // CSS не тянет внешние ресурсы.
  const css = await (await fetch(`${baseUrl}/assets/styles.css`)).text();
  assert.equal(/https?:\/\//.test(css), false, 'CSS не должен ссылаться на внешние URL');

  // favicon.ico → 204.
  assert.equal((await fetch(`${baseUrl}/favicon.ico`)).status, 204);

  // Обход путей и странные имена → 404.
  for (const p of ['/assets/../server.mjs', '/assets/%2e%2e%2fserver.mjs', '/assets/..%2fserver.mjs', '/assets/fonts/../../server.mjs', '/assets/', '/assets/fonts/', '/assets/nope.js', '/server.mjs', '/lib.mjs', '/data/installs.json']) {
    const r = await fetch(`${baseUrl}${p}`);
    assert.equal(r.status, 404, `ожидался 404 для ${p}`);
  }
});

// ===========================================================================
// 6. seed.mjs (только ручной запуск)
// ===========================================================================

function runNode(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('seed.mjs: генерирует демо-данные, требует --reset для перезаписи', async (t) => {
  const dir = await makeTempDir(t, 'collagen-analytics-seed-');
  const env = { ANALYTICS_DATA_DIR: dir };

  const help = await runNode([SEED_SCRIPT, '--help'], env);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--reset/);

  const first = await runNode([SEED_SCRIPT, '--days', '20'], env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /Демо-данные/);

  const files = await fs.readdir(dir);
  for (const f of ['events.jsonl', 'ratings.jsonl', 'installs.json', 'aggregates.json', 'meta.json']) {
    assert.equal(files.includes(f), true, `нет файла ${f}`);
  }
  const events = await readJsonl(path.join(dir, 'events.jsonl'));
  const ratings = await readJsonl(path.join(dir, 'ratings.jsonl'));
  const installs = await readJson(path.join(dir, 'installs.json'));
  assert.ok(events.length > 200, `событий слишком мало: ${events.length}`);
  assert.ok(Object.keys(installs).length >= 10);
  assert.ok(ratings.length >= 5);
  // В событиях нет запрещённых полей.
  assert.equal(events.some((e) => Object.hasOwn(e.props, 'filename')), false);

  // Повторный запуск без --reset отказывается перезаписывать данные.
  const second = await runNode([SEED_SCRIPT], env);
  assert.equal(second.code, 1);
  assert.match(second.stderr, /--reset/);

  // С --reset перезаписывает и не падает.
  const third = await runNode([SEED_SCRIPT, '--days', '30', '--reset'], env);
  assert.equal(third.code, 0, third.stderr);

  // Overview по засеянным данным осмыслен: есть активные, экспорты, оценки, удержание.
  const clock = { now: Date.now() };
  const store = new AnalyticsStore({ dataDir: dir, now: () => clock.now, logger: silentLogger() });
  await store.init();
  const ov = await store.getOverview('30d');
  assert.ok(ov.audience.totalInstalls >= 10);
  assert.ok(ov.active.day > 0);
  assert.ok(ov.active.now > 0, 'после seed есть установки, активные прямо сейчас');
  assert.ok(ov.usage.projectsCreated > 0);
  assert.ok(ov.usage.exportsTotal > 0);
  assert.ok(ov.ratings.count > 0);
  assert.ok(ov.ratings.average >= 3 && ov.ratings.average <= 5);
  assert.ok(ov.timezones.length >= 3);
  assert.ok(Object.keys(ov.platforms).length >= 3);
  assert.ok(ov.audience.retention.d7.cohort > 0);
});
