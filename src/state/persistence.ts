import { create } from 'zustand';
import type { MediaAsset, Project } from '../domain/types';
import { DEFAULT_CROP } from '../domain/defaults';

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
  return new Promise<boolean>((resolve) => {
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
    tx.objectStore(STORE_MEDIA).delete(id);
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

/** Persists the current project (without ephemeral blob URLs) into IndexedDB. */
export async function saveProject(project: Project): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  try {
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
  for (const meta of saved.media ?? []) {
    const blob = await getMediaBlob(meta.id);
    if (!blob) {
      missing.add(meta.id);
      continue;
    }
    let live = meta.live;
    if (live) {
      const motionBlob = await getMediaBlob(motionBlobKey(meta.id));
      if (motionBlob) {
        live = { ...live, videoUrl: URL.createObjectURL(motionBlob) };
      } else {
        live = undefined;
      }
    }
    restoredMedia.push({
      ...meta,
      ...(live ? { live } : {}),
      url: URL.createObjectURL(blob),
    });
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
    return {
      ...saved,
      media: restoredMedia,
      cells,
      mediaKeys,
      layoutKeys: [...saved.layoutKeys].sort((a, b) => a.time - b.time),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- save status

export type SaveStatus = 'idle' | 'saving' | 'saved';

export const useSaveStatus = create<{ status: SaveStatus; setStatus: (status: SaveStatus) => void }>((set) => ({
  status: 'idle',
  setStatus: (status) => set({ status }),
}));
