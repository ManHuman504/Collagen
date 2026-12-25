import type { MediaAsset } from '../domain/types';
import { uid } from '../domain/defaults';

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|ogv|ogg)$/i;

export function guessMediaKind(file: File): 'image' | 'video' | null {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (IMAGE_EXT.test(file.name)) return 'image';
  if (VIDEO_EXT.test(file.name)) return 'video';
  return null;
}

function probeImage(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || 1,
        height: img.naturalHeight || 1,
      });
    };
    img.onerror = () => reject(new Error('image load failed'));
    img.src = url;
  });
}

function probeVideo(url: string): Promise<{ width: number; height: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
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

export async function probeMediaFile(file: File): Promise<MediaAsset> {
  const kind = guessMediaKind(file);
  if (!kind) throw new Error(`unsupported file: ${file.name}`);
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'image') {
      const { width, height } = await probeImage(url);
      return { id: uid('media'), name: file.name, kind, url, width, height };
    }
    const { width, height, duration } = await probeVideo(url);
    return { id: uid('media'), name: file.name, kind, url, width, height, duration };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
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
