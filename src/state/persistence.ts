import { create } from 'zustand';
import type { MediaAsset, Project } from '../domain/types';
import { DEFAULT_CROP } from '../domain/defaults';
import { extractMotionPhoto } from '../lib/livePhoto';
import { prepareVideoSmart } from '../lib/media';

const DB_NAME = 'collagen';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_MEDIA = 'media';
const PROJECT_KEY = 'currentProject';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
          if (!db.objectStoreNames.contains(STORE_MEDIA)) db.createObjectStore(STORE_MEDIA);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => resolve(null);
  });
}

async function kvGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_KV, 'readonly');
    return await requestToPromise<T>(tx.objectStore(STORE_KV).get(key));
  } catch {
    return null;
  }
}

async function kvSet(key: string, value: unknown): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function saveMediaBlob(id: string, blob: Blob): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).put(blob, id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (!ok) continue;
    // Проверяем, что blob действительно сохранился целиком (в WebKitGTK
    // редкие сбои записи давали обрезанный файл — например, битую картинку).
    const stored = await getMediaBlob(id);
    if (stored && stored.size === blob.size) return true;
  }
  return false;
}

function motionBlobKey(id: string): string {
  return `${id}:motion`;
}

export async function saveMotionBlob(id: string, blob: Blob): Promise<boolean> {
  return saveMediaBlob(motionBlobKey(id), blob);
}

async function getMediaBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const result = await requestToPromise<Blob>(tx.objectStore(STORE_MEDIA).get(id));
    return result instanceof Blob ? result : null;
  } catch {
    return null;
  }
}

export async function deleteMediaBlob(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    store.delete(id);
    store.delete(motionBlobKey(id));
  } catch {
    /* noop */
  }
}

export async function clearMediaStore(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).clear();
  } catch {
    /* noop */
  }
}

function serializeProject(project: Project): Project {
  return {
    ...project,
    media: project.media.map((m) => ({
      ...m,
      url: '',
      ...(m.live ? { live: { ...m.live, videoUrl: '' } } : {}),
    })),
  };
}

let preserveRecoveryBackup = false;

/** Отмечает, что стартовый проект не удалось прочитать: перед первой перезаписью сохраним копию. */
export function markLoadFailed(): void {
  preserveRecoveryBackup = true;
}

/** Persists the current project (without ephemeral blob URLs) into IndexedDB. */
export async function saveProject(project: Project): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  try {
    if (preserveRecoveryBackup) {
      const previous = await kvGet<unknown>(PROJECT_KEY);
      if (previous) await kvSet(`${PROJECT_KEY}:recovery`, previous);
      preserveRecoveryBackup = false;
    }
    return await kvSet(PROJECT_KEY, serializeProject(project));
  } catch {
    return false;
  }
}

/** Loads the last saved project and re-attaches media blobs as object URLs. */
export async function loadProject(): Promise<Project | null> {
  const saved = await kvGet<Project>(PROJECT_KEY);
  if (!saved || !Array.isArray(saved.layoutKeys) || saved.layoutKeys.length === 0) return null;

  const restoredMedia: MediaAsset[] = [];
  const missing = new Set<string>();
  let migrationChanged = false;
  for (const meta of saved.media ?? []) {
    const blob = await getMediaBlob(meta.id);
    if (!blob) {
      missing.add(meta.id);
      continue;
    }
    let restoredBlob = blob;
    let live = meta.live;
    const checked = meta.motionChecked === true;
    let needsCheck = false;
    if (live) {
      const motionBlob = await getMediaBlob(motionBlobKey(meta.id));
      if (motionBlob) {
        live = { ...live, videoUrl: URL.createObjectURL(motionBlob) };
      } else {
        // В saved-метаданных остался старый live, но ролика нет — это обычный кадр.
        live = undefined;
      }
    } else if (meta.kind === 'image' && /\.(jpe?g)$/i.test(meta.name) && !checked) {
      // Миграция старых проектов: Android Motion Photo раньше мог сохраниться
      // как обычный JPEG (встроенный MP4 не отделялся). Извлекаем ролик один раз,
      // чтобы Live Photo снова анимировалась без повторного добавления файла.
      needsCheck = true;
      let motionUrl: string | null = null;
      try {
        const extracted = extractMotionPhoto(new Uint8Array(await blob.arrayBuffer()));
        if (extracted) {
          const rawMotion = new Blob([extracted.motion.slice()], { type: 'video/mp4' });
          const motion = await prepareVideoSmart(rawMotion, 'motion.mp4');
          motionUrl = motion.url;
          const rawStill = new Blob([extracted.still.slice()], { type: blob.type || 'image/jpeg' });
          live = { videoUrl: motion.url, duration: motion.duration, source: 'android' };
          restoredBlob = rawStill;
          await saveMediaBlob(meta.id, rawStill);
          await saveMotionBlob(meta.id, motion.blob);
          motionUrl = null; // URL теперь принадлежит asset.live
        }
      } catch {
        if (motionUrl) URL.revokeObjectURL(motionUrl);
        live = undefined;
      }
    }
    const { live: _staleLive, ...metaRest } = meta;
    restoredMedia.push({
      ...metaRest,
      ...(checked || needsCheck ? { motionChecked: true } : {}),
      ...(live ? { live } : {}),
      url: URL.createObjectURL(restoredBlob),
    });
    if (needsCheck) migrationChanged = true;
  }

  let cells = saved.cells ?? {};
  let mediaKeys = saved.mediaKeys ?? {};
  if (missing.size > 0) {
    const nextCells: typeof cells = {};
    for (const [id, meta] of Object.entries(cells)) {
      if (meta.mediaId && missing.has(meta.mediaId)) {
        nextCells[id] = { ...meta, mediaId: null, crop: { ...DEFAULT_CROP } };
        const keys = { ...mediaKeys };
        delete keys[id];
        mediaKeys = keys;
      } else {
        nextCells[id] = meta;
      }
    }
    cells = nextCells;
  }

  try {
    const project: Project = {
      ...saved,
      media: restoredMedia,
      cells,
      mediaKeys,
      layoutKeys: [...saved.layoutKeys].sort((a, b) => a.time - b.time),
    };
    if (migrationChanged) {
      // Сохраняем флаг motionChecked, чтобы не сканировать все JPEG при каждом запуске.
      try {
        await kvSet(PROJECT_KEY, serializeProject(project));
      } catch {
        /* noop */
      }
    }
    return project;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- save status

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export const useSaveStatus = create<{ status: SaveStatus; setStatus: (status: SaveStatus) => void }>((set) => ({
  status: 'idle',
  setStatus: (status) => set({ status }),
}));
