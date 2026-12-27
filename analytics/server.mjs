#!/usr/bin/env node
// Collagen Command Center — HTTP-сервер приёма анонимной статистики и веб-панели.
// Запуск: ANALYTICS_PORT=8788 node analytics/server.mjs
// Переменные окружения: ANALYTICS_PORT (8788), ANALYTICS_HOST (127.0.0.1), ANALYTICS_DATA_DIR (analytics/data).

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AnalyticsStore,
  ValidationError,
  LIMITS,
  DEFAULT_PERIOD,
} from './lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PUBLIC_DIR = path.join(__dirname, 'public');
export const DEFAULT_DATA_DIR = path.join(__dirname, 'data');
export const DEFAULT_PORT = 8788;
export const DEFAULT_HOST = '127.0.0.1';
export const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // раз в час

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function baseHeaders(extra = {}, cors = false) {
  return {
    ...(cors
      ? {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        }
      : {}),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  };
}

function sendJson(res, status, payload, extra = {}, cors = false) {
  const body = JSON.stringify(payload);
  res.writeHead(
    status,
    baseHeaders(
      {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        ...extra,
      },
      cors,
    ),
  );
  res.end(body);
}

function sendEmpty(res, status, extra = {}, cors = false) {
  res.writeHead(status, baseHeaders(extra, cors));
  res.end();
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Необязательная Basic Auth для панели и /api/* (если задан ANALYTICS_ADMIN_PASSWORD). */
function isAdminAuthorized(req, ctx) {
  if (!ctx.adminPassword) return true;
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Basic ')) return false;
  let decoded;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const idx = decoded.indexOf(':');
  if (idx < 0) return false;
  const user = decoded.slice(0, idx);
  const pass = decoded.slice(idx + 1);
  return safeEqual(user, ctx.adminUser) && safeEqual(pass, ctx.adminPassword);
}

/** Читает тело запроса с жёстким лимитом; при превышении — 413. */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError(413, 'payload too large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.resume();
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new HttpError(413, 'payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => fail(new HttpError(400, 'request stream error')));
    req.on('aborted', () => fail(new HttpError(400, 'request aborted')));
  });
}

async function readJson(req) {
  const raw = await readBody(req, LIMITS.maxBodyBytes);
  if (!raw.trim()) throw new HttpError(400, 'empty body');
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

async function serveStatic(res, publicDir, name, isHtml) {
  const filePath = path.resolve(publicDir, name);
  const root = path.resolve(publicDir) + path.sep;
  if (!filePath.startsWith(root)) throw new HttpError(404, 'not found');
  let data;
  try {
    data = await fs.readFile(filePath);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') throw new HttpError(404, 'not found');
    throw err;
  }
  const ext = path.extname(name).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = baseHeaders({
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': isHtml ? 'no-cache' : ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
  });
  if (isHtml) headers['Content-Security-Policy'] = HTML_CSP;
  res.writeHead(200, headers);
  res.end(data);
}

/**
 * Создаёт сервер (без listen). Возвращает { server, store, close }.
 * Используется и в main(), и в интеграционных тестах.
 */
export async function createAnalyticsServer({
  dataDir = process.env.ANALYTICS_DATA_DIR || DEFAULT_DATA_DIR,
  now = () => Date.now(),
  logger = console,
  publicDir = PUBLIC_DIR,
  adminUser = process.env.ANALYTICS_ADMIN_USER || 'admin',
  adminPassword = process.env.ANALYTICS_ADMIN_PASSWORD || '',
} = {}) {
  const store = new AnalyticsStore({ dataDir, now, logger });
  await store.init();

  const ctx = { store, now, logger: logger || {}, publicDir, adminUser, adminPassword };

  const pruneTimer = setInterval(() => {
    store.prune(now()).catch((err) => ctx.logger.error?.(`[analytics] prune failed: ${err.message}`));
  }, PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();

  const server = http.createServer((req, res) => {
    handleRequest(req, res, ctx).catch((err) => {
      ctx.logger.error?.(`[analytics] unhandled error: ${err?.message || err}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal error' });
      else res.destroy();
    });
  });

  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  const close = async () => {
    clearInterval(pruneTimer);
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
    await store.flush();
  };

  return { server, store, close };
}

async function handleRequest(req, res, ctx) {
  const started = performance.now();
  const method = req.method || 'GET';
  let pathname = '/';
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
    pathname = url.pathname;
  } catch {
    sendJson(res, 400, { ok: false, error: 'bad request' });
    return;
  }

  res.on('finish', () => {
    // В лог попадают только метод, путь (без query) и статус. IP и User-Agent не логируются.
    ctx.logger.info?.(`[analytics] ${method} ${pathname} → ${res.statusCode} ${Math.round(performance.now() - started)} ms`);
  });

  const isV1 = pathname.startsWith('/v1/');
  try {
    // CORS preflight: только для публичного приёма /v1/*.
    if (method === 'OPTIONS') {
      sendEmpty(res, 204, isV1 ? { 'Access-Control-Max-Age': '86400' } : {}, isV1);
      return;
    }

    if (pathname === '/health') {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed', { Allow: 'GET' });
      sendJson(res, 200, { ok: true });
      return;
    }

    if (isV1 && pathname !== '/v1/events' && pathname !== '/v1/ratings') {
      throw new HttpError(404, 'not found');
    }

    if (!isV1 && !isAdminAuthorized(req, ctx)) {
      throw new HttpError(401, 'authentication required', {
        'WWW-Authenticate': 'Basic realm="Collagen Command Center"',
      });
    }

    if (pathname === '/v1/events') {
      if (method !== 'POST') throw new HttpError(405, 'method not allowed', { Allow: 'POST, OPTIONS' });
      const payload = await readJson(req);
      const result = await ctx.store.ingestBatch(payload, ctx.now());
      sendJson(res, 200, { ok: true, accepted: result.accepted, duplicates: result.duplicates }, {}, true);
      return;
    }

    if (pathname === '/v1/ratings') {
      if (method !== 'POST') throw new HttpError(405, 'method not allowed', { Allow: 'POST, OPTIONS' });
      const payload = await readJson(req);
      await ctx.store.ingestRating(payload, ctx.now());
      sendEmpty(res, 204, {}, true);
      return;
    }

    if (pathname === '/api/overview') {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed', { Allow: 'GET' });
      const period = url.searchParams.get('period') || DEFAULT_PERIOD;
      const overview = await ctx.store.getOverview(period, ctx.now());
      sendJson(res, 200, overview);
      return;
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      await serveStatic(res, ctx.publicDir, 'index.html', true);
      return;
    }

    if (method === 'GET' && pathname === '/favicon.ico') {
      sendEmpty(res, 204, { 'Cache-Control': 'public, max-age=86400' });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/assets/')) {
      const name = pathname.slice('/assets/'.length);
      if (!/^(fonts\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new HttpError(404, 'not found');
      await serveStatic(res, ctx.publicDir, name, false);
      return;
    }

    throw new HttpError(404, 'not found');
  } catch (err) {
    if (!res.headersSent) {
      if (err instanceof ValidationError) {
        sendJson(res, 400, { ok: false, error: err.message }, {}, isV1);
      } else if (err instanceof HttpError) {
        const headers = { ...err.headers };
        if (err.status === 413) headers.Connection = 'close';
        sendJson(res, err.status, { ok: false, error: err.message }, headers, isV1);
      } else {
        ctx.logger.error?.(`[analytics] error: ${err?.message || err}`);
        sendJson(res, 500, { ok: false, error: 'internal error' });
      }
    } else {
      res.destroy();
    }
  }
}

function parsePort(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`ANALYTICS_PORT должен быть целым числом 0..65535, получено: ${raw}`);
  }
  return port;
}

async function main() {
  let port;
  try {
    port = parsePort(process.env.ANALYTICS_PORT, DEFAULT_PORT);
  } catch (err) {
    console.error(`[analytics] ${err.message}`);
    process.exit(1);
  }
  const host = process.env.ANALYTICS_HOST || DEFAULT_HOST;
  const dataDir = process.env.ANALYTICS_DATA_DIR ? path.resolve(process.env.ANALYTICS_DATA_DIR) : DEFAULT_DATA_DIR;

  const { server, close } = await createAnalyticsServer({ dataDir, logger: console });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[analytics] Порт ${port} уже занят. Укажите другой: ANALYTICS_PORT=8789 node analytics/server.mjs`);
    } else if (err.code === 'EACCES') {
      console.error(`[analytics] Нет прав на порт ${port}.`);
    } else {
      console.error(`[analytics] Ошибка сервера: ${err.message}`);
    }
    process.exit(1);
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const shownHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    console.log('');
    console.log('  Collagen Command Center');
    console.log(`  Панель:  http://${shownHost}:${actualPort}/`);
    console.log(`  API:     http://${shownHost}:${actualPort}/api/overview?period=30d`);
    console.log(`  Приём:   POST http://${shownHost}:${actualPort}/v1/events · /v1/ratings`);
    console.log(`  Данные:  ${dataDir}`);
    console.log(`  Срок хранения: сырые события — 90 дней, агрегаты/установки/оценки — 24 месяца.`);
    console.log('');
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[analytics] ${signal}: остановка сервера…`);
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();
    close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[analytics] Не удалось запустить сервер: ${err?.message || err}`);
    process.exit(1);
  });
}
