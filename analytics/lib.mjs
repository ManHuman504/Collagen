// Collagen Command Center — ядро аналитики: валидация, хранилище, агрегаты, overview.
// Только встроенные модули Node.js 22. Никаких внешних сервисов и телеметрии.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Константы
// ---------------------------------------------------------------------------

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const RAW_RETENTION_DAYS = 90;
export const AGGREGATES_RETENTION_DAYS = 730; // 24 месяца
export const INSTALLS_RETENTION_DAYS = 730; // 24 месяца без активности
export const RATINGS_RETENTION_DAYS = 730; // 24 месяца

export const ACTIVE_NOW_WINDOW_MS = 5 * MINUTE_MS;
export const SESSION_GAP_MS = 30 * MINUTE_MS;
export const MIN_VALID_TS = Date.UTC(2020, 0, 1);
export const MAX_FUTURE_SKEW_MS = 10 * MINUTE_MS;

export const LIMITS = {
  maxBodyBytes: 256 * 1024,
  maxBatchEvents: 50,
  maxPropsKeys: 64,
  maxIdLength: 64,
  maxReviewLength: 2000,
};

export const PERIODS = [
  { id: '24h', label: '24 часа', durationMs: DAY_MS },
  { id: '7d', label: '7 дней', durationMs: 7 * DAY_MS },
  { id: '30d', label: '30 дней', durationMs: 30 * DAY_MS },
  { id: '90d', label: '90 дней', durationMs: 90 * DAY_MS },
  { id: '6m', label: '6 месяцев', durationMs: 183 * DAY_MS },
  { id: '1y', label: 'год', durationMs: 365 * DAY_MS },
  { id: 'all', label: 'всё время', durationMs: null },
];
export const DEFAULT_PERIOD = '30d';
export const PERIOD_IDS = PERIODS.map((p) => p.id);

const MAX_FINGERPRINTS = 50_000;
const FINGERPRINTS_REBUILT_ON_START = 5_000;

// ---------------------------------------------------------------------------
// Ошибки
// ---------------------------------------------------------------------------

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

// ---------------------------------------------------------------------------
// Валидация и санитизация
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
// Служебные ключи объектов: не допускаем их в идентификаторах, чтобы не было prototype pollution.
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const SLUG_RE = /^[a-z0-9_-]{1,32}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;
const TZ_RE = /^[A-Za-z0-9_+./-]{1,64}$/;
const FEATURE_RE = /^[a-z0-9_.:-]{1,48}$/;
const PRESET_RE = /^[a-z0-9_-]{1,48}$/;

// Управляющие и невидимые символы (C0/C1, zero-width, bidi-переопределения, BOM).
const CONTROL_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripControlChars(value) {
  return value.replace(CONTROL_CHARS_RE, '');
}

/**
 * Чистит строку: убирает управляющие символы, обрезает пробелы и длину.
 * Возвращает null, если строка пустая или не проходит шаблон.
 */
function cleanText(value, max, { lower = false, pattern = null } = {}) {
  if (typeof value !== 'string') return null;
  let s = stripControlChars(value).trim();
  if (lower) s = s.toLowerCase();
  if (!s) return null;
  if (s.length > max) s = s.slice(0, max).trim();
  if (!s) return null;
  if (pattern && !pattern.test(s)) return null;
  return s;
}

function cleanEnum(value, values) {
  if (typeof value !== 'string') return null;
  const s = stripControlChars(value).trim().toLowerCase();
  return values.includes(s) ? s : null;
}

function cleanNumber(value, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  let n = integer ? Math.floor(value) : value;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

const EXPORT_FORMATS = ['png', 'jpeg', 'pdf', 'mp4', 'webm', 'gif', 'live'];
const PROJECT_SOURCES = ['new', 'import', 'preset'];
const LIVE_SOURCES = ['ios', 'android'];

const PROP_SPECS = {
  version: { type: 'string', max: 32, pattern: VERSION_RE },
  platform: { type: 'string', max: 32, pattern: SLUG_RE, lower: true },
  arch: { type: 'string', max: 32, pattern: SLUG_RE, lower: true },
  tz: { type: 'string', max: 64, pattern: TZ_RE },
  activeSeconds: { type: 'number', min: 0, max: 86_400 },
  lastChunkSeconds: { type: 'number', min: 0, max: 86_400 },
  durationSec: { type: 'number', min: 0, max: 31 * 86_400 },
  projectSource: { type: 'enum', values: PROJECT_SOURCES },
  liveSource: { type: 'enum', values: LIVE_SOURCES },
  preset: { type: 'string', max: 48, pattern: PRESET_RE, lower: true },
  count: { type: 'number', min: 1, max: 1000, integer: true },
  shape: { type: 'string', max: 32, pattern: SLUG_RE, lower: true },
  fill: { type: 'string', max: 32, pattern: SLUG_RE, lower: true },
  format: { type: 'enum', values: EXPORT_FORMATS },
  width: { type: 'number', min: 1, max: 100_000, integer: true },
  height: { type: 'number', min: 1, max: 100_000, integer: true },
  feature: { type: 'string', max: 48, pattern: FEATURE_RE, lower: true },
};

/** Схема разрешённых props для каждого события: только эти ключи сохраняются. */
export const EVENT_SCHEMAS = {
  app_open: { version: PROP_SPECS.version, platform: PROP_SPECS.platform, arch: PROP_SPECS.arch, tz: PROP_SPECS.tz },
  session_heartbeat: { activeSeconds: PROP_SPECS.activeSeconds, durationSec: PROP_SPECS.durationSec },
  session_end: { durationSec: PROP_SPECS.durationSec, lastChunkSeconds: PROP_SPECS.lastChunkSeconds },
  project_created: { source: PROP_SPECS.projectSource },
  preset_applied: { preset: PROP_SPECS.preset, count: PROP_SPECS.count },
  shape_used: { shape: PROP_SPECS.shape },
  crop_used: { fill: PROP_SPECS.fill },
  motion_enabled: {},
  export_success: { format: PROP_SPECS.format, width: PROP_SPECS.width, height: PROP_SPECS.height },
  live_imported: { source: PROP_SPECS.liveSource },
  rating_shown: {},
  rating_dismissed: {},
  feature_used: { feature: PROP_SPECS.feature },
  app_close: { durationSec: PROP_SPECS.durationSec, lastChunkSeconds: PROP_SPECS.lastChunkSeconds },
};

export const EVENT_NAMES = Object.keys(EVENT_SCHEMAS);

function sanitizePropValue(spec, value) {
  switch (spec.type) {
    case 'string':
      return cleanText(value, spec.max, { lower: spec.lower, pattern: spec.pattern });
    case 'enum':
      return cleanEnum(value, spec.values);
    case 'number':
      return cleanNumber(value, spec);
    default:
      return null;
  }
}

/**
 * Оставляет только описанные для события props.
 * Неизвестные ключи отбрасываются; вложенные объекты/массивы — ошибка 400.
 */
export function sanitizeProps(name, rawProps, where = 'props') {
  const schema = EVENT_SCHEMAS[name];
  if (!schema) throw new ValidationError(`${where}: unknown event "${name}"`);
  if (rawProps === undefined || rawProps === null) return {};
  if (!isPlainObject(rawProps)) throw new ValidationError(`${where}: props must be an object`);
  const keys = Object.keys(rawProps);
  if (keys.length > LIMITS.maxPropsKeys) {
    throw new ValidationError(`${where}: props must have at most ${LIMITS.maxPropsKeys} keys`);
  }
  for (const key of keys) {
    const value = rawProps[key];
    if (value === null || value === undefined) continue;
    const t = typeof value;
    if (t !== 'string' && t !== 'number' && t !== 'boolean') {
      throw new ValidationError(`${where}: props must be a flat object of primitives (bad value for "${key}")`);
    }
    if (key.length > 64) {
      throw new ValidationError(`${where}: prop key "${key.slice(0, 24)}…" is too long`);
    }
  }
  const out = {};
  for (const [key, spec] of Object.entries(schema)) {
    if (!Object.hasOwn(rawProps, key)) continue;
    const clean = sanitizePropValue(spec, rawProps[key]);
    if (clean !== null) out[key] = clean;
  }
  return out;
}

export function validateInstallationId(value, field = 'installationId') {
  if (typeof value !== 'string' || !ID_RE.test(value) || RESERVED_KEYS.has(value)) {
    throw new ValidationError(`${field} must be a non-empty string of 1..${LIMITS.maxIdLength} chars [A-Za-z0-9._:-]`);
  }
  return value;
}

export function validateTs(value, now, field = 'ts', { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return now;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`${field} must be a finite number (ms since epoch)`);
  }
  const ts = Math.floor(value);
  if (ts < MIN_VALID_TS) throw new ValidationError(`${field} is too old`);
  if (ts > now + MAX_FUTURE_SKEW_MS) throw new ValidationError(`${field} is too far in the future`);
  return ts;
}

function validateEvent(raw, index, now) {
  const where = `events[${index}]`;
  if (!isPlainObject(raw)) throw new ValidationError(`${where} must be an object`);
  for (const key of Object.keys(raw)) {
    if (key !== 'name' && key !== 'ts' && key !== 'sessionId' && key !== 'props') {
      throw new ValidationError(`${where}: unexpected field "${key}"`);
    }
  }
  if (typeof raw.name !== 'string' || !Object.hasOwn(EVENT_SCHEMAS, raw.name)) {
    throw new ValidationError(`${where}: unknown event name (allowed: ${EVENT_NAMES.join(', ')})`);
  }
  const ts = validateTs(raw.ts, now, `${where}.ts`);
  let sessionId = null;
  if (raw.sessionId !== undefined && raw.sessionId !== null && raw.sessionId !== '') {
    if (typeof raw.sessionId !== 'string' || !ID_RE.test(raw.sessionId) || RESERVED_KEYS.has(raw.sessionId)) {
      throw new ValidationError(`${where}.sessionId must be a string of 1..${LIMITS.maxIdLength} chars [A-Za-z0-9._:-]`);
    }
    sessionId = raw.sessionId;
  }
  const props = sanitizeProps(raw.name, raw.props, `${where}.props`);
  return { name: raw.name, ts, sessionId, props };
}

/** Валидирует батч POST /v1/events. Бросает ValidationError (400) при любой проблеме. */
export function validateBatch(payload, now = Date.now()) {
  if (!isPlainObject(payload)) throw new ValidationError('body must be a JSON object');
  for (const key of Object.keys(payload)) {
    if (key !== 'installationId' && key !== 'events') {
      throw new ValidationError(`unexpected field "${key}"`);
    }
  }
  const installationId = validateInstallationId(payload.installationId);
  if (!Array.isArray(payload.events)) throw new ValidationError('events must be an array');
  if (payload.events.length === 0) throw new ValidationError('events must not be empty');
  if (payload.events.length > LIMITS.maxBatchEvents) {
    throw new ValidationError(`events must contain at most ${LIMITS.maxBatchEvents} items`);
  }
  const events = payload.events.map((ev, i) => validateEvent(ev, i, now));
  return { installationId, events };
}

/** Очищает отзыв от управляющих символов; переносы строк сохраняются (CRLF → LF). */
export function sanitizeReview(input) {
  return String(input)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

const RATING_KEYS = new Set(['installationId', 'rating', 'review', 'version', 'platform', 'tz', 'ts']);

/** Валидирует тело POST /v1/ratings. */
export function validateRating(payload, now = Date.now()) {
  if (!isPlainObject(payload)) throw new ValidationError('body must be a JSON object');
  for (const key of Object.keys(payload)) {
    if (!RATING_KEYS.has(key)) throw new ValidationError(`unexpected field "${key}"`);
  }
  const installationId = validateInstallationId(payload.installationId);
  if (!Number.isInteger(payload.rating) || payload.rating < 1 || payload.rating > 5) {
    throw new ValidationError('rating must be an integer from 1 to 5');
  }
  let review = '';
  if (payload.review !== undefined && payload.review !== null) {
    if (typeof payload.review !== 'string') throw new ValidationError('review must be a string');
    review = sanitizeReview(payload.review);
    if (review.length > LIMITS.maxReviewLength) {
      throw new ValidationError(`review must be at most ${LIMITS.maxReviewLength} characters`);
    }
  }
  const optionalText = (value, field, max, opts) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
    return cleanText(value, max, opts);
  };
  const version = optionalText(payload.version, 'version', 32, { pattern: VERSION_RE });
  const platform = optionalText(payload.platform, 'platform', 32, { pattern: SLUG_RE, lower: true });
  const tz = optionalText(payload.tz, 'tz', 64, { pattern: TZ_RE });
  const ts = validateTs(payload.ts, now, 'ts', { optional: true });
  return { ts, rating: payload.rating, review, installationId, version, platform, tz };
}

// ---------------------------------------------------------------------------
// Время и бакеты
// ---------------------------------------------------------------------------

export function utcDayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

export function utcMonthKey(ts) {
  return new Date(ts).toISOString().slice(0, 7);
}

export function startOfUtcDay(ts) {
  return Math.floor(ts / DAY_MS) * DAY_MS;
}

export function startOfUtcHour(ts) {
  return Math.floor(ts / HOUR_MS) * HOUR_MS;
}

export function startOfUtcMonth(ts) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function nonNeg(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------------------
// Дневные агрегаты
// ---------------------------------------------------------------------------

const DAY_NUM_FIELDS = [
  'events',
  'appOpens',
  'sessions',
  'activeSeconds',
  'newInstalls',
  'projectsCreated',
  'presetApplied',
  'cropUsed',
  'motionEnabled',
  'exportsTotal',
  'liveImports',
  'ratingShown',
  'ratingDismissed',
];

const DAY_MAP_FIELDS = [
  'projectSources',
  'presets',
  'shapes',
  'cropFills',
  'exports',
  'liveImportsBySource',
  'featureUsage',
];

export function createDayBucket() {
  const bucket = {};
  for (const f of DAY_NUM_FIELDS) bucket[f] = 0;
  for (const f of DAY_MAP_FIELDS) bucket[f] = {};
  return bucket;
}

function bump(map, key, amount = 1) {
  if (!key) return;
  map[key] = (map[key] || 0) + amount;
}

export function normalizeDayBucket(raw) {
  const bucket = createDayBucket();
  if (!isPlainObject(raw)) return bucket;
  for (const f of DAY_NUM_FIELDS) bucket[f] = nonNeg(raw[f]);
  for (const f of DAY_MAP_FIELDS) {
    const src = raw[f];
    if (!isPlainObject(src)) continue;
    for (const [key, value] of Object.entries(src)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) bucket[f][String(key)] = n;
    }
  }
  return bucket;
}

function mergeBucket(target, src) {
  if (!src) return target;
  for (const f of DAY_NUM_FIELDS) {
    if (f === 'activeSeconds') target[f] = round3(target[f] + nonNeg(src[f]));
    else target[f] += nonNeg(src[f]);
  }
  for (const f of DAY_MAP_FIELDS) {
    const map = src[f];
    if (!isPlainObject(map)) continue;
    for (const [key, value] of Object.entries(map)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) bump(target[f], key, n);
    }
  }
  return target;
}

/**
 * Прирост активного времени из события:
 * session_heartbeat — activeSeconds (или durationSec, если activeSeconds нет);
 * session_end / app_close — последний неучтённый кусок lastChunkSeconds (если клиент его шлёт).
 */
export function activeSecondsIncrement(ev) {
  const p = ev.props || {};
  let inc = 0;
  if (ev.name === 'session_heartbeat') inc = p.activeSeconds ?? p.durationSec ?? 0;
  else if (ev.name === 'session_end' || ev.name === 'app_close') inc = p.lastChunkSeconds ?? 0;
  return Math.max(0, Number(inc) || 0);
}

/** Учитывает одно (уже провалидированное) событие в дневном/периодном бакете. */
export function accumulateEvent(bucket, ev) {
  bucket.events += 1;
  const p = ev.props || {};
  const activeInc = activeSecondsIncrement(ev);
  if (activeInc > 0) bucket.activeSeconds = round3(bucket.activeSeconds + activeInc);
  switch (ev.name) {
    case 'app_open':
      bucket.appOpens += 1;
      break;
    case 'session_heartbeat':
      break;
    case 'project_created':
      bucket.projectsCreated += 1;
      bump(bucket.projectSources, p.source || 'unknown');
      break;
    case 'preset_applied': {
      const n = Number.isFinite(p.count) && p.count > 0 ? p.count : 1;
      bucket.presetApplied += n;
      bump(bucket.presets, p.preset || 'unknown', n);
      break;
    }
    case 'shape_used':
      bump(bucket.shapes, p.shape || 'unknown');
      break;
    case 'crop_used':
      bucket.cropUsed += 1;
      bump(bucket.cropFills, p.fill || 'unknown');
      break;
    case 'motion_enabled':
      bucket.motionEnabled += 1;
      break;
    case 'export_success':
      bucket.exportsTotal += 1;
      bump(bucket.exports, p.format || 'unknown');
      break;
    case 'live_imported':
      bucket.liveImports += 1;
      bump(bucket.liveImportsBySource, p.source || 'unknown');
      break;
    case 'feature_used':
      bump(bucket.featureUsage, p.feature || 'unknown');
      break;
    case 'rating_shown':
      bucket.ratingShown += 1;
      break;
    case 'rating_dismissed':
      bucket.ratingDismissed += 1;
      break;
    default:
      break;
  }
  return bucket;
}

export function serializeDayBucket(bucket) {
  return JSON.parse(JSON.stringify(bucket));
}

// ---------------------------------------------------------------------------
// Сессии, ретеншн, география
// ---------------------------------------------------------------------------

/**
 * Правило старта новой сессии установки.
 * state: { lastSessionId, lastWasEnd } | null; prevLastSeen: null для новой установки.
 */
export function startsNewSession(state, prevLastSeen, ev) {
  if (prevLastSeen === null || prevLastSeen === undefined) return true;
  if (ev.ts - prevLastSeen > SESSION_GAP_MS) return true;
  if (state?.lastWasEnd) return true;
  if (ev.sessionId && state?.lastSessionId && ev.sessionId !== state.lastSessionId) return true;
  return false;
}

/** Пересчитывает моменты старта сессий по сырым событиям (для точных периодов и часовых графиков). */
export function computeSessionStarts(rawEvents) {
  const byInstall = new Map();
  rawEvents.forEach((ev, idx) => {
    if (!ev || typeof ev.ts !== 'number' || typeof ev.installationId !== 'string') return;
    let arr = byInstall.get(ev.installationId);
    if (!arr) {
      arr = [];
      byInstall.set(ev.installationId, arr);
    }
    arr.push({ ev, idx });
  });
  const starts = [];
  for (const arr of byInstall.values()) {
    arr.sort((a, b) => a.ev.ts - b.ev.ts || a.idx - b.idx);
    let state = null;
    let prevTs = null;
    for (const { ev } of arr) {
      const isNew = startsNewSession(state, prevTs, ev);
      const isEnd = ev.name === 'session_end' || ev.name === 'app_close';
      let lastSessionId = state?.lastSessionId ?? null;
      if (isNew) lastSessionId = ev.sessionId ?? null;
      else if (ev.sessionId) lastSessionId = ev.sessionId;
      state = { lastSessionId, lastWasEnd: isEnd };
      prevTs = prevTs === null ? ev.ts : Math.max(prevTs, ev.ts);
      if (isNew) starts.push(ev.ts);
    }
  }
  starts.sort((a, b) => a - b);
  return starts;
}

export function fingerprintEvent(installationId, ev) {
  const props = ev.props || {};
  const pairs = Object.keys(props)
    .sort()
    .map((k) => [k, props[k]]);
  return crypto
    .createHash('sha1')
    .update(JSON.stringify([installationId, ev.name, ev.ts, ev.sessionId ?? null, pairs]))
    .digest('hex');
}

export const REGION_LABELS = {
  'Europe/Moscow': 'Москва (Europe/Moscow)',
  Europe: 'Европа (кроме Москвы)',
  Asia: 'Азия',
  America: 'Америка',
  Africa: 'Африка',
  Oceania: 'Океания',
  Other: 'Другое / неизвестно',
};

/** Приблизительный регион по часовому поясу (страна/город не определяются). */
export function regionOf(tz) {
  if (typeof tz !== 'string' || !tz) return 'Other';
  if (tz === 'Europe/Moscow') return 'Europe/Moscow';
  if (tz.startsWith('Europe/')) return 'Europe';
  if (tz.startsWith('Asia/')) return 'Asia';
  if (tz.startsWith('America/')) return 'America';
  if (tz.startsWith('Africa/')) return 'Africa';
  if (tz.startsWith('Australia/') || tz.startsWith('Pacific/')) return 'Oceania';
  return 'Other';
}

/**
 * Простое оценочное удержание: доля установок из когорты (firstSeen в окне периода,
 * сдвинутом на k дней назад), у которых была активность через k дней или позже (lastSeen).
 */
export function computeRetention(installs, from, to, kDays) {
  const span = kDays * DAY_MS;
  const cohortStart = from - span;
  const cohortEnd = to - span;
  let cohort = 0;
  let retained = 0;
  for (const inst of installs) {
    if (inst.firstSeen >= cohortStart && inst.firstSeen <= cohortEnd) {
      cohort += 1;
      if (inst.lastSeen >= inst.firstSeen + span) retained += 1;
    }
  }
  if (cohort === 0) return { rate: null, retained: 0, cohort: 0 };
  return { rate: Math.round((retained / cohort) * 1000) / 1000, retained, cohort };
}

// ---------------------------------------------------------------------------
// Файловые помощники
// ---------------------------------------------------------------------------

let tmpSeq = 0;

async function writeFileAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    await fs.writeFile(tmp, data, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, filePath);
  } catch (err) {
    try {
      await fs.unlink(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

async function readJsonRecords(filePath) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // битую строку пропускаем — остальные записи важнее
    }
  }
  return out;
}

function serializeJsonLines(records) {
  return records.length ? records.map((r) => JSON.stringify(r)).join('\n') + '\n' : '';
}

async function loadJsonObject(filePath, logger) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const parsed = JSON.parse(text);
    if (isPlainObject(parsed)) return parsed;
    throw new Error('not a JSON object');
  } catch {
    const backup = `${filePath}.corrupt-${Date.now()}`;
    try {
      await fs.rename(filePath, backup);
      logger?.warn?.(`[analytics] Повреждённый файл ${path.basename(filePath)} сохранён как ${path.basename(backup)}`);
    } catch {
      /* ignore */
    }
    return null;
  }
}

function normalizeInstall(raw) {
  if (!isPlainObject(raw)) return null;
  const firstSeen = Number(raw.firstSeen);
  const lastSeen = Number(raw.lastSeen);
  if (!Number.isFinite(firstSeen) || !Number.isFinite(lastSeen)) return null;
  const text = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  return {
    firstSeen,
    lastSeen,
    version: text(raw.version, 32),
    platform: text(raw.platform, 32),
    arch: text(raw.arch, 32),
    tz: text(raw.tz, 64),
    sessions: nonNeg(raw.sessions),
    activeSeconds: round3(nonNeg(raw.activeSeconds)),
  };
}

function normalizeRatingRecord(raw) {
  if (!isPlainObject(raw)) return null;
  if (!Number.isInteger(raw.rating) || raw.rating < 1 || raw.rating > 5) return null;
  if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts)) return null;
  if (typeof raw.installationId !== 'string' || !raw.installationId || !ID_RE.test(raw.installationId) || RESERVED_KEYS.has(raw.installationId)) return null;
  const text = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  return {
    ts: raw.ts,
    rating: raw.rating,
    review: typeof raw.review === 'string' ? raw.review.slice(0, LIMITS.maxReviewLength) : '',
    installationId: raw.installationId,
    version: text(raw.version, 32),
    platform: text(raw.platform, 32),
    tz: text(raw.tz, 64),
  };
}

function sortCounts(map) {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const out = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}

const RU_SHORT_MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// Хранилище
// ---------------------------------------------------------------------------

export class AnalyticsStore {
  constructor({ dataDir, now = () => Date.now(), logger = console } = {}) {
    if (!dataDir) throw new Error('dataDir is required');
    this.dataDir = path.resolve(dataDir);
    this.eventsPath = path.join(this.dataDir, 'events.jsonl');
    this.ratingsPath = path.join(this.dataDir, 'ratings.jsonl');
    this.installsPath = path.join(this.dataDir, 'installs.json');
    this.aggregatesPath = path.join(this.dataDir, 'aggregates.json');
    this.metaPath = path.join(this.dataDir, 'meta.json');
    this.now = now;
    this.logger = logger;

    /** @type {Record<string, any>} */
    this.installs = Object.create(null);
    /** @type {Record<string, any>} */
    this.aggregates = Object.create(null);
    this.meta = { rawStart: 0, lastPruneAt: 0 };

    this.sessionState = new Map();
    this.fingerprints = new Map();
    this._queue = Promise.resolve();
    this._initialized = false;
  }

  // --- инициализация --------------------------------------------------------

  async _ensureDataDir() {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      await fs.chmod(this.dataDir, 0o700);
    } catch {
      /* не критично, если каталогом управляет systemd/контейнер */
    }
  }

  async init() {
    if (this._initialized) return;
    const now = this.now();
    await this._ensureDataDir();

    const installsRaw = await loadJsonObject(this.installsPath, this.logger);
    if (installsRaw) {
      for (const [id, raw] of Object.entries(installsRaw)) {
        if (!ID_RE.test(id) || RESERVED_KEYS.has(id)) continue;
        const inst = normalizeInstall(raw);
        if (inst) this.installs[id] = inst;
      }
    }
    const aggregatesRaw = await loadJsonObject(this.aggregatesPath, this.logger);
    if (aggregatesRaw) {
      for (const [day, raw] of Object.entries(aggregatesRaw)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) this.aggregates[day] = normalizeDayBucket(raw);
      }
    }
    const metaRaw = await loadJsonObject(this.metaPath, this.logger);
    if (metaRaw) {
      this.meta.rawStart = Number.isFinite(Number(metaRaw.rawStart)) ? Number(metaRaw.rawStart) : 0;
      this.meta.lastPruneAt = Number.isFinite(Number(metaRaw.lastPruneAt)) ? Number(metaRaw.lastPruneAt) : 0;
    }
    this._initialized = true;
    await this.prune(now);
  }

  // --- очередь записи -------------------------------------------------------

  _enqueue(fn) {
    const run = this._queue.then(fn);
    this._queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Дожидается завершения всех поставленных в очередь операций записи. */
  async flush() {
    await this._queue;
  }

  _rememberFingerprint(fp) {
    this.fingerprints.set(fp, 1);
    while (this.fingerprints.size > MAX_FINGERPRINTS) {
      const oldest = this.fingerprints.keys().next().value;
      this.fingerprints.delete(oldest);
    }
  }

  async _persistAll() {
    await this._ensureDataDir();
    await writeFileAtomic(this.installsPath, JSON.stringify(this.installs));
    await writeFileAtomic(this.aggregatesPath, JSON.stringify(this.aggregates));
    await writeFileAtomic(this.metaPath, JSON.stringify(this.meta));
  }

  // --- приём событий --------------------------------------------------------

  /**
   * POST /v1/events. Валидирует, отбрасывает точные дубли (повторный батч),
   * обновляет реестр установок и дневные агрегаты, дописывает сырые события.
   */
  async ingestBatch(payload, now = this.now()) {
    const { installationId, events } = validateBatch(payload, now);
    return this._enqueue(() => this._ingestBatchLocked(installationId, events));
  }

  async _ingestBatchLocked(installationId, events) {
    const snapshot = {
      installs: Object.assign(Object.create(null), structuredClone(this.installs)),
      aggregates: Object.assign(Object.create(null), structuredClone(this.aggregates)),
      meta: structuredClone(this.meta),
      sessionState: new Map([...this.sessionState].map(([k, v]) => [k, { ...v }])),
      fingerprints: new Map(this.fingerprints),
    };
    try {
      const lines = [];
      let accepted = 0;
      let duplicates = 0;
      for (const ev of events) {
        const fp = fingerprintEvent(installationId, ev);
        if (this.fingerprints.has(fp)) {
          duplicates += 1;
          continue;
        }
        this._rememberFingerprint(fp);
        this._applyEvent(installationId, ev);
        accepted += 1;
        lines.push(
          JSON.stringify({
            ts: ev.ts,
            name: ev.name,
            installationId,
            sessionId: ev.sessionId,
            props: ev.props,
          }),
        );
      }
      if (accepted > 0) {
        await this._ensureDataDir();
        await fs.appendFile(this.eventsPath, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
        await this._persistAll();
      }
      return { accepted, duplicates };
    } catch (err) {
      this.installs = snapshot.installs;
      this.aggregates = snapshot.aggregates;
      this.meta = snapshot.meta;
      this.sessionState = snapshot.sessionState;
      this.fingerprints = snapshot.fingerprints;
      throw err;
    }
  }

  _applyEvent(installationId, ev) {
    let inst = this.installs[installationId];
    const isNew = !inst;
    const day = utcDayKey(ev.ts);
    let agg = this.aggregates[day];
    if (!agg) {
      agg = createDayBucket();
      this.aggregates[day] = agg;
    }

    const prevState = this.sessionState.get(installationId) || null;

    if (isNew) {
      inst = {
        firstSeen: ev.ts,
        lastSeen: ev.ts,
        version: null,
        platform: null,
        arch: null,
        tz: null,
        sessions: 0,
        activeSeconds: 0,
      };
      this.installs[installationId] = inst;
      agg.newInstalls += 1;
    } else if (ev.ts < inst.firstSeen) {
      // Событие с более ранним ts пришло позже: переносим отметку новой установки.
      const oldDay = utcDayKey(inst.firstSeen);
      if (oldDay !== day) {
        const oldAgg = this.aggregates[oldDay];
        if (oldAgg && oldAgg.newInstalls > 0) {
          oldAgg.newInstalls -= 1;
          agg.newInstalls += 1;
        }
      }
      inst.firstSeen = ev.ts;
    }

    const prevLastSeen = isNew ? null : inst.lastSeen;
    const newSession = startsNewSession(prevState, prevLastSeen, ev);
    const isEnd = ev.name === 'session_end' || ev.name === 'app_close';
    let lastSessionId = prevState?.lastSessionId ?? null;
    if (newSession) lastSessionId = ev.sessionId ?? null;
    else if (ev.sessionId) lastSessionId = ev.sessionId;
    this.sessionState.set(installationId, { lastSessionId, lastWasEnd: isEnd });

    if (newSession) {
      inst.sessions += 1;
      agg.sessions += 1;
    }

    if (ev.ts > inst.lastSeen) inst.lastSeen = ev.ts;

    if (ev.name === 'app_open') {
      for (const field of ['version', 'platform', 'arch', 'tz']) {
        const value = ev.props[field];
        if (typeof value === 'string' && value) inst[field] = value;
      }
    }
    const activeInc = activeSecondsIncrement(ev);
    if (activeInc > 0) inst.activeSeconds = round3(inst.activeSeconds + activeInc);

    accumulateEvent(agg, ev);
  }

  // --- приём оценок ---------------------------------------------------------

  async ingestRating(payload, now = this.now()) {
    const record = validateRating(payload, now);
    return this._enqueue(async () => {
      await this._ensureDataDir();
      await fs.appendFile(this.ratingsPath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
      return record;
    });
  }

  // --- retention / prune ----------------------------------------------------

  /**
   * Удаляет сырые события старше 90 дней, установки без активности > 24 мес.,
   * дневные агрегаты старше 24 мес. и оценки старше 24 мес.
   */
  async prune(now = this.now()) {
    return this._enqueue(() => this._pruneLocked(now));
  }

  async _pruneLocked(now) {
    await this._ensureDataDir();
    const eventsCutoff = now - RAW_RETENTION_DAYS * DAY_MS;
    const registryCutoff = now - INSTALLS_RETENTION_DAYS * DAY_MS;
    const aggregatesCutoffDay = utcDayKey(now - AGGREGATES_RETENTION_DAYS * DAY_MS);
    const ratingsCutoff = now - RATINGS_RETENTION_DAYS * DAY_MS;

    const result = { eventsRemoved: 0, installsRemoved: 0, daysRemoved: 0, ratingsRemoved: 0 };

    // Сырые события
    const rawRecords = await readJsonRecords(this.eventsPath);
    const validEvents = rawRecords.filter((e) => isPlainObject(e) && typeof e.ts === 'number' && Number.isFinite(e.ts));
    const keptEvents = validEvents.filter((e) => e.ts >= eventsCutoff);
    result.eventsRemoved = validEvents.length - keptEvents.length;
    if (keptEvents.length !== rawRecords.length) {
      await writeFileAtomic(this.eventsPath, serializeJsonLines(keptEvents));
    }

    // Восстанавливаем состояние сессий и отпечатки для дедупликации по хвосту событий.
    this.sessionState = new Map();
    for (const ev of keptEvents) {
      if (typeof ev.installationId !== 'string') continue;
      const prev = this.sessionState.get(ev.installationId);
      const isEnd = ev.name === 'session_end' || ev.name === 'app_close';
      this.sessionState.set(ev.installationId, {
        lastSessionId: ev.sessionId ?? prev?.lastSessionId ?? null,
        lastWasEnd: isEnd,
      });
    }
    this.fingerprints = new Map();
    for (const ev of keptEvents.slice(-FINGERPRINTS_REBUILT_ON_START)) {
      if (typeof ev.installationId !== 'string' || typeof ev.name !== 'string') continue;
      this._rememberFingerprint(fingerprintEvent(ev.installationId, ev));
    }

    // Реестр установок
    for (const [id, inst] of Object.entries(this.installs)) {
      if (inst.lastSeen < registryCutoff) {
        delete this.installs[id];
        result.installsRemoved += 1;
      }
    }

    // Дневные агрегаты
    for (const day of Object.keys(this.aggregates)) {
      if (day < aggregatesCutoffDay) {
        delete this.aggregates[day];
        result.daysRemoved += 1;
      }
    }

    // Оценки
    const ratingRecords = await readJsonRecords(this.ratingsPath);
    const validRatings = ratingRecords.map(normalizeRatingRecord).filter(Boolean);
    const keptRatings = validRatings.filter((r) => r.ts >= ratingsCutoff);
    result.ratingsRemoved = ratingRecords.length - keptRatings.length;
    if (result.ratingsRemoved > 0) {
      await writeFileAtomic(this.ratingsPath, serializeJsonLines(keptRatings));
    }

    // Граница гарантированного хранения сырых событий (монотонно растёт).
    this.meta.rawStart = Math.max(Number(this.meta.rawStart) || 0, eventsCutoff);
    this.meta.lastPruneAt = now;
    await this._persistAll();
    return result;
  }

  // --- чтение ---------------------------------------------------------------

  async _loadEvents() {
    const records = await readJsonRecords(this.eventsPath);
    return records.filter(
      (e) =>
        isPlainObject(e) &&
        typeof e.ts === 'number' &&
        Number.isFinite(e.ts) &&
        typeof e.installationId === 'string' &&
        typeof e.name === 'string',
    );
  }

  async _loadRatings() {
    const records = await readJsonRecords(this.ratingsPath);
    return records.map(normalizeRatingRecord).filter(Boolean);
  }

  /** Собирает overview для Command Center за период. */
  async getOverview(periodId = DEFAULT_PERIOD, now = this.now()) {
    const periodDef = PERIODS.find((p) => p.id === periodId);
    if (!periodDef) {
      throw new ValidationError(`Unknown period "${periodId}". Allowed: ${PERIOD_IDS.join(', ')}`);
    }
    await this._queue; // согласованный снимок состояния

    const to = now;
    const installList = Object.values(this.installs);
    const rawEvents = await this._loadEvents();
    const ratingsAll = await this._loadRatings();
    const rawStart = Number(this.meta.rawStart) || 0;

    // --- границы периода ---
    let from;
    let noDataAtAll = false;
    if (periodDef.durationMs !== null) {
      from = to - periodDef.durationMs;
    } else {
      let earliest = Infinity;
      for (const inst of installList) earliest = Math.min(earliest, inst.firstSeen);
      for (const day of Object.keys(this.aggregates)) earliest = Math.min(earliest, Date.parse(`${day}T00:00:00.000Z`));
      for (const ev of rawEvents) earliest = Math.min(earliest, ev.ts);
      for (const r of ratingsAll) earliest = Math.min(earliest, r.ts);
      noDataAtAll = !Number.isFinite(earliest);
      from = Number.isFinite(earliest) ? Math.min(earliest, to) : to;
    }

    // Сырые события покрывают период целиком, если она не заходит за границу prune.
    const rawCoversPeriod = from >= rawStart;

    // --- активность ---
    const countSince = (cutoff) => installList.filter((i) => i.lastSeen >= cutoff).length;
    const activePeriodInstalls = installList.filter((i) => i.lastSeen >= from && i.firstSeen <= to);
    const active = {
      now: countSince(to - ACTIVE_NOW_WINDOW_MS),
      day: countSince(to - DAY_MS),
      week: countSince(to - 7 * DAY_MS),
      month: countSince(to - 30 * DAY_MS),
      activeInPeriod: activePeriodInstalls.length,
      windowMinutes: ACTIVE_NOW_WINDOW_MS / MINUTE_MS,
    };

    // --- аудитория ---
    let newInstalls = 0;
    for (const inst of installList) {
      if (inst.firstSeen >= from && inst.firstSeen <= to) newInstalls += 1;
    }
    const returningInstalls = activePeriodInstalls.filter((i) => i.firstSeen < from).length;
    const audience = {
      totalInstalls: installList.length,
      newInstalls,
      returningInstalls,
      activeInPeriod: activePeriodInstalls.length,
      retention: {
        approximate: true,
        note: 'Оценочно: доля установок из когорты (firstSeen в окне периода, сдвинутом на N дней назад), у которых была активность через N дней или позже (по lastSeen).',
        d1: computeRetention(installList, from, to, 1),
        d7: computeRetention(installList, from, to, 7),
        d30: computeRetention(installList, from, to, 30),
      },
    };

    // --- использование ---
    const dayKeys = eachUtcDayKey(from, to);
    let rawInPeriod = null;
    let usageBucket;
    let motionInstalls = null;

    if (rawCoversPeriod) {
      rawInPeriod = rawEvents.filter((e) => e.ts >= from && e.ts <= to);
      usageBucket = createDayBucket();
      const motionSet = new Set();
      for (const ev of rawInPeriod) {
        accumulateEvent(usageBucket, ev);
        if (ev.name === 'motion_enabled') motionSet.add(ev.installationId);
      }
      usageBucket.sessions = computeSessionStarts(rawEvents).filter((ts) => ts >= from && ts <= to).length;
      motionInstalls = motionSet.size;
    } else {
      usageBucket = createDayBucket();
      for (const key of dayKeys) {
        const day = this.aggregates[key];
        if (day) mergeBucket(usageBucket, day);
      }
    }
    usageBucket.newInstalls = newInstalls;

    const usage = {
      approximate: !rawCoversPeriod,
      source: rawCoversPeriod ? 'events' : 'aggregates',
      events: usageBucket.events,
      appOpens: usageBucket.appOpens,
      sessions: usageBucket.sessions,
      activeSeconds: round3(usageBucket.activeSeconds),
      projectsCreated: usageBucket.projectsCreated,
      projectSources: sortCounts(usageBucket.projectSources),
      exportsTotal: usageBucket.exportsTotal,
      exportsByFormat: sortCounts(usageBucket.exports),
      presetApplied: usageBucket.presetApplied,
      presets: sortCounts(usageBucket.presets),
      shapes: sortCounts(usageBucket.shapes),
      cropUsed: usageBucket.cropUsed,
      cropFills: sortCounts(usageBucket.cropFills),
      motionEnabled: usageBucket.motionEnabled,
      motionInstalls,
      liveImports: usageBucket.liveImports,
      liveImportsBySource: sortCounts(usageBucket.liveImportsBySource),
      featureUsage: sortCounts(usageBucket.featureUsage),
      ratingShown: usageBucket.ratingShown,
      ratingDismissed: usageBucket.ratingDismissed,
    };

    // --- платформы, версии, география (по активным за период установкам) ---
    const platforms = {};
    const versions = {};
    const tzCounts = {};
    for (const inst of activePeriodInstalls) {
      bump(platforms, inst.platform || 'unknown');
      bump(versions, inst.version || 'unknown');
      bump(tzCounts, inst.tz || 'unknown');
    }
    const timezones = Object.entries(tzCounts)
      .map(([tz, installs]) => ({ tz, installs, region: regionOf(tz) }))
      .sort((a, b) => b.installs - a.installs || a.tz.localeCompare(b.tz));
    const regionCounts = {};
    for (const row of timezones) bump(regionCounts, row.region, row.installs);
    const regions = Object.entries(regionCounts)
      .map(([id, installs]) => ({ id, label: REGION_LABELS[id] || id, installs }))
      .sort((a, b) => b.installs - a.installs || a.id.localeCompare(b.id));

    // --- оценки и отзывы ---
    const ratings = summarizeRatings(ratingsAll, from, to);

    // --- временной ряд ---
    const timeseries = buildTimeseries({
      periodDef,
      from,
      to,
      rawEvents,
      rawStart,
      aggregates: this.aggregates,
      installList,
      noDataAtAll,
    });

    const notes = {
      geography: 'По часовому поясу, приблизительно. Страна и город не определяются.',
      retention: audience.retention.note,
      breakdowns: 'По активным за период установкам; платформа, версия и часовой пояс — последние известные из app_open.',
      usage: rawCoversPeriod
        ? 'По сырым событиям за период.'
        : 'Период заходит за 90-дневную границу сырых событий: использование посчитано по дневным агрегатам, границы периода округлены до суток (UTC).',
      activeInPeriod: 'Установки с lastSeen внутри периода (по реестру установок; сырые события не требуются).',
      allTime: '«Всё время» ограничено сроком хранения: агрегаты, установки и оценки — 24 месяца, сырые события — 90 дней.',
      timezone: 'Дни и часы сгруппированы по UTC.',
    };

    return {
      generatedAt: new Date(to).toISOString(),
      period: {
        id: periodDef.id,
        label: periodDef.label,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
      },
      active,
      audience,
      usage,
      platforms: sortCounts(platforms),
      versions: sortCounts(versions),
      timezones,
      regions,
      ratings,
      timeseries,
      meta: {
        timezone: 'UTC',
        retention: {
          eventsDays: RAW_RETENTION_DAYS,
          aggregatesDays: AGGREGATES_RETENTION_DAYS,
          installsDays: INSTALLS_RETENTION_DAYS,
          ratingsDays: RATINGS_RETENTION_DAYS,
        },
        approximate: {
          geography: true,
          retention: true,
          breakdowns: true,
          activeInPeriod: false,
          usage: !rawCoversPeriod,
        },
        rawEventsStart: new Date(rawStart).toISOString(),
        periods: PERIODS.map(({ id, label }) => ({ id, label })),
        notes,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Overview: вспомогательные функции
// ---------------------------------------------------------------------------

export function eachUtcDayKey(from, to) {
  const keys = [];
  const end = startOfUtcDay(to);
  for (let d = startOfUtcDay(from); d <= end; d += DAY_MS) keys.push(utcDayKey(d));
  return keys;
}

function summarizeRatings(records, from, to) {
  const emptyDist = () => ({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  const summarize = (list) => {
    const distribution = emptyDist();
    let sum = 0;
    for (const r of list) {
      distribution[r.rating] += 1;
      sum += r.rating;
    }
    return {
      average: list.length ? round2(sum / list.length) : null,
      count: list.length,
      distribution,
    };
  };
  const inPeriod = records.filter((r) => r.ts >= from && r.ts <= to);
  const periodSummary = summarize(inPeriod);
  const allSummary = summarize(records);
  const recent = inPeriod
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 50)
    .map((r) => ({
      rating: r.rating,
      review: r.review || '',
      version: r.version,
      platform: r.platform,
      ts: new Date(r.ts).toISOString(),
    }));
  return {
    average: periodSummary.average,
    count: periodSummary.count,
    distribution: periodSummary.distribution,
    recent,
    allTime: allSummary,
    hasAny: allSummary.count > 0,
  };
}

function sumAggregatesByMonth(aggregates) {
  const months = new Map();
  for (const [day, bucket] of Object.entries(aggregates)) {
    const key = day.slice(0, 7);
    let acc = months.get(key);
    if (!acc) {
      acc = createDayBucket();
      months.set(key, acc);
    }
    mergeBucket(acc, bucket);
  }
  return months;
}

function buildTimeseries({ periodDef, from, to, rawEvents, rawStart, aggregates, installList, noDataAtAll = false }) {
  const points = [];
  const id = periodDef.id;
  if (id === 'all' && noDataAtAll) return points;

  // ---- 24 часа: 24 часовых бакета, ровно покрывающих [from, to] ----
  if (id === '24h') {
    const bucketCount = 24;
    const buckets = Array.from({ length: bucketCount }, () => ({ bucket: createDayBucket(), installs: new Set() }));
    const bucketIndex = (ts) => {
      if (ts < from || ts >= to) return -1;
      const idx = Math.floor((ts - from) / HOUR_MS);
      return idx >= 0 && idx < bucketCount ? idx : -1;
    };
    for (const ev of rawEvents) {
      const idx = bucketIndex(ev.ts);
      if (idx < 0) continue;
      accumulateEvent(buckets[idx].bucket, ev);
      buckets[idx].installs.add(ev.installationId);
    }
    const sessionCounts = new Array(bucketCount).fill(0);
    for (const ts of computeSessionStarts(rawEvents)) {
      const idx = bucketIndex(ts);
      if (idx >= 0) sessionCounts[idx] += 1;
    }
    const newCounts = new Array(bucketCount).fill(0);
    for (const inst of installList) {
      const idx = bucketIndex(inst.firstSeen);
      if (idx >= 0) newCounts[idx] += 1;
    }
    for (let i = 0; i < bucketCount; i++) {
      const start = from + i * HOUR_MS;
      const end = start + HOUR_MS;
      const d = new Date(start);
      const entry = buckets[i];
      points.push({
        key: new Date(start).toISOString(),
        label: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`,
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        activeInstalls: entry.installs.size,
        newInstalls: newCounts[i],
        appOpens: entry.bucket.appOpens,
        sessions: sessionCounts[i],
        activeSeconds: round3(entry.bucket.activeSeconds),
        projectsCreated: entry.bucket.projectsCreated,
        exports: entry.bucket.exportsTotal,
        motionEnabled: entry.bucket.motionEnabled,
        liveImports: entry.bucket.liveImports,
      });
    }
    return points;
  }

  // ---- всё время: месячные бакеты по агрегатам ----
  if (id === 'all') {
    const monthAgg = sumAggregatesByMonth(aggregates);
    const monthActive = new Map();
    for (const ev of rawEvents) {
      if (ev.ts < rawStart) continue;
      const key = utcMonthKey(ev.ts);
      let set = monthActive.get(key);
      if (!set) {
        set = new Set();
        monthActive.set(key, set);
      }
      set.add(ev.installationId);
    }
    const firstMonth = startOfUtcMonth(from);
    const lastMonth = startOfUtcMonth(to);
    for (let start = firstMonth; start <= lastMonth; start += 1) {
      const d = new Date(start);
      const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      const key = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
      const agg = monthAgg.get(key) || createDayBucket();
      const activeSet = monthActive.get(key);
      points.push({
        key,
        label: `${RU_SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
        start: new Date(start).toISOString(),
        activeInstalls: start >= rawStart ? (activeSet ? activeSet.size : 0) : null,
        newInstalls: agg.newInstalls,
        appOpens: agg.appOpens,
        sessions: agg.sessions,
        activeSeconds: round3(agg.activeSeconds),
        projectsCreated: agg.projectsCreated,
        exports: agg.exportsTotal,
        motionEnabled: agg.motionEnabled,
        liveImports: agg.liveImports,
      });
      start = next - 1; // цикл прибавит 1 мс → следующее 1-е число месяца
    }
    return points;
  }

  // ---- 7d / 30d / 90d / 6m / 1y: дневные бакеты ----
  const activeByDay = new Map();
  for (const ev of rawEvents) {
    if (ev.ts < rawStart) continue;
    const key = startOfUtcDay(ev.ts);
    let set = activeByDay.get(key);
    if (!set) {
      set = new Set();
      activeByDay.set(key, set);
    }
    set.add(ev.installationId);
  }
  const firstDay = startOfUtcDay(from);
  const lastDay = startOfUtcDay(to);
  for (let start = firstDay; start <= lastDay; start += DAY_MS) {
    const key = utcDayKey(start);
    const agg = aggregates[key] || createDayBucket();
    const activeSet = activeByDay.get(start);
    const d = new Date(start);
    points.push({
      key,
      label: `${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth() + 1)}`,
      start: new Date(start).toISOString(),
      activeInstalls: start >= rawStart ? (activeSet ? activeSet.size : 0) : null,
      newInstalls: agg.newInstalls,
      appOpens: agg.appOpens,
      sessions: agg.sessions,
      activeSeconds: round3(agg.activeSeconds),
      projectsCreated: agg.projectsCreated,
      exports: agg.exportsTotal,
      motionEnabled: agg.motionEnabled,
      liveImports: agg.liveImports,
    });
  }
  return points;
}
