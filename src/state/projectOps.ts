import type {
  CellLayout,
  CellMeta,
  LayoutKey,
  MediaKey,
  PresetId,
  Project,
  SceneCell,
} from '../domain/types';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_CROP,
  DEFAULT_DURATION,
  DEFAULT_FRAME_ASPECT,
  DEFAULT_SHAPE,
  MAX_DURATION,
  MIN_DURATION,
  uid,
} from '../domain/defaults';
import { evaluateScene, findKeyAt, generateLayout, sceneToCells } from '../domain';

export const KEY_EPS = 0.015;
export const MIN_CELL_SIZE = 0.04;

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function roundTime(v: number): number {
  return Math.round(v * 100) / 100;
}

export function createEmptyProject(aspect = DEFAULT_FRAME_ASPECT): Project {
  const key: LayoutKey = {
    id: uid('key'),
    time: 0,
    canvasAspect: aspect,
    background: DEFAULT_BACKGROUND,
    cells: [],
    easing: 'smooth',
    transition: 'morph',
  };
  return {
    id: uid('project'),
    name: '',
    frameAspect: aspect,
    media: [],
    cells: {},
    layoutKeys: [key],
    mediaKeys: {},
    duration: DEFAULT_DURATION,
    presetId: 'auto',
    layoutManual: false,
  };
}

export function sortKeys<T extends { time: number }>(keys: T[]): T[] {
  return [...keys].sort((a, b) => a.time - b.time);
}

/**
 * Returns the key at `time`, or inserts a new snapshot key materialized from
 * the evaluated scene at that time (auto-key behaviour).
 */
export function materializeAt(
  project: Project,
  time: number,
): { project: Project; key: LayoutKey; created: boolean } {
  const t = roundTime(clamp(time, 0, project.duration));
  const existing = findKeyAt(project.layoutKeys, t, KEY_EPS);
  if (existing) return { project, key: existing, created: false };

  const scene = evaluateScene(project, t);
  const cells: CellLayout[] = sceneToCells(scene)
    .filter((c) => c.opacity > 0.02)
    .map((c) => ({ ...c, opacity: 1 }));

  const key: LayoutKey = {
    id: uid('key'),
    time: t,
    canvasAspect: scene.canvasAspect,
    background: scene.background,
    cells,
    easing: 'smooth',
    transition: 'morph',
  };
  const layoutKeys = sortKeys([...project.layoutKeys, key]);
  return { project: { ...project, layoutKeys }, key, created: true };
}

export function replaceKey(project: Project, key: LayoutKey): Project {
  return {
    ...project,
    layoutKeys: project.layoutKeys.map((k) => (k.id === key.id ? key : k)),
  };
}

export function replaceKeyInList(keys: LayoutKey[], key: LayoutKey): LayoutKey[] {
  return keys.map((k) => (k.id === key.id ? key : k));
}

/** Removes cell metadata / media keys that no layout key references anymore. */
export function pruneUnusedCellData(project: Project): Project {
  const referenced = new Set<string>();
  for (const k of project.layoutKeys) {
    for (const c of k.cells) referenced.add(c.cellId);
  }

  let changed = false;
  const cells: Record<string, CellMeta> = {};
  for (const [id, meta] of Object.entries(project.cells)) {
    if (referenced.has(id)) cells[id] = meta;
    else changed = true;
  }

  const mediaKeys: Record<string, MediaKey[]> = {};
  for (const [id, keys] of Object.entries(project.mediaKeys)) {
    if (referenced.has(id)) mediaKeys[id] = keys;
    else changed = true;
  }

  return changed ? { ...project, cells, mediaKeys } : project;
}

/**
 * Generates a fresh preset layout for `count` cells and preserves existing cell
 * ids (and therefore media) for as many positions as possible.
 */
export function regenerateCells(
  presetId: PresetId,
  count: number,
  aspect: number,
  existing: CellLayout[],
): CellLayout[] {
  if (count <= 0) return [];
  const generated = generateLayout(presetId, count, aspect);
  return generated.map((g, i) => {
    const old = existing[i];
    return old ? { ...g, cellId: old.cellId } : { ...g, opacity: 1 };
  });
}

export function makeCellMeta(id: string, mediaId: string | null = null): CellMeta {
  return { id, mediaId, crop: { ...DEFAULT_CROP } };
}

export function ensureCellMetas(project: Project, cells: CellLayout[]): Project {
  let cellsMap = project.cells;
  let changed = false;
  for (const c of cells) {
    if (!cellsMap[c.cellId]) {
      if (!changed) {
        cellsMap = { ...cellsMap };
        changed = true;
      }
      cellsMap[c.cellId] = makeCellMeta(c.cellId);
    }
  }
  return changed ? { ...project, cells: cellsMap } : project;
}

export function emptyCellShape() {
  return { ...DEFAULT_SHAPE };
}

export function currentKeyInfo(project: Project, mode: 'still' | 'motion', playhead: number) {
  const time = mode === 'motion' ? clamp(playhead, 0, project.duration) : 0;
  const key = findKeyAt(project.layoutKeys, time, KEY_EPS) ?? project.layoutKeys[0];
  const scene = evaluateScene(project, time);
  return { time, key, scene };
}

export function cellExistsAnywhere(project: Project, cellId: string): boolean {
  return project.layoutKeys.some((k) => k.cells.some((c) => c.cellId === cellId));
}

export function selectedCellsOfScene(scene: { cells: SceneCell[] }, ids: string[]): SceneCell[] {
  return scene.cells.filter((c) => ids.includes(c.cellId));
}

export { MIN_DURATION, MAX_DURATION, DEFAULT_CROP };
