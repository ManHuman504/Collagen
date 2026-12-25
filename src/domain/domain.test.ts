import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SHAPE_PATHS,
  DEFAULT_BACKGROUND,
  DEFAULT_CROP,
  DEFAULT_SHAPE,
  PRESETS,
  SHAPE_OPTIONS,
  addCellToLayout,
  applyEasing,
  evaluateCrop,
  evaluateScene,
  findKeyAt,
  generateLayout,
  lerpColor,
  parseSvgMask,
  removeCellFromLayout,
  sceneToCells,
  type CellLayout,
  type CropState,
  type Easing,
  type LayoutKey,
  type MediaKey,
  type PresetId,
  type Project,
  type ShapeSpec,
} from './index';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const CELL_PRESETS: Exclude<PresetId, 'auto'>[] = [
  'grid',
  'bento',
  'hero',
  'mosaic',
  'stairs',
  'cinema',
  'strip',
  'organic',
  'columns',
  'tiles',
  'fan',
  'spotlight',
];

function boxesOverlap(a: CellLayout, b: CellLayout, eps = 1e-6): boolean {
  return (
    a.x < b.x + b.w - eps &&
    b.x < a.x + a.w - eps &&
    a.y < b.y + b.h - eps &&
    b.y < a.y + a.h - eps
  );
}

function expectValidLayout(
  cells: CellLayout[],
  count: number,
  label: string,
  opts: { noOverlap?: boolean; allowOpacity?: boolean } = {},
): void {
  const problems: string[] = [];
  if (cells.length !== count) problems.push(`length ${cells.length} !== ${count}`);
  const ids = new Set(cells.map((c) => c.cellId));
  if (ids.size !== cells.length) problems.push('duplicate cell ids');
  cells.forEach((c, i) => {
    for (const [name, v] of Object.entries({ x: c.x, y: c.y, w: c.w, h: c.h, opacity: c.opacity })) {
      if (!Number.isFinite(v)) problems.push(`cell ${i}: ${name} is not finite`);
    }
    if (!(c.w > 0)) problems.push(`cell ${i}: w=${c.w}`);
    if (!(c.h > 0)) problems.push(`cell ${i}: h=${c.h}`);
    if (c.x < -1e-9) problems.push(`cell ${i}: x=${c.x}`);
    if (c.y < -1e-9) problems.push(`cell ${i}: y=${c.y}`);
    if (c.x + c.w > 1 + 1e-6) problems.push(`cell ${i}: x+w=${c.x + c.w}`);
    if (c.y + c.h > 1 + 1e-6) problems.push(`cell ${i}: y+h=${c.y + c.h}`);
    if (!opts.allowOpacity && c.opacity !== 1) problems.push(`cell ${i}: opacity=${c.opacity}`);
    if (c.opacity < 0 || c.opacity > 1) problems.push(`cell ${i}: opacity out of range`);
    if (c.shape.kind === 'round') {
      const r = c.shape.radius ?? -1;
      if (!(r > 0) || r > 0.5) problems.push(`cell ${i}: bad round radius ${r}`);
    }
  });
  if (opts.noOverlap !== false) {
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        if (boxesOverlap(cells[i]!, cells[j]!)) problems.push(`overlap ${i}x${j}`);
      }
    }
  }
  expect(problems, label).toEqual([]);
}

function dimsOf(aspect: number): { W: number; H: number } {
  const W = aspect >= 1 ? aspect : 1;
  const H = aspect >= 1 ? 1 : 1 / aspect;
  return { W, H };
}

function aspectOfPx(W: number, H: number): number {
  return W / H;
}

/**
 * Fan-specific checks: one 4:5 pixel size for every card, cards strictly inside the
 * margin box, distinct centres, neighbours overlapping along the arc, central cards on top.
 */
function expectValidFanLayout(cells: CellLayout[], count: number, aspect: number, label: string): void {
  expectValidLayout(cells, count, label, { noOverlap: false });
  const { W, H } = dimsOf(aspect);
  const inner = innerRect(aspect);
  for (const c of cells) {
    expect(c.x, `${label} inside left`).toBeGreaterThanOrEqual(inner.x - 1e-9);
    expect(c.y, `${label} inside top`).toBeGreaterThanOrEqual(inner.y - 1e-9);
    expect(c.x + c.w, `${label} inside right`).toBeLessThanOrEqual(inner.x + inner.w + 1e-9);
    expect(c.y + c.h, `${label} inside bottom`).toBeLessThanOrEqual(inner.y + inner.h + 1e-9);
  }
  if (count < 2) return;
  // Rotation must not push the visible card corners outside the margin box.
  const env = rotatedEnvelope(cells, aspect);
  expect(env.minX, `${label} rotated inside left`).toBeGreaterThanOrEqual(inner.x - 1e-9);
  expect(env.minY, `${label} rotated inside top`).toBeGreaterThanOrEqual(inner.y - 1e-9);
  expect(env.maxX, `${label} rotated inside right`).toBeLessThanOrEqual(inner.x + inner.w + 1e-9);
  expect(env.maxY, `${label} rotated inside bottom`).toBeLessThanOrEqual(inner.y + inner.h + 1e-9);
  const pxW = cells[0]!.w * W;
  const pxH = cells[0]!.h * H;
  expect(pxW / pxH, `${label} card 4:5`).toBeCloseTo(0.8, 6);
  for (const c of cells) {
    expect(c.w * W, `${label} equal card width`).toBeCloseTo(pxW, 9);
    expect(c.h * H, `${label} equal card height`).toBeCloseTo(pxH, 9);
  }

  // Distinct card centres (cards stay distinguishable even when heavily overlapped).
  const centers = new Set(
    cells.map((c) => `${(c.x + c.w / 2).toFixed(5)},${(c.y + c.h / 2).toFixed(5)}`),
  );
  expect(centers.size, `${label} distinct centres`).toBe(count);

  // Cards are ordered along the fan axis; every adjacent pair overlaps.
  const vertical = aspectOfPx(W, H) < 0.85;
  const axisCenter = (c: CellLayout): number =>
    vertical ? c.y + c.h / 2 : c.x + c.w / 2;
  const ordered = [...cells].sort((a, b) => axisCenter(a) - axisCenter(b));
  for (let i = 0; i + 1 < ordered.length; i++) {
    expect(boxesOverlap(ordered[i]!, ordered[i + 1]!), `${label} adjacent overlap ${i}`).toBe(true);
  }

  // Z-order: outer cards first, the most central card(s) last (drawn on top).
  const values = ordered.map(axisCenter);
  const mid = (values[0]! + values[values.length - 1]!) / 2;
  const dist = (c: CellLayout): number => Math.abs(axisCenter(c) - mid);
  const minDist = Math.min(...cells.map(dist));
  const maxDist = Math.max(...cells.map(dist));
  expect(dist(cells[0]!), `${label} outermost drawn first`).toBeCloseTo(maxDist, 9);
  expect(dist(cells[cells.length - 1]!), `${label} central drawn last`).toBeLessThanOrEqual(
    minDist + 1e-9,
  );
  for (let i = 1; i < cells.length; i++) {
    expect(dist(cells[i]!), `${label} z moves inward ${i}`).toBeLessThanOrEqual(
      dist(cells[i - 1]!) + 1e-9,
    );
  }
}

/** Expected normalized inner rect (gap-independent): margin is a fraction of the shorter side. */
function innerRect(aspect: number, margin = 0.045): { x: number; y: number; w: number; h: number } {
  const W = aspect >= 1 ? aspect : 1;
  const H = aspect >= 1 ? 1 : 1 / aspect;
  return { x: margin / W, y: margin / H, w: 1 - (2 * margin) / W, h: 1 - (2 * margin) / H };
}

/** Axis-aligned envelope (normalized) of the cells after applying their rotation around centres. */
function rotatedEnvelope(
  cells: CellLayout[],
  aspect: number,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const { W, H } = dimsOf(aspect);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of cells) {
    const r = ((c.rotation ?? 0) * Math.PI) / 180;
    const pw = c.w * W;
    const ph = c.h * H;
    const hw = (pw * Math.abs(Math.cos(r)) + ph * Math.abs(Math.sin(r))) / 2;
    const hh = (pw * Math.abs(Math.sin(r)) + ph * Math.abs(Math.cos(r))) / 2;
    const cx = (c.x + c.w / 2) * W;
    const cy = (c.y + c.h / 2) * H;
    minX = Math.min(minX, (cx - hw) / W);
    maxX = Math.max(maxX, (cx + hw) / W);
    minY = Math.min(minY, (cy - hh) / H);
    maxY = Math.max(maxY, (cy + hh) / H);
  }
  return { minX, minY, maxX, maxY };
}

function geometrySignature(cells: CellLayout[]): string {
  return cells
    .map((c) => [c.x, c.y, c.w, c.h].map((v) => v.toFixed(4)).join(','))
    .sort()
    .join(';');
}

function makeCell(
  cellId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  shape: ShapeSpec = { kind: 'round', radius: 0.05 },
  opacity = 1,
): CellLayout {
  return { cellId, x, y, w, h, shape, opacity };
}

function makeKey(partial: Partial<LayoutKey> & Pick<LayoutKey, 'id' | 'time' | 'cells'>): LayoutKey {
  return {
    canvasAspect: 1,
    background: '#ffffff',
    easing: 'linear',
    transition: 'pop',
    ...partial,
  };
}

function makeProject(
  partial: Partial<Project> & Pick<Project, 'layoutKeys'>,
): Project {
  return {
    id: 'proj_test',
    name: 'Test project',
    frameAspect: 1,
    media: [],
    cells: {},
    mediaKeys: {},
    duration: 6,
    presetId: 'auto',
    layoutManual: false,
    ...partial,
  };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const boxOf = (c: { x: number; y: number; w: number; h: number }): Box => ({
  x: c.x,
  y: c.y,
  w: c.w,
  h: c.h,
});
function scaleAroundCenter(b: Box, s: number): Box {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return { x: cx - (b.w * s) / 2, y: cy - (b.h * s) / 2, w: b.w * s, h: b.h * s };
}
function lerpBox(a: Box, b: Box, t: number): Box {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) };
}
function nearestOf(target: CellLayout, candidates: CellLayout[], aspect: number): CellLayout {
  let best = candidates[0]!;
  let bestD = Infinity;
  for (const c of candidates) {
    const dx = (c.x + c.w / 2 - (target.x + target.w / 2)) * aspect;
    const dy = c.y + c.h / 2 - (target.y + target.h / 2);
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}
function expectBoxClose(actual: { x: number; y: number; w: number; h: number }, expected: Box, digits = 9): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.w).toBeCloseTo(expected.w, digits);
  expect(actual.h).toBeCloseTo(expected.h, digits);
}

// ---------------------------------------------------------------------------
// PRESETS metadata
// ---------------------------------------------------------------------------

describe('PRESETS', () => {
  it('lists presets in the required order with i18n label keys', () => {
    expect(PRESETS.map((p) => p.id)).toEqual([
      'auto',
      'grid',
      'bento',
      'hero',
      'mosaic',
      'stairs',
      'cinema',
      'strip',
      'organic',
      'columns',
      'tiles',
      'fan',
      'spotlight',
    ]);
    for (const p of PRESETS) {
      expect(p.labelKey).toBe(`preset.${p.id}`);
    }
  });
});

// ---------------------------------------------------------------------------
// generateLayout
// ---------------------------------------------------------------------------

describe('generateLayout', () => {
  const counts = Array.from({ length: 24 }, (_, i) => i + 1); // 1..24
  const aspects = [0.5, 0.5625, 0.75, 1, 1.333, 1.78, 2.0, 2.333];

  function expectPresetLayout(presetId: PresetId, count: number, aspect: number, label?: string): void {
    const tag = label ?? `${presetId} n=${count} a=${aspect}`;
    const cells = generateLayout(presetId, count, aspect);
    if (presetId === 'fan') expectValidFanLayout(cells, count, aspect, tag);
    else expectValidLayout(cells, count, tag);
  }

  it('produces valid cells for every preset, count 1..24 and aspect (only fan overlaps)', () => {
    for (const preset of PRESETS) {
      for (const aspect of aspects) {
        for (const count of counts) {
          expectPresetLayout(preset.id, count, aspect);
        }
      }
    }
  });

  it('21:9 and 9:16 canvases keep every preset inside [0,1] for all counts 1..24', () => {
    for (const aspect of [21 / 9, 2.3333, 9 / 16]) {
      for (const preset of CELL_PRESETS) {
        for (const count of counts) {
          const cells = generateLayout(preset, count, aspect);
          const label = `${preset} n=${count} a=${aspect}`;
          if (preset === 'fan') expectValidFanLayout(cells, count, aspect, label);
          else expectValidLayout(cells, count, label);
          for (const c of cells) {
            expect(c.x, label).toBeGreaterThanOrEqual(0);
            expect(c.y, label).toBeGreaterThanOrEqual(0);
            expect(c.x + c.w, label).toBeLessThanOrEqual(1 + 1e-9);
            expect(c.y + c.h, label).toBeLessThanOrEqual(1 + 1e-9);
          }
        }
      }
      for (const count of counts) expectPresetLayout('auto', count, aspect);
    }
  });

  it('handles extreme aspects and larger counts safely', () => {
    for (const preset of PRESETS) {
      for (const aspect of [0.4, 0.5625, 1, 2.35, 3.2]) {
        for (const count of [1, 4, 13, 24, 30]) {
          expectPresetLayout(preset.id, count, aspect);
        }
      }
    }
  });

  it('clamps count to at least 1 and ignores bad aspect values', () => {
    for (const preset of PRESETS) {
      for (const [label, cells, count, aspect] of [
        ['count=0', generateLayout(preset.id, 0, 1.5), 1, 1.5],
        ['count=-5', generateLayout(preset.id, -5, 1.5), 1, 1.5],
        ['NaN aspect', generateLayout(preset.id, 4, Number.NaN), 4, 1],
        ['zero aspect', generateLayout(preset.id, 4, 0), 4, 1],
      ] as const) {
        if (preset.id === 'fan') expectValidFanLayout(cells, count, aspect, `${preset.id} ${label}`);
        else expectValidLayout(cells, count, `${preset.id} ${label}`);
      }
    }
  });

  it('keeps every preset inside the requested margin', () => {
    for (const preset of PRESETS) {
      for (const aspect of [0.5625, 1, 1.78]) {
        const expected = innerRect(aspect);
        const cells = generateLayout(preset.id, 6, aspect);
        const tag = `${preset.id} a=${aspect}`;
        const minX = Math.min(...cells.map((c) => c.x));
        const minY = Math.min(...cells.map((c) => c.y));
        const maxX = Math.max(...cells.map((c) => c.x + c.w));
        const maxY = Math.max(...cells.map((c) => c.y + c.h));
        // Never closer to the canvas edge than the margin.
        expect(minX, `${tag} minX>=m`).toBeGreaterThanOrEqual(expected.x - 1e-9);
        expect(minY, `${tag} minY>=m`).toBeGreaterThanOrEqual(expected.y - 1e-9);
        expect(maxX, `${tag} maxX<=1-m`).toBeLessThanOrEqual(expected.x + expected.w + 1e-9);
        expect(maxY, `${tag} maxY<=1-m`).toBeLessThanOrEqual(expected.y + expected.h + 1e-9);
        if (preset.id === 'strip') {
          // The strip runs along the long canvas side and is centered on the other axis.
          if (aspect >= 1) {
            expect(minX, 'strip wide left').toBeCloseTo(expected.x, 6);
            expect(maxX, 'strip wide right').toBeCloseTo(expected.x + expected.w, 6);
            expect(minY, 'strip wide centered top').toBeGreaterThan(expected.y);
            expect(expected.y + expected.h - maxY, 'strip wide centered bottom').toBeGreaterThan(0);
          } else {
            expect(minY, 'strip tall top').toBeCloseTo(expected.y, 6);
            expect(maxY, 'strip tall bottom').toBeCloseTo(expected.y + expected.h, 6);
            expect(minX, 'strip tall centered left').toBeGreaterThan(expected.x);
            expect(expected.x + expected.w - maxX, 'strip tall centered right').toBeGreaterThan(0);
          }
        } else if (preset.id === 'fan') {
          // Including rotation, the cards stay in the margin box and their visible
          // silhouette is centred on both axes.
          const env = rotatedEnvelope(cells, aspect);
          expect(env.minX, `${tag} fan rotated minX`).toBeGreaterThanOrEqual(expected.x - 1e-9);
          expect(env.minY, `${tag} fan rotated minY`).toBeGreaterThanOrEqual(expected.y - 1e-9);
          expect(env.maxX, `${tag} fan rotated maxX`).toBeLessThanOrEqual(expected.x + expected.w + 1e-9);
          expect(env.maxY, `${tag} fan rotated maxY`).toBeLessThanOrEqual(expected.y + expected.h + 1e-9);
          expect(env.minX - expected.x, `${tag} fan centred x left`).toBeCloseTo(
            expected.x + expected.w - env.maxX,
            6,
          );
          expect(env.minY - expected.y, `${tag} fan centred y top`).toBeCloseTo(
            expected.y + expected.h - env.maxY,
            6,
          );
        } else if (preset.id === 'tiles') {
          // Centred tile block: symmetric air on both axes, and real air around the block
          // (so tiles never coincides with the full-bleed grid preset).
          const airLeft = minX - expected.x;
          const airRight = expected.x + expected.w - maxX;
          const airTop = minY - expected.y;
          const airBottom = expected.y + expected.h - maxY;
          expect(airLeft, `${tag} tiles air x`).toBeCloseTo(airRight, 6);
          expect(airTop, `${tag} tiles air y`).toBeCloseTo(airBottom, 6);
          expect(Math.min(airLeft, airTop), `${tag} tiles block inset`).toBeGreaterThan(1e-6);
        } else {
          // Every other preset reaches all four edges of the inner rect.
          expect(minX, `${tag} minX`).toBeCloseTo(expected.x, 6);
          expect(minY, `${tag} minY`).toBeCloseTo(expected.y, 6);
          expect(maxX, `${tag} maxX`).toBeCloseTo(expected.x + expected.w, 6);
          expect(maxY, `${tag} maxY`).toBeCloseTo(expected.y + expected.h, 6);
        }
      }
    }
  });

  it('fills the inner rect with a single cell for count=1 (tiles: largest centred square)', () => {
    for (const preset of PRESETS) {
      if (preset.id === 'tiles') continue;
      for (const aspect of [0.5625, 1, 1.78]) {
        const cells = generateLayout(preset.id, 1, aspect);
        expectValidLayout(cells, 1, `${preset.id} n=1 a=${aspect}`, { noOverlap: false });
        expectBoxClose(cells[0]!, innerRect(aspect));
      }
    }
    for (const aspect of [0.5, 0.5625, 1, 1.78, 2.333]) {
      const { W, H } = dimsOf(aspect);
      const inner = innerRect(aspect);
      const cells = generateLayout('tiles', 1, aspect);
      expectValidLayout(cells, 1, `tiles n=1 a=${aspect}`);
      const c = cells[0]!;
      const sidePx = Math.min(inner.w * W, inner.h * H);
      expect(c.w * W).toBeCloseTo(sidePx, 9);
      expect(c.h * H).toBeCloseTo(sidePx, 9);
      expect(c.x + c.w / 2).toBeCloseTo(0.5, 9);
      expect(c.y + c.h / 2).toBeCloseTo(0.5, 9);
      if (Math.abs(aspect - 1) < 1e-9) expectBoxClose(c, inner);
    }
  });

  it('respects custom gap and margin options', () => {
    const aspect = 1;
    const cells = generateLayout('grid', 4, aspect, { gap: 0.03, margin: 0.06 });
    expectValidLayout(cells, 4, 'grid custom opts');
    const minX = Math.min(...cells.map((c) => c.x));
    const minY = Math.min(...cells.map((c) => c.y));
    const maxX = Math.max(...cells.map((c) => c.x + c.w));
    const maxY = Math.max(...cells.map((c) => c.y + c.h));
    expect(minX).toBeCloseTo(0.06, 6);
    expect(minY).toBeCloseTo(0.06, 6);
    expect(maxX).toBeCloseTo(0.94, 6);
    expect(maxY).toBeCloseTo(0.94, 6);
    // 2x2 grid: horizontal and vertical gaps are exactly 0.03 of the short side.
    const xs = [...new Set(cells.map((c) => +c.x.toFixed(6)))].sort((a, b) => a - b);
    const ys = [...new Set(cells.map((c) => +c.y.toFixed(6)))].sort((a, b) => a - b);
    expect(xs.length).toBe(2);
    expect(ys.length).toBe(2);
    const firstRow = cells.filter((c) => Math.abs(c.y - minY) < 1e-9).sort((a, b) => a.x - b.x);
    expect(firstRow[0]!.x + firstRow[0]!.w).toBeCloseTo(firstRow[1]!.x - 0.03, 6);
    const firstCol = cells.filter((c) => Math.abs(c.x - minX) < 1e-9).sort((a, b) => a.y - b.y);
    expect(firstCol[0]!.y + firstCol[0]!.h).toBeCloseTo(firstCol[1]!.y - 0.03, 6);
  });

  it('uses uniform-looking pixel gaps on wide and tall canvases', () => {
    // Wide 16:9 canvas: vertical gap (short side fraction) = 0.03, horizontal gap = 0.03 / aspect.
    const aspect = 16 / 9;
    const cells = generateLayout('grid', 4, aspect, { gap: 0.03, margin: 0.05 });
    // grid 4 → 2x2
    const sortedY = [...cells].sort((a, b) => a.y - b.y);
    const top = sortedY.filter((c) => Math.abs(c.y - sortedY[0]!.y) < 1e-9).sort((a, b) => a.x - b.x);
    const bottom = sortedY.filter((c) => Math.abs(c.y - sortedY[0]!.y) >= 1e-9).sort((a, b) => a.x - b.x);
    const hGap = top[1]!.x - (top[0]!.x + top[0]!.w);
    const vGap = bottom[0]!.y - (top[0]!.y + top[0]!.h);
    expect(vGap).toBeCloseTo(0.03, 6);
    expect(hGap).toBeCloseTo(0.03 / aspect, 6);
  });

  it('uses round shapes with a small radius for regular presets and varied shapes for organic', () => {
    for (const preset of PRESETS) {
      if (preset.id === 'auto' || preset.id === 'organic') continue;
      for (const count of [3, 9, 12]) {
        for (const aspect of [0.5625, 1, 1.78]) {
          const cells = generateLayout(preset.id, count, aspect);
          for (const c of cells) {
            expect(c.shape.kind, `${preset.id}`).toBe('round');
            expect(c.shape.radius, `${preset.id}`).toBeGreaterThanOrEqual(0.03);
            expect(c.shape.radius, `${preset.id}`).toBeLessThanOrEqual(0.07);
          }
        }
      }
    }
    const allowedOrganic = new Set([
      'ellipse',
      'arch',
      'leaf',
      'pill',
      'heart',
      'flower',
      'star',
      'blob',
    ]);
    const kinds = new Set<string>();
    const organic = generateLayout('organic', 9, 1);
    for (const c of organic) {
      expect(allowedOrganic.has(c.shape.kind)).toBe(true);
      kinds.add(c.shape.kind);
    }
    expect(kinds.size).toBe(8);
    expect([...kinds].sort()).toEqual([
      'arch',
      'blob',
      'ellipse',
      'flower',
      'heart',
      'leaf',
      'pill',
      'star',
    ]);
    // the organic preset really uses the new leaf/flower shapes across a larger layout
    const bigOrganic = generateLayout('organic', 24, 1.78);
    const bigKinds = new Set(bigOrganic.map((c) => c.shape.kind));
    expect(bigKinds.has('leaf')).toBe(true);
    expect(bigKinds.has('flower')).toBe(true);
  });

  it('gives each preset a noticeably different composition', () => {
    // Even on a square canvas with a "round" count, tiles is an inset block while
    // grid fills the whole inner rect, so every pair of presets stays visually distinct.
    for (const aspect of [0.5625, 1, 1.78, 2.333]) {
      for (const count of [5, 7, 12]) {
        const signatures = CELL_PRESETS.map((id) => geometrySignature(generateLayout(id, count, aspect)));
        expect(new Set(signatures).size, `distinct presets n=${count} a=${aspect}`).toBe(
          CELL_PRESETS.length,
        );
      }
    }
    for (const count of [4, 9]) {
      expect(geometrySignature(generateLayout('tiles', count, 1))).not.toBe(
        geometrySignature(generateLayout('grid', count, 1)),
      );
    }
    expect(geometrySignature(generateLayout('tiles', 12, 1))).not.toBe(
      geometrySignature(generateLayout('grid', 12, 1)),
    );
    expect(geometrySignature(generateLayout('tiles', 9, 1.78))).not.toBe(
      geometrySignature(generateLayout('grid', 9, 1.78)),
    );
  });

  it('adapts orientations to the canvas aspect (hero / strip / stairs / cinema)', () => {
    // hero: wide → hero on the left (full height), tall → hero on top (full width)
    const heroWide = generateLayout('hero', 5, 1.78);
    expect(heroWide[0]!.h).toBeCloseTo(innerRect(1.78).h, 6);
    expect(heroWide[0]!.w).toBeLessThan(0.6);
    const heroTall = generateLayout('hero', 5, 0.5625);
    expect(heroTall[0]!.w).toBeCloseTo(innerRect(0.5625).w, 6);
    expect(heroTall[0]!.h).toBeLessThan(0.6);

    // strip: wide → one row (all same y); tall → one column (all same x)
    const stripWide = generateLayout('strip', 6, 1.78);
    expect(new Set(stripWide.map((c) => c.y.toFixed(6))).size).toBe(1);
    expect(new Set(stripWide.map((c) => c.w.toFixed(6))).size).toBe(1);
    const stripTall = generateLayout('strip', 6, 0.5625);
    expect(new Set(stripTall.map((c) => c.x.toFixed(6))).size).toBe(1);
    expect(new Set(stripTall.map((c) => c.h.toFixed(6))).size).toBe(1);
    // frames are centered on the cross axis (intentional breathing room for short strips)
    const stripTop = Math.min(...stripWide.map((c) => c.y));
    const stripBottom = Math.max(...stripWide.map((c) => c.y + c.h));
    expect(stripTop - innerRect(1.78).y).toBeGreaterThan(0.001);
    expect(innerRect(1.78).y + innerRect(1.78).h - stripBottom).toBeGreaterThan(0.001);

    // cinema: every cell is landscape (wider than tall on a wide canvas)
    const cinemaWide = generateLayout('cinema', 9, 1.78);
    for (const c of cinemaWide) {
      expect((c.w * 1.78) / c.h).toBeGreaterThan(1.2);
    }

    // stairs: bar heights/widths grow monotonically along the cascade
    const stairsWide = generateLayout('stairs', 5, 1.78);
    const heights = stairsWide.map((c) => c.h);
    for (let i = 1; i < heights.length; i++) expect(heights[i]!).toBeGreaterThan(heights[i - 1]!);
    for (const c of stairsWide) expect(c.y + c.h).toBeCloseTo(innerRect(1.78).y + innerRect(1.78).h, 6);
    const stairsTall = generateLayout('stairs', 5, 0.5625);
    const widths = stairsTall.map((c) => c.w);
    for (let i = 1; i < widths.length; i++) expect(widths[i]!).toBeGreaterThan(widths[i - 1]!);
    for (const c of stairsTall) expect(c.x).toBeCloseTo(innerRect(0.5625).x, 6);
  });

  it('bento has a clear feature tile much larger than the small tiles', () => {
    for (const aspect of [0.5625, 1, 1.78]) {
      for (const count of [5, 7, 9, 12, 15]) {
        const cells = generateLayout('bento', count, aspect);
        const areas = cells.map((c) => c.w * c.h).sort((a, b) => b - a);
        expect(areas[0]! / areas[areas.length - 1]!, `bento n=${count} a=${aspect}`).toBeGreaterThan(2.5);
      }
    }
  });

  it('columns: 2–4 asymmetric columns, each stacking cards of varied heights', () => {
    const colCount = (cells: CellLayout[]): number => new Set(cells.map((c) => c.x.toFixed(6))).size;
    expect(colCount(generateLayout('columns', 12, 1.78))).toBe(4);
    expect(colCount(generateLayout('columns', 12, 1))).toBe(3);
    expect(colCount(generateLayout('columns', 12, 0.5625))).toBe(2);
    expect(colCount(generateLayout('columns', 5, 2.333))).toBe(3);
    expect(colCount(generateLayout('columns', 4, 1))).toBe(2);
    for (const aspect of [0.5625, 1, 1.78, 2.333]) {
      for (const n of [4, 7, 12, 24]) {
        const cells = generateLayout('columns', n, aspect);
        expectValidLayout(cells, n, `columns n=${n} a=${aspect}`);
        const k = colCount(cells);
        expect(k, `columns n=${n} a=${aspect} col count`).toBeGreaterThanOrEqual(2);
        expect(k, `columns n=${n} a=${aspect} col count`).toBeLessThanOrEqual(4);
        // distinct widths per column (asymmetric columns, not a plain grid)
        expect(new Set(cells.map((c) => c.w.toFixed(5))).size).toBe(k);
        const byCol = new Map<string, CellLayout[]>();
        for (const c of cells) {
          const key = c.x.toFixed(6);
          byCol.set(key, [...(byCol.get(key) ?? []), c]);
        }
        expect(byCol.size).toBe(k);
        const inner = innerRect(aspect);
        for (const col of byCol.values()) {
          // column stacks span the inner rect from top to bottom
          const top = Math.min(...col.map((c) => c.y));
          const bottom = Math.max(...col.map((c) => c.y + c.h));
          expect(top, `columns n=${n} a=${aspect} top`).toBeCloseTo(inner.y, 6);
          expect(bottom, `columns n=${n} a=${aspect} bottom`).toBeCloseTo(inner.y + inner.h, 6);
          if (n >= 2 * k) {
            expect(col.length).toBeGreaterThanOrEqual(2);
            // cards inside a column do not all share one height
            expect(new Set(col.map((c) => c.h.toFixed(4))).size).toBeGreaterThan(1);
          }
        }
      }
    }
    const sample = generateLayout('columns', 12, 1.78);
    expect(new Set(sample.map((c) => c.h.toFixed(4))).size).toBeGreaterThan(3);
  });

  it('tiles: equal pixel-space squares, equal gaps, centred block and centred last row', () => {
    for (const aspect of [0.5, 0.5625, 1, 1.78, 2.333]) {
      const { W, H } = dimsOf(aspect);
      for (const n of [1, 2, 3, 5, 7, 8, 10, 12, 17, 24]) {
        const cells = generateLayout('tiles', n, aspect);
        expectValidLayout(cells, n, `tiles n=${n} a=${aspect}`);
        const side = cells[0]!.w * W;
        for (const c of cells) {
          // square in pixel proportions and all the same size
          expect(c.w * W, `tiles square w n=${n} a=${aspect}`).toBeCloseTo(side, 9);
          expect(c.h * H, `tiles square h n=${n} a=${aspect}`).toBeCloseTo(side, 9);
        }
        // group cells into rows (top to bottom) and columns within each row
        const rowsMap = new Map<string, CellLayout[]>();
        for (const c of cells) {
          const key = c.y.toFixed(6);
          rowsMap.set(key, [...(rowsMap.get(key) ?? []), c]);
        }
        const rowList = [...rowsMap.entries()]
          .sort((a, b) => +a[0] - +b[0])
          .map(([, row]) => row.sort((a, b) => a.x - b.x));
        // every row (including the last partial one) is centred on the canvas
        for (const row of rowList) {
          const left = row[0]!.x;
          const right = row[row.length - 1]!.x + row[row.length - 1]!.w;
          expect(left, `tiles row centred n=${n} a=${aspect}`).toBeCloseTo(1 - right, 6);
        }
        // equal gaps in pixels horizontally and vertically
        const gapsPx: number[] = [];
        for (const row of rowList) {
          for (let i = 1; i < row.length; i++) {
            gapsPx.push((row[i]!.x - (row[i - 1]!.x + row[i - 1]!.w)) * W);
          }
        }
        for (let r = 1; r < rowList.length; r++) {
          gapsPx.push((rowList[r]![0]!.y - (rowList[r - 1]![0]!.y + rowList[r - 1]![0]!.h)) * H);
        }
        for (const g of gapsPx) expect(g, `tiles gap n=${n} a=${aspect}`).toBeCloseTo(0.016, 6);
        // the whole block is vertically centred
        const top = Math.min(...cells.map((c) => c.y));
        const bottom = Math.max(...cells.map((c) => c.y + c.h));
        expect(top, `tiles block centred n=${n} a=${aspect}`).toBeCloseTo(1 - bottom, 6);
      }
    }
    // squares are as large as possible inside the inset tile block (90% of the inner rect):
    // some row or column arrangement reaches the tight limit of that block.
    for (const aspect of [0.5625, 1, 1.78]) {
      const { W, H } = dimsOf(aspect);
      const inner = innerRect(aspect);
      const cells = generateLayout('tiles', 10, aspect);
      const side = cells[0]!.w * W;
      const blockW = inner.w * W * 0.9;
      const blockH = inner.h * H * 0.9;
      const fillW = (n: number): number => n * side + (n - 1) * 0.016;
      const cols = new Set(cells.map((c) => c.x.toFixed(6))).size;
      const rows = new Set(cells.map((c) => c.y.toFixed(6))).size;
      expect(
        Math.abs(fillW(cols) - blockW) < 1e-6 || Math.abs(fillW(rows) - blockH) < 1e-6,
        `tiles n=10 a=${aspect} maximal squares`,
      ).toBe(true);
    }
  });

  it('fan: count=1 is a normal cell; count>=2 are equal 4:5 cards along an arc, central cards on top', () => {
    for (const aspect of [0.5, 0.5625, 1, 1.78, 2.333]) {
      const one = generateLayout('fan', 1, aspect);
      expectValidLayout(one, 1, `fan n=1 a=${aspect}`, { noOverlap: false });
      expectBoxClose(one[0]!, innerRect(aspect));
      for (const n of [2, 3, 5, 9, 12, 24]) {
        expectValidFanLayout(generateLayout('fan', n, aspect), n, aspect, `fan n=${n} a=${aspect}`);
      }
      // count=1 uses the same round cell shape as other presets
      expect(one[0]!.shape.kind).toBe('round');
    }
    // fan genuinely overlaps (it is the only preset allowed to)
    const fan = generateLayout('fan', 5, 1.78);
    let overlappingPairs = 0;
    for (let i = 0; i < fan.length; i++) {
      for (let j = i + 1; j < fan.length; j++) if (boxesOverlap(fan[i]!, fan[j]!)) overlappingPairs++;
    }
    expect(overlappingPairs).toBeGreaterThan(0);

    // wide → cards fan left→right, middle card raised (smaller y) and drawn last
    const wide = generateLayout('fan', 5, 1.78);
    const wideByX = [...wide].sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2));
    expect(wideByX[2]!.y).toBeLessThan(wideByX[0]!.y);
    expect(wideByX[2]!.y).toBeLessThan(wideByX[4]!.y);
    expect(wide[wide.length - 1]!.cellId).toBe(wideByX[2]!.cellId); // middle card on top
    // tall → cards fan top→bottom, middle card bowed left (smaller x) and drawn last
    const tall = generateLayout('fan', 5, 0.5625);
    const tallByY = [...tall].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
    expect(tallByY[2]!.x).toBeLessThan(tallByY[0]!.x);
    expect(tallByY[2]!.x).toBeLessThan(tallByY[4]!.x);
    expect(tall[tall.length - 1]!.cellId).toBe(tallByY[2]!.cellId);
  });

  it('fan: cards shrink and overlap more as count grows, but stay distinguishable', () => {
    for (const aspect of [0.5625, 1, 1.78]) {
      const { W, H } = dimsOf(aspect);
      const vertical = W / H < 0.85;
      const sizes: number[] = [];
      const sliceFractions: number[] = [];
      for (const n of [2, 5, 9, 12, 24]) {
        const cells = generateLayout('fan', n, aspect);
        expectValidFanLayout(cells, n, aspect, `fan n=${n} a=${aspect}`);
        sizes.push(cells[0]!.w * W);
        // visible slice of a neighbour relative to the card size along the fan axis
        const ordered = [...cells].sort((a, b) =>
          vertical ? a.y + a.h / 2 - (b.y + b.h / 2) : a.x + a.w / 2 - (b.x + b.w / 2),
        );
        const i = Math.floor((n - 1) / 2);
        const a = ordered[i]!;
        const b = ordered[i + 1]!;
        const step = vertical
          ? ((b.y + b.h / 2 - (a.y + a.h / 2)) * H) / (a.h * H)
          : ((b.x + b.w / 2 - (a.x + a.w / 2)) * W) / (a.w * W);
        sliceFractions.push(step);
        expect(step, `fan n=${n} a=${aspect} visible slice`).toBeGreaterThanOrEqual(0.25);
        // all boxes are distinct
        const boxes = new Set(
          cells.map((c) => `${c.x.toFixed(4)},${c.y.toFixed(4)},${c.w.toFixed(4)},${c.h.toFixed(4)}`),
        );
        expect(boxes.size).toBe(n);
      }
      for (let i = 1; i < sizes.length; i++) {
        expect(sizes[i]!, `fan sizes shrink a=${aspect}`).toBeLessThanOrEqual(sizes[i - 1]! + 1e-9);
      }
      expect(sizes[sizes.length - 1]!).toBeLessThan(sizes[0]!);
      expect(sliceFractions[sliceFractions.length - 1]!).toBeLessThan(sliceFractions[0]!);
      expect(sliceFractions[sliceFractions.length - 1]!).toBeGreaterThanOrEqual(0.25);
    }
  });

  it('spotlight: a dominant central cell framed by symmetric bands and columns', () => {
    // count=1 full, count=2 two equal halves along the longer axis
    const one = generateLayout('spotlight', 1, 1.78);
    expectBoxClose(one[0]!, innerRect(1.78));
    const twoWide = generateLayout('spotlight', 2, 1.78);
    expect(twoWide[0]!.w).toBeCloseTo(twoWide[1]!.w, 9);
    expect(twoWide[0]!.h).toBeCloseTo(innerRect(1.78).h, 9);
    expect(twoWide[0]!.y).toBeCloseTo(twoWide[1]!.y, 9);
    const twoTall = generateLayout('spotlight', 2, 0.5625);
    expect(twoTall[0]!.h).toBeCloseTo(twoTall[1]!.h, 9);
    expect(twoTall[0]!.w).toBeCloseTo(innerRect(0.5625).w, 9);
    expect(twoTall[0]!.x).toBeCloseTo(twoTall[1]!.x, 9);
    // count=3: the middle strip is the widest
    const three = generateLayout('spotlight', 3, 1.78);
    expect(three[1]!.w).toBeGreaterThan(three[0]!.w);
    expect(three[0]!.w).toBeCloseTo(three[2]!.w, 9);

    for (const aspect of [0.5625, 1, 1.78, 2.333]) {
      const inner = innerRect(aspect);
      const cx = inner.x + inner.w / 2;
      const cy = inner.y + inner.h / 2;
      for (const n of [5, 6, 7, 9, 12, 15, 24]) {
        const cells = generateLayout('spotlight', n, aspect);
        const tag = `spotlight n=${n} a=${aspect}`;
        expectValidLayout(cells, n, tag);
        const areas = cells.map((c) => c.w * c.h);
        const maxArea = Math.max(...areas);
        const centerCells = cells.filter(
          (c) => c.x < cx && c.x + c.w > cx && c.y < cy && c.y + c.h > cy,
        );
        expect(centerCells.length, `${tag} single centre`).toBe(1);
        const centre = centerCells[0]!;
        expect(centre.w * centre.h, `${tag} centre largest`).toBeCloseTo(maxArea, 12);
        expect(centre.w, `${tag} centre wide enough`).toBeGreaterThan(inner.w * 0.3);
        expect(centre.h, `${tag} centre tall enough`).toBeGreaterThan(inner.h * 0.3);
      }
      // odd ring counts (5, 7, 9) produce a mirror-symmetric composition on both axes
      for (const n of [5, 7, 9]) {
        const cells = generateLayout('spotlight', n, aspect);
        for (const c of cells) {
          const tol = 1e-6;
          const mirroredX = cells.some(
            (o) =>
              Math.abs(o.x - (1 - (c.x + c.w))) < tol &&
              Math.abs(o.y - c.y) < tol &&
              Math.abs(o.w - c.w) < tol &&
              Math.abs(o.h - c.h) < tol,
          );
          const mirroredY = cells.some(
            (o) =>
              Math.abs(o.y - (1 - (c.y + c.h))) < tol &&
              Math.abs(o.x - c.x) < tol &&
              Math.abs(o.h - c.h) < tol &&
              Math.abs(o.w - c.w) < tol,
          );
          expect(mirroredX, `spotlight n=${n} a=${aspect} mirror x`).toBe(true);
          expect(mirroredY, `spotlight n=${n} a=${aspect} mirror y`).toBe(true);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// auto preset
// ---------------------------------------------------------------------------

describe('generateLayout(auto)', () => {
  it('is deterministic and matches the chosen preset geometry', () => {
    const cases: { count: number; aspect: number; expected: Exclude<PresetId, 'auto'> }[] = [
      { count: 1, aspect: 1, expected: 'hero' },
      { count: 2, aspect: 1.78, expected: 'hero' },
      { count: 3, aspect: 1, expected: 'bento' },
      { count: 4, aspect: 0.5625, expected: 'bento' },
      { count: 5, aspect: 1, expected: 'mosaic' },
      { count: 6, aspect: 1.78, expected: 'bento' },
      { count: 6, aspect: 1, expected: 'mosaic' },
      { count: 7, aspect: 1.78, expected: 'grid' }, // prime
      { count: 8, aspect: 1.78, expected: 'cinema' },
      { count: 9, aspect: 1.78, expected: 'cinema' },
      { count: 9, aspect: 1, expected: 'mosaic' },
      { count: 9, aspect: 0.5625, expected: 'bento' },
      { count: 11, aspect: 1.78, expected: 'stairs' }, // prime, wide
      { count: 11, aspect: 1, expected: 'grid' }, // prime, square
      { count: 12, aspect: 1.78, expected: 'cinema' },
      { count: 12, aspect: 1, expected: 'bento' },
      { count: 12, aspect: 0.5625, expected: 'bento' },
      { count: 13, aspect: 0.5625, expected: 'grid' }, // prime, tall
      { count: 15, aspect: 0.5625, expected: 'columns' }, // tall, multiple of 3 and >= 15
      { count: 16, aspect: 1, expected: 'tiles' }, // perfect square on square-ish canvas
      { count: 12, aspect: 0.5625, expected: 'bento' },
      { count: 10, aspect: 1, expected: 'columns' },
      { count: 10, aspect: 1.333, expected: 'columns' },
      { count: 14, aspect: 1, expected: 'columns' },
      { count: 9, aspect: 21 / 9, expected: 'spotlight' }, // ultra-wide, small count
      { count: 8, aspect: 2.333, expected: 'spotlight' },
      { count: 10, aspect: 2.333, expected: 'spotlight' },
      { count: 12, aspect: 21 / 9, expected: 'cinema' }, // many frames → cinema on ultra-wide
      { count: 11, aspect: 21 / 9, expected: 'stairs' }, // prime, wide
      { count: 6, aspect: 2.333, expected: 'bento' },
      { count: 24, aspect: 1.78, expected: 'cinema' },
      { count: 18, aspect: 0.5625, expected: 'columns' },
      { count: 24, aspect: 0.5625, expected: 'columns' },
      { count: 20, aspect: 1, expected: 'bento' },
      { count: 16, aspect: 1.333, expected: 'tiles' },
    ];
    for (const { count, aspect, expected } of cases) {
      const autoA = generateLayout('auto', count, aspect);
      const autoB = generateLayout('auto', count, aspect);
      const explicit = generateLayout(expected, count, aspect);
      expect(geometrySignature(autoA), `auto n=${count} a=${aspect}`).toBe(
        geometrySignature(explicit),
      );
      expect(geometrySignature(autoB), `auto deterministic n=${count} a=${aspect}`).toBe(
        geometrySignature(autoA),
      );
    }
  });

  it('never picks the overlapping fan preset', () => {
    for (const aspect of [0.5, 0.5625, 0.75, 1, 1.333, 1.78, 2.0, 2.333]) {
      for (let count = 2; count <= 24; count++) {
        const auto = generateLayout('auto', count, aspect);
        const fan = generateLayout('fan', count, aspect);
        expect(geometrySignature(auto), `auto != fan n=${count} a=${aspect}`).not.toBe(
          geometrySignature(fan),
        );
        // auto layouts never overlap for counts/aspects where fan does
      }
    }
  });
});

// ---------------------------------------------------------------------------
// cell rotation (presets & layout edits)
// ---------------------------------------------------------------------------

describe('cell rotation', () => {
  it('non-fan presets never set rotation', () => {
    for (const preset of PRESETS) {
      if (preset.id === 'fan') continue;
      for (const count of [1, 5, 12]) {
        for (const aspect of [0.5625, 1, 1.78]) {
          for (const c of generateLayout(preset.id, count, aspect)) {
            expect(c.rotation ?? 0, `${preset.id} n=${count} a=${aspect}`).toBe(0);
          }
        }
      }
    }
  });

  it('fan tilts cards into a fan: monotonic angles spread from one side to the other within ±45°', () => {
    for (const aspect of [0.5, 0.5625, 1, 1.78, 2.333]) {
      // count=1 stays a plain, unrotated cell
      const one = generateLayout('fan', 1, aspect);
      expect(one[0]!.rotation ?? 0).toBe(0);
      const horizontal = aspect >= 0.85;
      for (const n of [2, 3, 5, 8, 12, 24]) {
        const cells = generateLayout('fan', n, aspect);
        const tag = `fan n=${n} a=${aspect}`;
        for (const c of cells) {
          expect(typeof c.rotation, tag).toBe('number');
          expect(Number.isFinite(c.rotation), tag).toBe(true);
          expect(Math.abs(c.rotation!), `${tag} |rotation| <= 45`).toBeLessThanOrEqual(45);
        }
        // both signs occur for n >= 2 (fan spreads to both sides)
        expect(cells.some((c) => c.rotation! < -5), `${tag} negative side`).toBe(true);
        expect(cells.some((c) => c.rotation! > 5), `${tag} positive side`).toBe(true);
        // angles change monotonically along the fan axis
        const axis = (c: CellLayout): number =>
          horizontal ? c.x + c.w / 2 : c.y + c.h / 2;
        const along = [...cells].sort((a, b) => axis(a) - axis(b));
        for (let i = 1; i < along.length; i++) {
          const prev = along[i - 1]!.rotation!;
          const cur = along[i]!.rotation!;
          if (horizontal) expect(cur, `${tag} angles grow left→right`).toBeGreaterThanOrEqual(prev - 1e-9);
          else expect(cur, `${tag} angles shrink top→bottom`).toBeLessThanOrEqual(prev + 1e-9);
        }
        // the outermost cards carry the largest tilt; the central card(s) are nearly straight
        const mid = along[Math.floor((n - 1) / 2)]!;
        expect(Math.abs(mid.rotation!), `${tag} centre straight-ish`).toBeLessThanOrEqual(
          Math.abs(along[0]!.rotation!) + 1e-9,
        );
        if (n % 2 === 1) {
          expect(mid.rotation, `${tag} odd fan centre exactly straight`).toBe(0);
        }
        expect(Math.abs(along[0]!.rotation!), `${tag} left/top extreme tilt`).toBeGreaterThan(10);
        expect(
          Math.abs(along[along.length - 1]!.rotation!),
          `${tag} right/bottom extreme tilt`,
        ).toBeGreaterThan(10);
        // rotated corners remain inside the margin box and the canvas
        const env = rotatedEnvelope(cells, aspect);
        const inner = innerRect(aspect);
        expect(env.minX, `${tag} env left`).toBeGreaterThanOrEqual(inner.x - 1e-9);
        expect(env.minY, `${tag} env top`).toBeGreaterThanOrEqual(inner.y - 1e-9);
        expect(env.maxX, `${tag} env right`).toBeLessThanOrEqual(inner.x + inner.w + 1e-9);
        expect(env.maxY, `${tag} env bottom`).toBeLessThanOrEqual(inner.y + inner.h + 1e-9);
        expect(env.minX, `${tag} env >= 0`).toBeGreaterThanOrEqual(0);
        expect(env.maxX, `${tag} env <= 1`).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  it('addCellToLayout / removeCellFromLayout preserve rotation of existing cells', () => {
    const input: CellLayout[] = [
      { ...makeCell('a', 0.05, 0.05, 0.6, 0.4), rotation: 30 },
      { ...makeCell('b', 0.05, 0.55, 0.3, 0.3), rotation: -15 },
    ];
    const snapshot = JSON.stringify(input);
    const added = addCellToLayout(input, 'new', 'a', 1);
    expect(JSON.stringify(input)).toBe(snapshot); // input untouched
    expect(added.find((c) => c.cellId === 'a')!.rotation).toBe(30); // kept half keeps parent rotation
    expect(added.find((c) => c.cellId === 'b')!.rotation).toBe(-15); // untouched cell keeps rotation
    expect(added.find((c) => c.cellId === 'new')!.rotation ?? 0).toBe(0); // new cell starts straight
    // splitting plain cells does not invent any rotation
    const plain = addCellToLayout([makeCell('p', 0.1, 0.1, 0.4, 0.4)], 'q', undefined, 1);
    expect(plain.every((c) => (c.rotation ?? 0) === 0)).toBe(true);
    const removed = removeCellFromLayout(added, 'new', 1);
    expect(removed.map((c) => [c.cellId, c.rotation])).toEqual([
      ['a', 30],
      ['b', -15],
    ]);
    // removing a rotated cell leaves the others intact
    const removed2 = removeCellFromLayout(input, 'a', 1);
    expect(removed2).toHaveLength(1);
    expect(removed2[0]!.cellId).toBe('b');
    expect(removed2[0]!.rotation).toBe(-15);
  });
});

// ---------------------------------------------------------------------------
// addCellToLayout / removeCellFromLayout
// ---------------------------------------------------------------------------

describe('addCellToLayout', () => {
  it('creates a single cell filling the inner rect when the layout is empty', () => {
    for (const aspect of [0.5625, 1, 1.78]) {
      const result = addCellToLayout([], 'new_cell', undefined, aspect);
      expectValidLayout(result, 1, `empty add a=${aspect}`);
      expect(result[0]!.cellId).toBe('new_cell');
      expectBoxClose(result[0]!, innerRect(aspect));
      expect(result[0]!.shape).toEqual(DEFAULT_SHAPE);
      expect(result[0]!.opacity).toBe(1);
    }
  });

  it('splits the preferred cell along its longer side, keeps ids and parent shape, appends the new cell', () => {
    const customShape: ShapeSpec = {
      kind: 'custom',
      path: 'M 0 0 L 10 0 L 10 10 Z',
      viewBox: [0, 0, 10, 10],
    };
    const input: CellLayout[] = [
      makeCell('big', 0.05, 0.05, 0.6, 0.5, customShape, 1),
      makeCell('small', 0.7, 0.05, 0.25, 0.25, { kind: 'round', radius: 0.06 }, 0.9),
    ];
    const snapshot = JSON.stringify(input);
    const result = addCellToLayout(input, 'fresh', 'small', 1);
    expect(JSON.stringify(input)).toBe(snapshot); // input untouched
    expect(result).not.toBe(input);
    expectValidLayout(result, 3, 'split preferred', { allowOpacity: true });
    expect(result.map((c) => c.cellId)).toEqual(['big', 'small', 'fresh']);
    const first = result[1]!;
    const second = result[2]!;
    // vertical split of a taller-than-wide cell (w=0.25 < h=0.25? equal → horizontal first)
    // Recompute with aspect 1: small is 0.25x0.25 → pxW == pxH → horizontal split.
    expect(first.y).toBeCloseTo(0.05, 9);
    expect(second.y).toBeCloseTo(0.05, 9);
    expect(first.h).toBeCloseTo(0.25, 9);
    expect(second.h).toBeCloseTo(0.25, 9);
    expect(second.x).toBeCloseTo(first.x + first.w + 0.016, 9);
    expect(first.w).toBeCloseTo(second.w, 9);
    expect(first.shape).toEqual({ kind: 'round', radius: 0.06 });
    expect(second.shape).toEqual({ kind: 'round', radius: 0.06 });
    expect(first.shape).not.toBe(second.shape);
    expect(first.opacity).toBe(0.9);
    expect(second.opacity).toBe(0.9);
    expect(result[0]!.cellId).toBe('big');
    expect(result[0]!.shape).toEqual(customShape);
    expect(result[0]!.shape).not.toBe(customShape);
  });

  it('picks the largest cell when no preference is given', () => {
    const input: CellLayout[] = [
      makeCell('a', 0.05, 0.05, 0.2, 0.4, { kind: 'round', radius: 0.05 }),
      makeCell('b', 0.3, 0.05, 0.65, 0.4, { kind: 'round', radius: 0.05 }),
      makeCell('c', 0.05, 0.5, 0.2, 0.45, { kind: 'round', radius: 0.05 }),
    ];
    const result = addCellToLayout(input, 'new');
    expectValidLayout(result, 4, 'largest');
    expect(result.map((c) => c.cellId)).toEqual(['a', 'b', 'c', 'new']);
    // 'b' is 0.65 x 0.4 → on a square canvas it is split horizontally (side by side)
    expect(result[1]!.h).toBeCloseTo(0.4, 9);
    expect(result[3]!.h).toBeCloseTo(0.4, 9);
    expect(result[3]!.x).toBeCloseTo(result[1]!.x + result[1]!.w + 0.016, 9);
  });

  it('falls back to the largest cell when the preferred id is unknown', () => {
    const input = generateLayout('mosaic', 6, 1);
    const areas = input.map((c) => c.w * c.h);
    const largestIdx = areas.indexOf(Math.max(...areas));
    const largestId = input[largestIdx]!.cellId;
    const result = addCellToLayout(input, 'new', 'does_not_exist', 1);
    expectValidLayout(result, 7, 'unknown preferred');
    expect(result.map((c) => c.cellId)).toContain('new');
    const parentAfter = result.find((c) => c.cellId === largestId)!;
    const parentBefore = input[largestIdx]!;
    // the parent's box shrank by roughly half along one axis
    expect(parentAfter.w * parentAfter.h).toBeLessThan(parentBefore.w * parentBefore.h * 0.75);
  });

  it('uses the canvas aspect to decide the split direction and gap units', () => {
    // Wide canvas, cell whose normalized w is small but pixel width is larger than pixel height.
    // aspect=2, cell w=0.45 (0.9 px), h=0.5 (0.5 px) → horizontal split.
    const wide = addCellToLayout([makeCell('x', 0.05, 0.1, 0.45, 0.5)], 'y', undefined, 2);
    expectValidLayout(wide, 2, 'wide split');
    const [xr, yr] = wide;
    expect(xr!.cellId).toBe('x');
    expect(yr!.cellId).toBe('y');
    expect(xr!.y).toBeCloseTo(0.1, 9);
    expect(yr!.y).toBeCloseTo(0.1, 9);
    expect(yr!.h).toBeCloseTo(0.5, 9);
    expect(xr!.h).toBeCloseTo(0.5, 9);
    const gx = 0.016 / 2; // gap in normalized x for aspect 2
    expect(xr!.w).toBeCloseTo((0.45 - gx) / 2, 9);
    expect(yr!.w).toBeCloseTo((0.45 - gx) / 2, 9);
    expect(yr!.x).toBeCloseTo(xr!.x + xr!.w + gx, 9);

    // Tall portrait canvas aspect=0.5: W=1,H=2. Cell w=0.5 (0.5 px), h=0.45 (0.9 px) → vertical split.
    const tall = addCellToLayout([makeCell('x', 0.1, 0.05, 0.5, 0.45)], 'y', undefined, 0.5);
    expectValidLayout(tall, 2, 'tall split');
    const [xt, yt] = tall;
    expect(xt!.x).toBeCloseTo(0.1, 9);
    expect(yt!.x).toBeCloseTo(0.1, 9);
    expect(xt!.w).toBeCloseTo(0.5, 9);
    expect(yt!.w).toBeCloseTo(0.5, 9);
    const gy = 0.016 / 2;
    expect(xt!.h).toBeCloseTo((0.45 - gy) / 2, 9);
    expect(yt!.h).toBeCloseTo((0.45 - gy) / 2, 9);
    expect(yt!.y).toBeCloseTo(xt!.y + xt!.h + gy, 9);
  });

  it('keeps layouts valid when growing a real preset layout repeatedly (9 → 12 cells)', () => {
    let cells = generateLayout('grid', 9, 1);
    for (let i = 0; i < 3; i++) {
      cells = addCellToLayout(cells, `extra_${i}`, undefined, 1);
      expectValidLayout(cells, 10 + i, `grow ${i}`);
    }
    expect(cells.length).toBe(12);
  });
});

describe('removeCellFromLayout', () => {
  const base = (): CellLayout[] => [
    makeCell('a', 0.05, 0.05, 0.4, 0.4),
    makeCell('b', 0.5, 0.05, 0.4, 0.4),
    makeCell('c', 0.05, 0.5, 0.4, 0.4),
  ];

  it('removes the requested cell without mutating or reflowing the others', () => {
    const input = base();
    const snapshot = JSON.stringify(input);
    const result = removeCellFromLayout(input, 'b', 1);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(result).not.toBe(input);
    expect(result.map((c) => c.cellId)).toEqual(['a', 'c']);
    expect(result[0]).toEqual(input[0]);
    expect(result[1]).toEqual(input[2]);
    expectValidLayout(result, 2, 'remove b');
  });

  it('removes the last cell when no id is given', () => {
    const input = base();
    const result = removeCellFromLayout(input);
    expect(result.map((c) => c.cellId)).toEqual(['a', 'b']);
    expect(input.length).toBe(3);
  });

  it('returns an unchanged copy when the cell is not found or the layout is empty', () => {
    const input = base();
    const result = removeCellFromLayout(input, 'missing', 1.78);
    expect(result).not.toBe(input);
    expect(result).toEqual(input);
    expect(removeCellFromLayout([], 'x')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Easing
// ---------------------------------------------------------------------------

describe('applyEasing', () => {
  const samples = (easing: Easing, n = 100): number[] =>
    Array.from({ length: n + 1 }, (_, i) => applyEasing(easing, i / n));

  it('linear is the identity inside [0,1] and clamps outside', () => {
    for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.99, 1]) {
      expect(applyEasing('linear', t)).toBeCloseTo(t, 12);
    }
    expect(applyEasing('linear', -2)).toBe(0);
    expect(applyEasing('linear', 5)).toBe(1);
  });

  it('smooth and sharp are monotonic 0..1 curves with exact endpoints', () => {
    for (const easing of ['smooth', 'sharp'] as const) {
      expect(applyEasing(easing, 0)).toBe(0);
      expect(applyEasing(easing, 1)).toBe(1);
      expect(applyEasing(easing, -1)).toBe(0);
      expect(applyEasing(easing, 2)).toBe(1);
      const values = samples(easing, 200);
      for (let i = 0; i < values.length; i++) {
        expect(values[i]!).toBeGreaterThanOrEqual(0);
        expect(values[i]!).toBeLessThanOrEqual(1);
        if (i > 0) expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]! - 1e-9);
      }
      // deterministic
      expect(applyEasing(easing, 0.37)).toBe(applyEasing(easing, 0.37));
    }
    // smooth is an ease-out (ahead of linear at the midpoint); sharp is symmetric-ish in-out.
    expect(applyEasing('smooth', 0.5)).toBeGreaterThan(0.75);
    expect(applyEasing('sharp', 0.5)).toBeCloseTo(0.5, 2);
    expect(applyEasing('sharp', 0.25)).toBeLessThan(0.25);
  });

  it('spring overshoots modestly, starts at 0 and ends at 1', () => {
    expect(applyEasing('spring', 0)).toBe(0);
    expect(applyEasing('spring', 1)).toBe(1);
    expect(applyEasing('spring', -1)).toBe(0);
    expect(applyEasing('spring', 3)).toBe(1);
    const values = samples('spring', 400);
    const max = Math.max(...values);
    expect(max).toBeGreaterThan(1.03);
    expect(max).toBeLessThan(1.2);
    for (const v of values) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-0.001);
      expect(v).toBeLessThan(1.2);
    }
    expect(applyEasing('spring', 0.2)).toBe(applyEasing('spring', 0.2));
  });
});

// ---------------------------------------------------------------------------
// findKeyAt / lerpColor
// ---------------------------------------------------------------------------

describe('findKeyAt', () => {
  const keys: LayoutKey[] = [
    makeKey({ id: 'k0', time: 0, cells: [] }),
    makeKey({ id: 'k1', time: 1.5, cells: [] }),
    makeKey({ id: 'k2', time: 3, cells: [] }),
  ];

  it('finds the closest key within eps and returns undefined otherwise', () => {
    expect(findKeyAt(keys, 0)?.id).toBe('k0');
    expect(findKeyAt(keys, 1.5009)?.id).toBe('k1');
    expect(findKeyAt(keys, 1.4)).toBeUndefined();
    expect(findKeyAt(keys, 2.9995)?.id).toBe('k2');
    expect(findKeyAt(keys, 1.505, 0.01)?.id).toBe('k1');
    expect(findKeyAt([], 0)).toBeUndefined();
    expect(findKeyAt(keys, 1.5, 0)?.id).toBe('k1');
  });
});

describe('lerpColor', () => {
  it('interpolates hex colors linearly and keeps endpoints verbatim', () => {
    expect(lerpColor('#000000', '#ffffff', 0)).toBe('#000000');
    expect(lerpColor('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(lerpColor('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(lerpColor('#FF0000', '#0000FF', 0.5)).toBe('#800080');
    expect(lerpColor('#000', '#fff', 0.5)).toBe('#808080');
    expect(lerpColor('#112233', '#112233', 0.3)).toBe('#112233');
    expect(lerpColor('#102030', '#ffffff', -1)).toBe('#102030');
    expect(lerpColor('#102030', '#ffffff', 2)).toBe('#ffffff');
  });

  it('handles mixed-case and invalid input gracefully', () => {
    expect(lerpColor('#AbCdEf', '#000000', 0.5)).toBe('#566778');
    expect(lerpColor('red', '#000000', 0.5)).toBe('red');
    expect(lerpColor('#123456', 'not-a-color', 0.4)).toBe('#123456');
    expect(lerpColor('#123456', 'not-a-color', 1)).toBe('not-a-color');
  });
});

// ---------------------------------------------------------------------------
// evaluateCrop
// ---------------------------------------------------------------------------

describe('evaluateCrop', () => {
  const base: CropState = { zoom: 1.2, offsetX: 0.1, offsetY: -0.05, mode: 'cover' };
  const crop0: CropState = { zoom: 1, offsetX: 0, offsetY: 0, mode: 'cover' };
  const crop1: CropState = { zoom: 2, offsetX: 0.4, offsetY: -0.2, mode: 'contain' };
  const crop2: CropState = { zoom: 3, offsetX: 0.4, offsetY: 0.2, mode: 'stretch' };
  const late: CropState = { zoom: 2, offsetX: 0.5, offsetY: 0, mode: 'contain' };
  const early: CropState = { zoom: 1.5, offsetX: 0.2, offsetY: 0.1, mode: 'stretch' };

  const mediaKeys: Record<string, MediaKey[]> = {
    c1: [
      { id: 'm0', time: 0, crop: crop0 },
      { id: 'm1', time: 2, crop: crop1 },
      { id: 'm2', time: 4, crop: crop2 },
    ],
    c2: [{ id: 'm0', time: 2, crop: late }],
    c3: [{ id: 'm0', time: 1, crop: early }],
  };

  const project = makeProject({
    layoutKeys: [makeKey({ id: 'k0', time: 0, cells: [] })],
    cells: {
      c1: { id: 'c1', mediaId: 'm', crop: { ...base } },
      c2: { id: 'c2', mediaId: 'm', crop: { ...base } },
      c3: { id: 'c3', mediaId: 'm', crop: { ...base } },
      c4: { id: 'c4', mediaId: null, crop: { ...base } },
    },
    mediaKeys,
  });

  it('returns a copy of the base crop with its fill mode when there are no media keys', () => {
    const snapshot = JSON.stringify(project);
    const result = evaluateCrop(project, 'c4', 1.23);
    expect(result).toEqual(base);
    expect(result).not.toBe(project.cells.c4!.crop);
    result.zoom = 9;
    expect(project.cells.c4!.crop.zoom).toBe(base.zoom);
    expect(JSON.stringify(project)).toBe(snapshot);
  });

  it('keeps meta.crop.mode without keys and defaults legacy crops (no mode) to cover', () => {
    const legacyProject = makeProject({
      layoutKeys: [makeKey({ id: 'k0', time: 0, cells: [] })],
      cells: {
        legacy: { id: 'legacy', mediaId: null, crop: { zoom: 0.8, offsetX: 0.2, offsetY: -0.1 } },
        contained: {
          id: 'contained',
          mediaId: 'm',
          crop: { zoom: 1.4, offsetX: 0, offsetY: 0, mode: 'contain' },
        },
        stretched: {
          id: 'stretched',
          mediaId: 'm',
          crop: { zoom: 0.5, offsetX: 0.1, offsetY: 0.2, mode: 'stretch' },
        },
      },
    });
    const legacy = evaluateCrop(legacyProject, 'legacy', 0);
    expect(legacy).toEqual({ zoom: 0.8, offsetX: 0.2, offsetY: -0.1, mode: 'cover' });
    expect(evaluateCrop(legacyProject, 'contained', 0)).toEqual({
      zoom: 1.4,
      offsetX: 0,
      offsetY: 0,
      mode: 'contain',
    });
    // zoom below 1 is preserved, not clamped
    expect(evaluateCrop(legacyProject, 'stretched', 0)).toEqual({
      zoom: 0.5,
      offsetX: 0.1,
      offsetY: 0.2,
      mode: 'stretch',
    });
  });

  it('falls back to DEFAULT_CROP for unknown cells and returns fresh objects', () => {
    const result = evaluateCrop(project, 'nope', 0);
    expect(result).toEqual(DEFAULT_CROP);
    expect(result).not.toBe(DEFAULT_CROP);
  });

  it('holds the first key when it sits at t=0 and interpolates smoothly between keys', () => {
    expect(evaluateCrop(project, 'c1', -1)).toEqual(crop0);
    expect(evaluateCrop(project, 'c1', 0)).toEqual(crop0);
    // between key0 and key1: smooth interpolation
    const u = 0.25;
    const e = applyEasing('smooth', u);
    const mid = evaluateCrop(project, 'c1', 0.5);
    expect(mid.zoom).toBeCloseTo(lerp(crop0.zoom, crop1.zoom, e), 10);
    expect(mid.offsetX).toBeCloseTo(lerp(crop0.offsetX, crop1.offsetX, e), 10);
    expect(mid.offsetY).toBeCloseTo(lerp(crop0.offsetY, crop1.offsetY, e), 10);
    // exact keys
    expect(evaluateCrop(project, 'c1', 2)).toEqual(crop1);
    expect(evaluateCrop(project, 'c1', 4)).toEqual(crop2);
    // mid-way between key1 and key2
    const e2 = applyEasing('smooth', 0.5);
    const mid2 = evaluateCrop(project, 'c1', 3);
    expect(mid2.zoom).toBeCloseTo(lerp(crop1.zoom, crop2.zoom, e2), 10);
    expect(mid2.offsetX).toBeCloseTo(lerp(crop1.offsetX, crop2.offsetX, e2), 10);
    expect(mid2.offsetY).toBeCloseTo(lerp(crop1.offsetY, crop2.offsetY, e2), 10);
    // after the last key → hold
    expect(evaluateCrop(project, 'c1', 10)).toEqual(crop2);
  });

  it('interpolates from the base crop at t=0 when the first key is later', () => {
    expect(evaluateCrop(project, 'c2', 0)).toEqual(base);
    expect(evaluateCrop(project, 'c2', -3)).toEqual(base);
    const e = applyEasing('smooth', 0.5);
    const mid = evaluateCrop(project, 'c2', 1);
    expect(mid.zoom).toBeCloseTo(lerp(base.zoom, late.zoom, e), 10);
    expect(mid.offsetX).toBeCloseTo(lerp(base.offsetX, late.offsetX, e), 10);
    expect(mid.offsetY).toBeCloseTo(lerp(base.offsetY, late.offsetY, e), 10);
    expect(evaluateCrop(project, 'c2', 2)).toEqual(late);
    expect(evaluateCrop(project, 'c2', 5)).toEqual(late);
    // c3 has its first key at t=1
    expect(evaluateCrop(project, 'c3', 0)).toEqual(base);
    expect(evaluateCrop(project, 'c3', 1)).toEqual(early);
    const mid3 = evaluateCrop(project, 'c3', 0.5);
    const e3 = applyEasing('smooth', 0.5);
    expect(mid3.zoom).toBeCloseTo(lerp(base.zoom, early.zoom, e3), 10);
  });

  it('steps mode between keys: previous key (or base) inside a segment, key value at the key', () => {
    // c1: key0 cover @0 → key1 contain @2 → key2 stretch @4
    expect(evaluateCrop(project, 'c1', 0).mode).toBe('cover');
    expect(evaluateCrop(project, 'c1', 0.5).mode).toBe('cover');
    expect(evaluateCrop(project, 'c1', 1.999).mode).toBe('cover');
    expect(evaluateCrop(project, 'c1', 2).mode).toBe('contain');
    expect(evaluateCrop(project, 'c1', 2.001).mode).toBe('contain');
    expect(evaluateCrop(project, 'c1', 3).mode).toBe('contain');
    expect(evaluateCrop(project, 'c1', 3.999).mode).toBe('contain');
    expect(evaluateCrop(project, 'c1', 4).mode).toBe('stretch');
    expect(evaluateCrop(project, 'c1', 10).mode).toBe('stretch');
    // c2: base cover @0 → contain @2 (first key later)
    expect(evaluateCrop(project, 'c2', -5).mode).toBe('cover');
    expect(evaluateCrop(project, 'c2', 0).mode).toBe('cover');
    expect(evaluateCrop(project, 'c2', 1).mode).toBe('cover');
    expect(evaluateCrop(project, 'c2', 1.999).mode).toBe('cover');
    expect(evaluateCrop(project, 'c2', 2).mode).toBe('contain');
    expect(evaluateCrop(project, 'c2', 5).mode).toBe('contain');
    // c3: base cover @0 → stretch @1
    expect(evaluateCrop(project, 'c3', 0.5).mode).toBe('cover');
    expect(evaluateCrop(project, 'c3', 1).mode).toBe('stretch');
    // mode never blends into a third value mid-segment
    for (const t of [0.25, 0.5, 1, 1.5, 2.5, 3.5]) {
      expect(['cover', 'contain', 'stretch']).toContain(evaluateCrop(project, 'c1', t).mode);
    }
  });

  it('interpolates zoom below 1 without clamping', () => {
    const zoomKeys: Record<string, MediaKey[]> = {
      low: [
        { id: 'a', time: 0, crop: { zoom: 0.5, offsetX: 0, offsetY: 0, mode: 'cover' } },
        { id: 'b', time: 2, crop: { zoom: 0.9, offsetX: 0.2, offsetY: 0, mode: 'cover' } },
      ],
    };
    const p = makeProject({
      layoutKeys: [makeKey({ id: 'k0', time: 0, cells: [] })],
      cells: {
        low: { id: 'low', mediaId: null, crop: { zoom: 1, offsetX: 0, offsetY: 0, mode: 'cover' } },
      },
      mediaKeys: zoomKeys,
    });
    expect(evaluateCrop(p, 'low', 0).zoom).toBe(0.5);
    const e = applyEasing('smooth', 0.5);
    const mid = evaluateCrop(p, 'low', 1);
    expect(mid.zoom).toBeCloseTo(lerp(0.5, 0.9, e), 10);
    expect(mid.zoom).toBeLessThan(1);
    expect(evaluateCrop(p, 'low', 2).zoom).toBe(0.9);
    expect(evaluateCrop(p, 'low', 2).offsetX).toBe(0.2);
  });

  it('treats keys without mode as cover for stepping and normalizes the output', () => {
    const legacyKeys: Record<string, MediaKey[]> = {
      k: [
        { id: 'a', time: 0, crop: { zoom: 1, offsetX: 0, offsetY: 0 } },
        { id: 'b', time: 2, crop: { zoom: 2, offsetX: 0, offsetY: 0 } },
        { id: 'c', time: 4, crop: { zoom: 2, offsetX: 0, offsetY: 0, mode: 'contain' } },
      ],
    };
    const p = makeProject({
      layoutKeys: [makeKey({ id: 'k0', time: 0, cells: [] })],
      cells: { k: { id: 'k', mediaId: null, crop: { zoom: 1, offsetX: 0, offsetY: 0 } } },
      mediaKeys: legacyKeys,
    });
    expect(evaluateCrop(p, 'k', 1).mode).toBe('cover');
    expect(evaluateCrop(p, 'k', 2)).toEqual({ zoom: 2, offsetX: 0, offsetY: 0, mode: 'cover' });
    expect(evaluateCrop(p, 'k', 3).mode).toBe('cover'); // stepped from the key at t=2
    expect(evaluateCrop(p, 'k', 4)).toEqual({ zoom: 2, offsetX: 0, offsetY: 0, mode: 'contain' });
    expect(evaluateCrop(p, 'k', 5).mode).toBe('contain');
  });

  it('never returns internal references', () => {
    const a = evaluateCrop(project, 'c1', 2);
    a.zoom = 42;
    expect(project.mediaKeys.c1![1]!.crop.zoom).toBe(2);
    expect(evaluateCrop(project, 'c1', 2).zoom).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// evaluateScene
// ---------------------------------------------------------------------------

const S = (radius: number): ShapeSpec => ({ kind: 'round', radius });

function baseSceneKeys(): LayoutKey[] {
  return [
    makeKey({
      id: 'k0',
      time: 0,
      canvasAspect: 1,
      background: '#102030',
      easing: 'smooth', // ignored on the first key
      transition: 'pop',
      cells: [
        makeCell('a', 0.1, 0.1, 0.3, 0.4, S(0.05), 1),
        makeCell('b', 0.5, 0.1, 0.4, 0.3, { kind: 'ellipse' }, 0.8),
        makeCell('c', 0.5, 0.5, 0.3, 0.3, { kind: 'star' }, 1),
      ],
    }),
    makeKey({
      id: 'k1',
      time: 2,
      canvasAspect: 2,
      background: '#ffffff',
      easing: 'smooth',
      transition: 'pop',
      cells: [
        makeCell('a', 0.2, 0.2, 0.2, 0.5, S(0.1), 1),
        makeCell('b', 0.5, 0.1, 0.4, 0.3, { kind: 'ellipse' }, 0.5),
        makeCell('d', 0.55, 0.55, 0.2, 0.2, S(0.04), 1),
        makeCell('e', 0.8, 0.6, 0.15, 0.2, { kind: 'heart' }, 0.6),
      ],
    }),
    makeKey({
      id: 'k2',
      time: 4,
      canvasAspect: 0.5,
      background: '#ff0000',
      easing: 'linear',
      transition: 'split',
      cells: [
        makeCell('a', 0.3, 0.1, 0.2, 0.2, S(0.1), 1),
        makeCell('d', 0.55, 0.55, 0.2, 0.2, S(0.04), 1),
        makeCell('f', 0.1, 0.6, 0.2, 0.25, { kind: 'star' }, 1),
        makeCell('g', 0.6, 0.1, 0.2, 0.15, S(0.02), 1),
      ],
    }),
  ];
}

function baseProject(keys = baseSceneKeys()): Project {
  return makeProject({
    layoutKeys: keys,
    media: [],
    cells: {
      a: { id: 'a', mediaId: 'media_a', crop: { zoom: 1.2, offsetX: 0.1, offsetY: -0.1 } },
      b: { id: 'b', mediaId: 'media_b', crop: { zoom: 1, offsetX: 0, offsetY: 0 } },
      d: { id: 'd', mediaId: null, crop: { zoom: 1, offsetX: 0, offsetY: 0 } },
      f: { id: 'f', mediaId: 'media_f', crop: { zoom: 1, offsetX: 0, offsetY: 0 } },
    },
    mediaKeys: {
      a: [
        { id: 'ma0', time: 0, crop: { zoom: 1.2, offsetX: 0.1, offsetY: -0.1 } },
        { id: 'ma1', time: 4, crop: { zoom: 1.8, offsetX: 0.3, offsetY: 0.2 } },
      ],
    },
  });
}

describe('evaluateScene', () => {
  it('returns exact key values, sets and order at every key time', () => {
    const project = baseProject();
    for (const key of project.layoutKeys) {
      const frame = evaluateScene(project, key.time);
      expect(frame.time).toBe(key.time);
      expect(frame.canvasAspect).toBe(key.canvasAspect);
      expect(frame.background).toBe(key.background);
      expect(frame.cells.map((c) => c.cellId)).toEqual(key.cells.map((c) => c.cellId));
      expect(sceneToCells(frame)).toEqual(key.cells);
    }
  });

  it('keeps cells with opacity 0 intact at an exact key but filters them during interpolation', () => {
    const keys = [
      makeKey({
        id: 'k0',
        time: 0,
        easing: 'linear',
        transition: 'pop',
        cells: [
          makeCell('a', 0.1, 0.1, 0.3, 0.3, S(0.05), 1),
          makeCell('z', 0.5, 0.1, 0.3, 0.3, S(0.05), 0),
        ],
      }),
      makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        transition: 'pop',
        cells: [
          makeCell('a', 0.2, 0.1, 0.3, 0.3, S(0.05), 1),
          makeCell('z', 0.6, 0.1, 0.3, 0.3, S(0.05), 0),
        ],
      }),
    ];
    const project = makeProject({ layoutKeys: keys });
    const atKey = evaluateScene(project, 0);
    expect(atKey.cells.map((c) => c.cellId)).toEqual(['a', 'z']);
    expect(atKey.cells[1]!.opacity).toBe(0);
    const mid = evaluateScene(project, 1);
    expect(mid.cells.map((c) => c.cellId)).toEqual(['a']);
  });

  it('interpolates common cells, background and aspect with the segment easing on the 0→1 segment', () => {
    const project = baseProject();
    const [k0, k1] = project.layoutKeys as [LayoutKey, LayoutKey];
    const snapshot = JSON.stringify(project);
    const time = 1;
    const e = applyEasing(k1.easing, 0.5);
    const frame = evaluateScene(project, time);

    expect(frame.time).toBe(time);
    expect(frame.canvasAspect).toBeCloseTo(lerp(k0.canvasAspect, k1.canvasAspect, e), 10);
    expect(frame.background).toBe(lerpColor(k0.background, k1.background, e));
    // order: common/leaving from `from` order, then appearing in `to` order
    expect(frame.cells.map((c) => c.cellId)).toEqual(['a', 'b', 'c', 'd', 'e']);

    const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
    const a0 = k0.cells[0]!;
    const a1 = k1.cells[0]!;
    const a = byId.get('a')!;
    expectBoxClose(a, lerpBox(boxOf(a0), boxOf(a1), e));
    expect(a.shape).toEqual({ kind: 'round', radius: lerp(0.05, 0.1, e) });
    expect(a.opacity).toBe(1);
    expect(a.mediaId).toBe('media_a');
    expect(a.crop).toEqual(evaluateCrop(project, 'a', time));

    const b = byId.get('b')!;
    expect(b.opacity).toBeCloseTo(lerp(0.8, 0.5, e), 10);
    expect(b.shape).toEqual({ kind: 'ellipse' });
    expect(b.mediaId).toBe('media_b');
    expect(b.crop).toEqual(evaluateCrop(project, 'b', time));

    // disappearing cell c with transition 'pop': shrink to 0.8 and fade out
    const c0 = k0.cells[2]!;
    const c = byId.get('c')!;
    expectBoxClose(c, scaleAroundCenter(boxOf(c0), lerp(1, 0.8, e)));
    expect(c.opacity).toBeCloseTo(clamp01(1 - e), 10);
    expect(c.mediaId).toBeNull(); // no meta entry
    expect(c.crop).toEqual(DEFAULT_CROP);
    expect(c.shape).toEqual({ kind: 'star' });

    // appearing cells with transition 'pop': scale from 0.82 → 1, opacity 0 → 1
    const d1 = k1.cells[2]!;
    const d = byId.get('d')!;
    expectBoxClose(d, scaleAroundCenter(boxOf(d1), lerp(0.82, 1, e)));
    expect(d.opacity).toBeCloseTo(clamp01(e), 10);
    expect(d.shape).toEqual({ kind: 'round', radius: 0.04 });
    expect(d.mediaId).toBeNull();
    const e1 = k1.cells[3]!;
    const ec = byId.get('e')!;
    expectBoxClose(ec, scaleAroundCenter(boxOf(e1), lerp(0.82, 1, e)));
    expect(ec.opacity).toBeCloseTo(clamp01(e), 10);
    expect(ec.mediaId).toBeNull();
    expect(ec.crop).toEqual(DEFAULT_CROP);

    expect(JSON.stringify(project)).toBe(snapshot);
  });

  it('handles the 1→2 segment with split transitions for appearing and disappearing cells', () => {
    const project = baseProject();
    const [, k1, k2] = project.layoutKeys as [LayoutKey, LayoutKey, LayoutKey];
    const time = 3;
    const e = applyEasing(k2.easing, 0.5); // linear → 0.5
    expect(e).toBeCloseTo(0.5, 12);
    const frame = evaluateScene(project, time);
    expect(frame.cells.map((c) => c.cellId)).toEqual(['a', 'b', 'd', 'e', 'f', 'g']);
    const byId = new Map(frame.cells.map((c) => [c.cellId, c]));

    const commonFrom = k1.cells.filter((c) => k2.cells.some((t) => t.cellId === c.cellId));
    const commonTo = k2.cells.filter((c) => k1.cells.some((f) => f.cellId === c.cellId));

    // common cell a
    const a0 = k1.cells[0]!;
    const a1 = k2.cells[0]!;
    expectBoxClose(byId.get('a')!, lerpBox(boxOf(a0), boxOf(a1), e));

    // disappearing b → nearest common cell in `to` (aspect of `to` = 0.5)
    const b0 = k1.cells[1]!;
    const bDest = nearestOf(b0, commonTo, k2.canvasAspect);
    const b = byId.get('b')!;
    expectBoxClose(b, lerpBox(boxOf(b0), boxOf(bDest), e));
    expect(b.opacity).toBeCloseTo(clamp01(b0.opacity * (1 - e)), 10);

    // disappearing e
    const e0 = k1.cells[3]!;
    const eDest = nearestOf(e0, commonTo, k2.canvasAspect);
    const eCell = byId.get('e')!;
    expectBoxClose(eCell, lerpBox(boxOf(e0), boxOf(eDest), e));
    expect(eCell.opacity).toBeCloseTo(clamp01(e0.opacity * (1 - e)), 10);

    // appearing f → starts from nearest common cell in `from` (aspect of `from` = 2)
    const f1 = k2.cells[2]!;
    const fSrc = nearestOf(f1, commonFrom, k1.canvasAspect);
    const f = byId.get('f')!;
    expectBoxClose(f, lerpBox(boxOf(fSrc), boxOf(f1), e));
    expect(f.opacity).toBeCloseTo(clamp01(e), 10);
    expect(f.mediaId).toBe('media_f');
    expect(f.crop).toEqual(evaluateCrop(project, 'f', time));

    // appearing g
    const g1 = k2.cells[3]!;
    const gSrc = nearestOf(g1, commonFrom, k1.canvasAspect);
    const g = byId.get('g')!;
    expectBoxClose(g, lerpBox(boxOf(gSrc), boxOf(g1), e));
    expect(g.opacity).toBeCloseTo(clamp01(e), 10);

    // exact end of the segment matches key 2 exactly
    const end = evaluateScene(project, 4);
    expect(sceneToCells(end)).toEqual(k2.cells);
    expect(end.background).toBe('#ff0000');
    expect(end.canvasAspect).toBe(0.5);
  });

  describe('transition styles in detail (linear segment, e === raw)', () => {
    const k0 = makeKey({
      id: 'k0',
      time: 0,
      easing: 'linear',
      transition: 'pop',
      cells: [
        makeCell('m1', 0.05, 0.05, 0.3, 0.3, S(0.05), 1),
        makeCell('m2', 0.5, 0.05, 0.3, 0.3, S(0.05), 1),
        makeCell('out', 0.05, 0.55, 0.3, 0.3, { kind: 'arch' }, 1),
      ],
    });
    const common = [
      makeCell('m1', 0.1, 0.1, 0.25, 0.3, S(0.08), 1),
      makeCell('m2', 0.55, 0.1, 0.3, 0.25, S(0.04), 0.6),
    ];

    function transitionProject(transition: 'pop' | 'morph' | 'split'): { project: Project; k1: LayoutKey } {
      const k1 = makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        transition,
        cells: [
          ...common,
          makeCell('in1', 0.1, 0.55, 0.35, 0.3, { kind: 'heart' }, 1),
          makeCell('in2', 0.6, 0.55, 0.3, 0.3, S(0.05), 1),
        ],
      });
      return { project: makeProject({ layoutKeys: [k0, k1] }), k1 };
    }

    it('pop: appearing scales 0.82→1, disappearing scales 1→0.8 around centers', () => {
      const { project } = transitionProject('pop');
      const e = 0.25;
      const frame = evaluateScene(project, 2 * e);
      const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
      expect(frame.cells.map((c) => c.cellId)).toEqual(['m1', 'm2', 'out', 'in1', 'in2']);
      const out = k0.cells[2]!;
      expectBoxClose(byId.get('out')!, scaleAroundCenter(boxOf(out), lerp(1, 0.8, e)));
      expect(byId.get('out')!.opacity).toBeCloseTo(1 - e, 10);
      const in1 = project.layoutKeys[1]!.cells[2]!;
      expectBoxClose(byId.get('in1')!, scaleAroundCenter(boxOf(in1), lerp(0.82, 1, e)));
      expect(byId.get('in1')!.opacity).toBeCloseTo(e, 10);
      // common cell
      const m2a = k0.cells[1]!;
      const m2b = common[1]!;
      expectBoxClose(byId.get('m2')!, lerpBox(boxOf(m2a), boxOf(m2b), e));
      expect(byId.get('m2')!.opacity).toBeCloseTo(lerp(1, 0.6, e), 10);
    });

    it('morph: appearing scales 0.92→1, disappearing scales 1→0.92 around centers', () => {
      const { project, k1 } = transitionProject('morph');
      const e = 0.25;
      const frame = evaluateScene(project, 2 * e);
      const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
      const out = k0.cells[2]!;
      expectBoxClose(byId.get('out')!, scaleAroundCenter(boxOf(out), lerp(1, 0.92, e)));
      expect(byId.get('out')!.opacity).toBeCloseTo(1 - e, 10);
      const in2 = k1.cells[3]!;
      expectBoxClose(byId.get('in2')!, scaleAroundCenter(boxOf(in2), lerp(0.92, 1, e)));
      expect(byId.get('in2')!.opacity).toBeCloseTo(e, 10);
    });

    it('split: appearing grows from the nearest common cell, disappearing collapses toward one', () => {
      const { project, k1 } = transitionProject('split');
      const e = 0.25;
      const frame = evaluateScene(project, 2 * e);
      const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
      const commonFrom = k0.cells.filter((c) => common.some((t) => t.cellId === c.cellId));
      const commonTo = common;
      const in1 = k1.cells[2]!;
      const in1Src = nearestOf(in1, commonFrom, 1);
      expectBoxClose(byId.get('in1')!, lerpBox(boxOf(in1Src), boxOf(in1), e));
      expect(byId.get('in1')!.opacity).toBeCloseTo(e, 10);
      const in2 = k1.cells[3]!;
      const in2Src = nearestOf(in2, commonFrom, 1);
      expectBoxClose(byId.get('in2')!, lerpBox(boxOf(in2Src), boxOf(in2), e));
      const out = k0.cells[2]!;
      const outDest = nearestOf(out, commonTo, 1);
      expectBoxClose(byId.get('out')!, lerpBox(boxOf(out), boxOf(outDest), e));
      expect(byId.get('out')!.opacity).toBeCloseTo(1 - e, 10);
    });

    it('split falls back to the largest cell when there are no common cells', () => {
      const from = makeKey({
        id: 'k0',
        time: 0,
        cells: [
          makeCell('old1', 0.05, 0.05, 0.2, 0.2, S(0.05), 1),
          makeCell('old2', 0.05, 0.4, 0.5, 0.5, S(0.05), 1),
        ],
      });
      const to = makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        transition: 'split',
        cells: [makeCell('new1', 0.4, 0.1, 0.4, 0.3, S(0.05), 1)],
      });
      const project = makeProject({ layoutKeys: [from, to] });
      const e = 0.5;
      const frame = evaluateScene(project, 2 * e);
      const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
      // appearing starts from largest cell in from (old2)
      expectBoxClose(byId.get('new1')!, lerpBox(boxOf(from.cells[1]!), boxOf(to.cells[0]!), e));
      // disappearing moves toward largest cell in to (only new1)
      expectBoxClose(byId.get('old1')!, lerpBox(boxOf(from.cells[0]!), boxOf(to.cells[0]!), e));
      expectBoxClose(byId.get('old2')!, lerpBox(boxOf(from.cells[1]!), boxOf(to.cells[0]!), e));
      expect(frame.cells.map((c) => c.cellId)).toEqual(['old1', 'old2', 'new1']);
    });
  });

  it('filters appearing/disappearing cells whose opacity drops to <= 0.001', () => {
    const keys = [
      makeKey({
        id: 'k0',
        time: 0,
        easing: 'linear',
        transition: 'pop',
        cells: [makeCell('a', 0.1, 0.1, 0.3, 0.3, S(0.05), 1), makeCell('old', 0.5, 0.1, 0.3, 0.3, S(0.05), 1)],
      }),
      makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        transition: 'pop',
        cells: [makeCell('a', 0.2, 0.1, 0.3, 0.3, S(0.05), 1), makeCell('new', 0.55, 0.1, 0.3, 0.3, S(0.05), 1)],
      }),
    ];
    const project = makeProject({ layoutKeys: keys });
    // right at the start (raw 0.0005): new cell opacity 0.0005 → filtered, old still visible
    const start = evaluateScene(project, 0.001);
    expect(start.cells.map((c) => c.cellId)).toEqual(['a', 'old']);
    expect(start.cells.find((c) => c.cellId === 'old')!.opacity).toBeCloseTo(0.9995, 10);
    // slightly further in: new cell appears
    const mid = evaluateScene(project, 0.05);
    expect(mid.cells.map((c) => c.cellId)).toEqual(['a', 'old', 'new']);
    expect(mid.cells.find((c) => c.cellId === 'new')!.opacity).toBeCloseTo(0.025, 10);
    // right before the end (raw 0.9995): old opacity 0.0005 → filtered, new fully visible
    const end = evaluateScene(project, 1.999);
    expect(end.cells.map((c) => c.cellId)).toEqual(['a', 'new']);
    expect(end.cells.find((c) => c.cellId === 'new')!.opacity).toBeCloseTo(0.9995, 10);
  });

  it('interpolates shape radius, holds kinds across the midpoint and takes custom paths from `to`', () => {
    const customA: ShapeSpec = { kind: 'custom', path: 'M 0 0 L 10 0 Z', viewBox: [0, 0, 10, 10] };
    const customB: ShapeSpec = { kind: 'custom', path: 'M 0 0 L 20 0 L 20 20 Z', viewBox: [0, 0, 20, 20] };
    const keys = [
      makeKey({
        id: 'k0',
        time: 0,
        cells: [
          makeCell('round', 0.05, 0.05, 0.4, 0.4, S(0.02)),
          makeCell('kind', 0.5, 0.05, 0.4, 0.4, { kind: 'ellipse' }),
          makeCell('custom', 0.05, 0.5, 0.4, 0.4, customA),
        ],
      }),
      makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        cells: [
          makeCell('round', 0.05, 0.05, 0.4, 0.4, S(0.12)),
          makeCell('kind', 0.5, 0.05, 0.4, 0.4, { kind: 'heart' }),
          makeCell('custom', 0.05, 0.5, 0.4, 0.4, customB),
        ],
      }),
    ];
    const project = makeProject({ layoutKeys: keys });
    const r = evaluateScene(project, 1).cells.find((c) => c.cellId === 'round')!;
    expect(r.shape.kind).toBe('round');
    expect(r.shape.radius).toBeCloseTo(0.07, 10);

    // e=0.4 < 0.5 → from ellipse; e=0.6 ≥ 0.5 → to heart; exactly 0.5 → to
    expect(evaluateScene(project, 0.8).cells.find((c) => c.cellId === 'kind')!.shape.kind).toBe('ellipse');
    expect(evaluateScene(project, 1.0).cells.find((c) => c.cellId === 'kind')!.shape.kind).toBe('heart');
    expect(evaluateScene(project, 1.2).cells.find((c) => c.cellId === 'kind')!.shape.kind).toBe('heart');

    const custom = evaluateScene(project, 0.4).cells.find((c) => c.cellId === 'custom')!;
    expect(custom.shape).toEqual({ kind: 'custom', path: customB.path, viewBox: [0, 0, 20, 20] });
    // returned shapes are fresh objects
    expect(custom.shape.viewBox).not.toBe(customB.viewBox);
  });

  it('interpolates rotation numerically between keys (0 → 90 gives 45 at a linear midpoint)', () => {
    const keys = [
      makeKey({
        id: 'k0',
        time: 0,
        cells: [
          { ...makeCell('a', 0.1, 0.1, 0.3, 0.3, S(0.05), 1), rotation: 0 },
          { ...makeCell('b', 0.5, 0.1, 0.3, 0.3, S(0.05), 1), rotation: -30 },
          makeCell('plain', 0.5, 0.5, 0.3, 0.3, S(0.05), 1), // missing rotation → 0
        ],
      }),
      makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        cells: [
          { ...makeCell('a', 0.2, 0.1, 0.3, 0.3, S(0.05), 1), rotation: 90 },
          { ...makeCell('b', 0.5, 0.1, 0.3, 0.3, S(0.05), 1), rotation: 10 },
          { ...makeCell('plain', 0.5, 0.5, 0.3, 0.3, S(0.05), 1), rotation: 20 },
        ],
      }),
    ];
    const project = makeProject({ layoutKeys: keys });
    const snapshot = JSON.stringify(project);
    const mid = evaluateScene(project, 1);
    const byId = new Map(mid.cells.map((c) => [c.cellId, c]));
    expect(byId.get('a')!.rotation).toBeCloseTo(45, 9);
    expect(byId.get('b')!.rotation).toBeCloseTo(-10, 9);
    expect(byId.get('plain')!.rotation).toBeCloseTo(10, 9);
    // quarter points are linear for a linear segment
    expect(evaluateScene(project, 0.5).cells.find((c) => c.cellId === 'a')!.rotation).toBeCloseTo(22.5, 9);
    expect(evaluateScene(project, 1.5).cells.find((c) => c.cellId === 'a')!.rotation).toBeCloseTo(67.5, 9);
    // sceneToCells carries the interpolated rotation
    const midCells = sceneToCells(mid);
    expect(midCells.find((c) => c.cellId === 'a')!.rotation).toBeCloseTo(45, 9);
    expect(midCells.find((c) => c.cellId === 'b')!.rotation).toBeCloseTo(-10, 9);
    // exact keys keep rotation exactly as stored (absent stays absent)
    const at0 = evaluateScene(project, 0);
    expect(at0.cells.map((c) => c.rotation)).toEqual([0, -30, undefined]);
    expect(sceneToCells(at0)).toEqual(keys[0]!.cells);
    expect('rotation' in sceneToCells(at0)[2]!).toBe(false);
    const at2 = evaluateScene(project, 2);
    expect(at2.cells.map((c) => c.rotation)).toEqual([90, 10, 20]);
    expect(sceneToCells(at2)).toEqual(keys[1]!.cells);
    // easing applies to rotation like to every other numeric property
    const smoothKeys = [
      makeKey({
        id: 'k0',
        time: 0,
        cells: [{ ...makeCell('a', 0.1, 0.1, 0.3, 0.3, S(0.05), 1), rotation: 0 }],
      }),
      makeKey({
        id: 'k1',
        time: 2,
        easing: 'smooth',
        cells: [{ ...makeCell('a', 0.2, 0.1, 0.3, 0.3, S(0.05), 1), rotation: 90 }],
      }),
    ];
    const smoothMid = evaluateScene(makeProject({ layoutKeys: smoothKeys }), 1);
    expect(smoothMid.cells[0]!.rotation).toBeCloseTo(90 * applyEasing('smooth', 0.5), 9);
    expect(JSON.stringify(project)).toBe(snapshot);
  });

  it('rotation for appearing/disappearing cells: pop/morph hold own/target, split blends', () => {
    // pop / morph
    for (const transition of ['pop', 'morph'] as const) {
      const k0 = makeKey({
        id: 'k0',
        time: 0,
        easing: 'linear',
        transition: 'pop',
        cells: [
          { ...makeCell('common', 0.05, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 10 },
          { ...makeCell('out', 0.4, 0.05, 0.3, 0.3, S(0.05), 1), rotation: -40 },
        ],
      });
      const k1 = makeKey({
        id: 'k1',
        time: 2,
        easing: 'linear',
        transition,
        cells: [
          { ...makeCell('common', 0.05, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 50 },
          { ...makeCell('in', 0.4, 0.55, 0.3, 0.3, S(0.05), 1), rotation: 35 },
          makeCell('in0', 0.7, 0.55, 0.2, 0.2, S(0.05), 1), // no rotation → 0
        ],
      });
      const project = makeProject({ layoutKeys: [k0, k1] });
      for (const t of [0.4, 1, 1.6]) {
        const e = t / 2;
        const frame = evaluateScene(project, t);
        const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
        expect(byId.get('common')!.rotation, `${transition} common`).toBeCloseTo(lerp(10, 50, e), 9);
        expect(byId.get('out')!.rotation, `${transition} disappearing keeps own`).toBe(-40);
        expect(byId.get('in')!.rotation, `${transition} appearing takes target`).toBe(35);
        expect(byId.get('in0')!.rotation, `${transition} missing target → 0`).toBe(0);
      }
    }
    // split
    const k0 = makeKey({
      id: 'k0',
      time: 0,
      easing: 'linear',
      transition: 'pop',
      cells: [
        { ...makeCell('p', 0.05, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 10 },
        { ...makeCell('out', 0.05, 0.55, 0.3, 0.3, S(0.05), 1), rotation: -30 },
      ],
    });
    const k1 = makeKey({
      id: 'k1',
      time: 2,
      easing: 'linear',
      transition: 'split',
      cells: [
        { ...makeCell('p', 0.05, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 10 },
        { ...makeCell('child', 0.4, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 50 },
        { ...makeCell('far', 0.7, 0.7, 0.2, 0.2, S(0.05), 1), rotation: 80 },
      ],
    });
    const project = makeProject({ layoutKeys: [k0, k1] });
    for (const e of [0.2, 0.5, 0.8]) {
      const frame = evaluateScene(project, 2 * e);
      const byId = new Map(frame.cells.map((c) => [c.cellId, c]));
      // appearing children blend from the parent cell's rotation to their target
      expect(byId.get('child')!.rotation, 'split child').toBeCloseTo(lerp(10, 50, e), 9);
      expect(byId.get('far')!.rotation, 'split far child').toBeCloseTo(lerp(10, 80, e), 9);
      // disappearing cell blends from its own rotation to the nearest common cell's rotation
      expect(byId.get('out')!.rotation, 'split leaving').toBeCloseTo(lerp(-30, 10, e), 9);
    }
    // defaults: missing source rotation → starts from 0; missing target → ends at 0
    const plainSplit = makeProject({
      layoutKeys: [
        makeKey({ id: 'k0', time: 0, cells: [makeCell('p', 0.05, 0.05, 0.3, 0.3, S(0.05), 1)] }),
        makeKey({
          id: 'k1',
          time: 2,
          easing: 'linear',
          transition: 'split',
          cells: [
            makeCell('p', 0.05, 0.05, 0.3, 0.3, S(0.05), 1),
            { ...makeCell('child', 0.4, 0.05, 0.3, 0.3, S(0.05), 1), rotation: 60 },
            makeCell('child0', 0.7, 0.05, 0.2, 0.2, S(0.05), 1),
          ],
        }),
      ],
    });
    const mid = evaluateScene(plainSplit, 1);
    const midById = new Map(mid.cells.map((c) => [c.cellId, c]));
    expect(midById.get('child')!.rotation).toBeCloseTo(30, 9);
    expect(midById.get('child0')!.rotation).toBeCloseTo(0, 9);
    // when no key carries rotation, interpolated common cells still evaluate to numeric 0
    const baseMid = evaluateScene(baseProject(), 1);
    expect(baseMid.cells.every((c) => c.rotation === 0)).toBe(true);
  });

  it('supports spring easing with overshoot while keeping cells finite and inside the canvas', () => {
    const keys = [
      makeKey({
        id: 'k0',
        time: 0,
        cells: [
          makeCell('a', 0.2, 0.2, 0.3, 0.3, S(0.05), 1),
          makeCell('leave', 0.05, 0.05, 0.2, 0.2, S(0.05), 1),
        ],
      }),
      makeKey({
        id: 'k1',
        time: 1,
        easing: 'spring',
        transition: 'pop',
        cells: [makeCell('a', 0.5, 0.2, 0.3, 0.3, S(0.05), 1), makeCell('fresh', 0.05, 0.6, 0.2, 0.2, S(0.05), 1)],
      }),
    ];
    const project = makeProject({ layoutKeys: keys });
    // raw = 0.39 is near the first spring peak (e > 1)
    const e = applyEasing('spring', 0.39);
    expect(e).toBeGreaterThan(1.02);
    const frame = evaluateScene(project, 0.39);
    const a = frame.cells.find((c) => c.cellId === 'a')!;
    expect(a.x).toBeCloseTo(lerp(0.2, 0.5, e), 10);
    expect(a.x).toBeGreaterThan(0.5); // overshoot past the target
    expect(a.opacity).toBeLessThanOrEqual(1);
    const fresh = frame.cells.find((c) => c.cellId === 'fresh')!;
    expect(fresh.opacity).toBeLessThanOrEqual(1);
    expect(fresh.opacity).toBeGreaterThan(0.99);
    // spring peak pushes a cell slightly past its target edge; the frame stays inside the canvas
    for (let i = 0; i <= 100; i++) {
      const f = evaluateScene(project, i / 100);
      for (const c of f.cells) {
        for (const v of [c.x, c.y, c.w, c.h, c.opacity]) expect(Number.isFinite(v)).toBe(true);
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.x + c.w).toBeLessThanOrEqual(1 + 1e-9);
        expect(c.y + c.h).toBeLessThanOrEqual(1 + 1e-9);
        expect(c.opacity).toBeGreaterThanOrEqual(0);
        expect(c.opacity).toBeLessThanOrEqual(1);
      }
    }
    const end = evaluateScene(project, 1);
    expect(sceneToCells(end)).toEqual(keys[1]!.cells);
  });

  it('handles growing from 9 to 12 cells (appearing cells start hidden, are visible mid-way, exact at end)', () => {
    const start = generateLayout('grid', 9, 1);
    for (const transition of ['pop', 'split', 'morph'] as const) {
      let grown = start;
      const extras: string[] = [];
      for (let i = 0; i < 3; i++) {
        const id = `extra_${transition}_${i}`;
        extras.push(id);
        grown = addCellToLayout(grown, id, undefined, 1);
      }
      const k0 = makeKey({ id: 'k0', time: 0, cells: start });
      const k1 = makeKey({ id: 'k1', time: 2, easing: 'smooth', transition, cells: grown });
      const cellsMeta: Project['cells'] = {};
      for (const id of [...start.map((c) => c.cellId), ...extras]) {
        cellsMeta[id] = { id, mediaId: null, crop: { ...DEFAULT_CROP } };
      }
      const project = makeProject({ layoutKeys: [k0, k1], cells: cellsMeta });

      const atStart = evaluateScene(project, 0);
      expect(atStart.cells.length).toBe(9);
      expect(atStart.cells.map((c) => c.cellId)).toEqual(start.map((c) => c.cellId));

      const e = applyEasing('smooth', 0.5);
      const mid = evaluateScene(project, 1);
      expect(mid.cells.length).toBe(12);
      const midIds = mid.cells.map((c) => c.cellId);
      expect(midIds.slice(0, 9)).toEqual(start.map((c) => c.cellId));
      expect(midIds.slice(9)).toEqual(extras);
      for (const id of extras) {
        const c = mid.cells.find((x) => x.cellId === id)!;
        expect(c.opacity).toBeGreaterThan(0.5);
        expect(c.opacity).toBeCloseTo(Math.min(1, e), 10);
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.x + c.w).toBeLessThanOrEqual(1 + 1e-9);
        expect(c.y + c.h).toBeLessThanOrEqual(1 + 1e-9);
        // appears in its target shape
        const target = grown.find((x) => x.cellId === id)!;
        expect(c.shape).toEqual(target.shape);
      }
      // new cells are absent right at the start of the segment (opacity below threshold)
      const justAfter = evaluateScene(project, 0.0001);
      expect(justAfter.cells.length).toBe(9);

      const atEnd = evaluateScene(project, 2);
      expect(atEnd.cells.length).toBe(12);
      expect(sceneToCells(atEnd)).toEqual(grown);
    }
  });

  it('handles shrinking with disappearing cells (visible fading mid-way, gone at the end)', () => {
    const full = generateLayout('grid', 12, 1);
    let smaller = full;
    const removed: string[] = [];
    for (let i = 0; i < 3; i++) {
      const victim = smaller[smaller.length - 1]!.cellId;
      removed.push(victim);
      smaller = removeCellFromLayout(smaller, victim, 1);
    }
    const k0 = makeKey({ id: 'k0', time: 0, cells: full });
    const k1 = makeKey({ id: 'k1', time: 2, easing: 'linear', transition: 'morph', cells: smaller });
    const project = makeProject({ layoutKeys: [k0, k1] });

    const mid = evaluateScene(project, 1);
    expect(mid.cells.length).toBe(12);
    for (const id of removed) {
      const c = mid.cells.find((x) => x.cellId === id)!;
      expect(c).toBeDefined();
      expect(c.opacity).toBeCloseTo(0.5, 10);
      const original = full.find((x) => x.cellId === id)!;
      expectBoxClose(c, scaleAroundCenter(boxOf(original), 0.96));
    }
    const atEnd = evaluateScene(project, 2);
    expect(atEnd.cells.length).toBe(9);
    expect(atEnd.cells.map((c) => c.cellId)).toEqual(smaller.map((c) => c.cellId));
    expect(sceneToCells(atEnd)).toEqual(smaller);
    expect(evaluateScene(project, 2.5).cells.length).toBe(9);
  });

  it('handles empty or single-key projects and never mutates the project', () => {
    const empty = makeProject({ layoutKeys: [], frameAspect: 1.5 });
    const emptyFrame = evaluateScene(empty, 1);
    expect(emptyFrame.cells).toEqual([]);
    expect(emptyFrame.background).toBe(DEFAULT_BACKGROUND);
    expect(emptyFrame.canvasAspect).toBe(1.5);
    expect(emptyFrame.time).toBe(1);

    const single = baseProject([baseSceneKeys()[0]!]);
    const snapshot = JSON.stringify(single);
    const before = evaluateScene(single, -1);
    expect(sceneToCells(before)).toEqual(single.layoutKeys[0]!.cells);
    const after = evaluateScene(single, 99);
    expect(sceneToCells(after)).toEqual(single.layoutKeys[0]!.cells);
    expect(after.time).toBe(99);
    // evaluate at arbitrary times and make sure nothing was mutated
    for (const t of [0, 0.3, 1.7, 2, 2.9, 4]) evaluateScene(baseProject(), t);
    expect(JSON.stringify(baseProject())).toBe(JSON.stringify(baseProject()));
    expect(snapshot).toBe(JSON.stringify(single));
  });

  it('clamps tiny canvas aspects to a positive minimum', () => {
    const keys = [
      makeKey({ id: 'k0', time: 0, canvasAspect: 1, cells: [] }),
      makeKey({ id: 'k1', time: 1, canvasAspect: 0.001, cells: [] }),
    ];
    const project = makeProject({ layoutKeys: keys });
    expect(evaluateScene(project, 0.5).canvasAspect).toBeGreaterThanOrEqual(0.05);
    expect(evaluateScene(project, 1).canvasAspect).toBe(0.05);
  });

  it('exact keys preserve stored rotation (and its absence) through sceneToCells', () => {
    const keys = baseSceneKeys();
    keys[0]!.cells[0]!.rotation = 33;
    keys[2]!.cells[1]!.rotation = -12.5;
    const project = baseProject(keys);
    const at0 = evaluateScene(project, 0);
    expect(at0.cells[0]!.rotation).toBe(33);
    expect('rotation' in at0.cells[1]!).toBe(false);
    const cells0 = sceneToCells(at0);
    expect(cells0[0]!.rotation).toBe(33);
    expect('rotation' in cells0[1]!).toBe(false);
    expect(cells0).toEqual(keys[0]!.cells);
    const at4 = evaluateScene(project, 4);
    expect(at4.cells[1]!.rotation).toBe(-12.5);
    expect(sceneToCells(at4)).toEqual(keys[2]!.cells);
  });

  it('sceneToCells copies only layout fields and clones shapes', () => {
    const frame = evaluateScene(baseProject(), 0);
    const cells = sceneToCells(frame);
    expect(cells.length).toBe(frame.cells.length);
    for (const c of cells) {
      expect(Object.keys(c).sort()).toEqual(['cellId', 'h', 'opacity', 'shape', 'w', 'x', 'y']);
    }
    const shape = frame.cells[0]!.shape;
    expect(cells[0]!.shape).toEqual(shape);
    expect(cells[0]!.shape).not.toBe(shape);
    const rid = cells[0]!.cellId;
    cells[0]!.x = 0.99;
    expect(frame.cells.find((c) => c.cellId === rid)!.x).not.toBe(0.99);
  });
});

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

type Pt = [number, number];

/** Minimal absolute-command SVG path flattener for M/L/C/Q/Z (enough for the built-ins). */
function flattenPath(d: string, steps = 16): Pt[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  let i = 0;
  let cmd = '';
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  const pts: Pt[] = [];
  const num = (): number => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i]!)) cmd = tokens[i++]!;
    if (cmd === 'M') {
      cur = [num(), num()];
      start = cur;
      pts.push([...cur]);
      cmd = 'L';
    } else if (cmd === 'L') {
      cur = [num(), num()];
      pts.push([...cur]);
    } else if (cmd === 'C') {
      const c1: Pt = [num(), num()];
      const c2: Pt = [num(), num()];
      const p: Pt = [num(), num()];
      const p0 = cur;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        pts.push([
          u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p[0],
          u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p[1],
        ]);
      }
      cur = p;
    } else if (cmd === 'Q') {
      const c1: Pt = [num(), num()];
      const p: Pt = [num(), num()];
      const p0 = cur;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        pts.push([
          u * u * p0[0] + 2 * u * t * c1[0] + t * t * p[0],
          u * u * p0[1] + 2 * u * t * c1[1] + t * t * p[1],
        ]);
      }
      cur = p;
    } else if (cmd === 'Z' || cmd === 'z') {
      cur = start;
    } else {
      throw new Error(`flattenPath: unsupported command ${cmd}`);
    }
  }
  if (pts.length > 1) {
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) pts.pop();
  }
  return pts;
}

function segmentsCross(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
  const cross = (a: Pt, b: Pt): number => a[0] * b[1] - a[1] * b[0];
  const d1 = cross(sub(p4, p3), sub(p1, p3));
  const d2 = cross(sub(p4, p3), sub(p2, p3));
  const d3 = cross(sub(p2, p1), sub(p3, p1));
  const d4 = cross(sub(p2, p1), sub(p4, p1));
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True when the closed polygon has no crossings between non-adjacent edges. */
function isSimpleClosedPath(pts: Pt[]): boolean {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(pts[i]!, pts[(i + 1) % n]!, pts[j]!, pts[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

function polygonAreaAndCentroid(pts: Pt[]): { area: number; cx: number; cy: number } {
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    a2 += cross;
    cx += (a[0] + b[0]) * cross;
    cy += (a[1] + b[1]) * cross;
  }
  const area = Math.abs(a2) / 2;
  return { area, cx: cx / (3 * a2), cy: cy / (3 * a2) };
}

describe('SHAPE_OPTIONS and BUILTIN_SHAPE_PATHS', () => {
  it('exposes the expected shape options with i18n keys', () => {
    const ids = SHAPE_OPTIONS.map((s) => s.id);
    expect(ids).toEqual([
      'rect',
      'round',
      'ellipse',
      'pill',
      'arch',
      'heart',
      'star',
      'blob',
      'diamond',
      'hexagon',
      'triangle',
      'leaf',
      'flower',
    ]);
    for (const opt of SHAPE_OPTIONS) {
      expect(opt.kind).toBe(opt.id);
      expect(opt.shape.kind).toBe(opt.kind);
      expect(opt.labelKey).toBe(`shape.${opt.id}`);
    }
    const round = SHAPE_OPTIONS.find((s) => s.id === 'round')!;
    expect(round.shape).toEqual({ kind: 'round', radius: 0.055 });
  });

  const PATH_KINDS = [
    'arch',
    'heart',
    'star',
    'blob',
    'diamond',
    'hexagon',
    'triangle',
    'leaf',
    'flower',
  ] as const;

  it('provides closed, valid 100x100 SVG paths for every built-in shape', () => {
    for (const kind of PATH_KINDS) {
      const builtin = BUILTIN_SHAPE_PATHS[kind];
      expect(builtin, kind).toBeDefined();
      expect(builtin!.viewBox).toEqual([0, 0, 100, 100]);
      const d = builtin!.d.trim();
      expect(d.startsWith('M') || d.startsWith('m'), `${kind} starts with moveto`).toBe(true);
      expect(/[Zz]\s*$/.test(d), `${kind} is closed`).toBe(true);
      expect(d).not.toMatch(/NaN|undefined|Infinity/);
      // only path command letters and numbers
      expect(d).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/);
      // coordinates (including control points) stay inside the 100x100 viewBox
      const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      expect(numbers.length).toBeGreaterThan(6);
      for (const num of numbers) {
        expect(Number.isFinite(num), kind).toBe(true);
        expect(num, kind).toBeGreaterThanOrEqual(0);
        expect(num, kind).toBeLessThanOrEqual(100);
      }
      // sizeable: the path spans most of the viewBox
      expect(Math.max(...numbers), kind).toBeGreaterThan(85);
      // every shape option with the same kind uses the built-in path
      expect(SHAPE_OPTIONS.find((o) => o.kind === kind), kind).toBeDefined();
    }
    // heart and star have multiple curve/line segments (not degenerate blobs)
    expect((BUILTIN_SHAPE_PATHS.heart!.d.match(/C/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect((BUILTIN_SHAPE_PATHS.star!.d.match(/L/g) ?? []).length).toBeGreaterThanOrEqual(8);
    // the new shapes are distinct paths
    const newDs = ['diamond', 'hexagon', 'triangle', 'leaf', 'flower'].map(
      (k) => BUILTIN_SHAPE_PATHS[k as keyof typeof BUILTIN_SHAPE_PATHS]!.d,
    );
    expect(new Set(newDs).size).toBe(5);
  });

  it('built-in contours are simple closed curves with no self-intersections', () => {
    for (const kind of PATH_KINDS) {
      if (kind === 'arch') continue; // contains an SVG arc command (not flattened here)
      const d = BUILTIN_SHAPE_PATHS[kind]!.d;
      const pts = flattenPath(d, 24);
      expect(pts.length, kind).toBeGreaterThanOrEqual(4);
      expect(isSimpleClosedPath(pts), `${kind} simple`).toBe(true);
      // closed outline: first and last flatten points differ (no duplicated closing point)
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      expect(Math.max(...xs) - Math.min(...xs), `${kind} width`).toBeGreaterThan(60);
      expect(Math.max(...ys) - Math.min(...ys), `${kind} height`).toBeGreaterThan(80);
      const { area } = polygonAreaAndCentroid(pts);
      expect(area, `${kind} area`).toBeGreaterThan(2500);
    }
  });

  it('new shapes have the intended geometry: regular hexagon, rhombus, upright triangle, leaf, 5-petal flower', () => {
    const bbox = (kind: keyof typeof BUILTIN_SHAPE_PATHS): { minX: number; minY: number; maxX: number; maxY: number } => {
      const pts = flattenPath(BUILTIN_SHAPE_PATHS[kind]!.d, 24);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    };
    // diamond: symmetric rhombus, vertices near the edge midpoints
    const dia = flattenPath(BUILTIN_SHAPE_PATHS.diamond!.d);
    expect(dia.length).toBe(4);
    const db = bbox('diamond');
    expect(db.minX).toBeCloseTo(100 - db.maxX, 0);
    expect(db.minY).toBeCloseTo(100 - db.maxY, 0);
    // hexagon: 6 vertices, flat top/bottom, symmetric
    const hex = flattenPath(BUILTIN_SHAPE_PATHS.hexagon!.d);
    expect(hex.length).toBe(6);
    const hb = bbox('hexagon');
    expect(hb.minX).toBeCloseTo(100 - hb.maxX, 6);
    expect(hb.minY).toBeCloseTo(100 - hb.maxY, 6);
    expect(Math.abs(hex[1]![1] - hex[2]![1])).toBeLessThan(1e-6); // flat top edge
    // triangle: upright (apex at top centre) and rounded (Q commands)
    const triD = BUILTIN_SHAPE_PATHS.triangle!.d;
    expect((triD.match(/Q/g) ?? []).length).toBe(3);
    expect(triD).toContain('Q 50 0');
    const tb = bbox('triangle');
    expect((tb.minX + tb.maxX) / 2).toBeCloseTo(50, 0);
    // leaf: pointed at top and bottom centre, bulging sides, tall and slender
    const lb = bbox('leaf');
    expect((lb.minX + lb.maxX) / 2).toBeCloseTo(50, 6);
    expect(lb.maxY - lb.minY).toBeGreaterThan(90);
    expect(lb.maxX - lb.minX).toBeGreaterThan(60);
    expect(lb.minY).toBeLessThan(5);
    expect(lb.maxY).toBeGreaterThan(95);
    // flower: 5 petals → 5 local maxima of radius from the centre
    const fpts = flattenPath(BUILTIN_SHAPE_PATHS.flower!.d, 24);
    const radii = fpts.map((p) => Math.hypot(p[0] - 50, p[1] - 52.5));
    let petals = 0;
    for (let i = 0; i < radii.length; i++) {
      const prev = radii[(i - 1 + radii.length) % radii.length]!;
      const cur = radii[i]!;
      const next = radii[(i + 1) % radii.length]!;
      if (cur > 43 && cur >= prev && cur >= next) petals++;
    }
    expect(petals).toBe(5);
  });

  it('blob is an expressive asymmetric pebble, not a circle/ellipse', () => {
    const d = BUILTIN_SHAPE_PATHS.blob!.d;
    const pts = flattenPath(d, 24);
    expect(pts.length).toBeGreaterThan(100);
    expect(isSimpleClosedPath(pts)).toBe(true);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    // fills the viewBox in both directions
    expect(maxX - minX).toBeGreaterThan(85);
    expect(maxY - minY).toBeGreaterThan(85);
    const { area, cx, cy } = polygonAreaAndCentroid(pts);
    expect(area).toBeGreaterThan(5000);
    expect(area).toBeLessThan(8000);
    // asymmetry: area centroid is clearly off the bounding-box centre
    const bx = (minX + maxX) / 2;
    const by = (minY + maxY) / 2;
    expect(Math.hypot(cx - bx, cy - by)).toBeGreaterThan(2);

    const row = (frac: number): { w: number; mid: number } => {
      const y = minY + frac * (maxY - minY);
      const xsAt: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) {
          const t = (y - a[1]) / (b[1] - a[1]);
          xsAt.push(a[0] + t * (b[0] - a[0]));
        }
      }
      const lo = Math.min(...xsAt);
      const hi = Math.max(...xsAt);
      return { w: hi - lo, mid: (hi + lo) / 2 };
    };
    // upper part is lopsided (the concave "bite" on the left pulls the midpoint aside)
    expect(Math.abs(row(0.25).mid - bx)).toBeGreaterThan(5);
    // width profile deviates clearly from the inscribed ellipse of the same bounding box
    const rx = (maxX - minX) / 2;
    const ry = (maxY - minY) / 2;
    const fractions = [0.15, 0.25, 0.35, 0.5, 0.65, 0.75, 0.85];
    let dev = 0;
    for (const f of fractions) {
      const y = minY + f * (maxY - minY);
      const ellipseW = 2 * rx * Math.sqrt(Math.max(0, 1 - ((y - by) / ry) ** 2));
      dev += Math.abs(row(f).w - ellipseW) / (2 * rx);
    }
    expect(dev / fractions.length).toBeGreaterThan(0.035);
  });
});

describe('parseSvgMask', () => {
  it('reads viewBox and concatenates every <path d> (both quote styles)', () => {
    const svg = `
      <!-- <path d="M 0 0 L 1 1"/> comment should be ignored -->
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
        <path fill="none" d="M2 2 L12 2 L12 12 Z" />
        <path d='M14 14 h6 v6 h-6 z'/>
      </svg>`;
    const shape = parseSvgMask(svg);
    expect(shape.kind).toBe('custom');
    expect(shape.viewBox).toEqual([0, 0, 24, 24]);
    expect(shape.path).toBe('M2 2 L12 2 L12 12 Z M14 14 h6 v6 h-6 z');
  });

  it('supports negative viewBox origins, multiline tags and attributes in any order', () => {
    const svg = `<svg viewBox = '-10 -20 100 50'>
      <path
        fill-rule="evenodd"
        stroke="none"
        d="M -5 -10 C 0 0 10 0 10 10 Z"
      />
    </svg>`;
    const shape = parseSvgMask(svg);
    expect(shape.viewBox).toEqual([-10, -20, 100, 50]);
    expect(shape.path).toBe('M -5 -10 C 0 0 10 0 10 10 Z');
  });

  it('falls back to width/height, then to 0 0 100 100', () => {
    const withSize = parseSvgMask(
      `<svg width="120px" height="80"><path d="M0 0 H10 V10 Z"/></svg>`,
    );
    expect(withSize.viewBox).toEqual([0, 0, 120, 80]);

    const withSizeNoPx = parseSvgMask(
      `<svg height='50' width='200'><path d='M0 0 H1 V1 Z'/></svg>`,
    );
    expect(withSizeNoPx.viewBox).toEqual([0, 0, 200, 50]);

    const fallback = parseSvgMask(`<svg><path d="M0 0 L5 5 L0 5 Z"/></svg>`);
    expect(fallback.viewBox).toEqual([0, 0, 100, 100]);
    expect(fallback.path).toBe('M0 0 L5 5 L0 5 Z');
  });

  it('uses viewBox even when width/height are percentages or absent', () => {
    const shape = parseSvgMask(
      `<svg width="100%" height="100%" viewBox="10,20,300,400"><path d="M10 20 h10 v10 h-10 z"/></svg>`,
    );
    expect(shape.viewBox).toEqual([10, 20, 300, 400]);
  });

  it('throws a clear Error when there is no usable path', () => {
    expect(() => parseSvgMask('')).toThrow(/empty SVG/i);
    expect(() => parseSvgMask('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>')).toThrow(
      /path/i,
    );
    expect(() => parseSvgMask('<svg><path fill="red"/></svg>')).toThrow(/path/i);
    expect(() => parseSvgMask('<svg><path d="   "/></svg>')).toThrow(/path/i);
    expect(() => parseSvgMask('not svg at all')).toThrow(/path/i);
  });
});
