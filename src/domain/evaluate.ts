import { DEFAULT_BACKGROUND, DEFAULT_CROP } from './defaults';
import type {
  CellLayout,
  CropState,
  Easing,
  FillMode,
  ID,
  LayoutKey,
  MediaKey,
  Project,
  SceneCell,
  SceneFrame,
  ShapeSpec,
} from './types';

/** Minimum allowed canvas aspect in an evaluated frame. */
const MIN_CANVAS_ASPECT = 0.05;
/** Cells at or below this opacity are omitted from interpolated frames. */
const OPACITY_EPS = 0.001;
/** Tolerance for snapping a time to an exact key. */
const KEY_EPS = 1e-6;

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return v > 0 ? 1 : 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function safeAspect(a: number): number {
  const v = Number.isFinite(a) && a > 0 ? a : 1;
  return Math.max(MIN_CANVAS_ASPECT, v);
}

// ---------------------------------------------------------------------------
// Easing
// ---------------------------------------------------------------------------

/** CSS-style cubic-bezier(x1, y1, x2, y2) with fixed endpoints (0,0) and (1,1). */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  return (t: number): number => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(u) - t;
      if (Math.abs(err) < 1e-7) return sampleY(u);
      const d = sampleDX(u);
      if (Math.abs(d) < 1e-7) break;
      const next = u - err / d;
      if (next < 0 || next > 1) break;
      u = next;
    }
    // Bisection fallback (x(u) is monotonic for control points inside [0,1]).
    let lo = 0;
    let hi = 1;
    u = t;
    for (let i = 0; i < 40; i++) {
      const x = sampleX(u);
      if (Math.abs(x - t) < 1e-7) break;
      if (x < t) lo = u;
      else hi = u;
      u = (lo + hi) / 2;
    }
    return sampleY(u);
  };
}

const easeSmooth = cubicBezier(0.22, 1, 0.36, 1);
const easeSharp = cubicBezier(0.76, 0, 0.24, 1);

/**
 * Applies one of the timeline easings to a normalized time t (clamped to 0..1).
 * - smooth: decisive ease-out, cubic-bezier(0.22, 1, 0.36, 1), monotonic 0..1
 * - sharp: symmetric punchy in-out, cubic-bezier(0.76, 0, 0.24, 1), monotonic 0..1
 * - spring: damped oscillator with a modest overshoot (~1.095 at ~39%), exact 0 at t=0 and 1 at t=1
 */
export function applyEasing(easing: Easing, t: number): number {
  const x = clamp01(t);
  switch (easing) {
    case 'linear':
      return x;
    case 'smooth':
      return easeSmooth(x);
    case 'sharp':
      return easeSharp(x);
    case 'spring': {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      return 1 - Math.exp(-6 * x) * Math.cos(8 * x);
    }
    default:
      return x;
  }
}

// ---------------------------------------------------------------------------
// Colors & shapes
// ---------------------------------------------------------------------------

function parseHexColor(hex: string): [number, number, number] | null {
  if (typeof hex !== 'string') return null;
  let s = hex.trim();
  if (!s.startsWith('#')) return null;
  s = s.slice(1);
  if (s.length === 3) {
    s = s
      .split('')
      .map((c) => c + c)
      .join('');
  } else if (s.length === 8) {
    s = s.slice(0, 6);
  }
  if (s.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

/**
 * Linearly interpolates two CSS hex colors in sRGB and returns a #rrggbb string.
 * At t<=0 / t>=1 the original strings are returned verbatim (exact key values).
 * Non-hex inputs fall back to the nearest endpoint.
 */
export function lerpColor(a: string, b: string, t: number): string {
  if (a === b) return a;
  const u = clamp01(t);
  if (u <= 0) return a;
  if (u >= 1) return b;
  const ca = parseHexColor(a);
  const cb = parseHexColor(b);
  if (!ca || !cb) return a;
  const hex = (v: number): string =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${hex(lerp(ca[0], cb[0], u))}${hex(lerp(ca[1], cb[1], u))}${hex(lerp(ca[2], cb[2], u))}`;
}

function cloneShape(s: ShapeSpec): ShapeSpec {
  const out: ShapeSpec = { kind: s.kind };
  if (s.radius !== undefined) out.radius = s.radius;
  if (s.path !== undefined) out.path = s.path;
  if (s.viewBox !== undefined) out.viewBox = [s.viewBox[0], s.viewBox[1], s.viewBox[2], s.viewBox[3]];
  return out;
}

/**
 * Shape interpolation for cells present in both keys:
 * same kind → lerp radius for rounded rects, keep target path/viewBox;
 * different kinds → hold the source shape for the first half, the target for the second.
 */
function lerpShape(a: ShapeSpec, b: ShapeSpec, t: number): ShapeSpec {
  if (a.kind !== b.kind) return t < 0.5 ? cloneShape(a) : cloneShape(b);
  if (a.kind === 'round') {
    const ra = a.radius ?? 0;
    const rb = b.radius ?? 0;
    return { kind: 'round', radius: clamp(lerp(ra, rb, t), 0, 0.5) };
  }
  return cloneShape(b);
}

// ---------------------------------------------------------------------------
// Crop keyframes
// ---------------------------------------------------------------------------

/** Legacy crops without `mode` are treated as 'cover'; unknown values fall back to 'cover'. */
function normFillMode(mode: FillMode | undefined): FillMode {
  return mode === 'contain' || mode === 'stretch' || mode === 'cover' ? mode : 'cover';
}

function cloneCrop(c: CropState): CropState {
  return { zoom: c.zoom, offsetX: c.offsetX, offsetY: c.offsetY, mode: normFillMode(c.mode) };
}

/**
 * Interpolates zoom/pan smoothly. `mode` is never blended: while inside a segment the
 * source (earlier) crop's mode is kept; reaching the segment end yields the target mode.
 */
function lerpCrop(a: CropState, b: CropState, t: number): CropState {
  if (t <= 0) return cloneCrop(a);
  if (t >= 1) return cloneCrop(b);
  return {
    zoom: lerp(a.zoom, b.zoom, t),
    offsetX: lerp(a.offsetX, b.offsetX, t),
    offsetY: lerp(a.offsetY, b.offsetY, t),
    mode: normFillMode(a.mode),
  };
}

function isSortedByTime(keys: { time: number }[]): boolean {
  for (let i = 1; i < keys.length; i++) {
    if (keys[i]!.time < keys[i - 1]!.time) return false;
  }
  return true;
}

/**
 * Evaluates a cell's crop at `time`.
 * - No media keys → base crop from project.cells (or DEFAULT_CROP).
 * - Before the first key → smooth interpolation from the base crop at t=0 to the first key,
 *   or hold the first key if that key sits at t<=0.
 * - Between keys → smooth interpolation; on a key → exact key value.
 * - After the last key → hold the last key.
 * `mode` is always present on the result (legacy crops without it are 'cover') and is
 * stepped, not interpolated: inside a segment the earlier key (or base) owns it, and an
 * exact key time yields that key's own mode.
 * Always returns a fresh object.
 */
export function evaluateCrop(project: Project, cellId: ID, time: number): CropState {
  const base: CropState = project.cells[cellId]?.crop ?? DEFAULT_CROP;
  const rawKeys: MediaKey[] | undefined = project.mediaKeys?.[cellId];
  if (!rawKeys || rawKeys.length === 0) return cloneCrop(base);
  const keys = isSortedByTime(rawKeys) ? rawKeys : [...rawKeys].sort((a, b) => a.time - b.time);

  const first = keys[0]!;
  if (time <= first.time) {
    if (first.time <= 0) return cloneCrop(first.crop);
    const u = clamp01(time / first.time);
    return lerpCrop(base, first.crop, applyEasing('smooth', u));
  }
  const last = keys[keys.length - 1]!;
  if (time >= last.time) return cloneCrop(last.crop);

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (time <= a.time) return cloneCrop(a.crop);
    if (time >= b.time) {
      if (time === b.time) return cloneCrop(b.crop);
      continue;
    }
    const span = b.time - a.time;
    const u = span > 0 ? clamp01((time - a.time) / span) : 1;
    return lerpCrop(a.crop, b.crop, applyEasing('smooth', u));
  }
  return cloneCrop(last.crop);
}

// ---------------------------------------------------------------------------
// Key lookup helper
// ---------------------------------------------------------------------------

/** Returns the layout key closest to `time` within `eps` seconds, if any. */
export function findKeyAt(keys: LayoutKey[], time: number, eps = 1e-3): LayoutKey | undefined {
  let best: LayoutKey | undefined;
  let bestDt = Infinity;
  for (const k of keys) {
    const dt = Math.abs(k.time - time);
    if (dt <= eps && dt < bestDt) {
      best = k;
      bestDt = dt;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Scene evaluation
// ---------------------------------------------------------------------------

interface Box4 {
  x: number;
  y: number;
  w: number;
  h: number;
}

function cellBox(c: CellLayout): Box4 {
  return { x: c.x, y: c.y, w: c.w, h: c.h };
}

/** Clamps geometry into the normalized canvas and never returns negative sizes. */
function fitBox(b: Box4): Box4 {
  const w = Number.isFinite(b.w) ? Math.min(1, Math.max(0, b.w)) : 0;
  const h = Number.isFinite(b.h) ? Math.min(1, Math.max(0, b.h)) : 0;
  const x = Number.isFinite(b.x) ? Math.min(1 - w, Math.max(0, b.x)) : 0;
  const y = Number.isFinite(b.y) ? Math.min(1 - h, Math.max(0, b.y)) : 0;
  return { x, y, w, h };
}

function scaleBoxAroundCenter(b: Box4, s: number): Box4 {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const w = b.w * s;
  const h = b.h * s;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

function lerpBox(a: Box4, b: Box4, t: number): Box4 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) };
}

/** Squared center distance in pixel-proportional space (x scaled by aspect). */
function centerDistSq(a: CellLayout, b: CellLayout, aspect: number): number {
  const dx = (a.x + a.w / 2 - (b.x + b.w / 2)) * aspect;
  const dy = a.y + a.h / 2 - (b.y + b.h / 2);
  return dx * dx + dy * dy;
}

function nearestCell(target: CellLayout, candidates: CellLayout[], aspect: number): CellLayout | undefined {
  let best: CellLayout | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = centerDistSq(target, c, aspect);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

function largestCell(cells: CellLayout[]): CellLayout | undefined {
  let best: CellLayout | undefined;
  let bestA = -Infinity;
  for (const c of cells) {
    const a = Math.max(0, c.w) * Math.max(0, c.h);
    if (a > bestA) {
      bestA = a;
      best = c;
    }
  }
  return best;
}

function makeSceneCell(
  project: Project,
  cellId: ID,
  box: Box4,
  shape: ShapeSpec,
  opacity: number,
  rotation: number | undefined,
  time: number,
): SceneCell {
  return {
    cellId,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    shape: cloneShape(shape),
    opacity: clamp01(opacity),
    ...(rotation !== undefined ? { rotation } : {}),
    mediaId: project.cells[cellId]?.mediaId ?? null,
    crop: evaluateCrop(project, cellId, time),
  };
}

/** Frame at an exact key: values are copied verbatim (no filtering, no interpolation). */
function exactFrame(key: LayoutKey, project: Project, time: number): SceneFrame {
  return {
    time,
    canvasAspect: safeAspect(key.canvasAspect),
    background: key.background,
    cells: key.cells.map((c) => ({
      cellId: c.cellId,
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      shape: cloneShape(c.shape),
      opacity: c.opacity,
      // Rotation is preserved exactly as stored on the key (absent stays absent).
      ...(c.rotation !== undefined ? { rotation: c.rotation } : {}),
      mediaId: project.cells[c.cellId]?.mediaId ?? null,
      crop: evaluateCrop(project, c.cellId, time),
    })),
  };
}

/**
 * Evaluates the full scene at `time`.
 * Exact keys return their values verbatim (cell set, geometry, opacity, background, aspect).
 * Between keys, common cells interpolate with the segment's easing (taken from `to.easing`),
 * appearing cells enter and disappearing cells leave according to `to.transition`.
 * Rotation (degrees, missing = 0) interpolates numerically for common cells; `pop`/`morph`
 * keep the cell's own rotation, while `split` blends between source and target rotation.
 * The result is a brand-new frame; the project is never mutated.
 */
export function evaluateScene(project: Project, time: number): SceneFrame {
  const rawKeys = project.layoutKeys ?? [];
  if (rawKeys.length === 0) {
    return {
      time,
      canvasAspect: safeAspect(project.frameAspect),
      background: DEFAULT_BACKGROUND,
      cells: [],
    };
  }
  const sorted = isSortedByTime(rawKeys) ? rawKeys : [...rawKeys].sort((a, b) => a.time - b.time);

  // Snap to an exact key (or the nearest end of the timeline).
  for (const k of sorted) {
    if (Math.abs(k.time - time) <= KEY_EPS) return exactFrame(k, project, time);
  }
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (time < first.time) return exactFrame(first, project, time);
  if (time > last.time) return exactFrame(last, project, time);

  let from: LayoutKey = first;
  let to: LayoutKey = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (time > a.time && time < b.time) {
      from = a;
      to = b;
      break;
    }
  }

  const span = to.time - from.time;
  const raw = span > 0 ? (time - from.time) / span : 1;
  const e = applyEasing(to.easing, raw);

  const canvasAspect = safeAspect(
    lerp(safeAspect(from.canvasAspect), safeAspect(to.canvasAspect), e),
  );
  const background = lerpColor(from.background, to.background, e);

  const fromById = new Map<ID, CellLayout>();
  for (const c of from.cells) fromById.set(c.cellId, c);
  const toById = new Map<ID, CellLayout>();
  for (const c of to.cells) toById.set(c.cellId, c);
  const commonFrom = from.cells.filter((c) => toById.has(c.cellId));
  const commonTo = to.cells.filter((c) => fromById.has(c.cellId));

  const cells: SceneCell[] = [];
  const transition = to.transition;

  // 1) Cells of `from` in their original order: common cells animate, others disappear.
  for (const a of from.cells) {
    const b = toById.get(a.cellId);
    if (b) {
      const opacity = clamp01(lerp(a.opacity, b.opacity, e));
      if (opacity <= OPACITY_EPS) continue;
      const box = fitBox(lerpBox(cellBox(a), cellBox(b), e));
      if (box.w <= 0 || box.h <= 0) continue;
      const rotation = lerp(a.rotation ?? 0, b.rotation ?? 0, e);
      cells.push(
        makeSceneCell(project, a.cellId, box, lerpShape(a.shape, b.shape, e), opacity, rotation, time),
      );
      continue;
    }

    // Disappearing cell.
    const opacity = clamp01(a.opacity * (1 - e));
    if (opacity <= OPACITY_EPS) continue;
    const ownRotation = a.rotation ?? 0;
    let box: Box4;
    let rotation: number;
    if (transition === 'pop') {
      box = fitBox(scaleBoxAroundCenter(cellBox(a), lerp(1, 0.8, e)));
      rotation = ownRotation;
    } else if (transition === 'morph') {
      box = fitBox(scaleBoxAroundCenter(cellBox(a), lerp(1, 0.92, e)));
      rotation = ownRotation;
    } else {
      // split: collapse toward the nearest common cell in `to` (or its largest cell).
      const dest =
        nearestCell(a, commonTo, safeAspect(to.canvasAspect)) ?? largestCell(to.cells) ?? a;
      box = fitBox(lerpBox(cellBox(a), cellBox(dest), e));
      rotation = lerp(ownRotation, dest.rotation ?? 0, e);
    }
    if (box.w <= 0 || box.h <= 0) continue;
    cells.push(makeSceneCell(project, a.cellId, box, a.shape, opacity, rotation, time));
  }

  // 2) Appearing cells, in `to` order, appended after the shared ones.
  for (const b of to.cells) {
    if (fromById.has(b.cellId)) continue;
    const opacity = clamp01(e);
    if (opacity <= OPACITY_EPS) continue;
    const targetRotation = b.rotation ?? 0;
    let box: Box4;
    let rotation: number;
    if (transition === 'pop') {
      box = fitBox(scaleBoxAroundCenter(cellBox(b), lerp(0.82, 1, e)));
      rotation = targetRotation;
    } else if (transition === 'morph') {
      box = fitBox(scaleBoxAroundCenter(cellBox(b), lerp(0.92, 1, e)));
      rotation = targetRotation;
    } else {
      // split: grow out of the nearest common cell in `from` (or its largest cell).
      const src =
        nearestCell(b, commonFrom, safeAspect(from.canvasAspect)) ?? largestCell(from.cells) ?? b;
      box = fitBox(lerpBox(cellBox(src), cellBox(b), e));
      rotation = lerp(src.rotation ?? 0, targetRotation, e);
    }
    if (box.w <= 0 || box.h <= 0) continue;
    cells.push(makeSceneCell(project, b.cellId, box, b.shape, opacity, rotation, time));
  }

  return { time, canvasAspect, background, cells };
}

/** Materializes a frame's cells back into plain layout cells (drops media/crop). */
export function sceneToCells(frame: SceneFrame): CellLayout[] {
  return frame.cells.map((c) => ({
    cellId: c.cellId,
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
    shape: cloneShape(c.shape),
    opacity: c.opacity,
    ...(c.rotation !== undefined ? { rotation: c.rotation } : {}),
  }));
}
