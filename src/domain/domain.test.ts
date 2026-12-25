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
  expect(cells.length, label).toBe(count);
  expect(new Set(cells.map((c) => c.cellId)).size, `${label} unique ids`).toBe(count);
  for (const c of cells) {
    for (const v of [c.x, c.y, c.w, c.h, c.opacity]) {
      expect(Number.isFinite(v), `${label} finite`).toBe(true);
    }
    expect(c.w, `${label} w>0`).toBeGreaterThan(0);
    expect(c.h, `${label} h>0`).toBeGreaterThan(0);
    expect(c.x, `${label} x>=0`).toBeGreaterThanOrEqual(-1e-9);
    expect(c.y, `${label} y>=0`).toBeGreaterThanOrEqual(-1e-9);
    expect(c.x + c.w, `${label} inside x`).toBeLessThanOrEqual(1 + 1e-6);
    expect(c.y + c.h, `${label} inside y`).toBeLessThanOrEqual(1 + 1e-6);
    if (!opts.allowOpacity) expect(c.opacity, `${label} opacity`).toBe(1);
    if (c.opacity < 0 || c.opacity > 1) throw new Error(`${label}: opacity out of range`);
    if (c.shape.kind === 'round') {
      expect(c.shape.radius ?? 0).toBeGreaterThan(0);
      expect(c.shape.radius ?? 0).toBeLessThanOrEqual(0.5);
    }
  }
  if (opts.noOverlap !== false) {
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        expect(boxesOverlap(cells[i]!, cells[j]!), `${label} overlap ${i}x${j}`).toBe(false);
      }
    }
  }
}

/** Expected normalized inner rect (gap-independent): margin is a fraction of the shorter side. */
function innerRect(aspect: number, margin = 0.045): { x: number; y: number; w: number; h: number } {
  const W = aspect >= 1 ? aspect : 1;
  const H = aspect >= 1 ? 1 : 1 / aspect;
  return { x: margin / W, y: margin / H, w: 1 - (2 * margin) / W, h: 1 - (2 * margin) / H };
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
  const counts = [1, 2, 3, 5, 7, 9, 12, 15, 20, 24];
  const aspects = [0.5625, 1, 1.78];

  it('produces valid, non-overlapping cells for every preset, count and aspect', () => {
    for (const preset of PRESETS) {
      for (const aspect of aspects) {
        for (const count of counts) {
          const cells = generateLayout(preset.id, count, aspect);
          expectValidLayout(cells, count, `${preset.id} n=${count} a=${aspect}`);
        }
      }
    }
  });

  it('handles extreme aspects and larger counts safely', () => {
    for (const preset of PRESETS) {
      for (const aspect of [0.4, 0.5625, 1, 2.35, 3.2]) {
        for (const count of [1, 4, 13, 24, 30]) {
          const cells = generateLayout(preset.id, count, aspect);
          expectValidLayout(cells, count, `${preset.id} n=${count} a=${aspect}`);
        }
      }
    }
  });

  it('clamps count to at least 1 and ignores bad aspect values', () => {
    for (const preset of PRESETS) {
      const zero = generateLayout(preset.id, 0, 1.5);
      expectValidLayout(zero, 1, `${preset.id} count=0`);
      const negative = generateLayout(preset.id, -5, 1.5);
      expectValidLayout(negative, 1, `${preset.id} count=-5`);
      const badAspect = generateLayout(preset.id, 4, Number.NaN);
      expectValidLayout(badAspect, 4, `${preset.id} NaN aspect`);
      const zeroAspect = generateLayout(preset.id, 4, 0);
      expectValidLayout(zeroAspect, 4, `${preset.id} zero aspect`);
    }
  });

  it('keeps every preset inside the requested margin (following the strip axis for strip)', () => {
    for (const preset of PRESETS) {
      for (const aspect of [0.5625, 1, 1.78]) {
        const expected = innerRect(aspect);
        const cells = generateLayout(preset.id, 6, aspect);
        const minX = Math.min(...cells.map((c) => c.x));
        const minY = Math.min(...cells.map((c) => c.y));
        const maxX = Math.max(...cells.map((c) => c.x + c.w));
        const maxY = Math.max(...cells.map((c) => c.y + c.h));
        // Never closer to the canvas edge than the margin.
        expect(minX, `${preset.id} a=${aspect} minX>=m`).toBeGreaterThanOrEqual(expected.x - 1e-9);
        expect(minY, `${preset.id} a=${aspect} minY>=m`).toBeGreaterThanOrEqual(expected.y - 1e-9);
        expect(maxX, `${preset.id} a=${aspect} maxX<=1-m`).toBeLessThanOrEqual(expected.x + expected.w + 1e-9);
        expect(maxY, `${preset.id} a=${aspect} maxY<=1-m`).toBeLessThanOrEqual(expected.y + expected.h + 1e-9);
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
        } else {
          // Every other preset reaches all four edges of the inner rect.
          expect(minX, `${preset.id} a=${aspect} minX`).toBeCloseTo(expected.x, 6);
          expect(minY, `${preset.id} a=${aspect} minY`).toBeCloseTo(expected.y, 6);
          expect(maxX, `${preset.id} a=${aspect} maxX`).toBeCloseTo(expected.x + expected.w, 6);
          expect(maxY, `${preset.id} a=${aspect} maxY`).toBeCloseTo(expected.y + expected.h, 6);
        }
      }
    }
  });

  it('fills the inner rect with a single cell for count=1', () => {
    for (const preset of PRESETS) {
      for (const aspect of [0.5625, 1, 1.78]) {
        const cells = generateLayout(preset.id, 1, aspect);
        expectValidLayout(cells, 1, `${preset.id} n=1 a=${aspect}`);
        const expected = innerRect(aspect);
        expectBoxClose(cells[0]!, expected);
      }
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
    const allowedOrganic = new Set(['ellipse', 'arch', 'pill', 'heart', 'star', 'blob']);
    const kinds = new Set<string>();
    const organic = generateLayout('organic', 9, 1);
    for (const c of organic) {
      expect(allowedOrganic.has(c.shape.kind)).toBe(true);
      kinds.add(c.shape.kind);
    }
    expect(kinds.size).toBe(6);
    expect([...kinds].sort()).toEqual(['arch', 'blob', 'ellipse', 'heart', 'pill', 'star']);
  });

  it('gives each preset a noticeably different composition', () => {
    for (const aspect of [0.5625, 1, 1.78]) {
      for (const count of [5, 9, 12]) {
        const signatures = CELL_PRESETS.map((id) => geometrySignature(generateLayout(id, count, aspect)));
        expect(new Set(signatures).size, `distinct presets n=${count} a=${aspect}`).toBe(
          CELL_PRESETS.length,
        );
      }
    }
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
      { count: 15, aspect: 0.5625, expected: 'bento' },
      { count: 16, aspect: 1, expected: 'bento' },
      { count: 24, aspect: 1.78, expected: 'cinema' },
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
  const base: CropState = { zoom: 1.2, offsetX: 0.1, offsetY: -0.05 };
  const crop0: CropState = { zoom: 1, offsetX: 0, offsetY: 0 };
  const crop1: CropState = { zoom: 2, offsetX: 0.4, offsetY: -0.2 };
  const crop2: CropState = { zoom: 3, offsetX: 0.4, offsetY: 0.2 };
  const late: CropState = { zoom: 2, offsetX: 0.5, offsetY: 0 };
  const early: CropState = { zoom: 1.5, offsetX: 0.2, offsetY: 0.1 };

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

  it('returns a copy of the base crop when there are no media keys', () => {
    const snapshot = JSON.stringify(project);
    const result = evaluateCrop(project, 'c4', 1.23);
    expect(result).toEqual(base);
    expect(result).not.toBe(project.cells.c4!.crop);
    result.zoom = 9;
    expect(project.cells.c4!.crop.zoom).toBe(base.zoom);
    expect(JSON.stringify(project)).toBe(snapshot);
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

describe('SHAPE_OPTIONS and BUILTIN_SHAPE_PATHS', () => {
  it('exposes the expected shape options with i18n keys', () => {
    const ids = SHAPE_OPTIONS.map((s) => s.id);
    expect(ids).toEqual(['rect', 'round', 'ellipse', 'pill', 'arch', 'heart', 'star', 'blob']);
    for (const opt of SHAPE_OPTIONS) {
      expect(opt.kind).toBe(opt.id);
      expect(opt.shape.kind).toBe(opt.kind);
      expect(opt.labelKey).toBe(`shape.${opt.id}`);
    }
    const round = SHAPE_OPTIONS.find((s) => s.id === 'round')!;
    expect(round.shape).toEqual({ kind: 'round', radius: 0.055 });
  });

  it('provides closed, valid 100x100 SVG paths for arch, heart, star and blob', () => {
    for (const kind of ['arch', 'heart', 'star', 'blob'] as const) {
      const builtin = BUILTIN_SHAPE_PATHS[kind];
      expect(builtin, kind).toBeDefined();
      expect(builtin!.viewBox).toEqual([0, 0, 100, 100]);
      const d = builtin!.d.trim();
      expect(d.startsWith('M') || d.startsWith('m'), `${kind} starts with moveto`).toBe(true);
      expect(/[Zz]\s*$/.test(d), `${kind} is closed`).toBe(true);
      expect(d).not.toMatch(/NaN|undefined|Infinity/);
      // only path command letters and numbers
      expect(d).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/);
      // coordinates stay inside the 100x100 viewBox
      const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      expect(numbers.length).toBeGreaterThan(6);
      for (const num of numbers) {
        expect(Number.isFinite(num)).toBe(true);
        expect(num).toBeGreaterThanOrEqual(0);
        expect(num).toBeLessThanOrEqual(100);
      }
      // sizeable: the path spans most of the viewBox
      expect(Math.max(...numbers)).toBeGreaterThan(85);
    }
    // heart and star have multiple curve/line segments (not degenerate blobs)
    expect((BUILTIN_SHAPE_PATHS.heart!.d.match(/C/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect((BUILTIN_SHAPE_PATHS.star!.d.match(/L/g) ?? []).length).toBeGreaterThanOrEqual(8);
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
