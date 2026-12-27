import { create } from 'zustand';
import type {
  CellLayout,
  CropState,
  FillMode,
  LayoutKey,
  MediaAsset,
  MediaKey,
  PresetId,
  Project,
  ShapeSpec,
} from '../domain/types';
import {
  DEFAULT_CROP,
  DEFAULT_FRAME_ASPECT,
  MAX_DURATION,
  MIN_DURATION,
  uid,
} from '../domain/defaults';
import {
  addCellToLayout,
  evaluateCrop,
  evaluateScene,
  findKeyAt,
  generateLayout,
  removeCellFromLayout,
} from '../domain';
import { prepareMediaFiles } from '../lib/media';
import { translateNow } from '../i18n';
import { deleteMediaBlob, saveMediaBlob, saveMotionBlob } from './persistence';
import { clearMediaCache } from '../render/renderScene';
import { useAnalyticsStore } from './analyticsStore';
import { trackEvent, trackEventOnce } from '../lib/analytics';
import type { CustomPreset } from './customPresetsStore';
import { useCustomPresetsStore } from './customPresetsStore';
import {
  KEY_EPS,
  MIN_CELL_SIZE,
  cellExistsAnywhere,
  clamp,
  createEmptyProject,
  ensureCellMetas,
  makeCellMeta,
  materializeAt,
  pruneUnusedCellData,
  regenerateCells,
  replaceKey,
  roundTime,
  sortKeys,
} from './projectOps';

export type Mode = 'still' | 'motion';
export type LeftTab = 'media' | 'layout';
export type ToastKind = 'info' | 'success' | 'error';

export interface ToastMessage {
  id: number;
  message: string;
  kind: ToastKind;
}

export interface RectPatch {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

type Updater = (project: Project) => Project;

interface EditorState {
  project: Project;
  past: Project[];
  future: Project[];
  transientBase: Project | null;

  mode: Mode;
  playhead: number;
  playing: boolean;
  loop: boolean;

  selectedCellIds: string[];
  cropCellId: string | null;

  leftTab: LeftTab;
  exportOpen: boolean;
  preferencesOpen: boolean;
  toast: ToastMessage | null;

  // UI state
  setMode: (mode: Mode) => void;
  setPlayhead: (time: number) => void;
  setPlaying: (playing: boolean) => void;
  togglePlay: () => void;
  setLoop: (loop: boolean) => void;
  advancePlayhead: (dt: number) => void;

  selectCell: (cellId: string | null, additive?: boolean) => void;
  clearSelection: () => void;
  setCropMode: (cellId: string | null) => void;
  setLeftTab: (tab: LeftTab) => void;
  setExportOpen: (open: boolean) => void;
  setPreferencesOpen: (open: boolean) => void;
  showToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id?: number) => void;

  // History
  undo: () => void;
  redo: () => void;
  beginTransaction: () => void;
  endTransaction: () => void;
  cancelTransaction: () => void;

  // Project
  hydrateProject: (project: Project) => void;
  resetProject: (aspect?: number, silent?: boolean) => void;
  renameProject: (name: string) => void;
  setDuration: (seconds: number) => void;
  setDurationLive: (seconds: number) => void;
  setFrameAspect: (aspect: number) => void;
  setCanvasAspect: (aspect: number) => void;
  setBackground: (color: string) => void;
  setBackgroundLive: (color: string) => void;

  // Media
  importMedia: (files: File[]) => Promise<{ assets: MediaAsset[]; failed: string[] }>;
  autoPlaceMedia: (
    mediaIds: string[],
    targetCellId?: string | null,
    point?: { x: number; y: number } | null,
    opts?: { appendIfFull?: boolean },
  ) => void;
  appendMediaFiles: (mediaIds: string[]) => void;
  autoLayoutWithMedia: (mediaIds: string[]) => void;
  addCellWithMedia: (mediaId: string, point?: { x: number; y: number } | null) => void;
  replaceCellMedia: (cellId: string, mediaId: string | null) => void;
  removeMediaFromCell: (cellId: string) => void;
  removeMediaAsset: (mediaId: string) => void;

  // Layout
  applyPreset: (presetId: PresetId) => void;
  applyCustomPreset: (preset: CustomPreset) => void;
  clearActiveCustomPreset: (presetId?: string) => void;
  resetLayoutToPreset: () => void;
  setCellCount: (count: number) => void;
  updateCellRectLive: (cellId: string, rect: RectPatch) => void;
  updateCellRotationLive: (cellId: string, rotation: number) => void;
  updateCellShapeLive: (cellId: string, shape: ShapeSpec) => void;
  updateCellShape: (cellId: string, shape: ShapeSpec) => void;
  applyShapeToAll: (shape: ShapeSpec) => void;
  bringForward: (cellId: string, dir: 'front' | 'forward' | 'back' | 'backward') => void;
  deleteCell: (cellId: string) => void;

  // Crop
  updateCropLive: (cellId: string, crop: CropState) => void;
  /** Дискретная смена режима заполнения: в Motion создаёт/обновляет медиа-ключ на playhead. */
  setCellFillMode: (cellId: string, mode: FillMode) => void;
  resetCrop: (cellId: string) => void;

  // Timeline
  addLayoutKey: () => void;
  applyMotionTemplate: (kind: 'pushIn' | 'formatShift') => void;
  removeLayoutKey: (keyId: string) => void;
  setLayoutKeyTimeLive: (keyId: string, time: number) => void;
  setLayoutKeyMeta: (keyId: string, patch: Partial<Pick<LayoutKey, 'easing' | 'transition'>>) => void;
  removeMediaKey: (cellId: string, keyId: string) => void;
  setMediaKeyTimeLive: (cellId: string, keyId: string, time: number) => void;
}

function clampAspect(aspect: number): number {
  if (!Number.isFinite(aspect)) return 1;
  return clamp(aspect, 0.35, 3);
}

function normalizeRotation(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  d = Math.round(d * 10) / 10;
  return Object.is(d, -0) ? 0 : d;
}

function sameShape(a: ShapeSpec, b: ShapeSpec): boolean {
  return (
    a.kind === b.kind &&
    a.radius === b.radius &&
    a.path === b.path &&
    (a.viewBox ?? []).join(',') === (b.viewBox ?? []).join(',')
  );
}

function putCrop(project: Project, cellId: string, crop: CropState, mode: Mode, playhead: number): Project {
  const meta = project.cells[cellId];
  if (!meta) return project;
  const nextCrop: CropState = {
    zoom: crop.zoom,
    offsetX: crop.offsetX,
    offsetY: crop.offsetY,
    mode: crop.mode ?? 'cover',
  };

  if (mode === 'still') {
    return {
      ...project,
      cells: { ...project.cells, [cellId]: { ...meta, crop: nextCrop } },
    };
  }

  const t = roundTime(clamp(playhead, 0, project.duration));
  const keys = sortKeys(project.mediaKeys[cellId] ?? []);
  const at = keys.find((k) => Math.abs(k.time - t) <= KEY_EPS);

  if (at) {
    const newKeys = keys.map((k) => (k.id === at.id ? { ...k, time: t, crop: nextCrop } : k));
    return { ...project, mediaKeys: { ...project.mediaKeys, [cellId]: newKeys } };
  }

  if (keys.length === 0) {
    if (t <= 0.01) {
      return { ...project, cells: { ...project.cells, [cellId]: { ...meta, crop: nextCrop } } };
    }
    const base: MediaKey = { id: uid('mk'), time: 0, crop: { ...meta.crop } };
    const second: MediaKey = { id: uid('mk'), time: t, crop: nextCrop };
    return { ...project, mediaKeys: { ...project.mediaKeys, [cellId]: [base, second] } };
  }

  const created: MediaKey = { id: uid('mk'), time: t, crop: nextCrop };
  const newKeys = sortKeys([...keys, created]);
  return { ...project, mediaKeys: { ...project.mediaKeys, [cellId]: newKeys } };
}

function putBackground(project: Project, color: string, mode: Mode, playhead: number): Project {
  const t = mode === 'motion' ? clamp(playhead, 0, project.duration) : 0;
  const { project: p, key } = materializeAt(project, t);
  if (key.background === color) return project;
  return replaceKey(p, { ...key, background: color });
}

function putShape(project: Project, cellId: string, shape: ShapeSpec, mode: Mode, playhead: number): Project {
  const t = mode === 'motion' ? clamp(playhead, 0, project.duration) : 0;
  const { project: p, key } = materializeAt(project, t);
  const idx = key.cells.findIndex((c) => c.cellId === cellId);
  if (idx < 0) return project;
  if (sameShape(key.cells[idx].shape, shape)) return project;
  const cells = [...key.cells];
  cells[idx] = { ...cells[idx], shape: { ...shape } };
  return replaceKey(p, { ...key, cells });
}

export const useEditorStore = create<EditorState>((set, get) => {
  const applyLive = (updater: Updater) => {
    const s = get();
    const next = updater(s.project);
    if (next !== s.project) set({ project: next });
  };

  const commitWithHistory = (updater: Updater) => {
    const s = get();
    const next = updater(s.project);
    if (next === s.project) return;
    set({
      project: next,
      past: [...s.past, s.project].slice(-60),
      future: [],
      transientBase: null,
    });
  };

  const applyLiveWithHistory = (updater: Updater) => {
    const s = get();
    const next = updater(s.project);
    if (next === s.project) return;
    set({
      project: next,
      past: [...s.past, s.project].slice(-60),
      future: [],
      transientBase: null,
    });
  };

  return {
    project: createEmptyProject(DEFAULT_FRAME_ASPECT),
    past: [],
    future: [],
    transientBase: null,

    mode: 'still',
    playhead: 0,
    playing: false,
    loop: true,

    selectedCellIds: [],
    cropCellId: null,

    leftTab: 'media',
    exportOpen: false,
    preferencesOpen: false,
    toast: null,

    // ---------------------------------------------------------------- UI
    setMode: (mode) => {
      const s = get();
      if (s.mode === mode) return;
      if (mode === 'still') {
        set({ mode, playhead: 0, playing: false, cropCellId: null });
      } else {
        trackEventOnce('motion', 'motion_enabled');
        set({ mode, playing: false, cropCellId: null, playhead: clamp(s.playhead, 0, s.project.duration) });
      }
    },

    setPlayhead: (time) => {
      const s = get();
      if (s.mode !== 'motion') {
        if (s.playhead !== 0) set({ playhead: 0 });
        return;
      }
      const next = clamp(time, 0, s.project.duration);
      if (next !== s.playhead) set({ playhead: next });
    },

    setPlaying: (playing) => {
      const s = get();
      if (playing && s.mode !== 'motion') return;
      if (playing && s.playhead >= s.project.duration - 0.01) {
        set({ playhead: 0, playing: true });
        return;
      }
      set({ playing });
    },

    togglePlay: () => {
      const s = get();
      if (s.mode !== 'motion') return;
      if (s.playing) {
        set({ playing: false });
      } else {
        set({ playing: true, playhead: s.playhead >= s.project.duration - 0.01 ? 0 : s.playhead });
      }
    },

    setLoop: (loop) => set({ loop }),

    advancePlayhead: (dt) => {
      const s = get();
      if (!s.playing || s.mode !== 'motion') return;
      const dur = s.project.duration;
      let next = s.playhead + Math.max(0, dt);
      if (next >= dur) {
        if (s.loop) {
          next = next % dur;
        } else {
          set({ playhead: dur, playing: false });
          return;
        }
      }
      set({ playhead: next });
    },

    selectCell: (cellId, additive = false) => {
      const s = get();
      let selected: string[];
      if (!cellId) {
        selected = [];
      } else if (additive) {
        selected = s.selectedCellIds.includes(cellId)
          ? s.selectedCellIds.filter((id) => id !== cellId)
          : [...s.selectedCellIds, cellId];
      } else {
        selected = [cellId];
      }
      const cropCellId = cellId && s.cropCellId === cellId && selected.length === 1 ? s.cropCellId : null;
      set({ selectedCellIds: selected, cropCellId });
    },

    clearSelection: () => set({ selectedCellIds: [], cropCellId: null }),

    setCropMode: (cellId) => {
      const s = get();
      if (!cellId) {
        set({ cropCellId: null });
        return;
      }
      const meta = s.project.cells[cellId];
      if (!meta?.mediaId) return;
      trackEventOnce('crop', 'crop_used', {
        fill: evaluateCrop(s.project, cellId, s.mode === 'motion' ? s.playhead : 0).mode ?? 'cover',
      });
      set({ cropCellId: cellId, selectedCellIds: [cellId] });
    },

    setLeftTab: (leftTab) => set({ leftTab }),
    setExportOpen: (exportOpen) => set({ exportOpen }),
    setPreferencesOpen: (preferencesOpen) => set({ preferencesOpen }),

    showToast: (message, kind = 'info') => {
      set({ toast: { id: Date.now() + Math.random(), message, kind } });
    },

    dismissToast: (id) => {
      const t = get().toast;
      if (!t) return;
      if (id != null && t.id !== id) return;
      set({ toast: null });
    },

    // ----------------------------------------------------------- History
    beginTransaction: () => {
      const s = get();
      if (s.transientBase) return;
      set({ transientBase: s.project });
    },

    endTransaction: () => {
      const s = get();
      if (!s.transientBase) return;
      if (s.project !== s.transientBase) {
        set({
          past: [...s.past, s.transientBase].slice(-60),
          future: [],
          transientBase: null,
        });
      } else {
        set({ transientBase: null });
      }
    },

    cancelTransaction: () => {
      const s = get();
      if (!s.transientBase) return;
      set({ project: s.transientBase, transientBase: null });
    },

    undo: () => {
      const s = get();
      if (s.past.length === 0) return;
      const prev = s.past[s.past.length - 1];
      const past = s.past.slice(0, -1);
      const future = [s.project, ...s.future].slice(0, 60);
      const selected = s.selectedCellIds.filter((id) => prev.layoutKeys.some((k) => k.cells.some((c) => c.cellId === id)));
      const cropCellId =
        s.cropCellId &&
        prev.layoutKeys.some((k) => k.cells.some((c) => c.cellId === s.cropCellId)) &&
        prev.cells[s.cropCellId]?.mediaId
          ? s.cropCellId
          : null;
      set({
        project: prev,
        past,
        future,
        transientBase: null,
        playing: false,
        playhead: s.mode === 'motion' ? clamp(s.playhead, 0, prev.duration) : 0,
        selectedCellIds: selected,
        cropCellId,
      });
    },

    redo: () => {
      const s = get();
      if (s.future.length === 0) return;
      const next = s.future[0];
      const future = s.future.slice(1);
      const past = [...s.past, s.project].slice(-60);
      const selected = s.selectedCellIds.filter((id) => next.layoutKeys.some((k) => k.cells.some((c) => c.cellId === id)));
      const cropCellId =
        s.cropCellId &&
        next.layoutKeys.some((k) => k.cells.some((c) => c.cellId === s.cropCellId)) &&
        next.cells[s.cropCellId]?.mediaId
          ? s.cropCellId
          : null;
      set({
        project: next,
        past,
        future,
        transientBase: null,
        playing: false,
        playhead: s.mode === 'motion' ? clamp(s.playhead, 0, next.duration) : 0,
        selectedCellIds: selected,
        cropCellId,
      });
    },

    // ----------------------------------------------------------- Project
    hydrateProject: (project) => {
      set({
        project,
        past: [],
        future: [],
        transientBase: null,
        mode: 'still',
        playhead: 0,
        playing: false,
        selectedCellIds: [],
        cropCellId: null,
        leftTab: 'media',
        exportOpen: false,
        preferencesOpen: false,
        toast: null,
      });
    },

    resetProject: (aspect = DEFAULT_FRAME_ASPECT, silent = false) => {
      const prev = get().project;
      try {
        for (const asset of prev.media) {
          if (asset.url) URL.revokeObjectURL(asset.url);
          if (asset.live?.videoUrl) URL.revokeObjectURL(asset.live.videoUrl);
        }
      } catch {
        /* noop */
      }
      clearMediaCache();
      const project = createEmptyProject(clampAspect(aspect));
      set({
        project,
        past: [],
        future: [],
        transientBase: null,
        mode: 'still',
        playhead: 0,
        playing: false,
        selectedCellIds: [],
        cropCellId: null,
        leftTab: silent ? get().leftTab : 'media',
        exportOpen: false,
        preferencesOpen: false,
        toast: silent ? get().toast : null,
      });
    },

    renameProject: (name) => {
      commitWithHistory((p) => (p.name === name ? p : { ...p, name }));
    },

    setDurationLive: (seconds) => {
      const s = get();
      const p = s.project;
      let lastKey = 0;
      for (const k of p.layoutKeys) lastKey = Math.max(lastKey, k.time);
      for (const keys of Object.values(p.mediaKeys)) for (const k of keys) lastKey = Math.max(lastKey, k.time);
      const minDur = Math.max(MIN_DURATION, lastKey);
      const dur = roundTime(clamp(seconds, minDur, MAX_DURATION));
      if (dur === p.duration) return;
      set({
        project: { ...p, duration: dur },
        playhead: s.mode === 'motion' ? clamp(s.playhead, 0, dur) : 0,
      });
    },

    setDuration: (seconds) => {
      applyLiveWithHistory((p) => {
        let lastKey = 0;
        for (const k of p.layoutKeys) lastKey = Math.max(lastKey, k.time);
        for (const keys of Object.values(p.mediaKeys)) for (const k of keys) lastKey = Math.max(lastKey, k.time);
        const minDur = Math.max(MIN_DURATION, lastKey);
        const dur = roundTime(clamp(seconds, minDur, MAX_DURATION));
        if (dur === p.duration) return p;
        return { ...p, duration: dur };
      });
      const s = get();
      if (s.mode === 'motion') {
        const next = clamp(s.playhead, 0, s.project.duration);
        if (next !== s.playhead) set({ playhead: next });
      }
    },

    setFrameAspect: (aspectRaw) => {
      const aspect = Math.round(clampAspect(aspectRaw) * 10000) / 10000;
      const s = get();
      if (s.mode === 'motion') {
        commitWithHistory((p) => (Math.abs(p.frameAspect - aspect) < 1e-5 ? p : { ...p, frameAspect: aspect }));
        return;
      }
      commitWithHistory((p) => {
        if (Math.abs(p.frameAspect - aspect) < 1e-5 && p.layoutKeys[0] && Math.abs(p.layoutKeys[0].canvasAspect - aspect) < 1e-5) {
          return p;
        }
        let next: Project = { ...p, frameAspect: aspect };
        const k0 = next.layoutKeys[0];
        if (!k0) return next;
        let cells = k0.cells;
        if (!next.layoutManual && cells.length > 0) {
          cells = regenerateCells(next.presetId, cells.length, aspect, cells);
        }
        next = replaceKey(next, { ...k0, canvasAspect: aspect, cells });
        next = ensureCellMetas(next, cells);
        return pruneUnusedCellData(next);
      });
    },

    setCanvasAspect: (aspectRaw) => {
      const aspect = Math.round(clampAspect(aspectRaw) * 10000) / 10000;
      const s = get();
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        let m = materializeAt(p, t);
        let q = m.project;
        let key = m.key;
        let cells = key.cells;
        if (!q.layoutManual && cells.length > 0) {
          cells = regenerateCells(q.presetId, cells.length, aspect, cells);
          q = ensureCellMetas(q, cells);
        }
        if (
          Math.abs(key.canvasAspect - aspect) < 1e-5 &&
          cells === key.cells &&
          (s.mode === 'motion' || Math.abs(q.frameAspect - aspect) < 1e-5)
        ) {
          return p;
        }
        key = { ...key, canvasAspect: aspect, cells };
        q = replaceKey(q, key);
        if (s.mode === 'still') q = { ...q, frameAspect: aspect };
        return pruneUnusedCellData(q);
      });
    },

    setBackground: (color) => {
      const s = get();
      commitWithHistory((p) => putBackground(p, color, s.mode, s.playhead));
    },

    setBackgroundLive: (color) => {
      const s = get();
      applyLive((p) => putBackground(p, color, s.mode, s.playhead));
    },

    // ------------------------------------------------------------- Media
    importMedia: async (files) => {
      const { items, failed } = await prepareMediaFiles(files);
      // Сохраняем последовательно и проверяем размер: параллельные записи
      // больших blob'ов в IndexedDB WebKitGTK иногда обрезались.
      // Несохранённые ассеты не попадают в проект (иначе после перезапуска
      // ячейки остались бы пустыми), а их object URL/blob освобождаются.
      const savedItems: typeof items = [];
      const failedSaves: string[] = [];
      for (const item of items) {
        let ok = await saveMediaBlob(item.asset.id, item.stillBlob);
        if (ok && item.asset.live && item.motionBlob) {
          ok = await saveMotionBlob(item.asset.id, item.motionBlob);
        }
        if (!ok) {
          failedSaves.push(item.asset.name);
          await deleteMediaBlob(item.asset.id);
          try {
            URL.revokeObjectURL(item.asset.url);
            if (item.asset.live?.videoUrl) URL.revokeObjectURL(item.asset.live.videoUrl);
          } catch {
            /* noop */
          }
          continue;
        }
        savedItems.push(item);
      }
      const assets = savedItems.map((i) => i.asset);
      if (assets.length > 0) {
        commitWithHistory((p) => ({ ...p, media: [...p.media, ...assets] }));
      }
      if (failedSaves.length > 0) {
        const names = failedSaves.slice(0, 3).join(', ') + (failedSaves.length > 3 ? '…' : '');
        get().showToast(translateNow('media.importFailed', { names }), 'error');
      }
      for (const item of savedItems) {
        if (item.asset.live) trackEvent('live_imported', { source: item.asset.live.source });
      }
      if (savedItems.some((item) => item.asset.live) && failedSaves.length === 0) {
        get().showToast(translateNow('media.liveImported'), 'success');
      }
      return { assets, failed };
    },

    autoPlaceMedia: (mediaIds, targetCellId = null, point = null, opts = {}) => {
      const ids = [...mediaIds];
      if (ids.length === 0) return;
      const s = get();
      const t = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      const scene = evaluateScene(s.project, t);

      if (scene.cells.length === 0) {
        get().autoLayoutWithMedia(ids);
        return;
      }

      if (targetCellId) {
        const first = ids.shift();
        if (first) get().replaceCellMedia(targetCellId, first);
      } else if (point) {
        const first = ids.shift();
        if (first) get().addCellWithMedia(first, point);
      }

      const leftovers: string[] = [];
      for (const mediaId of ids) {
        const cur = get();
        const sc = evaluateScene(cur.project, cur.mode === 'motion' ? clamp(cur.playhead, 0, cur.project.duration) : 0);
        const empty = sc.cells.find((c) => !cur.project.cells[c.cellId]?.mediaId);
        if (!empty) {
          leftovers.push(mediaId);
          continue;
        }
        get().replaceCellMedia(empty.cellId, mediaId);
      }
      if (opts.appendIfFull && leftovers.length > 0) {
        get().appendMediaFiles(leftovers);
      }
    },

    appendMediaFiles: (mediaIds) => {
      if (mediaIds.length === 0) return;
      const s = get();
      const t = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      commitWithHistory((p) => {
        const m = materializeAt(p, t);
        let q = m.project;
        let key = m.key;
        let cells = [...key.cells];
        const metas = { ...q.cells };
        const mediaKeys = { ...q.mediaKeys };
        const remaining = [...mediaIds];

        // 1. Fill existing empty placeholders first.
        for (const cell of cells) {
          if (remaining.length === 0) break;
          const meta = metas[cell.cellId];
          if (!meta || !meta.mediaId) {
            const mid = remaining.shift() as string;
            metas[cell.cellId] = { ...(meta ?? makeCellMeta(cell.cellId)), mediaId: mid, crop: { ...DEFAULT_CROP } };
            delete mediaKeys[cell.cellId];
          }
        }

        if (remaining.length > 0) {
          const aspect = key.canvasAspect;
          if (cells.length === 0) {
            // No cells at all — start a preset layout for the new media.
            const generated = generateLayout(q.presetId, remaining.length, aspect);
            cells = generated.map((c) => ({ ...c, opacity: 1 }));
            for (let i = 0; i < cells.length; i += 1) {
              const id = cells[i].cellId;
              metas[id] = makeCellMeta(id, remaining[i] ?? null);
              delete mediaKeys[id];
            }
            q = { ...q, layoutManual: false };
          } else if (!q.layoutManual) {
            // Preset-driven layout: reflow for the larger count and assign the new slots.
            const existingCount = cells.length;
            const total = existingCount + remaining.length;
            const generated = regenerateCells(q.presetId, total, aspect, cells);
            for (let i = existingCount; i < total; i += 1) {
              const id = generated[i].cellId;
              metas[id] = makeCellMeta(id, remaining[i - existingCount] ?? null);
              delete mediaKeys[id];
            }
            cells = generated;
          } else {
            // Manual layout: split cells using the layout engine and drop media in.
            for (const mid of remaining) {
              const newId = uid('cell');
              const selected = get().selectedCellIds.find((id) => cells.some((c) => c.cellId === id));
              cells = addCellToLayout(cells, newId, selected, aspect);
              metas[newId] = makeCellMeta(newId, mid);
            }
          }
        }

        q = { ...q, cells: metas, mediaKeys };
        q = replaceKey(q, { ...key, cells });
        q = ensureCellMetas(q, cells);
        return pruneUnusedCellData(q);
      });
    },

    autoLayoutWithMedia: (mediaIds) => {
      const s = get();
      if (mediaIds.length === 0) return;
      const before = s.project;
      const countsAsNewProject =
        before.layoutKeys.every((k) => k.cells.length === 0) && before.media.length === mediaIds.length;
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        let m = materializeAt(p, t);
        let q = m.project;
        const key = m.key;
        if (key.cells.length > 0) return p;
        const aspect = key.canvasAspect;
        const generated = generateLayout(q.presetId, mediaIds.length, aspect);
        const cells: CellLayout[] = generated.map((c) => ({ ...c, opacity: 1 }));
        const newMetas = { ...q.cells };
        for (let i = 0; i < cells.length; i++) {
          const c = cells[i];
          newMetas[c.cellId] = { ...makeCellMeta(c.cellId, mediaIds[i] ?? null), crop: { ...DEFAULT_CROP } };
        }
        q = { ...q, cells: newMetas };
        q = replaceKey(q, { ...key, cells });
        q = { ...q, layoutManual: false };
        return q;
      });
      if (countsAsNewProject) {
        useAnalyticsStore.getState().noteProjectCreated();
        trackEvent('project_created', { source: 'import' });
      }
    },

    addCellWithMedia: (mediaId, point = null) => {
      const s = get();
      const t = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      const scene = evaluateScene(s.project, t);
      if (scene.cells.length === 0) {
        get().autoLayoutWithMedia([mediaId]);
        return;
      }
      let newCellId: string | null = null;
      commitWithHistory((p) => {
        let m = materializeAt(p, t);
        let q = m.project;
        let key = m.key;
        const aspect = key.canvasAspect;
        const id = uid('cell');
        const w = 0.34;
        const h = clamp((w * aspect * 0.75), 0.16, 0.82);
        const cx = point ? point.x : 0.5;
        const cy = point ? point.y : 0.5;
        const x = clamp(cx - w / 2, 0, 1 - w);
        const y = clamp(cy - h / 2, 0, 1 - h);
        const cell: CellLayout = {
          cellId: id,
          x,
          y,
          w,
          h,
          shape: { kind: 'round', radius: 0.055 },
          opacity: 1,
        };
        key = { ...key, cells: [...key.cells, cell] };
        q = replaceKey(q, key);
        q = {
          ...q,
          cells: { ...q.cells, [id]: makeCellMeta(id, mediaId) },
          layoutManual: true,
        };
        newCellId = id;
        return q;
      });
      if (newCellId) set({ selectedCellIds: [newCellId], cropCellId: null });
    },

    replaceCellMedia: (cellId, mediaId) => {
      commitWithHistory((p) => {
        const meta = p.cells[cellId];
        if (!meta) return p;
        const nextCells = {
          ...p.cells,
          [cellId]: { ...meta, mediaId, crop: { ...DEFAULT_CROP } },
        };
        const nextMediaKeys = { ...p.mediaKeys };
        delete nextMediaKeys[cellId];
        return { ...p, cells: nextCells, mediaKeys: nextMediaKeys };
      });
    },

    removeMediaFromCell: (cellId) => {
      get().replaceCellMedia(cellId, null);
    },

    removeMediaAsset: (mediaId) => {
      const s = get();
      const removed = s.project.media.find((m) => m.id === mediaId);
      commitWithHistory((p) => {
        const exists = p.media.some((m) => m.id === mediaId);
        if (!exists) return p;
        const media = p.media.filter((m) => m.id !== mediaId);
        const cells: Project['cells'] = {};
        for (const [id, meta] of Object.entries(p.cells)) {
          cells[id] = meta.mediaId === mediaId ? { ...meta, mediaId: null, crop: { ...DEFAULT_CROP } } : meta;
        }
        const mediaKeys = { ...p.mediaKeys };
        for (const [id, meta] of Object.entries(p.cells)) {
          if (meta.mediaId === mediaId) delete mediaKeys[id];
        }
        return { ...p, media, cells, mediaKeys };
      });
      if (removed) {
        try {
          if (removed.url) URL.revokeObjectURL(removed.url);
          if (removed.live?.videoUrl) URL.revokeObjectURL(removed.live.videoUrl);
        } catch {
          /* noop */
        }
        void deleteMediaBlob(mediaId);
      }
      if (s.cropCellId && get().project.cells[s.cropCellId]?.mediaId == null) set({ cropCellId: null });
    },

    // ------------------------------------------------------------ Layout
    applyPreset: (presetId) => {
      const s = get();
      const tNow = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      const keyBefore = findKeyAt(s.project.layoutKeys, tNow, KEY_EPS) ?? s.project.layoutKeys[0];
      const appliedCount = keyBefore?.cells.length ?? 0;
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        let m = materializeAt(p, t);
        let q = m.project;
        let key = m.key;
        if (key.cells.length === 0) {
          return q.presetId === presetId && q.layoutManual === false && !q.activeCustomPresetId
            ? p
            : { ...q, presetId, layoutManual: false, activeCustomPresetId: null };
        }
        const cells = regenerateCells(presetId, key.cells.length, key.canvasAspect, key.cells);
        q = ensureCellMetas(q, cells);
        q = replaceKey(q, { ...key, cells });
        q = { ...q, presetId, layoutManual: false, activeCustomPresetId: null };
        return pruneUnusedCellData(q);
      });
      if (appliedCount > 0) trackEvent('preset_applied', { preset: presetId, count: appliedCount });
    },

    applyCustomPreset: (preset) => {
      const s = get();
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        const m = materializeAt(p, t);
        let q = m.project;
        const key = m.key;
        const cells: CellLayout[] = preset.cells.map((c, i) => ({
          ...c,
          shape: {
            ...c.shape,
            ...(c.shape.viewBox ? { viewBox: [...c.shape.viewBox] as [number, number, number, number] } : {}),
          },
          cellId: key.cells[i]?.cellId ?? uid('cell'),
          opacity: 1,
        }));
        q = ensureCellMetas(q, cells);
        q = replaceKey(q, { ...key, cells });
        q = pruneUnusedCellData(q);
        return { ...q, layoutManual: true, activeCustomPresetId: preset.id };
      });
      trackEvent('preset_applied', { preset: 'custom', count: preset.cells.length });
    },

    clearActiveCustomPreset: (presetId) => {
      const s = get();
      const active = s.project.activeCustomPresetId;
      if (!active) return;
      if (presetId && active !== presetId) return;
      set({ project: { ...s.project, activeCustomPresetId: null } });
    },

    resetLayoutToPreset: () => {
      const s = get();
      const activeId = s.project.activeCustomPresetId;
      if (activeId) {
        const preset = useCustomPresetsStore.getState().presets.find((p) => p.id === activeId);
        if (preset) {
          get().applyCustomPreset(preset);
          return;
        }
      }
      get().applyPreset(s.project.presetId);
    },

    setCellCount: (countRaw) => {
      const s = get();
      const target = clamp(Math.round(countRaw), 0, 24);
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        let m = materializeAt(p, t);
        let q = m.project;
        let key = m.key;
        const cur = key.cells.length;
        if (target === cur) return p;
        const aspect = key.canvasAspect;

        let cells: CellLayout[];
        if (!q.layoutManual || cur === 0) {
          cells = regenerateCells(q.presetId, target, aspect, key.cells);
        } else if (target > cur) {
          cells = [...key.cells];
          const selected = get().selectedCellIds.find((id) => cells.some((c) => c.cellId === id));
          const toAdd = target - cur;
          for (let i = 0; i < toAdd; i++) {
            const newId = uid('cell');
            cells = addCellToLayout(cells, newId, selected, aspect);
          }
        } else {
          cells = [...key.cells];
          const toRemove = cur - target;
          for (let i = 0; i < toRemove; i++) {
            const selected = get().selectedCellIds.find((id) => cells.some((c) => c.cellId === id));
            const victim = selected ?? cells[cells.length - 1]?.cellId;
            if (!victim) break;
            cells = removeCellFromLayout(cells, victim, aspect);
          }
        }

        cells = cells.map((c) => ({ ...c, opacity: c.opacity ?? 1 }));
        q = ensureCellMetas(q, cells);
        q = replaceKey(q, { ...key, cells });
        q = pruneUnusedCellData(q);
        if (q.presetId && cur === 0) q = { ...q, layoutManual: false };
        return q;
      });
    },

    updateCellRectLive: (cellId, rect) => {
      const s = get();
      const t = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      const m = materializeAt(s.project, t);
      const key = m.key;
      const idx = key.cells.findIndex((c) => c.cellId === cellId);
      if (idx < 0) return;
      const old = key.cells[idx];
      const w = clamp(rect.w ?? old.w, MIN_CELL_SIZE, 1);
      const h = clamp(rect.h ?? old.h, MIN_CELL_SIZE, 1);
      const x = clamp(rect.x ?? old.x, 0, 1 - w);
      const y = clamp(rect.y ?? old.y, 0, 1 - h);
      if (old.x === x && old.y === y && old.w === w && old.h === h) return;
      const cells = [...key.cells];
      cells[idx] = { ...old, x, y, w, h };
      const q = replaceKey(m.project, { ...key, cells });
      set({ project: { ...q, layoutManual: true } });
    },

    updateCellRotationLive: (cellId, rotation) => {
      const s = get();
      const t = s.mode === 'motion' ? clamp(s.playhead, 0, s.project.duration) : 0;
      const m = materializeAt(s.project, t);
      const key = m.key;
      const idx = key.cells.findIndex((c) => c.cellId === cellId);
      if (idx < 0) return;
      const old = key.cells[idx];
      const next = normalizeRotation(rotation);
      if ((old.rotation ?? 0) === next) return;
      const cells = [...key.cells];
      cells[idx] = { ...old, rotation: next === 0 ? undefined : next };
      const q = replaceKey(m.project, { ...key, cells });
      set({ project: { ...q, layoutManual: true } });
      trackEventOnce('rotate', 'feature_used', { feature: 'rotate' });
    },

    updateCellShapeLive: (cellId, shape) => {
      const s = get();
      applyLive((p) => putShape(p, cellId, shape, s.mode, s.playhead));
    },

    updateCellShape: (cellId, shape) => {
      const s = get();
      applyLiveWithHistory((p) => putShape(p, cellId, shape, s.mode, s.playhead));
      trackEvent('shape_used', { shape: shape.kind });
    },

    applyShapeToAll: (shape) => {
      const s = get();
      commitWithHistory((p) => {
        const t = s.mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        const m = materializeAt(p, t);
        if (m.key.cells.length === 0) return p;
        const cells = m.key.cells.map((c) => ({ ...c, shape: { ...shape } }));
        return replaceKey(m.project, { ...m.key, cells });
      });
    },

    bringForward: (cellId, dir) => {
      commitWithHistory((p) => {
        const t = get().mode === 'motion' ? clamp(get().playhead, 0, p.duration) : 0;
        const m = materializeAt(p, t);
        const cells = [...m.key.cells];
        const idx = cells.findIndex((c) => c.cellId === cellId);
        if (idx < 0) return p;
        let swapWith = -1;
        if (dir === 'front') {
          if (idx === cells.length - 1) return p;
          const [cell] = cells.splice(idx, 1);
          cells.push(cell);
          return replaceKey(m.project, { ...m.key, cells });
        }
        if (dir === 'back') {
          if (idx === 0) return p;
          const [cell] = cells.splice(idx, 1);
          cells.unshift(cell);
          return replaceKey(m.project, { ...m.key, cells });
        }
        swapWith = dir === 'forward' ? idx + 1 : idx - 1;
        if (swapWith < 0 || swapWith >= cells.length) return p;
        [cells[idx], cells[swapWith]] = [cells[swapWith], cells[idx]];
        return replaceKey(m.project, { ...m.key, cells });
      });
    },

    deleteCell: (cellId) => {
      const s = get();
      commitWithHistory((p) => {
        if (!cellExistsAnywhere(p, cellId)) return p;
        const layoutKeys = p.layoutKeys.map((k) =>
          k.cells.some((c) => c.cellId === cellId) ? { ...k, cells: k.cells.filter((c) => c.cellId !== cellId) } : k,
        );
        return pruneUnusedCellData({ ...p, layoutKeys });
      });
      const selected = get().selectedCellIds.filter((id) => id !== cellId);
      set({
        selectedCellIds: selected,
        cropCellId: get().cropCellId === cellId ? null : get().cropCellId,
      });
    },

    // -------------------------------------------------------------- Crop
    updateCropLive: (cellId, crop) => {
      const s = get();
      if (!s.project.cells[cellId]?.mediaId) return;
      applyLive((p) => putCrop(p, cellId, crop, s.mode, s.playhead));
    },

    setCellFillMode: (cellId, fillMode) => {
      const s = get();
      if (!s.project.cells[cellId]?.mediaId) return;
      const cur = evaluateCrop(s.project, cellId, s.mode === 'motion' ? s.playhead : 0);
      if ((cur.mode ?? 'cover') === fillMode) return;
      applyLiveWithHistory((p) =>
        putCrop(p, cellId, { ...cur, mode: fillMode }, s.mode, s.playhead),
      );
    },

    resetCrop: (cellId) => {
      const s = get();
      applyLiveWithHistory((p) => {
        if (!p.cells[cellId]?.mediaId) return p;
        return putCrop(p, cellId, { ...DEFAULT_CROP }, s.mode, s.playhead);
      });
    },

    // ---------------------------------------------------------- Timeline
    addLayoutKey: () => {
      const s = get();
      if (s.mode !== 'motion') return;
      const t = roundTime(clamp(s.playhead, 0, s.project.duration));
      if (findKeyAt(s.project.layoutKeys, t, KEY_EPS)) return;
      const m = materializeAt(s.project, t);
      if (m.project === s.project) return;
      set({
        project: m.project,
        past: [...s.past, s.project].slice(-60),
        future: [],
        transientBase: null,
      });
      trackEventOnce('keyframe', 'feature_used', { feature: 'keyframe' });
    },

    applyMotionTemplate: (kind) => {
      const s = get();
      if (s.mode !== 'motion') return;
      const p = s.project;
      if (p.layoutKeys.length !== 1) return;
      const k0 = p.layoutKeys[0];
      if (!k0 || k0.cells.length === 0) return;
      const endTime = roundTime(Math.min(p.duration, Math.max(0.5, p.duration)));
      if (endTime <= 0.05) return;
      const endId = uid('key');

      if (kind === 'pushIn') {
        const newK0: LayoutKey = {
          ...k0,
          cells: k0.cells.map((c) => ({
            ...c,
            x: 0.5 + (c.x - 0.5) * 0.9,
            y: 0.5 + (c.y - 0.5) * 0.9,
            w: c.w * 0.9,
            h: c.h * 0.9,
          })),
        };
        const endKey: LayoutKey = {
          ...k0,
          id: endId,
          time: endTime,
          cells: k0.cells.map((c) => ({ ...c })),
          easing: 'smooth',
          transition: 'morph',
        };
        set({
          project: { ...p, layoutKeys: [newK0, endKey] },
          past: [...s.past, p].slice(-60),
          future: [],
          transientBase: null,
        });
        trackEventOnce('motion_template', 'feature_used', { feature: 'motion_template' });
        return;
      }

      // formatShift: animate canvasAspect to its reciprocal within the fixed video frame.
      const newAspect = clampAspect(1 / k0.canvasAspect);
      if (Math.abs(newAspect - k0.canvasAspect) < 0.02) return;
      const endCells = p.layoutManual
        ? k0.cells.map((c) => ({ ...c }))
        : regenerateCells(p.presetId, k0.cells.length, newAspect, k0.cells).map((c) => ({ ...c }));
      let q: Project = ensureCellMetas(p, endCells);
      const endKey: LayoutKey = {
        ...k0,
        id: endId,
        time: endTime,
        canvasAspect: newAspect,
        cells: endCells,
        easing: 'smooth',
        transition: 'morph',
      };
      q = {
        ...q,
        layoutKeys: [k0, endKey],
        activeCustomPresetId: null,
      };
      q = pruneUnusedCellData(q);
      set({
        project: q,
        past: [...s.past, p].slice(-60),
        future: [],
        transientBase: null,
      });
      trackEventOnce('motion_template', 'feature_used', { feature: 'motion_template' });
    },

    removeLayoutKey: (keyId) => {
      commitWithHistory((p) => {
        const key = p.layoutKeys.find((k) => k.id === keyId);
        if (!key) return p;
        if (key.time <= 0.001) return p; // base key is permanent
        const layoutKeys = p.layoutKeys.filter((k) => k.id !== keyId);
        if (layoutKeys.length === 0) return p;
        return pruneUnusedCellData({ ...p, layoutKeys });
      });
    },

    setLayoutKeyTimeLive: (keyId, time) => {
      const s = get();
      const keys = sortKeys(s.project.layoutKeys);
      const idx = keys.findIndex((k) => k.id === keyId);
      if (idx <= 0) return;
      const prev = keys[idx - 1];
      const next = keys[idx + 1];
      const minT = roundTime(prev.time + 0.05);
      const maxT = roundTime(next ? Math.max(minT, next.time - 0.05) : s.project.duration);
      const t = roundTime(clamp(time, minT, maxT));
      if (t === keys[idx].time) return;
      keys[idx] = { ...keys[idx], time: t };
      set({ project: { ...s.project, layoutKeys: sortKeys(keys) } });
    },

    setLayoutKeyMeta: (keyId, patch) => {
      commitWithHistory((p) => {
        const key = p.layoutKeys.find((k) => k.id === keyId);
        if (!key) return p;
        const nextKey = { ...key, ...patch };
        if (nextKey.easing === key.easing && nextKey.transition === key.transition) return p;
        return replaceKey(p, nextKey);
      });
    },

    removeMediaKey: (cellId, keyId) => {
      commitWithHistory((p) => {
        const keys = p.mediaKeys[cellId];
        if (!keys) return p;
        const filtered = keys.filter((k) => k.id !== keyId);
        if (filtered.length === keys.length) return p;
        const mediaKeys = { ...p.mediaKeys };
        if (filtered.length === 0) delete mediaKeys[cellId];
        else mediaKeys[cellId] = filtered;
        return { ...p, mediaKeys };
      });
    },

    setMediaKeyTimeLive: (cellId, keyId, time) => {
      const s = get();
      const keys = s.project.mediaKeys[cellId];
      if (!keys) return;
      const sorted = sortKeys(keys);
      const idx = sorted.findIndex((k) => k.id === keyId);
      if (idx < 0) return;
      const prev = sorted[idx - 1];
      const next = sorted[idx + 1];
      const minT = prev ? roundTime(prev.time + 0.05) : 0;
      const maxT = roundTime(next ? Math.max(minT, next.time - 0.05) : s.project.duration);
      const t = roundTime(clamp(time, minT, maxT));
      if (t === sorted[idx].time) return;
      sorted[idx] = { ...sorted[idx], time: t };
      set({
        project: {
          ...s.project,
          mediaKeys: { ...s.project.mediaKeys, [cellId]: sortKeys(sorted) },
        },
      });
    },
  };
});

// Re-export helper for components that need evaluated scene at current time.
export function selectScene(project: Project, mode: Mode, playhead: number, cropCellId: string | null) {
  const time = mode === 'motion' ? playhead : 0;
  const scene = evaluateScene(project, time);
  return { scene, time };
}

export function currentCrop(project: Project, cellId: string, time: number): CropState {
  return evaluateCrop(project, cellId, time);
}
