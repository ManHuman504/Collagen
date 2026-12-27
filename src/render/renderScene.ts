/**
 * Canvas 2D-рендерер кадра «Коллагена».
 *
 * Рисует один кадр (превью, playback или экспортный) в переданный 2D-контекст:
 * фон → canvas коллажа (contain в кадр) → ячейки в порядке z с клипом по форме,
 * вписыванием медиа (cover/contain/stretch + crop/zoom, включая zoom < 1)
 * и плейсхолдером для незагруженных медиа.
 *
 * Режимы (RenderOptions):
 *  - export  (по умолчанию): видео ставятся на паузу и получают точный seek на нужное время;
 *  - preview (preview: true, playing не задан): пауза всех кэшированных видео, фоновый seek
 *    с показом последнего удачного кадра (снимка) на время поиска;
 *  - playing (playing: true): видео играют сами (play/loop), синхронизируются с таймлайном
 *    без seek на каждом кадре — плавное воспроизведение без лагов.
 *
 * Live Photo (asset.kind === 'image', asset.live): при scene.time > 0.001 рисуется
 * движущаяся часть из asset.live.videoUrl, при scene.time <= 0.001 — статичный кадр asset.url.
 *
 * Ячейки с `rotation` (градусы по часовой стрелке) рисуются повёрнутыми вокруг центра своего
 * не повёрнутого bbox: клип формы, медиа (cover/contain/stretch + crop) и плейсхолдер — всё в
 * локальных координатах повёрнутого контекста; на соседние ячейки поворот не влияет.
 *
 * Кэш медиа живёт на уровне модуля (изображения и скрытые <video> по URL),
 * поэтому повторные кадры не пересоздают декодеры. `clearMediaCache()` освобождает ресурсы.
 */
import { BUILTIN_SHAPE_PATHS } from '../domain';
import type { MediaAsset, Project, SceneCell, SceneFrame, ShapeSpec } from '../domain/types';
import { decodeGif, gifFrameIndexAt, isGifAsset, type GifAnimation } from '../lib/gif';

export interface RenderOptions {
  preview?: boolean;
  /**
   * Идёт воспроизведение таймлайна: видео-источники (включая Live-часть Live Photo)
   * играют через video.play() с loop и синхронизируются с временем сцены без seek на каждый кадр.
   */
  playing?: boolean;
  /**
   * Момент времени (мс) для кадров анимированных GIF. По умолчанию:
   * экспорт — время сцены (детерминированно), превью — системные часы (анимация в реальном времени).
   */
  gifTimeMs?: number;
  /**
   * Превью в режиме «Кадр»: Live Photo проигрываются в реальном времени прямо в ячейке
   * (как GIF). В экспорт и в Motion-режим этот флаг не передаётся.
   */
  liveRealtime?: boolean;
}

type ViewBox = [number, number, number, number];
type RenderMode = 'export' | 'preview' | 'playing';
type FillMode = 'cover' | 'contain' | 'stretch';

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
/** Live Photo: до этого времени показывается статичный кадр, после — движущаяся часть (с). */
const LIVE_STILL_EPSILON = 0.001;
/** В режиме воспроизведения позицию подтягиваем, только если расхождение больше этого порога (с). */
const PLAYBACK_DRIFT_TOLERANCE = 0.25;
/** Границы зума: zoom может быть < 1 («воздух» вокруг картинки), но не вырождаться. */
const MIN_ZOOM = 0.01;
const MAX_ZOOM = 20;

/** Максимальная сторона снимка последнего кадра (экономия памяти). */
const SNAPSHOT_MAX_SIDE = 1920;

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

/**
 * Режим заполнения ячейки. Читаем структурно: поле `CropState.mode` может отсутствовать
 * (старые проекты / ещё не обновлённый домен) — тогда это 'cover'.
 */
function readFillMode(crop: unknown): FillMode {
  const mode = crop && typeof crop === 'object' ? (crop as { mode?: unknown }).mode : undefined;
  return mode === 'contain' || mode === 'stretch' || mode === 'cover' ? mode : 'cover';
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
  /** Токен последней синхронизации в режиме воспроизведения (не чаще раза за кадр). */
  lastSyncToken: number;
}

interface GifEntry {
  kind: 'gif';
  animation: GifAnimation | null;
  settled: boolean;
  ok: boolean;
  promise: Promise<boolean>;
}

type MediaEntry = ImageEntry | VideoEntry | GifEntry;

const imageCache = new Map<string, ImageEntry>();
const videoCache = new Map<string, VideoEntry>();
const gifCache = new Map<string, GifEntry>();

/**
 * Один общий рабочий canvas для показа кадров GIF (putImageData → drawImage).
 * Кадры хранятся как ImageData; перед отрисовкой конкретного кадра кладём его сюда.
 */
let gifScratch: HTMLCanvasElement | null = null;
let gifScratchCtx: CanvasRenderingContext2D | null = null;

function getGifScratch(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (!gifScratch) {
    gifScratch = document.createElement('canvas');
    gifScratchCtx = gifScratch.getContext('2d');
  }
  if (gifScratch.width !== width) gifScratch.width = width;
  if (gifScratch.height !== height) gifScratch.height = height;
  return gifScratchCtx ? { canvas: gifScratch, ctx: gifScratchCtx } : null;
}

/**
 * Загружает и декодирует GIF (кадры в памяти). Для обычного статичного GIF
 * получится один кадр — он рисуется так же, как картинка.
 */
function getGifEntry(url: string): GifEntry {
  const cached = gifCache.get(url);
  if (cached) return cached;
  const entry: GifEntry = {
    kind: 'gif',
    animation: null,
    settled: false,
    ok: false,
    promise: Promise.resolve(false),
  };
  entry.promise = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`gif fetch failed: ${res.status}`);
      const buffer = await res.arrayBuffer();
      const animation = decodeGif(buffer);
      entry.animation = animation;
      entry.ok = !!animation && animation.frames.length > 0;
    } catch {
      entry.animation = null;
      entry.ok = false;
    } finally {
      entry.settled = true;
    }
    return entry.ok;
  })();
  gifCache.set(url, entry);
  return entry;
}

async function waitGifReady(entry: GifEntry): Promise<GifAnimation | null> {
  if (!entry.settled) await withTimeout(entry.promise, IMAGE_WAIT_TIMEOUT_MS, false);
  return entry.ok ? entry.animation : null;
}

function dropGifEntry(url: string): void {
  gifCache.delete(url);
}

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
        // decode() гарантирует, что кадр готов к drawImage; битые/обрезанные
        // изображения не проходят проверку и рисуются как плейсхолдер.
        img.decode().then(
          () => finish(true),
          () => finish(false),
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
  video.loop = false;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('preload', 'auto');
  video.setAttribute('aria-hidden', 'true');
  video.tabIndex = -1;
  // WebKitGTK приостанавливает воспроизведение/декодирование видео, вынесенного за
  // пределы окна или полностью скрытого (opacity:0): currentTime замирает на 0.
  // Держим крошечный почти невидимый элемент в углу окна — тогда видео реально играет.
  video.style.cssText =
    'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:0;';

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
    lastSyncToken: 0,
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
  for (const [url] of [...gifCache]) dropGifEntry(url);
}

/**
 * Убирает из кэша медиа, которых больше нет в проекте (например, после удаления ассета):
 * иначе скрытые <video> и декодеры копились бы до перезапуска приложения.
 * Для Live Photo учитываются оба URL: still (`asset.url`) и motion (`asset.live.videoUrl`).
 */
function pruneMediaCache(activeUrls: Set<string>): void {
  for (const [url, entry] of [...imageCache]) {
    if (!activeUrls.has(url)) dropImageEntry(url, entry);
  }
  for (const [url, entry] of [...videoCache]) {
    if (!activeUrls.has(url)) dropVideoEntry(url, entry);
  }
  for (const [url] of [...gifCache]) {
    if (!activeUrls.has(url)) dropGifEntry(url);
  }
}

// ---------------------------------------------------------------------------
// Загрузка и seek видео (экспорт / паузное превью)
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

/**
 * Сохраняет последний удачный кадр видео в отдельный canvas.
 * Нужен только превью/playback: пока видео находится в состоянии seeking (readyState падает
 * до HAVE_METADATA), кадр рисуется из снимка, а не превращается в тёмный плейсхолдер.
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

// ---------------------------------------------------------------------------
// Плавное воспроизведение (playing)
// ---------------------------------------------------------------------------

let playbackTokenSeq = 0;

function startPlayback(video: HTMLVideoElement): void {
  try {
    if (typeof video.play !== 'function') return;
    const result = video.play() as Promise<void> | undefined;
    if (result && typeof result.catch === 'function') {
      result.catch(() => undefined);
    }
  } catch {
    /* Автовоспроизведение может быть запрещено политикой — покажем снимок/плейсхолдер. */
  }
}

function pauseVideo(video: HTMLVideoElement): void {
  try {
    video.pause();
  } catch {
    /* noop */
  }
}

function setVideoLoop(video: HTMLVideoElement, loop: boolean): void {
  try {
    if (video.loop !== loop) video.loop = loop;
  } catch {
    /* noop */
  }
}

/** Ставит на паузу все кэшированные видео, кроме URL из `skip` (Live Photo в realtime-превью). */
function pauseAllCachedVideos(skip?: Set<string>): void {
  for (const [url, entry] of videoCache) {
    if (skip?.has(url)) continue;
    const video = entry.video;
    if (!video.paused) pauseVideo(video);
    setVideoLoop(video, false);
  }
}

/** Гасит фоновые seek'и и останавливает видео перед точным экспортным кадром. */
function prepareVideoForExactFrame(entry: VideoEntry): void {
  const video = entry.video;
  pauseVideo(video);
  setVideoLoop(video, false);
  entry.previewTarget = null;
  if (entry.previewDeferTimer !== null) {
    clearTimeout(entry.previewDeferTimer);
    entry.previewDeferTimer = null;
  }
}

/** Останавливает видео, которые не участвовали в текущем кадре playback-режима. */
function pauseUnusedPlayingVideos(token: number): void {
  for (const entry of videoCache.values()) {
    if (entry.lastSyncToken === token) continue;
    const video = entry.video;
    if (!video.paused) pauseVideo(video);
  }
}

/** Расхождение позиций с учётом зацикливания (loop): у конца и начала шкалы разрыв минимален. */
function playbackDrift(current: number, target: number, duration: number): number {
  const diff = Math.abs(current - target);
  if (duration > 0) return Math.min(diff, Math.abs(duration - diff));
  return diff;
}

/**
 * Синхронизирует видео с таймлайном в режиме воспроизведения: без seek на каждом кадре.
 * Вызывается не чаще раза за кадр (по токену), даже если видео используют несколько ячеек.
 */
function syncPlayingVideo(
  entry: VideoEntry,
  video: HTMLVideoElement,
  target: number,
  duration: number,
  token: number,
): void {
  if (entry.lastSyncToken === token) return;
  entry.lastSyncToken = token;

  // Во время воспроизведения фоновые preview-seek не нужны — отменяем отложенные.
  entry.previewTarget = null;
  if (entry.previewDeferTimer !== null) {
    clearTimeout(entry.previewDeferTimer);
    entry.previewDeferTimer = null;
  }

  try {
    video.muted = true;
    video.playsInline = true;
    if (video.loop !== true) video.loop = true;
    if (video.preload !== 'auto') video.preload = 'auto';
  } catch {
    /* noop */
  }

  if (video.readyState >= 1) {
    // В некоторых моках/движках paused отсутствует — считаем видео остановленным.
    const paused = video.paused !== false;
    if (paused) {
      // Видео ещё не играет: ставим позицию (метаданные уже есть) и запускаем.
      if (Number.isFinite(target) && Math.abs(video.currentTime - target) > 0.05) {
        try {
          video.currentTime = target;
        } catch {
          /* noop */
        }
      }
      startPlayback(video);
    } else if (playbackDrift(video.currentTime, target, duration) > PLAYBACK_DRIFT_TOLERANCE) {
      // Уже играет, но заметно расходится с таймлайном — подтягиваем позицию.
      try {
        video.currentTime = target;
      } catch {
        /* noop */
      }
      if (video.paused) startPlayback(video);
    }
  } else {
    // Метаданных ещё нет: просим воспроизведение — движок стартует, как только появятся данные.
    startPlayback(video);
  }
}

// ---------------------------------------------------------------------------
// Получение кадра видео
// ---------------------------------------------------------------------------

interface FrameSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

interface AcquireVideoParams {
  mode: RenderMode;
  /** Live Photo в realtime-превью: играет сам по себе, без seek/синхронизации по каждому кадру. */
  realtime?: boolean;
  /** Подсказка длительности (Live Photo: asset.live.duration важнее длительности клипа). */
  durationHint?: number;
  /** Запасные размеры кадра из ассета, если videoWidth/videoHeight ещё 0. */
  fallbackWidth: number;
  fallbackHeight: number;
  /** Уникальный токен кадра playback-режима. */
  playbackToken: number;
}

/** Длительность для расчёта времени: подсказка Live → метаданные видео → сырое video.duration. */
function effectiveVideoDuration(entry: VideoEntry, durationHint: number | undefined): number {
  if (isFiniteNumber(durationHint) && durationHint > 0) return durationHint;
  if (entry.duration > 0) return entry.duration;
  const d = entry.video.duration;
  return isFiniteNumber(d) && d > 0 ? d : 0;
}

/** Время внутри клипа: ((time % duration) + duration) % duration. */
function videoTargetAt(time: number, duration: number): number {
  if (!(duration > 0)) return 0;
  const t = isFiniteNumber(time) ? time : 0;
  return ((t % duration) + duration) % duration;
}

/** Размеры кадра видео: videoWidth/videoHeight, а если они ещё 0 — из ассета. */
function videoSourceDims(
  video: HTMLVideoElement,
  fallbackWidth: number,
  fallbackHeight: number,
): { width: number; height: number } | null {
  const width = video.videoWidth > 0 ? video.videoWidth : fallbackWidth;
  const height = video.videoHeight > 0 ? video.videoHeight : fallbackHeight;
  if (!(width > 0) || !(height > 0)) return null;
  return { width, height };
}

function snapshotSource(entry: VideoEntry): FrameSource | null {
  if (entry.hasSnapshot && entry.snapshot && entry.snapshot.width > 0 && entry.snapshot.height > 0) {
    return { source: entry.snapshot, width: entry.snapshot.width, height: entry.snapshot.height };
  }
  return null;
}

/**
 * Возвращает источник кадра видео на времени `time` либо null, если кадр недоступен.
 *  - export: пауза + ожидание метаданных + точный seek (до 2500 мс);
 *  - preview: не блокирует отрисовку — рисует готовый кадр (или его последний снимок во время
 *    seek) и фоново догоняет нужную позицию;
 *  - playing: не ждёт ничего — запускает/подтягивает воспроизведение и рисует текущий кадр
 *    (или снимок/плейсхолдер, если кадр ещё не готов).
 */
async function acquireVideoFrame(
  entry: VideoEntry,
  time: number,
  params: AcquireVideoParams,
): Promise<FrameSource | null> {
  const { mode, realtime, durationHint, fallbackWidth, fallbackHeight, playbackToken } = params;
  const video = entry.video;

  if (realtime) {
    if (entry.settled && !entry.ok) return null;
    try {
      video.muted = true;
      video.playsInline = true;
      if (video.loop !== true) video.loop = true;
      if (video.preload !== 'auto') video.preload = 'auto';
    } catch {
      /* noop */
    }
    // Запускаем один раз и даём видео играть/зацикливаться самому: без seek на каждом кадре.
    if (video.paused !== false) startPlayback(video);
    if (video.readyState >= 2) {
      const dims = videoSourceDims(video, fallbackWidth, fallbackHeight);
      if (dims) return { source: video, width: dims.width, height: dims.height };
    }
    return snapshotSource(entry);
  }

  if (mode === 'playing') {
    if (entry.settled && !entry.ok) return null;
    const duration = effectiveVideoDuration(entry, durationHint);
    const target = videoTargetAt(time, duration);
    syncPlayingVideo(entry, video, target, duration, playbackToken);
    if (video.readyState >= 2) {
      const dims = videoSourceDims(video, fallbackWidth, fallbackHeight);
      if (dims) return { source: video, width: dims.width, height: dims.height };
    }
    return snapshotSource(entry);
  }

  if (mode === 'preview') {
    const duration = effectiveVideoDuration(entry, durationHint);
    const target = videoTargetAt(time, duration);
    if (video.readyState >= 2) {
      const dims = videoSourceDims(video, fallbackWidth, fallbackHeight);
      if (!dims) return null;
      if (Math.abs(video.currentTime - target) > PREVIEW_SEEK_EPSILON) {
        // Снимок делаем до запуска seek: currentTime ещё не менялся, кадр гарантированно доступен.
        captureVideoSnapshot(entry, video);
        requestPreviewSeek(entry, target, true);
      } else {
        // Кадр уже актуален — отменяем отложенный/лишний превью-поиск.
        entry.previewTarget = null;
      }
      return { source: video, width: dims.width, height: dims.height };
    }
    if (entry.settled && !entry.ok) return null;
    if (video.readyState >= 1) requestPreviewSeek(entry, target, false);
    return snapshotSource(entry);
  }

  // Экспорт: всегда пауза, затем точный seek с ожиданием кадра.
  prepareVideoForExactFrame(entry);
  const ready = await entry.promise;
  if (!ready) return null;
  const duration = effectiveVideoDuration(entry, durationHint);
  const target = videoTargetAt(time, duration);
  const ok = await enqueueExportSeek(entry, target, VIDEO_SEEK_TIMEOUT_MS);
  if (!ok) return null;
  if (video.readyState < 2) return null;
  const dims = videoSourceDims(video, fallbackWidth, fallbackHeight);
  if (!dims) return null;
  return { source: video, width: dims.width, height: dims.height };
}

// ---------------------------------------------------------------------------
// Формы и отрисовка
// ---------------------------------------------------------------------------

/** Кэш Path2D по строке `d`: SVG-формы переиспользуют пути между кадрами. */
const path2dCache = new Map<string, Path2D | null>();
const PATH2D_CACHE_LIMIT = 256;

function getSvgPath(d: string): Path2D | null {
  if (path2dCache.has(d)) return path2dCache.get(d) ?? null;
  let path: Path2D | null = null;
  try {
    path = new Path2D(d);
  } catch {
    path = null;
  }
  if (path2dCache.size >= PATH2D_CACHE_LIMIT) path2dCache.clear();
  path2dCache.set(d, path);
  return path;
}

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
  const path = getSvgPath(d);
  if (!path) return false;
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

  // Примитивы, которые рисуются геометрией Canvas (без SVG-пути).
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
      break;
  }

  // Любая SVG-форма из BUILTIN_SHAPE_PATHS (arch, heart, star, blob, diamond, hexagon,
  // triangle, leaf, flower, ...): список kind'ов не хардкодим — новые формы подхватываются
  // из карты домена автоматически.
  const def = builtinShapes[kind];
  if (def && typeof def.d === 'string' && def.d.trim() && isValidViewBox(def.viewBox)) {
    if (clipWithSvgPath(ctx, def.d, def.viewBox, x, y, w, h)) return;
  }
  clipRect(ctx, x, y, w, h);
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
 * Нормализует угол поворота ячейки (градусы по часовой стрелке) к [0, 360).
 * 0 — поворот не применяется вовсе (кратные 360° не дают лишних трансформаций).
 */
function normalizeCellRotation(rotation: unknown): number {
  if (!isFiniteNumber(rotation) || rotation === 0) return 0;
  const normalized = ((rotation % 360) + 360) % 360;
  return normalized === 0 ? 0 : normalized;
}

/**
 * Поворачивает контекст вокруг центра не повёрнутого bbox ячейки (cellX/cellY/cellW/cellH —
 * пиксельные координаты холста коллажа) на `deg` градусов по часовой стрелке.
 * Вызывать внутри ctx.save(); после этого ячейка рисуется в локальных координатах (0, 0, w, h):
 * локальная точка (0,0) — верхний левый угол ячейки до поворота, (w/2, h/2) — её центр.
 */
function applyCellRotation(
  ctx: CanvasRenderingContext2D,
  deg: number,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
): void {
  ctx.translate(cellX + cellW / 2, cellY + cellH / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.translate(-cellW / 2, -cellH / 2);
}

/**
 * Геометрия вписывания медиа в ячейку (cover / contain / stretch + zoom и смещение кропа).
 * zoom может быть < 1: картинка становится меньше ячейки, вокруг остаётся «воздух»;
 * смещение ограничено так, чтобы картинка не выходила за ячейку (или не отрывалась от неё,
 * если она больше ячейки).
 */
function computeMediaRect(
  srcW: number,
  srcH: number,
  cell: SceneCell,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
): { dx: number; dy: number; drawW: number; drawH: number } {
  const crop = cell.crop as unknown as
    | { zoom?: number; offsetX?: number; offsetY?: number; mode?: unknown }
    | undefined;
  const mode = readFillMode(crop);
  const rawZoom = crop && isFiniteNumber(crop.zoom) ? crop.zoom : 1;
  const zoom = rawZoom > 0 ? clamp(rawZoom, MIN_ZOOM, MAX_ZOOM) : 1;

  let drawW: number;
  let drawH: number;
  if (mode === 'stretch') {
    // Непропорциональное растяжение: заполняем ячейку (с учётом зума).
    drawW = cellW * zoom;
    drawH = cellH * zoom;
  } else {
    const baseScale =
      mode === 'contain'
        ? Math.min(cellW / srcW, cellH / srcH)
        : Math.max(cellW / srcW, cellH / srcH);
    const scale = baseScale * zoom;
    drawW = srcW * scale;
    drawH = srcH * scale;
  }

  // Допустимый сдвиг центра в долях ячейки: |cell - draw| / 2.
  //  - draw >= cell (cover/zoom>1): не даём открыть пустоту у края ячейки;
  //  - draw < cell (contain / zoom<1 / stretch zoom<1): картинка остаётся внутри ячейки.
  const maxShiftX = Math.abs(cellW - drawW) / 2;
  const maxShiftY = Math.abs(cellH - drawH) / 2;
  const maxOffX = maxShiftX / cellW;
  const maxOffY = maxShiftY / cellH;
  const offX = clamp(crop && isFiniteNumber(crop.offsetX) ? crop.offsetX : 0, -maxOffX, maxOffX);
  const offY = clamp(crop && isFiniteNumber(crop.offsetY) ? crop.offsetY : 0, -maxOffY, maxOffY);

  const centerX = cellX + cellW / 2 + offX * cellW;
  const centerY = cellY + cellH / 2 + offY * cellH;
  return { dx: centerX - drawW / 2, dy: centerY - drawH / 2, drawW, drawH };
}

/**
 * Рисует медиа в ячейку: вписывание по режиму crop.mode (cover/contain/stretch) + zoom
 * (включая < 1) + ограниченный сдвиг кропа, всё внутри клипа по форме ячейки.
 * Возвращает false, если drawImage не удался.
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

  const { dx, dy, drawW, drawH } = computeMediaRect(srcW, srcH, cell, cellX, cellY, cellW, cellH);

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
  const mode: RenderMode =
    opts.playing === true ? 'playing' : opts.preview === true ? 'preview' : 'export';
  const playbackToken = mode === 'playing' ? ++playbackTokenSeq : 0;
  const sceneTime = isFiniteNumber(scene.time) ? scene.time : 0;
  // Live Photo в обычном режиме («Кадр») проигрывается в реальном времени, как GIF,
  // чтобы её движение было видно сразу, без переключения в Motion и без нажатия Play.
  const realtimeLive = opts.liveRealtime === true && mode === 'preview';
  const realtimePlaybackToken = realtimeLive ? ++playbackTokenSeq : 0;
  const realtimeSeconds =
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
  // В экспорте и при воспроизведении Motion GIF синхронизирован со временем сцены,
  // в статичном превью — с реальными часами (анимация в реальном времени).
  const gifTimeMs = isFiniteNumber(opts.gifTimeMs)
    ? opts.gifTimeMs
    : mode === 'export' || mode === 'playing'
      ? sceneTime * 1000
      : typeof performance !== 'undefined'
        ? performance.now()
        : Date.now();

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
        // Live Photo: движущаяся часть живёт по своему URL и тоже должна оставаться в кэше.
        const live = asset.live;
        if (live && typeof live.videoUrl === 'string' && live.videoUrl) {
          activeUrls.add(live.videoUrl);
        }
      }
    }
    // Освобождаем ресурсы медиа, удалённых из проекта.
    pruneMediaCache(activeUrls);
    // Вне playback (паузное превью и экспорт) все кэшированные видео должны стоять:
    // после остановки playback они не продолжают играть в фоне (в т.ч. live-часть при t=0).
    // Исключение — Live Photo, которые в режиме «Кадр» играют в реальном времени.
    const liveSkip = new Set<string>();
    if (realtimeLive) {
      for (const asset of mediaById.values()) {
        if (asset.kind === 'image' && asset.live?.videoUrl) liveSkip.add(asset.live.videoUrl);
      }
    }
    if (mode !== 'playing') pauseAllCachedVideos(liveSkip);

    interface DrawItem {
      cell: SceneCell;
      opacity: number;
      cellX: number;
      cellY: number;
      cellW: number;
      cellH: number;
      entry: MediaEntry;
      /** Live Photo: asset.live.duration (приоритетнее длительности клипа). */
      durationHint: number | undefined;
      assetWidth: number;
      assetHeight: number;
      /** Live Photo, проигрываемая в реальном времени в обычном превью. */
      liveRealtime: boolean;
      /** Статичный кадр Live Photo — показывается, пока видео ещё грузит первый кадр. */
      stillEntry?: ImageEntry;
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

      // Live Photo (kind === 'image' + asset.live): в Motion (time > 0.001) и в
      // realtime-превью «Кадра» рисуем движущуюся часть как видео; при t=0 в Motion —
      // статичный кадр.
      const live = asset.kind === 'image' ? asset.live : undefined;
      const isLiveMotion =
        !!live &&
        typeof live.videoUrl === 'string' &&
        live.videoUrl.length > 0 &&
        (sceneTime > LIVE_STILL_EPSILON || realtimeLive);

      let entry: MediaEntry;
      let durationHint: number | undefined;
      let stillEntry: ImageEntry | undefined;
      if (asset.kind === 'video') {
        entry = getVideoEntry(asset.url);
      } else if (isGifAsset(asset)) {
        // Анимированный GIF: WebKitGTK не проигрывает его через drawImage(<img>),
        // поэтому кадры декодируются заранее и выбираются по времени в item-отрисовке.
        entry = getGifEntry(asset.url);
      } else if (isLiveMotion && live) {
        entry = getVideoEntry(live.videoUrl);
        durationHint = isFiniteNumber(live.duration) && live.duration > 0 ? live.duration : undefined;
        if (realtimeLive) stillEntry = getImageEntry(asset.url);
      } else {
        entry = getImageEntry(asset.url);
      }

      const assetWidth = isFiniteNumber(asset.width) && asset.width > 0 ? asset.width : 0;
      const assetHeight = isFiniteNumber(asset.height) && asset.height > 0 ? asset.height : 0;

      items.push({
        cell,
        opacity,
        cellX,
        cellY,
        cellW,
        cellH,
        entry,
        durationHint,
        assetWidth,
        assetHeight,
        liveRealtime: realtimeLive && isLiveMotion,
        stillEntry,
      });
    }
    // Холст коллажа может не совпадать с кадром (поля) — ячейки не должны вылезать за его пределы.
    const needsCanvasClip =
      canvasX > 0.01 || canvasY > 0.01 || canvasW < W - 0.01 || canvasH < H - 0.01;

    try {
      for (const item of items) {
        const { cell, opacity, cellX, cellY, cellW, cellH, entry, durationHint, assetWidth, assetHeight } =
          item;

        let source: CanvasImageSource | null = null;
        let srcW = 0;
        let srcH = 0;

        if (entry.kind === 'image') {
          if (await waitImageReady(entry)) {
            source = entry.img;
            srcW = entry.img.naturalWidth;
            srcH = entry.img.naturalHeight;
          }
        } else if (entry.kind === 'gif') {
          const animation = await waitGifReady(entry);
          if (animation) {
            const frameIndex = gifFrameIndexAt(animation, gifTimeMs);
            const frame = animation.frames[frameIndex] ?? animation.frames[0];
            const scratch = frame ? getGifScratch(animation.width, animation.height) : null;
            if (frame && scratch) {
              scratch.ctx.putImageData(frame, 0, 0);
              source = scratch.canvas;
              srcW = animation.width;
              srcH = animation.height;
            }
          }
        } else {
          const useRealtime = item.liveRealtime;
          const frame = await acquireVideoFrame(
            entry,
            useRealtime ? realtimeSeconds : sceneTime,
            {
              mode: useRealtime ? 'playing' : mode,
              realtime: useRealtime,
              durationHint,
              fallbackWidth: assetWidth,
              fallbackHeight: assetHeight,
              playbackToken: useRealtime ? realtimePlaybackToken : playbackToken,
            },
          );
          if (frame) {
            source = frame.source;
            srcW = frame.width;
            srcH = frame.height;
          } else if (item.stillEntry && (await waitImageReady(item.stillEntry))) {
            // Пока видео Live Photo грузит первый кадр — показываем статичную картинку.
            source = item.stillEntry.img;
            srcW = item.stillEntry.img.naturalWidth;
            srcH = item.stillEntry.img.naturalHeight;
          }
        }

        // Поворот ячейки (градусы по часовой стрелке) вокруг центра её не повёрнутого bbox.
        // Клип холста коллажа применяется до поворота (в экранных координатах), затем контекст
        // поворачивается, и медиа/клип формы/плейсхолдер рисуются в локальных координатах (0,0,w,h).
        // Позиция и размеры ячейки при этом не меняются — только отрисовка.
        const rotation = normalizeCellRotation(cell.rotation);
        const rotated = rotation !== 0;
        const drawX = rotated ? 0 : cellX;
        const drawY = rotated ? 0 : cellY;

        let drawn = false;
        if (source) {
          ctx.save();
          try {
            if (needsCanvasClip) {
              ctx.beginPath();
              ctx.rect(canvasX, canvasY, canvasW, canvasH);
              ctx.clip();
            }
            if (rotated) applyCellRotation(ctx, rotation, cellX, cellY, cellW, cellH);
            drawn = drawMedia(ctx, source, srcW, srcH, cell, opacity, drawX, drawY, cellW, cellH);
          } catch {
            // Битый/недодекодированный кадр не должен ронять весь коллаж в пустоту:
            // эта ячейка просто получит плейсхолдер, остальные отрисуются.
            drawn = false;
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
            if (rotated) applyCellRotation(ctx, rotation, cellX, cellY, cellW, cellH);
            drawPlaceholder(ctx, cell.shape, opacity, drawX, drawY, cellW, cellH);
          } finally {
            ctx.restore();
          }
        }
      }
    } finally {
      // В playback-режиме видео, не участвующие в кадре (скрытые/удалённые ячейки), не должны играть.
      if (mode === 'playing') pauseUnusedPlayingVideos(playbackToken);
    }
  } finally {
    ctx.restore();
  }
}
