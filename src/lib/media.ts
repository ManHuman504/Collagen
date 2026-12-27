import type { MediaAsset } from '../domain/types';
import { uid } from '../domain/defaults';
import { extractMotionPhoto, isJpeg } from './livePhoto';

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const HEIC_EXT = /\.(heic|heif)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|ogv|ogg)$/i;

export function guessMediaKind(file: File): 'image' | 'video' | null {
  if (HEIC_EXT.test(file.name)) return 'image';
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (IMAGE_EXT.test(file.name)) return 'image';
  if (VIDEO_EXT.test(file.name)) return 'video';
  return null;
}

export function isHeicFile(name: string, mime?: string): boolean {
  if (HEIC_EXT.test(name)) return true;
  return !!mime && /image\/hei[cf]/i.test(mime);
}

function toAsciiHex(bytes: Uint8Array, start: number, end: number): string {
  const slice = bytes.subarray(start, Math.min(end, start + 32));
  let out = '';
  for (let i = 0; i < slice.length; i += 1) out += slice[i].toString(16).padStart(2, '0');
  return out;
}

/** Checks the ISO-BMFF ftyp brand for HEIC/HEIF files even without a trustworthy extension. */
async function looksLikeHeicBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 16) return false;
  try {
    const head = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
    if (String.fromCharCode(head[4], head[5], head[6], head[7]) !== 'ftyp') return false;
    const brand = String.fromCharCode(head[8], head[9], head[10], head[11]);
    return /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(brand) || /heic|heix|mif1/.test(toAsciiHex(head, 8, 32));
  } catch {
    return false;
  }
}

async function convertHeicToJpeg(blob: Blob): Promise<Blob> {
  const mod = await import('heic2any');
  const convert = (mod as unknown as { default?: unknown }).default ?? mod;
  if (typeof convert !== 'function') throw new Error('heic decoder unavailable');
  const result = await (convert as (options: { blob: Blob; toType: string; quality: number }) => Promise<Blob | Blob[]>)({
    blob,
    toType: 'image/jpeg',
    quality: 0.92,
  });
  const out = Array.isArray(result) ? result[0] : result;
  if (!out || out.size === 0) throw new Error('heic decode failed');
  return out.type === 'image/jpeg' ? out : new Blob([out], { type: 'image/jpeg' });
}

function probeImage(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('image load timeout'))), 12000);
    img.onload = () => {
      const dims = {
        width: img.naturalWidth || 1,
        height: img.naturalHeight || 1,
      };
      if (typeof img.decode === 'function') {
        // decode() ловит обрезанные/битые файлы, у которых onload всё же сработал.
        img.decode().then(
          () => finish(() => resolve(dims)),
          () => finish(() => reject(new Error('image decode failed'))),
        );
      } else {
        finish(() => resolve(dims));
      }
    };
    img.onerror = () => finish(() => reject(new Error('image load failed')));
    img.src = url;
  });
}

function probeVideo(url: string): Promise<{ width: number; height: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    // WebKitGTK (и часть других WebView) не загружает метаданные <video>,
    // пока элемент не вставлен в DOM. Держим его невидимым и убираем после probe.
    video.style.cssText =
      'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
    const host = document.body || document.documentElement;
    try {
      host.appendChild(video);
    } catch {
      /* noop */
    }
    const cleanup = () => {
      video.removeAttribute('src');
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
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('video metadata timeout'));
    }, 12000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const width = video.videoWidth || 1;
      const height = video.videoHeight || 1;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
      cleanup();
      resolve({ width, height, duration });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new Error('video load failed'));
    };
    video.src = url;
  });
}

async function probeImageBlob(blob: Blob): Promise<{ url: string; width: number; height: number }> {
  const url = URL.createObjectURL(blob);
  try {
    const { width, height } = await probeImage(url);
    return { url, width, height };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export async function probeVideoBlob(
  blob: Blob,
): Promise<{ url: string; width: number; height: number; duration: number }> {
  const url = URL.createObjectURL(blob);
  try {
    const { width, height, duration } = await probeVideo(url);
    return { url, width, height, duration };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function prepareStill(
  raw: Blob,
  name: string,
): Promise<{ url: string; width: number; height: number; stillBlob: Blob }> {
  let blob = raw;
  const heicByName = isHeicFile(name, raw.type);
  if (heicByName || (await looksLikeHeicBlob(raw))) {
    blob = await convertHeicToJpeg(raw);
  } else if (!blob.type) {
    const lower = name.toLowerCase();
    const type = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : 'image/jpeg';
    blob = new Blob([raw], { type });
  }
  const { url, width, height } = await probeImageBlob(blob);
  return { url, width, height, stillBlob: blob };
}

async function prepareVideo(raw: Blob, name: string): Promise<{ url: string; width: number; height: number; duration: number; blob: Blob }> {
  let blob = raw;
  if (!blob.type) {
    const lower = name.toLowerCase();
    const type = lower.endsWith('.mov')
      ? 'video/quicktime'
      : lower.endsWith('.webm')
        ? 'video/webm'
        : 'video/mp4';
    blob = new Blob([raw], { type });
  }
  const probe = await probeVideoBlob(blob);
  return { ...probe, blob };
}

function isTauriRuntime(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice as unknown as number[]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes('base64,') ? b64.slice(b64.indexOf('base64,') + 7) : b64;
  const binary = atob(clean.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Перекодирует видео в H.264 MP4 через нативный ffmpeg (только в Tauri). */
async function transcodeVideoInTauri(blob: Blob): Promise<Blob | null> {
  if (!isTauriRuntime()) return null;
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0) return null;
    const { invoke } = await import('@tauri-apps/api/core');
    const outB64 = await invoke<string>('transcode_video_base64', {
      inputBase64: bytesToBase64(bytes),
    });
    if (!outB64) return null;
    const out = base64ToBytes(outB64);
    if (out.length === 0) return null;
    const buf = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    return new Blob([buf], { type: 'video/mp4' });
  } catch {
    return null;
  }
}

/**
 * Пробует подготовить видео для WebView; если кодек/контейнер не поддерживается
 * (например, HEVC из Motion Photo), перекодирует через ffmpeg в H.264 MP4.
 */
export async function prepareVideoSmart(
  raw: Blob,
  name: string,
): Promise<{ url: string; width: number; height: number; duration: number; blob: Blob }> {
  try {
    return await prepareVideo(raw, name);
  } catch (firstError) {
    const transcoded = await transcodeVideoInTauri(raw);
    if (!transcoded) throw firstError;
    return prepareVideo(transcoded, name);
  }
}

/** Legacy helper kept for single-file probing. */
export async function probeMediaFile(file: File): Promise<MediaAsset> {
  const kind = guessMediaKind(file);
  if (!kind) throw new Error(`unsupported file: ${file.name}`);
  if (kind === 'image') {
    const p = await prepareStill(file, file.name);
    return { id: uid('media'), name: file.name, kind: 'image', url: p.url, width: p.width, height: p.height };
  }
  const p = await prepareVideo(file, file.name);
  return {
    id: uid('media'),
    name: file.name,
    kind: 'video',
    url: p.url,
    width: p.width,
    height: p.height,
    duration: p.duration,
  };
}

export interface PreparedMedia {
  asset: MediaAsset;
  /** Blob to persist as the still/first media blob (converted JPEG for HEIC). */
  stillBlob: Blob;
  /** Motion clip blob for Live Photos. */
  motionBlob?: Blob;
}

export interface PrepareMediaResult {
  items: PreparedMedia[];
  failed: string[];
}

/**
 * Imports a batch of files, pairing iPhone Live Photos (same basename photo + MOV),
 * extracting Android Motion Photos from JPEG/HEIC, and converting HEIC stills to JPEG.
 */
export async function prepareMediaFiles(files: File[]): Promise<PrepareMediaResult> {
  const items: PreparedMedia[] = [];
  const failed: string[] = [];
  if (files.length === 0) return { items, failed };

  const entries = files.map((file, index) => {
    const kind = guessMediaKind(file);
    return {
      file,
      index,
      kind,
      base: fileBaseName(file.name).toLowerCase(),
      heic: isHeicFile(file.name, file.type),
    };
  });
  type Entry = (typeof entries)[number];
  const imagesByBase = new Map<string, Entry[]>();
  const videoByBase = new Map<string, Entry>();
  for (const e of entries) {
    if (e.kind === 'image') {
      const arr = imagesByBase.get(e.base) ?? [];
      arr.push(e);
      imagesByBase.set(e.base, arr);
    } else if (e.kind === 'video' && !videoByBase.has(e.base)) {
      videoByBase.set(e.base, e);
    }
  }

  const consumed = new Set<number>();
  const pairVideo = new Map<number, Entry>();
  for (const [base, imgs] of imagesByBase) {
    const vid = videoByBase.get(base);
    if (!vid) continue;
    // Prefer the non-HEIC still for the pair (no decode needed), otherwise the first image.
    const chosen = imgs.find((i) => !i.heic) ?? imgs[0];
    pairVideo.set(chosen.index, vid);
    consumed.add(vid.index);
    // Extra images sharing the same basename are treated as alternate stills of the same live photo.
    for (const img of imgs) consumed.add(img.index);
    consumed.add(chosen.index);
  }

  for (const entry of entries) {
    if (entry.kind === null) {
      failed.push(entry.file.name);
      continue;
    }
    if (entry.kind === 'video') {
      if (consumed.has(entry.index) && !pairVideo.has(entry.index)) continue;
      // Paired video entries are handled together with their still image.
      if ([...pairVideo.values()].some((v) => v.index === entry.index)) continue;
      try {
        const v = await prepareVideoSmart(entry.file, entry.file.name);
        items.push({
          asset: {
            id: uid('media'),
            name: entry.file.name,
            kind: 'video',
            url: v.url,
            width: v.width,
            height: v.height,
            duration: v.duration,
            mime: v.blob.type || entry.file.type || undefined,
          },
          stillBlob: v.blob,
        });
      } catch {
        failed.push(entry.file.name);
      }
      continue;
    }

    // Image entry: maybe the chosen still of an iOS live pair.
    const paired = pairVideo.get(entry.index);
    if (paired) {
      let stillUrl: string | null = null;
      let motionUrl: string | null = null;
      try {
        const still = await prepareStill(entry.file, entry.file.name);
        stillUrl = still.url;
        const motion = await prepareVideoSmart(paired.file, 'motion.mp4');
        motionUrl = motion.url;
        items.push({
          asset: {
            id: uid('media'),
            name: entry.file.name,
            kind: 'image',
            url: still.url,
            width: still.width,
            height: still.height,
            mime: still.stillBlob.type || entry.file.type || undefined,
            live: { videoUrl: motion.url, duration: motion.duration, source: 'ios' },
          },
          stillBlob: still.stillBlob,
          motionBlob: motion.blob,
        });
        stillUrl = null;
        motionUrl = null;
      } catch {
        if (stillUrl) URL.revokeObjectURL(stillUrl);
        if (motionUrl) URL.revokeObjectURL(motionUrl);
        // Pair failed — try to keep the still at least.
        if (consumed.has(paired.index)) failed.push(paired.file.name);
        if (!(await tryStillOnly(entry.file, items))) failed.push(entry.file.name);
      }
      continue;
    }
    if (consumed.has(entry.index)) {
      // Was an unchosen alternate still for a paired live photo — already reported as part of the pair.
      continue;
    }

    if (entry.kind === 'image') {
      // Try Android Motion Photo extraction (JPEG/HEIC with embedded MP4 + XMP).
      let motionHandled = false;
      if (!/\.(png|webp|gif|avif|bmp|svg)$/i.test(entry.file.name)) {
        try {
          const buf = await entry.file.arrayBuffer();
          const extracted = extractMotionPhoto(new Uint8Array(buf));
          if (extracted) {
            let stillUrl: string | null = null;
            let motionUrl: string | null = null;
            try {
              const stillType = isJpeg(extracted.still) ? 'image/jpeg' : entry.file.type || 'image/heic';
              const rawStill = new Blob([extracted.still.slice()], { type: stillType });
              const still = await prepareStill(rawStill, entry.file.name);
              stillUrl = still.url;
              const rawMotion = new Blob([extracted.motion.slice()], { type: 'video/mp4' });
              const motion = await prepareVideoSmart(rawMotion, 'motion.mp4');
              motionUrl = motion.url;
              items.push({
                asset: {
                  id: uid('media'),
                  name: entry.file.name,
                  kind: 'image',
                  url: still.url,
                  width: still.width,
                  height: still.height,
                  mime: still.stillBlob.type || 'image/jpeg',
                  live: { videoUrl: motion.url, duration: motion.duration, source: 'android' },
                },
                stillBlob: still.stillBlob,
                motionBlob: motion.blob,
              });
              stillUrl = null;
              motionUrl = null;
              motionHandled = true;
            } catch {
              if (stillUrl) URL.revokeObjectURL(stillUrl);
              if (motionUrl) URL.revokeObjectURL(motionUrl);
              // Motion clip could not be decoded — fall back to a regular still.
              motionHandled = false;
            }
          }
        } catch {
          motionHandled = false;
        }
      }
      if (motionHandled) continue;
      if (!(await tryStillOnly(entry.file, items))) failed.push(entry.file.name);
    }
  }

  return { items, failed };
}

async function tryStillOnly(file: File, items: PreparedMedia[]): Promise<boolean> {
  try {
    const still = await prepareStill(file, file.name);
    items.push({
      asset: {
        id: uid('media'),
        name: file.name,
        kind: 'image',
        url: still.url,
        width: still.width,
        height: still.height,
        mime: still.stillBlob.type || file.type || undefined,
      },
      stillBlob: still.stillBlob,
    });
    return true;
  } catch {
    return false;
  }
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00';
  const s = Math.max(0, Math.round(seconds * 10) / 10);
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const m = Math.floor(abs / 60);
  const sec = Math.floor(abs % 60);
  const tenth = Math.round((abs - Math.floor(abs)) * 10);
  return `${sign}${m}:${String(sec).padStart(2, '0')}${tenth ? `.${tenth}` : ''}`;
}

export function fileBaseName(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}
