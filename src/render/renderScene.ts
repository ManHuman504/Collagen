/**
 * Canvas 2D-рендерер кадра «Коллагена».
 *
 * Рисует один кадр (превью или экспортный) в переданный 2D-контекст:
 * фон → canvas коллажа (contain в кадр) → ячейки в порядке z с клипом по форме,
 * вписыванием медиа (cover + crop/zoom) и плейсхолдером для незагруженных медиа.
 *
 * Кэш медиа живёт на уровне модуля (изображения и скрытые <video> по `asset.url`),
 * поэтому повторные кадры не пересоздают декодеры. `clearMediaCache()` освобождает ресурсы.
 */
import { BUILTIN_SHAPE_PATHS } from '../domain';
import type { MediaAsset, Project, SceneCell, SceneFrame, ShapeSpec } from '../domain/types';

export interface RenderOptions {
  preview?: boolean;
}

type ViewBox = [number, number, number, number];

interface SvgShapeDef {
  d: string;
  viewBox: ViewBox;
}

const FALLBACK_BACKGROUND = '#f2efe8';
const DEFAULT_VIEWBOX: ViewBox = [0, 0, 100, 100];
const DEFAULT_ROUND_RADIUS = 0.055;

/** Таймаут ожидания точного seek при экспорте (мс). */
const VIDEO_SEEK_TIMEOUT_MS = 2500;
/** Таймаут seek в режиме превью (мс): превью не должно подвисать. */
const PREVIEW_SEEK_TIMEOUT_MS = 700;
/** Ожидание загрузки изображения при экспорте (мс). */
const IMAGE_WAIT_TIMEOUT_MS = 15000;
/** Ожидание метаданных видео (мс). */
const VIDEO_METADATA_TIMEOUT_MS = 9000;

/** Допуск по времени, при котором кадр видео считается актуальным (с). */
const SEEK_EPSILON = 0.03;
/** В превью допускаем чуть больший люфт, чтобы не дёргать seek на каждом кадре. */
const PREVIEW_SEEK_EPSILON = 0.05;

const builtinShapes = (BUILTIN_SHAPE_PATHS ?? {}) as unknown as Record<string, SvgShapeDef | undefined>;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidViewBox(vb: unknown): vb is ViewBox {
  return (
    Array.isArray(vb) &&
    vb.length === 4 &&
    vb.every((n) => isFiniteNumber(n)) &&
    (vb[2] as number) > 0 &&
    (vb[3] as number) > 0
  );
}

// ---------------------------------------------------------------------------
// Кэш медиа
// ---------------------------------------------------------------------------

interface ImageEntry {
  kind: 'image';
  img: HTMLImageElement;
  settled: boolean;
  ok: boolean;
  promise: Promise<boolean>;
}

interface VideoEntry {
  kind: 'video';
  video: HTMLVideoElement;
  /** Метаданные получены (успешно или нет). */
  settled: boolean;
  /** Видео пригодно для отрисовки (метаданные загружены). */
  ok: boolean;
  promise: Promise<boolean>;
  /** Длительность в секундах (0, если неизвестна). */
  duration: number;
  /** Очередь seek-операций: одновременно видео ищет только один кадр. */
  queue: Promise<unknown>;
  /** Сколько экспортных seek ждёт/выполняется (превью уступает им дорогу). */
  exportQueued: number;
  /** Последняя запрошенная превью-точка (coalescing). */
  previewTarget: number | null;
  /** Задача превью-поиска уже стоит в очереди. */
  previewScheduled: boolean;
  /** Таймер отложенного запуска превью-seek (чтобы не сорвать текущую отрисовку). */
  previewDeferTimer: ReturnType<typeof setTimeout> | null;
  /** Снимок последнего удачного кадра видео (для превью, пока идёт seek). */
  snapshot: HTMLCanvasElement | null;
  hasSnapshot: boolean;
}

type MediaEntry = ImageEntry | VideoEntry;

const imageCache = new Map<string, ImageEntry>();
const videoCache = new Map<string, VideoEntry>();

function getImageEntry(url: string): ImageEntry {
  const cached = imageCache.get(url);
  if (cached) return cached;

  const img = new Image();
  const entry: ImageEntry = {
    kind: 'image',
    img,
    settled: false,
    ok: false,
    promise: Promise.resolve(false),
  };

  entry.promise = new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      entry.settled = true;
      entry.ok = ok && img.naturalWidth > 0 && img.naturalHeight > 0;
      resolve(entry.ok);
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        // decode() гарантирует, что кадр готов к drawImage; при отказе полагаемся на naturalWidth.
        img.decode().then(
          () => finish(true),
          () => finish(img.naturalWidth > 0),
        );
      } else {
        finish(true);
      }
    };
    img.onerror = () => finish(false);
    img.onabort = () => finish(false);

    try {
      img.src = url;
    } catch {
      finish(false);
    }
    // Картинка могла уже быть в кэше браузера и загрузиться синхронно.
    if (img.complete && img.naturalWidth > 0) finish(true);
  });

  imageCache.set(url, entry);
  return entry;
}

function disposeVideoElement(video: HTMLVideoElement): void {
  try {
    video.pause();
  } catch {
    /* noop */
  }
  try {
    video.removeAttribute('src');
  } catch {
    /* noop */
  }
  try {
    video.load();
  } catch {
    /* noop */
  }
  try {
    video.remove();
  } catch {
    /* noop */
  }
}

function getVideoEntry(url: string): VideoEntry {
  const cached = videoCache.get(url);
  if (cached) return cached;

  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('preload', 'auto');
  video.setAttribute('aria-hidden', 'true');
  video.tabIndex = -1;
  video.style.cssText =
    'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';

  const entry: VideoEntry = {
    kind: 'video',
    video,
    settled: false,
    ok: false,
    promise: Promise.resolve(false),
    duration: 0,
    queue: Promise.resolve(),
    exportQueued: 0,
    previewTarget: null,
    previewScheduled: false,
    previewDeferTimer: null,
    snapshot: null,
    hasSnapshot: false,
  };

  entry.promise = new Promise<boolean>((resolve) => {
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onReady);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('error', onError);
    };
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      cleanup();
      entry.settled = true;
      entry.ok = ok && video.readyState >= 1;
      if (entry.ok) {
        const d = video.duration;
        entry.duration = isFiniteNumber(d) && d > 0 ? d : 0;
      }
      resolve(entry.ok);
    };
    const onReady = () => finish(true);
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(video.readyState >= 1), VIDEO_METADATA_TIMEOUT_MS);

    video.addEventListener('loadedmetadata', onReady);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('error', onError);

    // Скрытый элемент в DOM: некоторые WebView не декодируют оторванные от документа видео.
    try {
      if (document.body) document.body.appendChild(video);
    } catch {
      /* noop */
    }
    try {
      video.src = url;
      video.load();
    } catch {
      finish(false);
    }
    if (video.readyState >= 1) finish(true);
  });

  videoCache.set(url, entry);
  return entry;
}

function dropImageEntry(url: string, entry: ImageEntry): void {
  entry.img.onload = null;
  entry.img.onerror = null;
  entry.img.onabort = null;
  imageCache.delete(url);
}

function dropVideoEntry(url: string, entry: VideoEntry): void {
  if (entry.previewDeferTimer !== null) {
    clearTimeout(entry.previewDeferTimer);
    entry.previewDeferTimer = null;
  }
  entry.previewTarget = null;
  entry.snapshot = null;
  entry.hasSnapshot = false;
  disposeVideoElement(entry.video);
  videoCache.delete(url);
}

/** Сбрасывает кэш изображений и видео (освобождает декодеры и DOM-элементы). */
export function clearMediaCache(): void {
  for (const [url, entry] of [...imageCache]) dropImageEntry(url, entry);
  for (const [url, entry] of [...videoCache]) dropVideoEntry(url, entry);
}

/**
 * Убирает из кэша медиа, которых больше нет в проекте (например, после удаления ассета):
 * иначе скрытые <video> и декодеры копились бы до перезапуска приложения.
 */
function pruneMediaCache(activeUrls: Set<string>): void {
  for (const [url, entry] of [...imageCache]) {
    if (!activeUrls.has(url)) dropImageEntry(url, entry);
  }
  for (const [url, entry] of [...videoCache]) {
    if (!activeUrls.has(url)) dropVideoEntry(url, entry);
  }
}

// ---------------------------------------------------------------------------
// Загрузка и seek видео
// ---------------------------------------------------------------------------

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(fallback);
    }, ms);
    const settle = (value: T) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(settle, () => settle(fallback));
  });
}

function waitForDrawable(video: HTMLVideoElement, timeoutMs: number): Promise<boolean> {
  if (video.readyState >= 2) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('seeked', onReady);
      video.removeEventListener('error', onError);
      resolve(ok);
    };
    const onReady = () => finish(video.readyState >= 2);
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(video.readyState >= 2), timeoutMs);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('seeked', onReady);
    video.addEventListener('error', onError);
  });
}

function waitForSeeked(video: HTMLVideoElement, target: number, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      video.removeEventListener('loadeddata', onData);
      video.removeEventListener('canplay', onData);
    };
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(ok);
    };
    const onSeeked = () => finish(true);
    const onError = () => finish(false);
    // Страховка: если движок не прислал seeked (например, позиция не изменилась),
    // принимаем уже декодированный кадр на целевой позиции.
    const onData = () => {
      if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) <= 0.1) {
        finish(true);
      }
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.addEventListener('loadeddata', onData);
    video.addEventListener('canplay', onData);
    try {
      video.currentTime = target;
    } catch {
      finish(false);
    }
  });
}

/**
 * Один seek в очереди видео: если кадр уже актуален — ничего не делает,
 * иначе ставит currentTime и ждёт `seeked` (не дольше timeoutMs).
 */
async function performSeek(entry: VideoEntry, target: number, timeoutMs: number): Promise<boolean> {
  const video = entry.video;
  if (!entry.ok) return false;
  if (video.readyState >= 2 && Math.abs(video.currentTime - target) <= SEEK_EPSILON) return true;
  if (video.readyState < 1) return false;

  // Кадр уже на нужной позиции, но данные ещё не декодированы (readyState === HAVE_METADATA):
  // не полагаемся на событие seeked при установке того же времени — просто ждём данные.
  if (video.readyState < 2 && !video.seeking && Math.abs(video.currentTime - target) <= SEEK_EPSILON) {
    const drawable = await waitForDrawable(video, timeoutMs);
    if (!drawable) return false;
    if (Math.abs(video.currentTime - target) <= SEEK_EPSILON) return true;
    // Позиция ушла (например, видео воспроизводилось) — ищем кадр обычным путём.
  }

  const seeked = await waitForSeeked(video, target, timeoutMs);
  if (!seeked) {
    // Не зависаем: если кадр близок к цели и уже декодирован — используем его.
    return (
      video.readyState >= 2 &&
      Math.abs(video.currentTime - target) <= Math.max(0.25, SEEK_EPSILON)
    );
  }
  if (video.readyState >= 2) return true;
  // После seeked некоторые движки ещё мгновение декодируют кадр.
  return waitForDrawable(video, 500);
}

/** Экспортный seek: строго сериализован и имеет приоритет над превью. */
function enqueueExportSeek(entry: VideoEntry, target: number, timeoutMs: number): Promise<boolean> {
  entry.previewTarget = null;
  entry.exportQueued += 1;
  const run = entry.queue.then(
    () => performSeek(entry, target, timeoutMs),
    () => performSeek(entry, target, timeoutMs),
  );
  entry.queue = run.then(
    () => {
      entry.exportQueued = Math.max(0, entry.exportQueued - 1);
    },
    () => {
      entry.exportQueued = Math.max(0, entry.exportQueued - 1);
    },
  );
  return run;
}

/** Максимальная сторона снимка последнего кадра (экономия памяти). */
const SNAPSHOT_MAX_SIDE = 1920;

/**
 * Сохраняет последний удачный кадр видео в отдельный canvas.
 * Нужен только превью: пока видео находится в состоянии seeking (readyState падает до HAVE_METADATA),
 * превью-кадр рисуется из снимка, а не превращается в тёмный плейсхолдер.
 */
function captureVideoSnapshot(entry: VideoEntry, video: HTMLVideoElement): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!(vw > 0) || !(vh > 0)) return;
  try {
    const scale = Math.min(1, SNAPSHOT_MAX_SIDE / Math.max(vw, vh));
    const sw = Math.max(1, Math.round(vw * scale));
    const sh = Math.max(1, Math.round(vh * scale));
    let canvas = entry.snapshot;
    if (!canvas) {
      canvas = document.createElement('canvas');
      entry.snapshot = canvas;
    }
    if (canvas.width !== sw) canvas.width = sw;
    if (canvas.height !== sh) canvas.height = sh;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.drawImage(video, 0, 0, sw, sh);
    entry.hasSnapshot = true;
  } catch {
    /* без снимка обойдёмся — при seeking покажется плейсхолдер */
  }
}

/** Запускает (если ещё не запущена) фоновую задачу превью-поиска в общей очереди видео. */
function launchPreviewJob(entry: VideoEntry): void {
  if (entry.previewScheduled || entry.previewTarget === null || entry.exportQueued > 0) return;
  entry.previewScheduled = true;
  const job = entry.queue.then(async () => {
    while (entry.previewTarget !== null && entry.exportQueued === 0) {
      const next = entry.previewTarget;
      entry.previewTarget = null;
      await performSeek(entry, next, PREVIEW_SEEK_TIMEOUT_MS);
    }
  });
  const finish = () => {
    entry.previewScheduled = false;
    // Если за время поиска запросили новую точку и экспорт не мешает — продолжаем.
    if (entry.previewTarget !== null && entry.exportQueued === 0 && entry.previewDeferTimer === null) {
      launchPreviewJob(entry);
    }
  };
  entry.queue = job.then(finish, finish);
}

/**
 * Ставит превью-seek в очередь (не дожидаясь результата).
 * `defer = true` — отложить запуск на следующий тик: смена currentTime переводит видео в seeking
 * и роняет readyState, поэтому сначала нужно нарисовать уже готовый кадр текущего тика.
 */
function requestPreviewSeek(entry: VideoEntry, target: number, defer: boolean): void {
  if (entry.exportQueued > 0) return;
  entry.previewTarget = target;
  if (entry.previewScheduled) return;
  if (defer || entry.previewDeferTimer !== null) {
    if (entry.previewDeferTimer === null) {
      entry.previewDeferTimer = setTimeout(() => {
        entry.previewDeferTimer = null;
        launchPreviewJob(entry);
      }, 0);
    }
    return;
  }
  launchPreviewJob(entry);
}

interface FrameSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/**
 * Возвращает источник кадра видео на времени `time` либо null, если кадр недоступен.
 *  - export: ждёт метаданные и точный seek (до 2500 мс);
 *  - preview: не блокирует отрисовку — рисует готовый кадр (или его последний снимок во время
 *    seek) и фоново догоняет нужную позицию.
 */
async function acquireVideoFrame(
  entry: VideoEntry,
  time: number,
  preview: boolean,
): Promise<FrameSource | null> {
  const video = entry.video;
  // Время берём по модулю длительности (метаданные могут прийти только после await).
  const computeTarget = (): number => {
    const rawDuration = isFiniteNumber(video.duration) && video.duration > 0 ? video.duration : 0;
    const duration = entry.duration > 0 ? entry.duration : rawDuration;
    return duration > 0 ? ((time % duration) + duration) % duration : 0;
  };

  if (preview) {
    const target = computeTarget();
    if (video.readyState >= 2) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!(vw > 0) || !(vh > 0)) return null;
      if (Math.abs(video.currentTime - target) > PREVIEW_SEEK_EPSILON) {
        // Снимок делаем до запуска seek: currentTime ещё не менялся, кадр гарантированно доступен.
        captureVideoSnapshot(entry, video);
        requestPreviewSeek(entry, target, true);
      } else {
        // Кадр уже актуален — отменяем отложенный/лишний превью-поиск.
        entry.previewTarget = null;
      }
      return { source: video, width: vw, height: vh };
    }
    if (entry.settled && !entry.ok) return null;
    if (video.readyState >= 1) requestPreviewSeek(entry, target, false);
    if (entry.hasSnapshot && entry.snapshot && entry.snapshot.width > 0 && entry.snapshot.height > 0) {
      return { source: entry.snapshot, width: entry.snapshot.width, height: entry.snapshot.height };
    }
    return null;
  }

  const ready = await entry.promise;
  if (!ready) return null;
  const target = computeTarget();
  const ok = await enqueueExportSeek(entry, target, VIDEO_SEEK_TIMEOUT_MS);
  if (!ok) return null;
  if (video.readyState < 2 || !(video.videoWidth > 0) || !(video.videoHeight > 0)) return null;
  return { source: video, width: video.videoWidth, height: video.videoHeight };
}

// ---------------------------------------------------------------------------
// Формы и отрисовка
// ---------------------------------------------------------------------------

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const rr = clamp(radius, 0, Math.min(w, h) / 2);
  if (!(rr > 0.0001)) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function clipRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
}

/**
 * Применяет SVG-путь как клип, вписывая viewBox в прямоугольник ячейки
 * (непропорциональное растяжение по w/h). Текущая трансформация контекста
 * восстанавливается после клипа; сам клип остаётся в координатах устройства.
 */
function clipWithSvgPath(
  ctx: CanvasRenderingContext2D,
  d: string,
  viewBox: ViewBox,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  const [vx, vy, vw, vh] = viewBox;
  if (!(vw > 0) || !(vh > 0) || !(w > 0) || !(h > 0)) return false;
  let path: Path2D;
  try {
    path = new Path2D(d);
  } catch {
    return false;
  }
  const prev = ctx.getTransform();
  try {
    ctx.translate(x, y);
    ctx.scale(w / vw, h / vh);
    ctx.translate(-vx, -vy);
    ctx.clip(path);
  } catch {
    try {
      ctx.setTransform(prev);
    } catch {
      /* noop */
    }
    return false;
  }
  ctx.setTransform(prev);
  return true;
}

/**
 * Строит в контексте текущий путь-клип по форме ячейки.
 * После вызова трансформация контекста та же, что и до вызова, а клип применён.
 */
function clipShape(
  ctx: CanvasRenderingContext2D,
  shape: ShapeSpec | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (!(w > 0) || !(h > 0)) {
    clipRect(ctx, x, y, Math.max(0, w), Math.max(0, h));
    return;
  }
  const kind = shape?.kind ?? 'rect';

  switch (kind) {
    case 'rect':
      clipRect(ctx, x, y, w, h);
      return;

    case 'round': {
      const rawRadius = isFiniteNumber(shape?.radius) ? (shape!.radius as number) : DEFAULT_ROUND_RADIUS;
      const r = clamp(Math.min(w, h) * rawRadius, 0, Math.min(w, h) / 2);
      ctx.beginPath();
      roundedRectPath(ctx, x, y, w, h, r);
      ctx.clip();
      return;
    }

    case 'pill':
      ctx.beginPath();
      roundedRectPath(ctx, x, y, w, h, Math.min(w, h) / 2);
      ctx.clip();
      return;

    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      return;

    case 'arch':
    case 'heart':
    case 'star':
    case 'blob': {
      const def = builtinShapes[kind];
      if (def && typeof def.d === 'string' && def.d.trim() && isValidViewBox(def.viewBox)) {
        if (clipWithSvgPath(ctx, def.d, def.viewBox, x, y, w, h)) return;
      }
      clipRect(ctx, x, y, w, h);
      return;
    }

    case 'custom': {
      const d = typeof shape?.path === 'string' ? shape.path : '';
      if (d.trim()) {
        const vb = isValidViewBox(shape?.viewBox) ? (shape!.viewBox as ViewBox) : DEFAULT_VIEWBOX;
        if (clipWithSvgPath(ctx, d, vb, x, y, w, h)) return;
      }
      clipRect(ctx, x, y, w, h);
      return;
    }

    default:
      clipRect(ctx, x, y, w, h);
      return;
  }
}

/** Нейтральный тёмный плейсхолдер для ячейки без доступного медиа. */
function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  shape: ShapeSpec | undefined,
  opacity: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.save();
  try {
    clipShape(ctx, shape, x, y, w, h);
    ctx.globalAlpha = clamp(opacity, 0, 1);
    // Базовая тёмная подложка.
    ctx.fillStyle = '#26262b';
    ctx.fillRect(x, y, w, h);
    // Внутренняя плитка, чтобы плейсхолдер читался как осознанная «пустая ячейка».
    const inset = Math.min(w, h) * 0.12;
    const iw = w - inset * 2;
    const ih = h - inset * 2;
    if (iw > 0 && ih > 0) {
      const ix = x + inset;
      const iy = y + inset;
      ctx.fillStyle = '#33333a';
      ctx.beginPath();
      roundedRectPath(ctx, ix, iy, iw, ih, Math.min(iw, ih) * 0.12);
      ctx.fill();
      // Скромный блик-«линза» по центру.
      const r = Math.min(iw, ih) * 0.16;
      if (r > 0.5) {
        ctx.fillStyle = '#45454e';
        ctx.beginPath();
        ctx.arc(ix + iw / 2, iy + ih / 2 - r * 0.15, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#33333a';
        ctx.beginPath();
        ctx.arc(ix + iw / 2 + r * 0.35, iy + ih / 2 + r * 0.15, r * 0.72, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Рисует медиа в ячейку: cover-вписывание + zoom + ограниченный сдвиг кропа,
 * всё внутри клипа по форме ячейки. Возвращает false, если drawImage не удался.
 */
function drawMedia(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  cell: SceneCell,
  opacity: number,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
): boolean {
  if (!(srcW > 0) || !(srcH > 0) || !(cellW > 0) || !(cellH > 0)) return false;

  const crop = cell.crop;
  const zoom = Math.max(1, crop && isFiniteNumber(crop.zoom) ? crop.zoom : 1);

  const baseScale = Math.max(cellW / srcW, cellH / srcH);
  const scale = baseScale * zoom;
  const drawW = srcW * scale;
  const drawH = srcH * scale;

  // Сдвиг центра изображения в долях ячейки, ограничен так, чтобы медиа всегда покрывало ячейку.
  const maxOffX = Math.max(0, (drawW - cellW) / 2) / cellW;
  const maxOffY = Math.max(0, (drawH - cellH) / 2) / cellH;
  const offX = clamp(crop && isFiniteNumber(crop.offsetX) ? crop.offsetX : 0, -maxOffX, maxOffX);
  const offY = clamp(crop && isFiniteNumber(crop.offsetY) ? crop.offsetY : 0, -maxOffY, maxOffY);

  const centerX = cellX + cellW / 2 + offX * cellW;
  const centerY = cellY + cellH / 2 + offY * cellH;
  const dx = centerX - drawW / 2;
  const dy = centerY - drawH / 2;

  ctx.save();
  try {
    clipShape(ctx, cell.shape, cellX, cellY, cellW, cellH);
    ctx.globalAlpha = clamp(opacity, 0, 1);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, dx, dy, drawW, drawH);
    return true;
  } catch {
    return false;
  } finally {
    ctx.restore();
  }
}

async function waitImageReady(entry: ImageEntry): Promise<boolean> {
  if (!entry.settled) {
    await withTimeout(entry.promise, IMAGE_WAIT_TIMEOUT_MS, false);
  }
  return entry.ok && entry.img.naturalWidth > 0 && entry.img.naturalHeight > 0;
}

// ---------------------------------------------------------------------------
// Публичный API
// ---------------------------------------------------------------------------

/**
 * Рисует кадр `scene` проекта в `ctx` размера `width × height` (в пикселях устройства).
 *
 * Последовательность: очистка кадра → заливка фоном `scene.background` →
 * вписывание холста коллажа (`scene.canvasAspect`) в кадр по принципу contain →
 * ячейки в порядке массива (z снизу вверх).
 */
export async function renderScene(
  ctx: CanvasRenderingContext2D,
  project: Project,
  scene: SceneFrame,
  width: number,
  height: number,
  opts: RenderOptions = {},
): Promise<void> {
  const preview = opts.preview === true;
  const W = Math.max(0, isFiniteNumber(width) ? width : 0);
  const H = Math.max(0, isFiniteNumber(height) ? height : 0);

  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);

    const background =
      typeof scene.background === 'string' && scene.background.trim()
        ? scene.background.trim()
        : FALLBACK_BACKGROUND;
    ctx.fillStyle = FALLBACK_BACKGROUND;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);

    if (!(W > 0) || !(H > 0)) return;

    // Холст коллажа вписывается в кадр по принципу contain.
    const frameAspect = W / H;
    const canvasAspect =
      isFiniteNumber(scene.canvasAspect) && scene.canvasAspect > 0 ? scene.canvasAspect : frameAspect;
    let canvasW: number;
    let canvasH: number;
    if (canvasAspect > frameAspect) {
      // Холст шире кадра — ограничиваем по ширине, поля сверху и снизу.
      canvasW = W;
      canvasH = W / canvasAspect;
    } else {
      // Холст выше (или равен) кадру — ограничиваем по высоте, поля слева и справа.
      canvasH = H;
      canvasW = H * canvasAspect;
    }
    if (!(canvasW > 0) || !(canvasH > 0)) return;

    const canvasX = (W - canvasW) / 2;
    const canvasY = (H - canvasH) / 2;

    const mediaById = new Map<string, MediaAsset>();
    const activeUrls = new Set<string>();
    for (const asset of project.media ?? []) {
      if (asset && asset.id && typeof asset.url === 'string' && asset.url) {
        mediaById.set(asset.id, asset);
        activeUrls.add(asset.url);
      }
    }
    // Освобождаем ресурсы медиа, удалённых из проекта.
    pruneMediaCache(activeUrls);

    interface DrawItem {
      cell: SceneCell;
      opacity: number;
      cellX: number;
      cellY: number;
      cellW: number;
      cellH: number;
      entry: MediaEntry;
    }

    const items: DrawItem[] = [];
    for (const cell of scene.cells ?? []) {
      if (!cell || cell.mediaId == null) continue;
      const asset = mediaById.get(cell.mediaId);
      if (!asset) continue;

      const opacity = isFiniteNumber(cell.opacity) ? clamp(cell.opacity, 0, 1) : 1;
      if (opacity <= 0.002) continue;

      const cellX = canvasX + cell.x * canvasW;
      const cellY = canvasY + cell.y * canvasH;
      const cellW = cell.w * canvasW;
      const cellH = cell.h * canvasH;
      if (!(cellW > 0) || !(cellH > 0)) continue;

      const entry: MediaEntry =
        asset.kind === 'video' ? getVideoEntry(asset.url) : getImageEntry(asset.url);

      items.push({ cell, opacity, cellX, cellY, cellW, cellH, entry });
    }

    // Холст коллажа может не совпадать с кадром (поля) — ячейки не должны вылезать за его пределы.
    const needsCanvasClip =
      canvasX > 0.01 || canvasY > 0.01 || canvasW < W - 0.01 || canvasH < H - 0.01;

    for (const item of items) {
      const { cell, opacity, cellX, cellY, cellW, cellH, entry } = item;

      let source: CanvasImageSource | null = null;
      let srcW = 0;
      let srcH = 0;

      if (entry.kind === 'image') {
        if (await waitImageReady(entry)) {
          source = entry.img;
          srcW = entry.img.naturalWidth;
          srcH = entry.img.naturalHeight;
        }
      } else {
        const frame = await acquireVideoFrame(entry, isFiniteNumber(scene.time) ? scene.time : 0, preview);
        if (frame) {
          source = frame.source;
          srcW = frame.width;
          srcH = frame.height;
        }
      }

      let drawn = false;
      if (source) {
        ctx.save();
        try {
          if (needsCanvasClip) {
            ctx.beginPath();
            ctx.rect(canvasX, canvasY, canvasW, canvasH);
            ctx.clip();
          }
          drawn = drawMedia(ctx, source, srcW, srcH, cell, opacity, cellX, cellY, cellW, cellH);
        } finally {
          ctx.restore();
        }
      }

      if (!drawn) {
        ctx.save();
        try {
          if (needsCanvasClip) {
            ctx.beginPath();
            ctx.rect(canvasX, canvasY, canvasW, canvasH);
            ctx.clip();
          }
          drawPlaceholder(ctx, cell.shape, opacity, cellX, cellY, cellW, cellH);
        } finally {
          ctx.restore();
        }
      }
    }
  } finally {
    ctx.restore();
  }
}
