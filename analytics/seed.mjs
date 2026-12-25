#!/usr/bin/env node
// Генератор демо-данных для Collagen Command Center.
// Запускается ТОЛЬКО вручную:
//   node analytics/seed.mjs            # если данных ещё нет
//   node analytics/seed.mjs --reset    # перезаписать данные демо-набором
//   node analytics/seed.mjs --days 45  # глубина демо-истории (7..89 дней, по умолчанию 60)
//
// Данные пишутся в analytics/data (или ANALYTICS_DATA_DIR) через тот же AnalyticsStore,
// что использует сервер, — события проходят обычную валидацию, дедупликацию и агрегацию.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AnalyticsStore, DAY_MS, MINUTE_MS, startOfUtcDay } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ANALYTICS_DATA_DIR ? path.resolve(process.env.ANALYTICS_DATA_DIR) : path.join(__dirname, 'data');
const DATA_FILES = ['events.jsonl', 'ratings.jsonl', 'installs.json', 'aggregates.json', 'meta.json'];

// ---------------------------------------------------------------------------
// Аргументы
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { reset: false, days: 60, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--reset' || arg === '-r') opts.reset = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--days' || arg === '-d') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 7) throw new Error('--days должен быть числом не меньше 7');
      opts.days = Math.min(89, Math.floor(n));
    } else if (arg.startsWith('--days=')) {
      const n = Number(arg.slice(7));
      if (!Number.isFinite(n) || n < 7) throw new Error('--days должен быть числом не меньше 7');
      opts.days = Math.min(89, Math.floor(n));
    } else {
      throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Collagen Command Center — демо-данные

  node analytics/seed.mjs [--reset] [--days N]

  --reset     перезаписать существующие данные демо-набором
  --days N    сколько дней истории сгенерировать (7..89, по умолчанию 60)
  --help      эта справка

  Данные: ${DATA_DIR}
  Переменная ANALYTICS_DATA_DIR переопределяет папку данных.`);
}

// ---------------------------------------------------------------------------
// Детерминированный PRNG
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rnd = mulberry32(20261225);
const int = (min, max) => min + Math.floor(rnd() * (max - min + 1));
const chance = (p) => rnd() < p;

function weighted(pairs) {
  const total = pairs.reduce((sum, [, w]) => sum + w, 0);
  let r = rnd() * total;
  for (const [value, w] of pairs) {
    r -= w;
    if (r <= 0) return value;
  }
  return pairs[pairs.length - 1][0];
}

function uuidFrom(seed) {
  const hex = crypto.createHash('sha256').update(`collagen-demo-install:${seed}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------
// Профили установок
// ---------------------------------------------------------------------------

// Версии в демо-истории: больше 25 дней назад — 0.1.0, последние 25 дней — 0.2.0 (текущая версия приложения).
function versionForDay(dayAgo) {
  return dayAgo > 25 ? '0.1.0' : '0.2.0';
}

const PROFILES = [
  { platform: 'linux', arch: 'x64', tz: 'Europe/Moscow', start: 58, activity: 0.86, online: true, rater: true },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Berlin', start: 56, activity: 0.46 },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Moscow', start: 52, activity: 0.42, churnAfter: 18 },
  { platform: 'windows', arch: 'x64', tz: 'Asia/Almaty', start: 50, activity: 0.5 },
  { platform: 'macos', arch: 'arm64', tz: 'America/New_York', start: 48, activity: 0.44, online: true, rater: true },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Moscow', start: 44, activity: 0.68, rater: true },
  { platform: 'linux', arch: 'arm64', tz: 'Europe/Moscow', start: 40, activity: 0.34, churnAfter: 12 },
  { platform: 'windows', arch: 'x64', tz: 'Europe/Berlin', start: 36, activity: 0.3, churnAfter: 5 },
  { platform: 'macos', arch: 'arm64', tz: 'Asia/Tokyo', start: 33, activity: 0.46 },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Belgrade', start: 28, activity: 0.56 },
  { platform: 'linux', arch: 'x64', tz: 'Asia/Yekaterinburg', start: 24, activity: 0.5, online: true },
  { platform: 'windows', arch: 'x64', tz: 'America/Los_Angeles', start: 20, activity: 0.38 },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Moscow', start: 17, activity: 0.62 },
  { platform: 'macos', arch: 'arm64', tz: 'Europe/London', start: 12, activity: 0.5 },
  { platform: 'linux', arch: 'x64', tz: 'UTC', start: 9, activity: 0.42, churnAfter: 2 },
  { platform: 'linux', arch: 'arm64', tz: 'Asia/Almaty', start: 6, activity: 0.56 },
  { platform: 'linux', arch: 'x64', tz: 'Europe/Moscow', start: 3, activity: 0.65 },
  { platform: 'macos', arch: 'arm64', tz: 'Europe/Moscow', start: 1, activity: 0.6 },
  { platform: 'windows', arch: 'x64', tz: 'Asia/Tokyo', start: 0, activity: 0.6 },
];

const PRESET_WEIGHTS = [
  ['auto', 0.07],
  ['grid', 0.17],
  ['bento', 0.2],
  ['hero', 0.1],
  ['mosaic', 0.09],
  ['stairs', 0.05],
  ['cinema', 0.06],
  ['strip', 0.04],
  ['organic', 0.035],
  ['columns', 0.05],
  ['tiles', 0.04],
  ['fan', 0.025],
  ['spotlight', 0.025],
  ['custom', 0.035],
];

const SHAPE_WEIGHTS = [
  ['rect', 0.16],
  ['round', 0.17],
  ['ellipse', 0.09],
  ['pill', 0.1],
  ['arch', 0.09],
  ['heart', 0.07],
  ['star', 0.06],
  ['blob', 0.07],
  ['diamond', 0.04],
  ['hexagon', 0.04],
  ['triangle', 0.04],
  ['leaf', 0.03],
  ['flower', 0.03],
  ['custom', 0.03],
];

const FEATURE_WEIGHTS = [
  ['rotate', 0.24],
  ['keyframe', 0.2],
  ['custom_preset', 0.13],
  ['shape_draw', 0.1],
  ['manual_layout', 0.14],
  ['video_clip', 0.1],
  ['background', 0.09],
];

const FORMAT_WEIGHTS = [
  ['png', 0.28],
  ['jpeg', 0.16],
  ['pdf', 0.1],
  ['mp4', 0.22],
  ['webm', 0.1],
  ['gif', 0.08],
  ['live', 0.06],
];

const EXPORT_SIZES = {
  png: [[1080, 1350], [1080, 1080], [1920, 1080], [2160, 2700]],
  jpeg: [[1080, 1350], [1920, 1080], [1620, 1080]],
  pdf: [[2480, 3508], [3508, 2480], [2160, 2700]],
  mp4: [[1920, 1080], [2560, 1440], [3840, 2160]],
  webm: [[1920, 1080], [2560, 1440]],
  gif: [[1080, 1080], [1280, 720]],
  live: [[1440, 1800], [1080, 1920]],
};

// ---------------------------------------------------------------------------
// Генерация событий
// ---------------------------------------------------------------------------

function randomActions(profile) {
  const actions = [];
  if (chance(0.86)) actions.push({ name: 'project_created', options: { source: weighted([['new', 0.5], ['import', 0.36], ['preset', 0.14]]) } });
  if (chance(0.2)) actions.push({ name: 'project_created', options: { source: 'import' } });
  if (chance(0.58)) actions.push({ name: 'preset_applied', options: { preset: weighted(PRESET_WEIGHTS), count: chance(0.28) ? 2 : 1 } });
  if (chance(0.48)) actions.push({ name: 'shape_used', options: { shape: weighted(SHAPE_WEIGHTS) } });
  if (chance(0.24)) actions.push({ name: 'crop_used', options: { fill: weighted([['cover', 0.7], ['contain', 0.2], ['stretch', 0.1]]) } });
  if (chance(0.16)) actions.push({ name: 'motion_enabled', options: {} });
  if (chance(0.5)) actions.push({ name: 'feature_used', options: { feature: weighted(FEATURE_WEIGHTS) } });
  if (chance(0.28)) {
    const format = weighted(FORMAT_WEIGHTS);
    const [width, height] = EXPORT_SIZES[format][int(0, EXPORT_SIZES[format].length - 1)];
    actions.push({ name: 'export_success', options: { format, width, height } });
  }
  if (chance(0.06)) actions.push({ name: 'live_imported', options: { source: weighted([['ios', 0.6], ['android', 0.4]]) } });
  if (profile.rater && chance(0.045)) {
    actions.push({ name: 'rating_shown', options: {} });
    if (chance(0.55)) actions.push({ name: 'rating_dismissed', options: {} });
  }
  return actions;
}

/**
 * Строит сессию: app_open → действия/хартбеты → session_end.
 * Все ts строго возрастают; session_end.ts ≤ notAfter (если задан).
 */
function buildSession({ profile, sessionId, startTs, durationSec, version, online = false, notAfter = null }) {
  const duration = Math.max(12, Math.floor(durationSec));
  const endTs = Math.min(startTs + duration * 1000, notAfter ?? Infinity);
  const actualDuration = Math.max(5, Math.floor((endTs - startTs) / 1000));
  const used = new Set([0, actualDuration]);
  const events = [];

  events.push({
    name: 'app_open',
    ts: startTs,
    sessionId,
    props: { version, platform: profile.platform, arch: profile.arch, tz: profile.tz },
  });

  // Действия внутри сессии (по одному в случайные секунды).
  const actions = randomActions(profile).slice(0, 10);
  const maxActions = Math.min(actions.length, Math.max(1, Math.floor(actualDuration / 8)));
  for (let i = 0; i < maxActions; i++) {
    const span = Math.max(2, actualDuration - 8);
    let t = 3 + Math.floor(rnd() * span);
    let guard = 0;
    while (used.has(t) && guard++ < 50) t = 3 + ((t - 1) % span);
    if (used.has(t)) continue;
    used.add(t);
    const action = actions[i];
    events.push({ name: action.name, ts: startTs + t * 1000, sessionId, props: action.options });
  }

  // Хартбеты: несколько раз за сессию, последний — почти в конце.
  const beatTimes = [];
  if (online) {
    beatTimes.push(Math.max(2, Math.floor(actualDuration / 2)), Math.max(3, actualDuration - 2));
  } else {
    let prev = 0;
    while (prev + 26 < actualDuration - 2) {
      prev += int(14, 30);
      if (prev < actualDuration - 2) beatTimes.push(prev);
    }
    const last = actualDuration - 2;
    if (beatTimes.length === 0 || last - beatTimes[beatTimes.length - 1] >= 10) beatTimes.push(last);
  }
  let prevBeat = 0;
  for (const t of beatTimes) {
    if (used.has(t)) continue;
    used.add(t);
    events.push({
      name: 'session_heartbeat',
      ts: startTs + t * 1000,
      sessionId,
      props: { activeSeconds: t - prevBeat },
    });
    prevBeat = t;
  }

  events.push({ name: 'session_end', ts: startTs + actualDuration * 1000, sessionId, props: { durationSec: actualDuration } });
  events.sort((a, b) => a.ts - b.ts);
  return events;
}

function generateInstallEvents(profile, index, startDays, now) {
  const installId = uuidFrom(index + 1);
  const todayStart = startOfUtcDay(now);
  const events = [];
  let sessionCounter = 0;

  for (let dayAgo = startDays; dayAgo >= 0; dayAgo--) {
    const age = startDays - dayAgo; // 0 — день установки
    if (profile.churnAfter !== undefined && age >= profile.churnAfter) continue;

    // Вероятность активности зависит от возраста установки.
    let p = profile.activity;
    if (age === 0) p = 1;
    else if (age <= 7) p = Math.min(0.95, p * 1.15);
    else if (age > 30) p = p * 0.72;
    if (dayAgo === 0 && (profile.online || startDays === 0 || age <= 1)) p = Math.max(p, 0.85);
    if (age > 0 && !chance(p)) continue;

    const dayStart = todayStart - dayAgo * DAY_MS;
    let windowStart;
    let windowEnd;
    if (dayAgo === 0) {
      windowEnd = now - 9 * MINUTE_MS;
      windowStart = Math.max(dayStart + 30_000, now - 13 * 60 * MINUTE_MS);
      if (windowEnd - windowStart < 15 * MINUTE_MS) continue;
    } else {
      windowStart = dayStart + 8 * 60 * MINUTE_MS;
      windowEnd = dayStart + 21 * 60 * MINUTE_MS;
    }

    const sessionCount = chance(0.22) ? 2 : 1;
    let cursor = windowStart + rnd() * Math.max(0, windowEnd - windowStart - 20 * MINUTE_MS);
    const version = versionForDay(dayAgo);

    for (let s = 0; s < sessionCount; s++) {
      const durationSec = int(75, 330);
      const endTs = cursor + durationSec * 1000;
      if (endTs > windowEnd) break;
      const sessionId = `s${String(index + 1).padStart(2, '0')}-d${String(dayAgo).padStart(2, '0')}-${sessionCounter++}`;
      events.push(...buildSession({ profile, sessionId, startTs: Math.floor(cursor), durationSec, version, notAfter: windowEnd }));
      cursor = endTs + int(25, 150) * MINUTE_MS;
      if (cursor + 90_000 > windowEnd) break;
    }
  }

  // «Онлайн сейчас»: сессия, закончившаяся несколько секунд назад.
  if (profile.online) {
    const durationSec = int(46, 66);
    const endTs = now - int(3, 9) * 1000;
    const startTs = endTs - durationSec * 1000;
    events.push(
      ...buildSession({
        profile,
        sessionId: `s${String(index + 1).padStart(2, '0')}-now`,
        startTs,
        durationSec,
        version: versionForDay(0),
        online: true,
        notAfter: endTs,
      }),
    );
  }

  // Страховка: никакие события не уходят в будущее.
  const safe = events.filter((e) => e.ts <= now - 500);
  safe.sort((a, b) => a.ts - b.ts);
  return { installId, events: safe };
}

// ---------------------------------------------------------------------------
// Оценки и отзывы
// ---------------------------------------------------------------------------

const RATINGS = [
  { install: 0, daysAgo: 50, rating: 5, review: 'Наконец-то коллаж, который умеет двигаться. Пресеты — огонь.' },
  { install: 1, daysAgo: 46, rating: 4, review: 'Удобно, но хочется больше форматов кадра.' },
  { install: 2, daysAgo: 38, rating: 3, review: 'На старой машине подтормаживает предпросмотр движения.' },
  { install: 3, daysAgo: 35, rating: 5, review: 'Экспорт в MP4 без лишних вопросов. Спасибо!' },
  { install: 5, daysAgo: 30, rating: 5, review: 'Пользуюсь каждый день для сторис. Bento и арка — топ.' },
  { install: 4, daysAgo: 27, rating: 4, review: 'Классная штука, но горячие клавиши пришлось искать в настройках.' },
  { install: 0, daysAgo: 21, rating: 5, review: 'Обновление с ключами кадрирования — именно то, чего не хватало.' },
  { install: 9, daysAgo: 17, rating: 4, review: 'Хочу больше шрифтов в интерфейсе, в остальном отлично.' },
  { install: 5, daysAgo: 14, rating: 5, review: '' },
  { install: 10, daysAgo: 10, rating: 4, review: 'GIF получается тяжёлым, но качество радует.' },
  { install: 12, daysAgo: 8, rating: 5, review: 'Новый экспорт Live Photo — волшебство. Работает с iPhone.' },
  { install: 8, daysAgo: 6, rating: 3, review: 'Иногда теряется зум при переключении ключей, но жить можно.' },
  { install: 0, daysAgo: 4, rating: 5, review: 'Лучшая студия коллажей, что я пробовал.' },
  { install: 13, daysAgo: 3, rating: 4, review: 'Симпатично и быстро. Жду экспорт в 4K для GIF.' },
  { install: 5, daysAgo: 1, rating: 5, review: 'Спасибо за пресет «Плёнка»!' },
  { install: 10, daysAgo: 0.3, rating: 5, review: '' },
];

function buildRatings(now, days, startDaysFor) {
  const out = [];
  for (const r of RATINGS) {
    if (r.daysAgo > days - 1) continue;
    if (Math.floor(r.daysAgo) > startDaysFor(r.install)) continue;
    const profile = PROFILES[r.install];
    const ts = Math.floor(now - r.daysAgo * DAY_MS - 3 * 60 * MINUTE_MS - (r.rating * 37_000 + r.install * 1000));
    out.push({
      installationId: uuidFrom(r.install + 1),
      rating: r.rating,
      review: r.review,
      version: versionForDay(Math.floor(r.daysAgo)),
      platform: profile.platform,
      tz: profile.tz,
      ts: Math.min(ts, now - 60_000),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Основной сценарий
// ---------------------------------------------------------------------------

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Ошибка: ${err.message}`);
    process.exit(1);
  }
  if (opts.help) {
    printHelp();
    return;
  }

  // Проверяем, есть ли уже данные.
  let hasData = false;
  for (const name of DATA_FILES) {
    try {
      const st = await fs.stat(path.join(DATA_DIR, name));
      if (st.size > 0) {
        hasData = true;
        break;
      }
    } catch {
      /* файла нет */
    }
  }
  if (hasData && !opts.reset) {
    console.error(`В ${DATA_DIR} уже есть данные аналитики.`);
    console.error('Чтобы перезаписать их демо-набором, запустите: node analytics/seed.mjs --reset');
    process.exit(1);
  }

  if (opts.reset) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const entries = await fs.readdir(DATA_DIR);
    for (const name of entries) {
      if (DATA_FILES.includes(name) || /\.(tmp|corrupt-\d+)$/.test(name)) {
        await fs.rm(path.join(DATA_DIR, name), { force: true });
      }
    }
  }

  const now = Date.now();
  const logger = { info() {}, warn: console.warn, error: console.error };
  const store = new AnalyticsStore({ dataDir: DATA_DIR, now: () => Date.now(), logger });
  await store.init();

  // Масштабируем давность установок под запрошенную глубину истории (по умолчанию 60 дней — без изменений).
  const maxProfileStart = Math.max(...PROFILES.map((p) => p.start));
  const scale = Math.min(1, (opts.days - 1) / maxProfileStart);
  const startDaysFor = (index) => Math.round(PROFILES[index].start * scale);

  // 1. События по установкам (каждая установка — хронологически, батчами ≤ 50).
  let totalEvents = 0;
  let totalBatches = 0;
  for (let i = 0; i < PROFILES.length; i++) {
    const { installId, events } = generateInstallEvents(PROFILES[i], i, startDaysFor(i), now);
    for (let start = 0; start < events.length; start += 50) {
      const batch = events.slice(start, start + 50).map((e) => ({
        name: e.name,
        ts: e.ts,
        sessionId: e.sessionId,
        props: e.props,
      }));
      const result = await store.ingestBatch({ installationId: installId, events: batch }, Date.now());
      totalEvents += result.accepted;
      totalBatches += 1;
    }
  }

  // 2. Оценки и отзывы.
  const ratings = buildRatings(now, opts.days, startDaysFor);
  for (const r of ratings) await store.ingestRating(r, Date.now());

  await store.flush();

  const installsCount = Object.keys(store.installs).length;
  console.log('');
  console.log('  Демо-данные для Collagen Command Center готовы');
  console.log(`  Папка:      ${DATA_DIR}`);
  console.log(`  Установок:  ${installsCount}`);
  console.log(`  Событий:    ${totalEvents} (батчей: ${totalBatches})`);
  console.log(`  Оценок:     ${ratings.length}`);
  console.log(`  История:    ${opts.days} дн.`);
  console.log('');
  console.log('  Запустите панель:  ANALYTICS_PORT=8788 node analytics/server.mjs');
  console.log('  Откройте:          http://127.0.0.1:8788/');
  console.log('');
}

main().catch((err) => {
  console.error(`Не удалось сгенерировать демо-данные: ${err?.stack || err}`);
  process.exit(1);
});
