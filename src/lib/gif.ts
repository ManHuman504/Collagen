import { decompressFrames, parseGIF } from 'gifuct-js';
import type { MediaAsset } from '../domain/types';

/** Минимальные поля ассета, по которым определяем GIF. */
type GifAssetLike = Pick<MediaAsset, 'kind' | 'name' | 'mime'>;

/**
 * Анимированный (или обычный) GIF, разложенный на готовые кадры-канвасы.
 * Кадры уже скомпонованы с учётом прозрачности и disposal-методов GIF89a.
 */
export interface GifAnimation {
  width: number;
  height: number;
  /**
   * Готовые кадры (RGBA). Храним именно ImageData, а не canvas: в WebKitGTK 2.54
   * рисование с detached-канваса на detached-канвас может давать пустые кадры,
   * а getImageData/putImageData работают надёжно и на CPU.
   */
  frames: ImageData[];
  /** Длительность каждого кадра в миллисекундах. */
  delaysMs: number[];
  /** Полная длительность цикла в миллисекундах (всегда > 0). */
  totalMs: number;
}

/** Ограничение памяти под кадры одного GIF (декодированные RGBA-канвасы). */
const MAX_GIF_FRAME_BYTES = 320 * 1024 * 1024;
const MAX_GIF_FRAMES = 600;

export function isGifAsset(asset: GifAssetLike): boolean {
  if (asset.kind !== 'image') return false;
  if (asset.mime && /^image\/gif/i.test(asset.mime)) return true;
  return /\.gif(?:\?|#|$)/i.test(asset.name);
}

function clampDelay(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 100;
  // Совсем короткие задержки браузеры обычно поднимают до 20 мс, слишком длинные — режем.
  return Math.max(20, Math.min(60_000, Math.round(value)));
}

/**
 * Декодирует GIF (ArrayBuffer) в массив полностью скомпонованных кадров.
 * Возвращает null, если файл повреждён или не содержит изображений.
 */
export function decodeGif(buffer: ArrayBuffer): GifAnimation | null {
  try {
    const parsed = parseGIF(buffer);
    const rawFrames = decompressFrames(parsed, true);
    if (!rawFrames || rawFrames.length === 0) return null;

    const width = Math.max(1, Math.floor(parsed.lsd?.width || 0));
    const height = Math.max(1, Math.floor(parsed.lsd?.height || 0));
    if (width > 8192 || height > 8192) return null;

    const bytesPerFrame = width * height * 4;
    const frameBudget = Math.max(1, Math.min(MAX_GIF_FRAMES, Math.floor(MAX_GIF_FRAME_BYTES / bytesPerFrame)));
    const useFrames = rawFrames.slice(0, frameBudget);

    const work = document.createElement('canvas');
    work.width = width;
    work.height = height;
    const wctx = work.getContext('2d', { willReadFrequently: true });
    if (!wctx) return null;

    const patchCanvas = document.createElement('canvas');
    const pctx = patchCanvas.getContext('2d');
    if (!pctx) return null;

    const frames: ImageData[] = [];
    const delaysMs: number[] = [];

    for (const frame of useFrames) {
      const dims = frame.dims;
      if (!dims || dims.width <= 0 || dims.height <= 0) continue;
      const expected = dims.width * dims.height * 4;
      if (!frame.patch || frame.patch.length < expected) continue;

      const disposal = frame.disposalType ?? 0;
      // Disposal 3: после показа кадра вернуть область к состоянию до этого кадра.
      const restore = disposal === 3 ? wctx.getImageData(0, 0, width, height) : null;

      // Патч кадра рисуем со смещением; прозрачные пиксели не затирают уже нарисованное.
      if (patchCanvas.width !== dims.width) patchCanvas.width = dims.width;
      if (patchCanvas.height !== dims.height) patchCanvas.height = dims.height;
      pctx.clearRect(0, 0, dims.width, dims.height);
      const pixels = new Uint8ClampedArray(expected);
      pixels.set(frame.patch.subarray(0, expected));
      pctx.putImageData(new ImageData(pixels, dims.width, dims.height), 0, 0);
      wctx.drawImage(patchCanvas, dims.left, dims.top);

      // Снимок делаем через getImageData: он сразу фиксирует пиксели кадра
      // (в WebKitGTK ленивое копирование canvas→canvas для detached-канвасов ненадёжно).
      frames.push(wctx.getImageData(0, 0, width, height));
      delaysMs.push(clampDelay(frame.delay));

      // Подготавливаем фон для следующего кадра.
      if (disposal === 2) {
        wctx.clearRect(dims.left, dims.top, dims.width, dims.height);
      } else if (disposal === 3 && restore) {
        wctx.putImageData(restore, 0, 0);
      }
    }

    if (frames.length === 0) return null;
    const totalMs = delaysMs.reduce((sum, d) => sum + d, 0);
    return { width, height, frames, delaysMs, totalMs: Math.max(1, totalMs) };
  } catch {
    return null;
  }
}

/** Индекс кадра анимации для момента времени `timeMs` (цикл зациклен). */
export function gifFrameIndexAt(anim: GifAnimation, timeMs: number): number {
  const count = anim.frames.length;
  if (count <= 1) return 0;
  const total = anim.totalMs > 0 ? anim.totalMs : 1;
  let t = timeMs % total;
  if (t < 0) t += total;
  let acc = 0;
  for (let i = 0; i < count; i += 1) {
    acc += anim.delaysMs[i] ?? 100;
    if (t < acc) return i;
  }
  return count - 1;
}
