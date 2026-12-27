/**
 * Экспорт «Коллагена»: PNG, JPEG, PDF (без внешних зависимостей) и видео MP4/WebM/GIF
 * (через нативный бэкенд Tauri + ffmpeg; в обычном браузере — только WebM через MediaRecorder).
 */
import { evaluateScene } from '../domain';
import { DEFAULT_CROP } from '../domain/defaults';
import type {
  CropState,
  ExportProgress,
  ExportResult,
  ExportStillOptions,
  ExportVideoOptions,
  Project,
} from '../domain/types';
import { renderScene } from '../render/renderScene';
import { buildPdfFromJpeg } from './pdf';
import { isGifAsset } from '../lib/gif';
import { translateNow } from '../i18n';

export { renderScene, clearMediaCache } from '../render/renderScene';
export { buildPdfFromJpeg } from './pdf';
export type {
  ExportProgress,
  ExportResult,
  ExportStillOptions,
  ExportVideoOptions,
} from '../domain/types';

/** Ошибка отмены экспорта пользователем (закрыл диалог сохранения / нажал «Отмена»). */
export class ExportCancelledError extends Error {
  constructor(message = 'Экспорт отменён') {
    super(message);
    this.name = 'ExportCancelledError';
    // Сохраняем корректную цепочку прототипов (важно для instanceof после сборки/транспиляции).
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Возвращает true, если код выполняется внутри окна Tauri (v2). */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const w = window as unknown as Record<string, unknown>;
    return '__TAURI_INTERNALS__' in w || '__TAURI__' in w;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Вспомогательные утилиты
// ---------------------------------------------------------------------------

const DEFAULT_FILE_NAME = 'Коллаген';
const KNOWN_EXT_RE = /\.(png|jpe?g|pdf|mp4|webm|gif)$/i;

function clamp01(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** Превращает пользовательское имя файла в безопасное базовое имя без расширения. */
function makeBaseName(fileName: string | undefined, fallback = DEFAULT_FILE_NAME): string {
  let base = typeof fileName === 'string' ? fileName.trim() : '';
  base = base.replace(/^.*[\\/]/, ''); // отрезаем путь, если он случайно передан
  base = base.replace(KNOWN_EXT_RE, '');
  // Убираем символы, недопустимые в именах файлов популярных ОС.
  base = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim();
  base = base.replace(/[. ]+$/, '').trim();
  return base || fallback;
}

function pathBaseName(path: string): string {
  const base = path.replace(/^.*[\\/]/, '');
  return base || path;
}

function ensureExtension(path: string, ext: string): string {
  const lower = path.toLowerCase();
  const allowed = ext === 'jpg' || ext === 'jpeg' ? ['jpg', 'jpeg'] : [ext];
  if (allowed.some((e) => lower.endsWith(`.${e}`))) return path;
  return `${path}.${ext}`;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Ручной base64-энкодер (запасной путь, если btoa недоступен). */
function base64Manual(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_ALPHABET[b2 & 63] : '=';
  }
  return out;
}

/** Кодирует байты в base64 (без префикса data:), порциями, чтобы не переполнить стек. */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const CHUNK = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
      binary += String.fromCharCode.apply(null, slice as unknown as number[]);
    }
    return btoa(binary);
  }
  return base64Manual(bytes);
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Не удалось закодировать изображение'));
        },
        type,
        quality,
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function makeProgressReporter(onProgress?: (p: ExportProgress) => void): (p: ExportProgress) => void {
  return (p: ExportProgress) => {
    if (!onProgress) return;
    try {
      onProgress(p);
    } catch {
      /* ошибка слушателя прогресса не должна срывать экспорт */
    }
  };
}

// ---------------------------------------------------------------------------
// Сохранение файлов
// ---------------------------------------------------------------------------

interface SaveSpec {
  base: string;
  ext: string;
  mime: string;
  filterName: string;
  filterExts: string[];
  title: string;
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Даём браузеру время начать скачивание, затем освобождаем URL.
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* noop */
    }
  }, 4000);
}

function saveBytesInBrowser(bytes: Uint8Array, fileName: string, mime: string): ExportResult {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  triggerBrowserDownload(new Blob([ab], { type: mime }), fileName);
  return { fileName };
}

/** Сохранение в Tauri: системный диалог `save` → команда Rust `save_binary_file`. */
async function saveBytesInTauri(
  bytes: Uint8Array,
  spec: SaveSpec,
  presetPath?: string,
): Promise<ExportResult> {
  let path: string;
  if (presetPath && presetPath.trim()) {
    path = ensureExtension(presetPath.trim(), spec.ext);
  } else {
    const [core, dialog] = await Promise.all([
      import('@tauri-apps/api/core'),
      import('@tauri-apps/plugin-dialog'),
    ]);
    const chosen = await dialog.save({
      title: spec.title,
      defaultPath: `${spec.base}.${spec.ext}`,
      filters: [{ name: spec.filterName, extensions: spec.filterExts }],
    });
    if (!chosen || typeof chosen !== 'string' || !chosen.trim()) {
      throw new ExportCancelledError();
    }
    path = ensureExtension(chosen, spec.ext);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('save_binary_file', { path, base64Data: bytesToBase64(bytes) });
  return { fileName: pathBaseName(path), path };
}

// ---------------------------------------------------------------------------
// Статичные изображения и PDF
// ---------------------------------------------------------------------------

/**
 * Рендерит один кадр проекта в новый canvas ширины `options.width`
 * (высота = round(width / project.frameAspect)).
 */
export async function renderStillCanvas(
  project: Project,
  time: number,
  options: ExportStillOptions,
): Promise<HTMLCanvasElement> {
  const aspect = isFinitePositive(project.frameAspect) ? project.frameAspect : 1;
  const width = Math.max(1, Math.round(isFinitePositive(options.width) ? options.width : 1280));
  const height = Math.max(1, Math.round(width / aspect));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать 2D-контекст холста');

  const scene = evaluateScene(project, time);
  await renderScene(ctx, project, scene, width, height);
  return canvas;
}

/**
 * Экспортирует кадр в PNG, JPEG или PDF.
 * Имя файла — базовое (без расширения); расширение добавляется автоматически.
 */
export async function exportStill(
  project: Project,
  time: number,
  options: ExportStillOptions,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const report = makeProgressReporter(onProgress);
  report({ phase: 'preparing', ratio: 0 });

  try {
    if (signal?.aborted) throw new ExportCancelledError();
    const format = options.format;
    if (format !== 'png' && format !== 'jpeg' && format !== 'pdf') {
      throw new Error(`Неизвестный формат экспорта: ${String(format)}`);
    }
    const base = makeBaseName(options.fileName);
    const quality = clamp01(options.quality ?? 0.92, 0.92);

    report({ phase: 'rendering', ratio: 0.3 });
    const canvas = await renderStillCanvas(project, time, options);
    if (signal?.aborted) throw new ExportCancelledError();

    let bytes: Uint8Array;
    let spec: SaveSpec;

    if (format === 'png') {
      const blob = await canvasToBlob(canvas, 'image/png');
      bytes = new Uint8Array(await blob.arrayBuffer());
      spec = {
        base,
        ext: 'png',
        mime: 'image/png',
        filterName: 'PNG',
        filterExts: ['png'],
        title: translateNow('dialog.saveImage', { format: 'PNG' }),
      };
    } else if (format === 'jpeg') {
      const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
      bytes = new Uint8Array(await blob.arrayBuffer());
      spec = {
        base,
        ext: 'jpg',
        mime: 'image/jpeg',
        filterName: 'JPEG',
        filterExts: ['jpg', 'jpeg'],
        title: translateNow('dialog.saveImage', { format: 'JPEG' }),
      };
    } else {
      // PDF: одна страница с встроенным JPEG; DPI задаёт физический размер страницы.
      const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
      const jpegBytes = new Uint8Array(await blob.arrayBuffer());
      const dpi = isFinitePositive(options.dpi) ? options.dpi : 300;
      bytes = buildPdfFromJpeg(jpegBytes, canvas.width, canvas.height, dpi);
      spec = {
        base,
        ext: 'pdf',
        mime: 'application/pdf',
        filterName: 'PDF',
        filterExts: ['pdf'],
        title: translateNow('dialog.savePdf'),
      };
    }

    report({ phase: 'saving', ratio: 0.8 });
    if (signal?.aborted) throw new ExportCancelledError();
    let result: ExportResult;
    if (isTauriRuntime()) {
      result = await saveBytesInTauri(bytes, spec, options.savePath);
    } else {
      result = saveBytesInBrowser(bytes, `${base}.${spec.ext}`, spec.mime);
    }

    report({ phase: 'done', ratio: 1 });
    return result;
  } catch (err) {
    if (err instanceof ExportCancelledError) {
      report({ phase: 'cancelled', ratio: 0 });
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Видео
// ---------------------------------------------------------------------------

function computeVideoSize(project: Project, requestedWidth: number): { width: number; height: number } {
  const aspect = isFinitePositive(project.frameAspect) ? project.frameAspect : 1;
  const rawW = Math.max(2, Math.round(isFinitePositive(requestedWidth) ? requestedWidth : 1280));
  const width = Math.max(2, rawW - (rawW % 2));
  const rawH = Math.max(2, Math.round(width / aspect));
  const height = Math.max(2, rawH - (rawH % 2));
  return { width, height };
}

function normalizeFps(fps: number): number {
  if (!isFinitePositive(fps)) return 30;
  return Math.min(120, Math.max(1, Math.round(fps)));
}

function makeJobId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `exp_${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback below */
  }
  return `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

interface VideoPlan {
  format: ExportVideoOptions['format'];
  ext: 'mp4' | 'webm' | 'gif';
  width: number;
  height: number;
  fps: number;
  /** Подсказка качества для кодека ffmpeg (0..1). */
  quality: number;
  /** Качество JPEG-кадров, передаваемых в ffmpeg (0..1). */
  frameQuality: number;
  duration: number;
  totalFrames: number;
  base: string;
  savePath?: string;
  /** В ролике нет анимации (один макет, нет видео/Live/GIF и меняющихся ключей). */
  staticStill: boolean;
}

function sameCrop(a: CropState | undefined, b: CropState | undefined): boolean {
  const x = a ?? DEFAULT_CROP;
  const y = b ?? DEFAULT_CROP;
  return (
    Math.abs(x.zoom - y.zoom) < 1e-6 &&
    Math.abs(x.offsetX - y.offsetX) < 1e-6 &&
    Math.abs(x.offsetY - y.offsetY) < 1e-6 &&
    (x.mode ?? 'cover') === (y.mode ?? 'cover')
  );
}

/**
 * Проверяет, что кадр коллажа не меняется со временем. Тогда для видео достаточно
 * отрендерить один кадр и зациклить его в ffmpeg — это в десятки раз быстрее.
 */
function isStaticCollage(project: Project): boolean {
  if ((project.layoutKeys?.length ?? 0) > 1) return false;
  const mediaById = new Map(project.media.map((m) => [m.id, m]));
  const usedMediaIds = new Set<string>();
  for (const key of project.layoutKeys ?? []) {
    for (const c of key.cells) {
      const mid = project.cells[c.cellId]?.mediaId;
      if (mid) usedMediaIds.add(mid);
    }
  }
  for (const id of usedMediaIds) {
    const m = mediaById.get(id);
    if (!m) continue;
    if (m.kind === 'video' || m.live || isGifAsset(m)) return false;
  }
  for (const [cellId, keys] of Object.entries(project.mediaKeys ?? {})) {
    if (!keys || keys.length === 0) continue;
    const base = project.cells[cellId]?.crop ?? DEFAULT_CROP;
    for (const k of keys) {
      if (!sameCrop(k.crop, base)) return false;
    }
  }
  return true;
}

function planVideo(project: Project, options: ExportVideoOptions): VideoPlan {
  const { width, height } = computeVideoSize(project, options.width);
  const fps = normalizeFps(options.fps);
  const duration = isFinitePositive(project.duration) ? project.duration : 0;
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const quality = clamp01(options.quality ?? 0.85, 0.85);
  const base = makeBaseName(options.fileName);
  const format = options.format;
  // Для GIF качество управляет палитрой/дизерингом, а JPEG-кадры держим чище,
  // чтобы артефакты сжатия не превращались в «шум» палитры и огромный файл.
  const frameQuality = format === 'gif' ? Math.max(0.82, quality) : clamp01(options.quality ?? 0.92, 0.92);
  const ext: VideoPlan['ext'] = format === 'mp4' ? 'mp4' : format === 'webm' ? 'webm' : 'gif';
  return {
    format,
    ext,
    width,
    height,
    fps,
    quality,
    frameQuality,
    duration,
    totalFrames,
    base,
    savePath: options.savePath,
    staticStill: isStaticCollage(project),
  };
}

async function exportVideoInTauri(
  project: Project,
  plan: VideoPlan,
  report: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const { format, ext, width, height, fps, quality, frameQuality, totalFrames, base } = plan;
  const { invoke } = await import('@tauri-apps/api/core');
  let path: string;
  if (plan.savePath && plan.savePath.trim()) {
    path = ensureExtension(plan.savePath.trim(), ext);
  } else {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const dialogInfo =
      format === 'gif'
        ? { title: translateNow('dialog.exportGif'), name: 'GIF' }
        : {
            title: translateNow('dialog.exportVideo', { format: format.toUpperCase() }),
            name: format.toUpperCase(),
          };

    const chosen = await save({
      title: dialogInfo.title,
      defaultPath: `${base}.${ext}`,
      filters: [{ name: dialogInfo.name, extensions: [ext] }],
    });
    if (!chosen || typeof chosen !== 'string' || !chosen.trim()) {
      throw new ExportCancelledError();
    }
    path = ensureExtension(chosen, ext);
  }

  if (signal?.aborted) throw new ExportCancelledError();

  const jobId = makeJobId();
  await invoke('video_begin', { jobId, width, height });

  // Отмена во время кодирования ffmpeg: просим Rust завершить процесс.
  const cancelBackend = () => {
    void invoke('video_cancel', { jobId }).catch(() => {
      /* noop */
    });
  };
  if (signal?.aborted) {
    cancelBackend();
    throw new ExportCancelledError();
  }
  signal?.addEventListener('abort', cancelBackend, { once: true });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d');
  if (!ctx) {
    try {
      await invoke('video_cancel', { jobId });
    } catch {
      /* noop */
    }
    throw new Error('Не удалось создать 2D-контекст холста');
  }

  let finished = false;
  try {
    report({ phase: 'preparing', ratio: 0.02, frame: 0, totalFrames });

    if (plan.staticStill) {
      // Статичный коллаж: рендерим ОДИН кадр, ffmpeg сам зациклит его на длительность.
      const scene = evaluateScene(project, 0);
      await renderScene(ctx, project, scene, width, height);
      const blob = await canvasToBlob(canvas, 'image/jpeg', frameQuality);
      const jpegBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      await invoke('video_push_frame', { jobId, jpegBase64 });
      report({ phase: 'rendering', ratio: 0.88, frame: 1, totalFrames: 1 });
    } else {
      for (let i = 0; i < totalFrames; i += 1) {
        if (signal?.aborted) throw new ExportCancelledError();

        const t = i / fps;
        const scene = evaluateScene(project, t);
        await renderScene(ctx, project, scene, width, height);

        const blob = await canvasToBlob(canvas, 'image/jpeg', frameQuality);
        const jpegBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
        await invoke('video_push_frame', { jobId, jpegBase64 });

        report({
          phase: 'rendering',
          ratio: 0.02 + 0.86 * ((i + 1) / totalFrames),
          frame: i + 1,
          totalFrames,
        });
      }
    }

    if (signal?.aborted) throw new ExportCancelledError();

    // Кодирование ffmpeg: 0.9 → 0.97 (плавно двигаем прогресс, пока ffmpeg работает).
    report({ phase: 'encoding', ratio: 0.9, frame: totalFrames, totalFrames });
    let encodeRatio = 0.9;
    const ticker = setInterval(() => {
      encodeRatio = Math.min(0.97, encodeRatio + 0.01);
      report({ phase: 'encoding', ratio: encodeRatio, frame: totalFrames, totalFrames });
    }, 250);

    try {
      if (plan.staticStill) {
        await invoke('video_finish_still', {
          jobId,
          outputPath: path,
          format,
          fps,
          quality,
          duration: Math.max(0.1, plan.duration),
        });
      } else {
        await invoke('video_finish', {
          jobId,
          outputPath: path,
          format,
          fps,
          quality,
        });
      }
      if (signal?.aborted) throw new ExportCancelledError();
      finished = true;
    } finally {
      clearInterval(ticker);
    }

    if (signal?.aborted) throw new ExportCancelledError();
    report({ phase: 'saving', ratio: 0.98, frame: totalFrames, totalFrames });
    report({ phase: 'done', ratio: 1, frame: totalFrames, totalFrames });
    return { fileName: pathBaseName(path), path };
  } catch (err) {
    if (!finished) {
      try {
        if (signal?.aborted) cancelBackend();
        await invoke('video_cancel', { jobId });
      } catch {
        /* noop */
      }
    }
    if (signal?.aborted) throw new ExportCancelledError();
    if (err instanceof ExportCancelledError) throw err;
    throw err;
  } finally {
    signal?.removeEventListener('abort', cancelBackend);
  }
}

function pickWebmMimeType(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  try {
    for (const candidate of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    }
  } catch {
    /* noop */
  }
  return 'video/webm';
}

/**
 * Браузерный запасной путь: только WebM, запись в реальном времени через MediaRecorder.
 * MP4/GIF в браузере недоступны — нужен настольный «Коллаген» с ffmpeg.
 */
async function exportVideoInBrowser(
  project: Project,
  plan: VideoPlan,
  report: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  if (plan.format !== 'webm') {
    throw new Error('Видеоэкспорт доступен в настольном приложении «Коллаген»');
  }
  const canRecord =
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';
  if (!canRecord) {
    throw new Error('Видеоэкспорт доступен в настольном приложении «Коллаген»');
  }

  const { width, height, fps, totalFrames, base } = plan;
  const fileName = `${base}.webm`;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать 2D-контекст холста');

  const stream = canvas.captureStream(fps);
  const mimeType = pickWebmMimeType();
  // Битрейт: ~0.08–0.32 бит на пиксель в кадре (для 1080p/30fps — примерно 5–20 Мбит/с).
  const bitsPerPixel = 0.08 + plan.quality * 0.24;
  const videoBitsPerSecond = Math.round(Math.min(40_000_000, Math.max(800_000, width * height * fps * bitsPerPixel)));

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond });
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error('Видеоэкспорт доступен в настольном приложении «Коллаген»');
    }
  }

  const chunks: Blob[] = [];
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  recorder.start();
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  report({ phase: 'rendering', ratio: 0.05, frame: 0, totalFrames });

  try {
    for (let i = 0; i < totalFrames; i += 1) {
      if (signal?.aborted) throw new ExportCancelledError();

      const scene = evaluateScene(project, i / fps);
      // preview: true — не ждём точных seek'ов видео, чтобы уложиться в реальное время.
      await renderScene(ctx, project, scene, width, height, { preview: true });

      report({
        phase: 'rendering',
        ratio: 0.05 + 0.85 * ((i + 1) / totalFrames),
        frame: i + 1,
        totalFrames,
      });

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const targetTime = startedAt + ((i + 1) * 1000) / fps;
      await sleep(Math.max(0, targetTime - now), signal);
    }
    // Даём MediaRecorder захватить последний кадр.
    await sleep(Math.max(60, 1000 / fps), signal);
    if (signal?.aborted) throw new ExportCancelledError();
  } finally {
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } catch {
      /* noop */
    }
    stream.getTracks().forEach((track) => track.stop());
  }

  await stopped;
  if (signal?.aborted) throw new ExportCancelledError();

  report({ phase: 'saving', ratio: 0.95, frame: totalFrames, totalFrames });
  const blob = new Blob(chunks, { type: mimeType.split(';')[0] || 'video/webm' });
  triggerBrowserDownload(blob, fileName);
  report({ phase: 'done', ratio: 1, frame: totalFrames, totalFrames });
  return { fileName };
}

/**
 * Экспортирует видео (MP4/WebM/GIF).
 * В Tauri: рендер JPEG-кадров → Rust/ffmpeg. В браузере: только WebM (MediaRecorder).
 */
export async function exportVideo(
  project: Project,
  options: ExportVideoOptions,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const report = makeProgressReporter(onProgress);
  report({ phase: 'preparing', ratio: 0 });

  try {
    if (options.format !== 'mp4' && options.format !== 'webm' && options.format !== 'gif') {
      throw new Error(`Неизвестный формат видео: ${String(options.format)}`);
    }
    if (signal?.aborted) throw new ExportCancelledError();

    const plan = planVideo(project, options);
    const result = isTauriRuntime()
      ? await exportVideoInTauri(project, plan, report, signal)
      : await exportVideoInBrowser(project, plan, report, signal);
    return result;
  } catch (err) {
    if (err instanceof ExportCancelledError) {
      report({ phase: 'cancelled', ratio: 0 });
    }
    throw err;
  }
}
