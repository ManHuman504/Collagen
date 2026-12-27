/**
 * Live Photo export (Tauri + FFmpeg):
 *  - Android Motion Photo: a single JPEG with embedded MP4 + XMP metadata;
 *  - Apple-style Live Photo: a JPG + MOV pair sharing a content identifier
 *    (best-effort pairing metadata: MOV tag `com.apple.quicktime.content.identifier`
 *    and matching XMP fields in the still).
 */
import type { ExportProgress, ExportResult, Project } from '../domain/types';
import { evaluateScene } from '../domain';
import { renderScene } from '../render/renderScene';
import { renderStillCanvas, ExportCancelledError } from './index';
import { buildMotionPhotoJpeg } from '../lib/livePhoto';

export type LiveVariant = 'android' | 'apple';

export interface ExportLiveOptions {
  variant: LiveVariant;
  /** Output width in pixels (made even). Height is derived from project.frameAspect. */
  width: number;
  fps: number;
  quality?: number;
  /** Base file name without extension. */
  fileName: string;
  /** Готовый путь для .jpg (для очереди экспорта — без повторного диалога). */
  savePath?: string;
}

function isTauriRuntime(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

async function invokeCmd<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

function sanitizeBaseName(name: string | undefined): string {
  const base = (name ?? '').trim().replace(/^.*[\\/]/, '').replace(/\.(jpe?g|mov|mp4)$/i, '');
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim();
  return cleaned || 'collagen-live';
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]);
  }
  return btoa(out);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes('base64,') ? b64.slice(b64.indexOf('base64,') + 7) : b64;
  const binary = atob(clean.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

function evenDims(width: number, aspect: number) {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = Math.max(2, Math.round(w / Math.max(0.01, aspect) / 2) * 2);
  return { width: w, height: h };
}

function makeIdentifier(): string {
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  } catch {
    return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.toUpperCase().padEnd(32, '0').slice(0, 32);
  }
}

/** Inserts an XMP APP1 segment right after JPEG SOI. */
function injectXmpSegment(jpeg: Uint8Array, xmpXml: string): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const header = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\u0000');
  const xmp = new TextEncoder().encode(xmpXml);
  const payloadLen = header.length + xmp.length;
  if (payloadLen + 2 > 65535) return jpeg;
  const out = new Uint8Array(jpeg.length + 4 + payloadLen);
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe1;
  out[4] = ((payloadLen + 2) >> 8) & 0xff;
  out[5] = (payloadLen + 2) & 0xff;
  out.set(header, 6);
  out.set(xmp, 6 + header.length);
  out.set(jpeg.subarray(2), 6 + payloadLen);
  return out;
}

function appleStillXmp(identifier: string): string {
  const esc = identifier.replace(/[<>&"']/g, '');
  return (
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    `<rdf:Description rdf:about="" xmlns:apple="http://ns.apple.com/livephoto/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" apple:ContentIdentifier="${esc}" apple:AssetIdentifier="${esc}" xmp:Identifier="${esc}"/>` +
    '</rdf:RDF></x:xmpmeta>' +
    '<?xpacket end="w"?>'
  );
}

async function pickSavePath(defaultName: string): Promise<string> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: 'JPEG', extensions: ['jpg', 'jpeg'] }],
  });
  if (!path) throw new ExportCancelledError();
  return path;
}

export async function exportLive(
  project: Project,
  options: ExportLiveOptions,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const report = (p: ExportProgress) => onProgress?.(p);
  report({ phase: 'preparing', ratio: 0 });
  if (!isTauriRuntime()) {
    throw new Error('Экспорт Live Photo доступен в настольной версии «Коллагена»');
  }
  if (signal?.aborted) throw new ExportCancelledError();

  const aspect = project.frameAspect > 0 ? project.frameAspect : 1;
  const width = Math.max(2, Math.round(options.width / 2) * 2);
  const dims = evenDims(width, aspect);
  const fps = Math.max(1, Math.round(options.fps));
  const quality = options.quality ?? 0.85;
  const base = sanitizeBaseName(options.fileName);
  const liveDuration = Math.min(Math.max(0.2, project.duration), 3);
  const totalFrames = Math.max(1, Math.round(liveDuration * fps));
  const identifier = makeIdentifier();

  // Let the user pick the output file before rendering (or use the path picked
  // when the job was queued).
  let jpgPath = options.savePath?.trim() ? options.savePath.trim() : await pickSavePath(`${base}.jpg`);
  if (!/\.(jpe?g)$/i.test(jpgPath)) jpgPath = `${jpgPath}.jpg`;
  const movPath = options.variant === 'apple' ? jpgPath.replace(/\.jpe?g$/i, '') + '.mov' : null;

  const jobId = (() => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `live_${crypto.randomUUID()}`;
      }
    } catch {
      /* fallback below */
    }
    return `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}_${Math.random()
      .toString(36)
      .slice(2, 10)}`;
  })();
  let finished = false;
  let backendBegun = false;
  const cancelBackend = () => {
    void invokeCmd('video_cancel', { jobId }).catch(() => {
      /* noop */
    });
  };
  if (signal?.aborted) throw new ExportCancelledError();
  signal?.addEventListener('abort', cancelBackend, { once: true });
  try {
    report({ phase: 'rendering', ratio: 0.02, frame: 0, totalFrames });

    // 1. Still frame (time 0, full quality).
    const stillCanvas = await renderStillCanvas(project, 0, {
      format: 'jpeg',
      width: dims.width,
      quality: 0.93,
      fileName: base,
    });
    const stillBlob = await new Promise<Blob | null>((resolve) => stillCanvas.toBlob(resolve, 'image/jpeg', 0.93));
    if (!stillBlob) throw new Error('Не удалось получить кадр Live Photo');
    const stillBytes = await blobToBytes(stillBlob);

    // 2. Motion clip frames → Rust/FFmpeg.
    await invokeCmd('video_begin', { jobId, width: dims.width, height: dims.height });
    backendBegun = true;
    if (signal?.aborted) throw new ExportCancelledError();
    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать 2D-контекст холста');

    for (let i = 0; i < totalFrames; i += 1) {
      if (signal?.aborted) throw new ExportCancelledError();
      const t = i / fps;
      const scene = evaluateScene(project, t);
      await renderScene(ctx, project, scene, dims.width, dims.height);
      const frameBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!frameBlob) throw new Error('Не удалось получить кадр видео для Live Photo');
      const frameBytes = await blobToBytes(frameBlob);
      await invokeCmd('video_push_frame', { jobId, jpegBase64: bytesToBase64(frameBytes) });
      report({
        phase: 'rendering',
        ratio: 0.04 + 0.82 * ((i + 1) / totalFrames),
        frame: i + 1,
        totalFrames,
      });
    }

    report({ phase: 'encoding', ratio: 0.9, frame: totalFrames, totalFrames });
    if (signal?.aborted) throw new ExportCancelledError();
    const encodedB64 = await invokeCmd<string>('video_finish_base64', {
      jobId,
      format: options.variant === 'apple' ? 'mov' : 'mp4',
      fps,
      quality,
      identifier: options.variant === 'apple' ? identifier : null,
    });
    if (signal?.aborted) throw new ExportCancelledError();
    finished = true;
    const clipBytes = base64ToBytes(encodedB64);

    report({ phase: 'saving', ratio: 0.96 });
    if (signal?.aborted) throw new ExportCancelledError();
    if (options.variant === 'android') {
      const motionJpeg = buildMotionPhotoJpeg(stillBytes, clipBytes);
      await invokeCmd('save_binary_file', { path: jpgPath, base64Data: bytesToBase64(motionJpeg) });
    } else {
      const stillWithXmp = injectXmpSegment(stillBytes, appleStillXmp(identifier));
      await invokeCmd('save_binary_file', { path: jpgPath, base64Data: bytesToBase64(stillWithXmp) });
      if (movPath && !signal?.aborted) {
        await invokeCmd('save_binary_file', { path: movPath, base64Data: encodedB64 });
      }
    }

    if (signal?.aborted) throw new ExportCancelledError();
    report({ phase: 'done', ratio: 1, frame: totalFrames, totalFrames });
    return { fileName: jpgPath.split(/[\\/]/).pop() || `${base}.jpg`, path: jpgPath };
  } catch (err) {
    if (!finished && backendBegun) {
      try {
        if (signal?.aborted) cancelBackend();
        await invokeCmd('video_cancel', { jobId });
      } catch {
        /* ignore */
      }
    }
    if (signal?.aborted) {
      report({ phase: 'cancelled', ratio: 0 });
      throw new ExportCancelledError();
    }
    if (err instanceof ExportCancelledError) report({ phase: 'cancelled', ratio: 0 });
    throw err;
  } finally {
    signal?.removeEventListener('abort', cancelBackend);
  }
}
