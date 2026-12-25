import { uid } from './defaults';
import type { CellLayout, ID, PresetId, ShapeKind, ShapeSpec } from './types';

/** Default gap and margin, expressed as a fraction of the canvas' shorter side. */
const BASE_GAP = 0.016;
const BASE_MARGIN = 0.045;

export const PRESETS: { id: PresetId; labelKey: string }[] = [
  { id: 'auto', labelKey: 'preset.auto' },
  { id: 'grid', labelKey: 'preset.grid' },
  { id: 'bento', labelKey: 'preset.bento' },
  { id: 'hero', labelKey: 'preset.hero' },
  { id: 'mosaic', labelKey: 'preset.mosaic' },
  { id: 'stairs', labelKey: 'preset.stairs' },
  { id: 'cinema', labelKey: 'preset.cinema' },
  { id: 'strip', labelKey: 'preset.strip' },
  { id: 'organic', labelKey: 'preset.organic' },
  { id: 'columns', labelKey: 'preset.columns' },
  { id: 'tiles', labelKey: 'preset.tiles' },
  { id: 'fan', labelKey: 'preset.fan' },
  { id: 'spotlight', labelKey: 'preset.spotlight' },
];

// ---------------------------------------------------------------------------
// Internal geometry helpers
// ---------------------------------------------------------------------------

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Rect = Box;

/**
 * Pixel-proportional working space: the shorter side of the canvas is 1 unit,
 * so a gap/margin of 0.045 is the same physical distance horizontally and vertically.
 * Boxes are generated there and normalized (x/W, y/H) once at the end.
 */
interface Ctx {
  W: number;
  H: number;
  R: Rect;
  gap: number;
  aspect: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1;
  return clamp(aspect, 0.25, 5);
}

function makeCtx(aspect: number, opts?: { gap?: number; margin?: number }): Ctx {
  const a = normAspect(aspect);
  const W = a >= 1 ? a : 1;
  const H = a >= 1 ? 1 : 1 / a;
  const marginRaw = opts?.margin ?? BASE_MARGIN;
  const gapRaw = opts?.gap ?? BASE_GAP;
  const margin = clamp(Number.isFinite(marginRaw) ? marginRaw : BASE_MARGIN, 0, 0.3);
  const gap = clamp(Number.isFinite(gapRaw) ? gapRaw : BASE_GAP, 0, 0.08);
  const R: Rect = { x: margin, y: margin, w: W - margin * 2, h: H - margin * 2 };
  return { W, H, R, gap, aspect: a };
}

function cloneShape(s: ShapeSpec): ShapeSpec {
  const out: ShapeSpec = { kind: s.kind };
  if (s.radius !== undefined) out.radius = s.radius;
  if (s.path !== undefined) out.path = s.path;
  if (s.viewBox !== undefined) out.viewBox = [s.viewBox[0], s.viewBox[1], s.viewBox[2], s.viewBox[3]];
  return out;
}

interface GridPick {
  cols: number;
  rows: number;
  cost: number;
}

/**
 * Picks cols x rows for `n` items so cells stay close to `targetAspect`
 * while avoiding empty slots. The last row may be partial (flex-stretched).
 */
function chooseGrid(R: Rect, n: number, gap: number, targetAspect: number): GridPick | null {
  if (n <= 0) return null;
  let best: GridPick | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (R.w - gap * (cols - 1)) / cols;
    const ch = (R.h - gap * (rows - 1)) / rows;
    if (cw <= 1e-9 || ch <= 1e-9) continue;
    const empty = cols * rows - n;
    const cost = Math.abs(Math.log(cw / ch / targetAspect)) + (empty / n) * 0.35;
    if (!best || cost < best.cost - 1e-12) best = { cols, rows, cost };
  }
  return best;
}

/** Rows top-to-bottom; an incomplete last row is stretched across the full width. */
function gridBoxes(R: Rect, n: number, gap: number, targetAspect = 1): Box[] {
  if (n <= 0) return [];
  let g = gap;
  let pick = chooseGrid(R, n, g, targetAspect);
  if (!pick) {
    // Extremely large count: shrink gaps so the grid still fits.
    g = Math.min(gap, Math.min(R.w, R.h) / (2 * n + 2));
    pick = chooseGrid(R, n, g, targetAspect) ?? { cols: 1, rows: n, cost: 0 };
  }
  const { cols, rows } = pick;
  const cw = (R.w - g * (cols - 1)) / cols;
  const ch = (R.h - g * (rows - 1)) / rows;
  const out: Box[] = [];
  for (let r = 0; r < rows; r++) {
    const y = R.y + r * (ch + g);
    const remaining = n - r * cols;
    const inRow = Math.min(cols, remaining);
    const flex = r === rows - 1 && inRow < cols;
    const cellW = flex ? (R.w - g * (inRow - 1)) / inRow : cw;
    for (let c = 0; c < inRow; c++) {
      out.push({ x: R.x + c * (cellW + g), y, w: cellW, h: ch });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: grid
// ---------------------------------------------------------------------------

// grid uses gridBoxes directly.

// ---------------------------------------------------------------------------
// Preset: hero — one large feature cell, the rest in an adaptive grid
// ---------------------------------------------------------------------------

function heroBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap, aspect } = ctx;
  if (n === 1) return [R];
  const rest = n - 1;
  const share = rest === 1 ? 0.64 : rest <= 3 ? 0.6 : rest <= 7 ? 0.58 : 0.56;
  if (aspect >= 1) {
    // Wide/square canvas: hero on the left.
    const available = R.w - gap;
    const hw = available * share;
    const hero: Box = { x: R.x, y: R.y, w: hw, h: R.h };
    const tail: Rect = { x: R.x + hw + gap, y: R.y, w: available - hw, h: R.h };
    return [hero, ...gridBoxes(tail, rest, gap)];
  }
  // Tall canvas: hero on top.
  const available = R.h - gap;
  const hh = available * share;
  const hero: Box = { x: R.x, y: R.y, w: R.w, h: hh };
  const tail: Rect = { x: R.x, y: R.y + hh + gap, w: R.w, h: available - hh };
  return [hero, ...gridBoxes(tail, rest, gap)];
}

// ---------------------------------------------------------------------------
// Preset: bento — asymmetric tiles on a merged unit grid
// ---------------------------------------------------------------------------

interface Tile {
  c0: number;
  r0: number;
  cs: number;
  rs: number;
}

function boxesFromTiles(R: Rect, gap: number, C: number, Rr: number, tiles: Tile[]): Box[] {
  const colW = (R.w - gap * (C - 1)) / C;
  const rowH = (R.h - gap * (Rr - 1)) / Rr;
  const xs: number[] = [];
  for (let c = 0; c < C; c++) xs.push(R.x + c * (colW + gap));
  const ys: number[] = [];
  for (let r = 0; r < Rr; r++) ys.push(R.y + r * (rowH + gap));
  return tiles.map((t) => ({
    x: xs[t.c0]!,
    y: ys[t.r0]!,
    w: colW * t.cs + gap * (t.cs - 1),
    h: rowH * t.rs + gap * (t.rs - 1),
  }));
}

function mergeableTiles(a: Tile, b: Tile): { tile: Tile; horizontal: boolean } | null {
  if (a.r0 === b.r0 && a.rs === b.rs) {
    if (a.c0 + a.cs === b.c0) {
      return { tile: { c0: a.c0, r0: a.r0, cs: a.cs + b.cs, rs: a.rs }, horizontal: true };
    }
    if (b.c0 + b.cs === a.c0) {
      return { tile: { c0: b.c0, r0: a.r0, cs: a.cs + b.cs, rs: a.rs }, horizontal: true };
    }
  }
  if (a.c0 === b.c0 && a.cs === b.cs) {
    if (a.r0 + a.rs === b.r0) {
      return { tile: { c0: a.c0, r0: a.r0, cs: a.cs, rs: a.rs + b.rs }, horizontal: false };
    }
    if (b.r0 + b.rs === a.r0) {
      return { tile: { c0: a.c0, r0: b.r0, cs: a.cs, rs: a.rs + b.rs }, horizontal: false };
    }
  }
  return null;
}

function bentoBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap, aspect } = ctx;
  if (n === 1) return [R];

  // Two and three cells use explicit, well-balanced compositions.
  if (n === 2) {
    if (aspect >= 1) {
      const available = R.w - gap;
      const w1 = available * 0.75;
      return [
        { x: R.x, y: R.y, w: w1, h: R.h },
        { x: R.x + w1 + gap, y: R.y, w: available - w1, h: R.h },
      ];
    }
    const available = R.h - gap;
    const h1 = available * 0.75;
    return [
      { x: R.x, y: R.y, w: R.w, h: h1 },
      { x: R.x, y: R.y + h1 + gap, w: R.w, h: available - h1 },
    ];
  }
  if (n === 3) {
    if (aspect >= 1) {
      return boxesFromTiles(R, gap, 3, 2, [
        { c0: 0, r0: 0, cs: 2, rs: 2 },
        { c0: 2, r0: 0, cs: 1, rs: 1 },
        { c0: 2, r0: 1, cs: 1, rs: 1 },
      ]);
    }
    return boxesFromTiles(R, gap, 2, 3, [
      { c0: 0, r0: 0, cs: 2, rs: 2 },
      { c0: 0, r0: 2, cs: 1, rs: 1 },
      { c0: 1, r0: 2, cs: 1, rs: 1 },
    ]);
  }

  // Pick a unit grid that has a few spare units to merge into larger tiles.
  const maxExtra = Math.max(5, Math.floor(n * 0.72));
  const maxDim = Math.ceil(Math.sqrt(n + maxExtra)) + 2;
  let best: { C: number; Rr: number; cost: number } | null = null;
  for (let C = 2; C <= maxDim; C++) {
    for (let Rr = 2; Rr <= maxDim; Rr++) {
      const units = C * Rr;
      const extra = units - n;
      // Require at least 3 spare units so a 2x2 feature tile (or equivalent) can form.
      if (extra < 3 || extra > maxExtra) continue;
      const cw = (R.w - gap * (C - 1)) / C;
      const ch = (R.h - gap * (Rr - 1)) / Rr;
      if (cw <= 1e-6 || ch <= 1e-6) continue;
      const cost = Math.abs(Math.log(cw / ch)) + (extra / n) * 0.4;
      if (!best || cost < best.cost - 1e-12) best = { C, Rr, cost };
    }
  }
  if (!best) return gridBoxes(R, n, gap);
  const { C, Rr } = best;
  const units = C * Rr;
  let mergesLeft = units - n;

  // Choose a rectangular feature block in the top-left corner.
  let hc = 1;
  let hr = 1;
  let bestHeroScore = Infinity;
  for (let ch = 1; ch <= C; ch++) {
    for (let rh = 1; rh <= Rr; rh++) {
      const cost = ch * rh - 1;
      if (cost > mergesLeft) continue;
      if (ch === C || rh === Rr) continue; // keep the hero inside the grid, not a full band
      if (units - ch * rh < n - 1) continue; // room for one unit per remaining cell
      if (ch === 1 && rh === 1) continue;
      const areaFrac = (ch * rh) / units;
      let score = Math.abs(areaFrac - 0.34) * 4;
      if (ch === 1 || rh === 1) score += 0.5;
      score += Math.abs(Math.log(ch / rh / Math.max(aspect, 0.25))) * 0.12;
      if (aspect >= 1 && ch < rh) score += 0.04;
      if (aspect < 1 && ch > rh) score += 0.04;
      if (score < bestHeroScore - 1e-12) {
        bestHeroScore = score;
        hc = ch;
        hr = rh;
      }
    }
  }

  const tiles: Tile[] = [{ c0: 0, r0: 0, cs: hc, rs: hr }];
  for (let r = 0; r < Rr; r++) {
    for (let c = 0; c < C; c++) {
      if (c < hc && r < hr) continue;
      tiles.push({ c0: c, r0: r, cs: 1, rs: 1 });
    }
  }
  mergesLeft -= hc * hr - 1;

  // Spread remaining merges into medium dominoes (never growing the hero).
  const preferHorizontal = aspect >= 1;
  let guard = 0;
  while (mergesLeft > 0 && guard++ < 5000) {
    let bestI = -1;
    let bestJ = -1;
    let bestScore = -Infinity;
    let bestTile: Tile | null = null;
    for (let i = 1; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        const m = mergeableTiles(tiles[i]!, tiles[j]!);
        if (!m) continue;
        const ai = tiles[i]!.cs * tiles[i]!.rs;
        const aj = tiles[j]!.cs * tiles[j]!.rs;
        const area = m.tile.cs * m.tile.rs;
        let score = 0;
        if (ai === 1 && aj === 1) score += 2;
        if (area === 2) score += 1;
        if (m.horizontal === preferHorizontal) score += 0.6;
        score -= Math.max(ai, aj) * 0.35;
        if (score > bestScore + 1e-12) {
          bestScore = score;
          bestI = i;
          bestJ = j;
          bestTile = m.tile;
        }
      }
    }
    if (bestI < 0 || !bestTile) break;
    tiles.splice(bestJ, 1);
    tiles.splice(bestI, 1, bestTile);
    tiles.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0 || a.rs - b.rs || a.cs - b.cs);
    mergesLeft--;
  }
  if (tiles.length !== n) return gridBoxes(R, n, gap);
  return boxesFromTiles(R, gap, C, Rr, tiles);
}

// ---------------------------------------------------------------------------
// Preset: mosaic — recursive split of the largest tile, with small accents
// ---------------------------------------------------------------------------

function mosaicBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap } = ctx;
  if (n === 1) return [R];
  const rects: Box[] = [R];
  const ratios = [0.618, 0.382, 0.58, 0.42, 0.64, 0.36, 0.54, 0.46];
  let k = 0;
  while (rects.length < n) {
    // Normally split the largest tile…
    let targetIdx = 0;
    for (let i = 1; i < rects.length; i++) {
      if (rects[i]!.w * rects[i]!.h > rects[targetIdx]!.w * rects[targetIdx]!.h) targetIdx = i;
    }
    // …but every third cut carve a smaller tile for real size variety.
    if (k >= 2 && k % 3 === 2) {
      let minIdx = 0;
      for (let i = 1; i < rects.length; i++) {
        if (rects[i]!.w * rects[i]!.h < rects[minIdx]!.w * rects[minIdx]!.h) minIdx = i;
      }
      const minArea = rects[minIdx]!.w * rects[minIdx]!.h;
      if (minArea > R.w * R.h * 0.055) targetIdx = minIdx;
    }
    const r = rects[targetIdx]!;
    const ratio = ratios[k % ratios.length]!;
    let a: Box;
    let b: Box;
    if (r.w >= r.h) {
      const g = Math.min(gap, r.w * 0.2);
      const w1 = (r.w - g) * ratio;
      const w2 = r.w - g - w1;
      a = { x: r.x, y: r.y, w: w1, h: r.h };
      b = { x: r.x + w1 + g, y: r.y, w: w2, h: r.h };
    } else {
      const g = Math.min(gap, r.h * 0.2);
      const h1 = (r.h - g) * ratio;
      const h2 = r.h - g - h1;
      a = { x: r.x, y: r.y, w: r.w, h: h1 };
      b = { x: r.x, y: r.y + h1 + g, w: r.w, h: h2 };
    }
    rects.splice(targetIdx, 1, a, b);
    k++;
  }
  return rects;
}

// ---------------------------------------------------------------------------
// Preset: stairs — stepped cascade of bars
// ---------------------------------------------------------------------------

function stairsBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap, aspect } = ctx;
  if (n === 1) return [R];
  // Landscape/square: vertical columns anchored to the bottom, heights rising left→right.
  // Portrait: horizontal rows anchored to the left, widths rising top→bottom.
  const vertical = aspect < 1;
  const maxSteps = aspect >= 1.45 || aspect <= 0.8 ? 6 : 5;
  const steps = Math.min(n, maxSteps);
  const counts = new Array<number>(steps).fill(Math.floor(n / steps));
  const extra = n % steps;
  for (let i = 0; i < extra; i++) counts[steps - 1 - i] = counts[steps - 1 - i]! + 1;

  const MIN_FRAC = 0.36;
  const boxes: Box[] = [];
  if (!vertical) {
    const colGap = Math.min(gap, R.w / (2 * steps));
    const colW = (R.w - colGap * (steps - 1)) / steps;
    for (let i = 0; i < steps; i++) {
      const frac = MIN_FRAC + (1 - MIN_FRAC) * ((i + 1) / steps);
      const colH = R.h * frac;
      const x = R.x + i * (colW + colGap);
      const k = counts[i]!;
      const stackGap = Math.min(gap, colH / (2 * k));
      const ch = (colH - stackGap * (k - 1)) / k;
      const top = R.y + R.h - colH;
      for (let j = 0; j < k; j++) {
        boxes.push({ x, y: top + j * (ch + stackGap), w: colW, h: ch });
      }
    }
  } else {
    const rowGap = Math.min(gap, R.h / (2 * steps));
    const rowH = (R.h - rowGap * (steps - 1)) / steps;
    for (let i = 0; i < steps; i++) {
      const frac = MIN_FRAC + (1 - MIN_FRAC) * ((i + 1) / steps);
      const rowW = R.w * frac;
      const y = R.y + i * (rowH + rowGap);
      const k = counts[i]!;
      const stackGap = Math.min(gap, rowW / (2 * k));
      const cw = (rowW - stackGap * (k - 1)) / k;
      for (let j = 0; j < k; j++) {
        boxes.push({ x: R.x + j * (cw + stackGap), y, w: cw, h: rowH });
      }
    }
  }
  return boxes;
}

// ---------------------------------------------------------------------------
// Preset: cinema — wide horizontal frames of varying size
// ---------------------------------------------------------------------------

const CINEMA_ROW_WEIGHTS = [1.1, 0.86, 1.0, 0.92, 1.06, 0.88];
const CINEMA_FRAME_WEIGHTS = [1.12, 0.9, 1.02, 0.88];

function cinemaCounts(n: number, rows: number): number[] {
  const base = Math.floor(n / rows);
  const extra = n % rows;
  const counts = new Array<number>(rows).fill(base);
  for (let i = 0; i < extra; i++) {
    const idx = Math.min(rows - 1, Math.floor((i * rows) / extra));
    counts[idx] = counts[idx]! + 1;
  }
  return counts;
}

function cinemaBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap } = ctx;
  if (n === 1) return [R];
  const TARGET = 2.6; // desirable frame width/height ratio (≈ cinemascope)
  const geomAspect = R.w / R.h;
  const rowLimit = Math.min(n, Math.ceil(Math.sqrt(n)) * 2 + 6);
  let bestRows = 1;
  let bestCost = Infinity;
  let bestCounts = [n];
  for (let rows = 1; rows <= rowLimit; rows++) {
    const counts = cinemaCounts(n, rows);
    let cost = 0;
    for (let i = 0; i < rows; i++) {
      const cellAspect = (geomAspect * rows) / counts[i]!;
      cost += Math.abs(Math.log(cellAspect / TARGET));
    }
    cost /= rows;
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      bestRows = rows;
      bestCounts = counts;
    }
  }
  const rows = bestRows;
  // Uneven row heights and per-row frame widths keep the strips lively ("frames of different sizes").
  const rowGap = Math.min(gap, R.h / (2 * rows));
  const rowWeights = new Array<number>(rows);
  let sumRow = 0;
  for (let r = 0; r < rows; r++) {
    rowWeights[r] = CINEMA_ROW_WEIGHTS[r % CINEMA_ROW_WEIGHTS.length]!;
    sumRow += rowWeights[r]!;
  }
  const availH = R.h - rowGap * (rows - 1);
  const rowH: number[] = [];
  const rowY: number[] = [];
  let y = R.y;
  for (let r = 0; r < rows; r++) {
    const h = (rowWeights[r]! / sumRow) * availH;
    rowH.push(h);
    rowY.push(y);
    y += h + rowGap;
  }

  const out: Box[] = [];
  for (let r = 0; r < rows; r++) {
    const count = bestCounts[r]!;
    const colGap = Math.min(gap, R.w / (2 * count));
    const availW = R.w - colGap * (count - 1);
    const weights = new Array<number>(count);
    let sumW = 0;
    for (let c = 0; c < count; c++) {
      weights[c] = CINEMA_FRAME_WEIGHTS[(c + r) % CINEMA_FRAME_WEIGHTS.length]!;
      sumW += weights[c]!;
    }
    let x = R.x;
    for (let c = 0; c < count; c++) {
      const w = (weights[c]! / sumW) * availW;
      out.push({ x, y: rowY[r]!, w, h: rowH[r]! });
      x += w + colGap;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: strip — a single film strip of frames along the long canvas side
// ---------------------------------------------------------------------------

function stripBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap, aspect } = ctx;
  if (n === 1) return [R];
  const out: Box[] = [];
  if (aspect >= 1) {
    // Horizontal strip: portrait 9:16 frames spanning the inner width, centered vertically.
    // Leave a little air on the cross axis even for 2–3 cells so the strip never reads as a grid.
    const g = Math.min(gap, R.w / (2 * n));
    const fw = (R.w - g * (n - 1)) / n;
    const fh = Math.min(R.h * 0.88, fw / 0.5625);
    const y = R.y + (R.h - fh) / 2;
    for (let i = 0; i < n; i++) out.push({ x: R.x + i * (fw + g), y, w: fw, h: fh });
  } else {
    // Vertical strip: landscape frames stacked down the inner height, centered horizontally.
    const g = Math.min(gap, R.h / (2 * n));
    const fh = (R.h - g * (n - 1)) / n;
    const fw = Math.min(R.w * 0.88, fh * 1.6);
    const x = R.x + (R.w - fw) / 2;
    for (let i = 0; i < n; i++) out.push({ x, y: R.y + i * (fh + g), w: fw, h: fh });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: columns — asymmetric vertical stacks with rhythmically varied cards
// ---------------------------------------------------------------------------

const COLUMN_WIDTH_WEIGHTS: Record<number, number[]> = {
  2: [1.24, 0.76],
  3: [1.18, 0.86, 0.96],
  4: [1.22, 0.82, 1.06, 0.9],
};
const COLUMN_CARD_WEIGHTS = [1.16, 0.88, 1.04, 0.92, 1.1, 0.84];

function columnsBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap } = ctx;
  if (n === 1) return [R];
  const geomAspect = R.w / R.h;
  // Aim for roughly square-ish cards: cols ≈ sqrt(aspect * n), clamped to 2..4.
  const desired = Math.round(Math.sqrt(geomAspect * n * 0.9));
  const k = clamp(desired, 2, Math.min(4, n));
  const weights = COLUMN_WIDTH_WEIGHTS[k] ?? COLUMN_WIDTH_WEIGHTS[3]!;
  const sumW = weights.reduce((a, b) => a + b, 0);
  const availW = R.w - gap * (k - 1);
  const colW = weights.map((w) => (w / sumW) * availW);

  // Extras go to the narrower (right-hand) columns; every column gets at least one card.
  const base = Math.floor(n / k);
  const extra = n % k;
  const counts = new Array<number>(k).fill(base);
  for (let i = 0; i < extra; i++) counts[k - 1 - i] = counts[k - 1 - i]! + 1;

  const out: Box[] = [];
  let x = R.x;
  for (let c = 0; c < k; c++) {
    const count = counts[c]!;
    const g = Math.min(gap, R.h / (2 * count));
    const availH = R.h - g * (count - 1);
    const ws: number[] = [];
    let sum = 0;
    for (let j = 0; j < count; j++) {
      const w = COLUMN_CARD_WEIGHTS[(j + c * 2) % COLUMN_CARD_WEIGHTS.length]!;
      ws.push(w);
      sum += w;
    }
    let y = R.y;
    for (let j = 0; j < count; j++) {
      const h = (ws[j]! / sum) * availH;
      out.push({ x, y, w: colW[c]!, h });
      y += h + g;
    }
    x += colW[c]! + gap;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: tiles — equal pixel-space squares, centred block, centred last row
// ---------------------------------------------------------------------------

/** Какую долю внутреннего прямоугольника занимает блок плиток (n > 1): воздух по всем краям. */
const TILE_BLOCK_SCALE = 0.9;

function tilesBoxes(ctx: Ctx, n: number): Box[] {
  const { R, gap } = ctx;
  if (n <= 0) return [];
  // Сетка (grid) заполняет весь внутренний прямоугольник. Плитка — это отдельный
  // центрированный блок равных квадратов с воздухом по периметру, чтобы даже на
  // квадратном холсте и «ровных» количествах (4, 9) она не совпадала с сеткой.
  const scale = n > 1 ? TILE_BLOCK_SCALE : 1;
  const areaW = R.w * scale;
  const areaH = R.h * scale;
  const areaX = R.x + (R.w - areaW) / 2;
  const areaY = R.y + (R.h - areaH) / 2;
  const geomAspect = areaW / areaH;
  let best: { cols: number; rows: number; s: number; g: number } | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    // Equal gaps in both directions; shrink only for absurdly large counts.
    const g = Math.min(gap, areaW / (2 * cols), areaH / (2 * rows));
    const s = Math.min((areaW - g * (cols - 1)) / cols, (areaH - g * (rows - 1)) / rows);
    if (s <= 0) continue;
    if (!best) {
      best = { cols, rows, s, g };
      continue;
    }
    const tieCur = Math.abs(Math.log(cols / rows / geomAspect));
    const tieBest = Math.abs(Math.log(best.cols / best.rows / geomAspect));
    const bigger = s > best.s + 1e-9;
    const tie = Math.abs(s - best.s) <= 1e-9;
    const betterTie =
      tieCur < tieBest - 1e-9 || (Math.abs(tieCur - tieBest) <= 1e-9 && cols > best.cols);
    if (bigger || (tie && betterTie)) best = { cols, rows, s, g };
  }
  if (!best) return [R];
  const { cols, rows, s, g } = best;
  const blockH = rows * s + (rows - 1) * g;
  const y0 = areaY + (areaH - blockH) / 2;
  const out: Box[] = [];
  for (let r = 0; r < rows; r++) {
    const inRow = Math.min(cols, n - r * cols);
    const rowW = inRow * s + (inRow - 1) * g;
    const rx = areaX + (areaW - rowW) / 2; // every row is centred; so is the last partial one
    for (let c = 0; c < inRow; c++) {
      out.push({ x: rx + c * (s + g), y: y0 + r * (s + g), w: s, h: s });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: fan — overlapping polaroid-style cards along an arc (intentional overlap)
// ---------------------------------------------------------------------------

/**
 * Fanned cards: all the same 4:5 size, laid along a symmetric arc so neighbours overlap.
 * Landscape/square canvases fan left→right with the middle raised (left cards tilted
 * counter-clockwise, right cards clockwise); tall canvases fan top→bottom with the middle
 * bowed to the left (top cards tilted clockwise, bottom cards counter-clockwise).
 * Rotated corners are kept inside the inner rect by budgeting the rotation overhang when
 * sizing and centring the cards. Output order is z-order: outer cards come first, central
 * cards last (drawn on top).
 */
function fanLayout(ctx: Ctx, n: number): { boxes: Box[]; rotations: number[] } {
  const { R } = ctx;
  if (n === 1) return { boxes: [R], rotations: [] };
  const CARD_RATIO = 1.25; // height = 1.25 × width (4:5 portrait cards)
  // Centre-to-centre spacing as a fraction of card width: tighter as the fan grows,
  // leaving at least ~28% of each card visible next to its neighbour.
  const spacing = clamp(0.58 - 0.012 * (n - 2), 0.28, 0.58);
  const geomAspect = R.w / R.h;
  const vertical = geomAspect < 0.85;
  const maxAngle = vertical ? 16 : 22; // degrees at the outermost cards; 0 in the middle
  const rad = (maxAngle * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  // AABB overhang beyond the unrotated box for a card at maxAngle (as fractions of cw).
  const overX = (cosA - 1 + CARD_RATIO * sinA) / 2;
  const overY = (sinA + CARD_RATIO * (cosA - 1)) / 2;
  const tStep = 2 / (n - 1);
  const arcDeltaFactor = 1 - (1 - tStep) * (1 - tStep); // max adjacent offset / drop, near the ends
  // For even counts there is no card exactly at t=0, so the arc's lowest/highest point
  // is at t=±1/(n-1); account for it when placing the unrotated extents.
  const tMinSq = n % 2 === 0 ? (1 / (n - 1)) * (1 / (n - 1)) : 0;

  let cards: { t: number; rotation: number; box: Box }[];
  if (!vertical) {
    // Horizontal fan: cards fill the width (or are height-capped) and arc upward in the middle.
    const cwByWidth = R.w / ((n - 1) * spacing + cosA + CARD_RATIO * sinA);
    const cwByHeight = (0.74 * R.h) / (CARD_RATIO + 2 * 0.74 * overY);
    const cw = Math.min(cwByWidth, cwByHeight);
    const ch = cw * CARD_RATIO;
    const blockW = cw + (n - 1) * spacing * cw;
    const left = R.x + (R.w - blockW) / 2;
    const oy = cw * overY;
    const heff = R.h - 2 * oy;
    const dropMax = heff - ch;
    const dropOverlapCap = (ch * 0.85) / Math.max(arcDeltaFactor, 1e-6);
    const drop = Math.max(0, Math.min(dropMax * 0.72, dropOverlapCap));
    const vExtent = ch + drop * (1 - tMinSq);
    const top = R.y + oy + (heff - vExtent) / 2 - drop * tMinSq;
    cards = [];
    for (let i = 0; i < n; i++) {
      const t = -1 + i * tStep;
      const cx = left + cw / 2 + i * spacing * cw;
      const cy = top + ch / 2 + drop * t * t;
      cards.push({
        t,
        rotation: maxAngle * t,
        box: { x: cx - cw / 2, y: cy - ch / 2, w: cw, h: ch },
      });
    }
  } else {
    // Vertical fan: cards fill the height (or are width-capped) and bow sideways in the middle.
    const cwByHeight = R.h / (CARD_RATIO * (1 + (n - 1) * spacing) + 2 * overY);
    const cwByWidth = (0.78 * R.w) / (CARD_RATIO + 2 * 0.78 * overX);
    const cw = Math.min(cwByWidth, cwByHeight);
    const ch = cw * CARD_RATIO;
    const blockH = ch + (n - 1) * spacing * ch;
    const oy = cw * overY;
    const heff = R.h - 2 * oy;
    const top = R.y + oy + (heff - blockH) / 2;
    const ox = cw * overX;
    const weff = R.w - 2 * ox;
    const dropMax = weff - cw;
    const dropOverlapCap = (cw * 0.85) / Math.max(arcDeltaFactor, 1e-6);
    const drop = Math.max(0, Math.min(dropMax * 0.72, dropOverlapCap));
    const hExtent = cw + drop * (1 - tMinSq);
    const left = R.x + ox + (weff - hExtent) / 2 - drop * tMinSq;
    cards = [];
    for (let i = 0; i < n; i++) {
      const t = -1 + i * tStep;
      const cy = top + ch / 2 + i * spacing * ch;
      const cx = left + cw / 2 + drop * t * t;
      cards.push({
        t,
        rotation: -maxAngle * t,
        box: { x: cx - cw / 2, y: cy - ch / 2, w: cw, h: ch },
      });
    }
  }

  // Centre the visible (rotated) silhouette inside the inner rect. Sizing above already
  // guarantees that rotated corners fit inside it, so this only distributes the air evenly.
  let envMinX = Infinity;
  let envMinY = Infinity;
  let envMaxX = -Infinity;
  let envMaxY = -Infinity;
  for (const c of cards) {
    const r = (c.rotation * Math.PI) / 180;
    const cosR = Math.abs(Math.cos(r));
    const sinR = Math.abs(Math.sin(r));
    const hw = (c.box.w * cosR + c.box.h * sinR) / 2;
    const hh = (c.box.w * sinR + c.box.h * cosR) / 2;
    const cx = c.box.x + c.box.w / 2;
    const cy = c.box.y + c.box.h / 2;
    envMinX = Math.min(envMinX, cx - hw);
    envMaxX = Math.max(envMaxX, cx + hw);
    envMinY = Math.min(envMinY, cy - hh);
    envMaxY = Math.max(envMaxY, cy + hh);
  }
  const shiftX = R.x + (R.w - (envMaxX - envMinX)) / 2 - envMinX;
  const shiftY = R.y + (R.h - (envMaxY - envMinY)) / 2 - envMinY;
  for (const c of cards) {
    c.box.x += shiftX;
    c.box.y += shiftY;
  }

  // Z-order: outermost first, central cards last; on ties the right/lower card sits on top.
  cards.sort((a, b) => Math.abs(b.t) - Math.abs(a.t) || a.t - b.t);
  const roundAngle = (deg: number): number => Math.round(deg * 100) / 100;
  return {
    boxes: cards.map((c) => c.box),
    rotations: cards.map((c) => (c.t === 0 ? 0 : roundAngle(c.rotation))),
  };
}

// ---------------------------------------------------------------------------
// Preset: spotlight — one large central cell framed by symmetric rows/columns
// ---------------------------------------------------------------------------

function spotlightBoxes(ctx: Ctx, n: number): Box[] {
  const { R } = ctx;
  const gap = Math.min(ctx.gap, R.w * 0.04, R.h * 0.04);
  if (n === 1) return [R];
  const geomAspect = R.w / R.h;
  if (n === 2) {
    // Two large halves split along the longer canvas axis.
    if (geomAspect >= 1) {
      const w = (R.w - gap) / 2;
      return [
        { x: R.x, y: R.y, w, h: R.h },
        { x: R.x + w + gap, y: R.y, w, h: R.h },
      ];
    }
    const h = (R.h - gap) / 2;
    return [
      { x: R.x, y: R.y, w: R.w, h },
      { x: R.x, y: R.y + h + gap, w: R.w, h },
    ];
  }
  if (n === 3) {
    // Central feature flanked by two narrower strips along the longer canvas axis.
    const horizontal = geomAspect >= 1;
    const avail = (horizontal ? R.w : R.h) - 2 * gap;
    const a = 0.28 * avail;
    const b = 0.44 * avail;
    if (horizontal) {
      const x1 = R.x + a + gap;
      const x2 = x1 + b + gap;
      return [
        { x: R.x, y: R.y, w: a, h: R.h },
        { x: x1, y: R.y, w: b, h: R.h },
        { x: x2, y: R.y, w: a, h: R.h },
      ];
    }
    const y1 = R.y + a + gap;
    const y2 = y1 + b + gap;
    return [
      { x: R.x, y: R.y, w: R.w, h: a },
      { x: R.x, y: y1, w: R.w, h: b },
      { x: R.x, y: y2, w: R.w, h: a },
    ];
  }

  // n >= 4: one central cell + a frame of cells in top/bottom bands and left/right columns.
  const ring = n - 1;
  let topCount = 0;
  let bottomCount = 0;
  let leftCount = 0;
  let rightCount = 0;
  if (n === 4) {
    // Banner on top + two flank columns; the centre extends to the bottom edge.
    topCount = 1;
    leftCount = 1;
    rightCount = 1;
  } else {
    // Top/bottom bands always span the full width, so even on tall canvases keep them
    // populated enough (f >= 0.4) that no band cell outgrows the central feature.
    const f = clamp(geomAspect / (geomAspect + 1), 0.4, 0.72); // share of ring cells going to bands
    if (ring % 2 === 0) {
      const inBands = clamp(Math.round((ring * f) / 2) * 2, 2, ring - 2);
      topCount = bottomCount = inBands / 2;
      leftCount = rightCount = (ring - inBands) / 2;
    } else if (f >= 0.5) {
      // Wide/square: the unpaired cell goes to the top band.
      let inBands = Math.round((ring * f - 1) / 2) * 2 + 1;
      inBands = clamp(inBands, 3, ring - 2);
      topCount = (inBands + 1) / 2;
      bottomCount = (inBands - 1) / 2;
      leftCount = rightCount = (ring - inBands) / 2;
    } else {
      // Tall: the unpaired cell goes to the left column.
      let inCols = Math.round((ring - ring * f - 1) / 2) * 2 + 1;
      inCols = clamp(inCols, 3, ring - 2);
      leftCount = (inCols + 1) / 2;
      rightCount = (inCols - 1) / 2;
      topCount = bottomCount = (ring - inCols) / 2;
    }
  }

  const share = clamp(0.52 - 0.012 * Math.max(0, n - 6), 0.36, 0.52);
  let topH = 0;
  let bottomH = 0;
  let centerH: number;
  let leftW = 0;
  let rightW = 0;
  let centerW: number;
  if (n === 4) {
    topH = 0.24 * R.h;
    centerH = R.h - topH - gap;
    centerW = share * R.w;
    leftW = rightW = (R.w - centerW - 2 * gap) / 2;
  } else {
    centerH = R.h * share;
    centerW = R.w * share;
    const bandCount = (topCount > 0 ? 1 : 0) + (bottomCount > 0 ? 1 : 0);
    const bandH = (R.h - centerH - bandCount * gap) / bandCount;
    topH = topCount > 0 ? bandH : 0;
    bottomH = bottomCount > 0 ? bandH : 0;
    const colCount = (leftCount > 0 ? 1 : 0) + (rightCount > 0 ? 1 : 0);
    const colW = (R.w - centerW - colCount * gap) / colCount;
    leftW = leftCount > 0 ? colW : 0;
    rightW = rightCount > 0 ? colW : 0;
  }

  const midY = R.y + (topH > 0 ? topH + gap : 0);
  const midX = R.x + (leftW > 0 ? leftW + gap : 0);
  const innerW = R.w - leftW - rightW - (leftW > 0 ? gap : 0) - (rightW > 0 ? gap : 0);
  const out: Box[] = [];

  if (topCount > 0) {
    const g = Math.min(gap, R.w / (2 * topCount));
    const cw = (R.w - g * (topCount - 1)) / topCount;
    for (let i = 0; i < topCount; i++) out.push({ x: R.x + i * (cw + g), y: R.y, w: cw, h: topH });
  }
  if (leftCount > 0) {
    const g = Math.min(gap, centerH / (2 * leftCount));
    const ch = (centerH - g * (leftCount - 1)) / leftCount;
    for (let i = 0; i < leftCount; i++) {
      out.push({ x: R.x, y: midY + i * (ch + g), w: leftW, h: ch });
    }
  }
  out.push({ x: midX, y: midY, w: innerW, h: centerH });
  if (rightCount > 0) {
    const g = Math.min(gap, centerH / (2 * rightCount));
    const ch = (centerH - g * (rightCount - 1)) / rightCount;
    for (let i = 0; i < rightCount; i++) {
      out.push({ x: R.x + R.w - rightW, y: midY + i * (ch + g), w: rightW, h: ch });
    }
  }
  if (bottomCount > 0) {
    const g = Math.min(gap, R.w / (2 * bottomCount));
    const cw = (R.w - g * (bottomCount - 1)) / bottomCount;
    for (let i = 0; i < bottomCount; i++) {
      out.push({ x: R.x + i * (cw + g), y: R.y + R.h - bottomH, w: cw, h: bottomH });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset: organic — playful shapes on a gently irregular grid
// ---------------------------------------------------------------------------

const ORGANIC_KINDS: ShapeKind[] = [
  'ellipse',
  'arch',
  'leaf',
  'pill',
  'heart',
  'flower',
  'star',
  'blob',
];
const COL_WEIGHTS = [1.07, 0.95, 1.02, 0.94, 1.05, 0.97, 1.03, 0.93];
const ROW_WEIGHTS = [0.96, 1.06, 0.94, 1.04, 0.98, 1.05, 0.95];

function organicLayout(ctx: Ctx, n: number): { boxes: Box[]; shapes: ShapeSpec[] } {
  const { R, gap } = ctx;
  if (n === 1) return { boxes: [R], shapes: [{ kind: 'ellipse' }] };
  let g = gap;
  let pick = chooseGrid(R, n, g, 1);
  if (!pick) {
    g = Math.min(gap, Math.min(R.w, R.h) / (2 * n + 2));
    pick = chooseGrid(R, n, g, 1) ?? { cols: 1, rows: n, cost: 0 };
  }
  const { cols, rows } = pick;

  const cw = new Array<number>(cols);
  let sumC = 0;
  for (let c = 0; c < cols; c++) {
    cw[c] = COL_WEIGHTS[c % COL_WEIGHTS.length]!;
    sumC += cw[c]!;
  }
  const availW = R.w - g * (cols - 1);
  for (let c = 0; c < cols; c++) cw[c] = (cw[c]! / sumC) * availW;

  const rh = new Array<number>(rows);
  let sumR = 0;
  for (let r = 0; r < rows; r++) {
    rh[r] = ROW_WEIGHTS[r % ROW_WEIGHTS.length]!;
    sumR += rh[r]!;
  }
  const availH = R.h - g * (rows - 1);
  for (let r = 0; r < rows; r++) rh[r] = (rh[r]! / sumR) * availH;

  const colX: number[] = [];
  let curX = R.x;
  for (let c = 0; c < cols; c++) {
    colX.push(curX);
    curX += cw[c]! + g;
  }
  const rowY: number[] = [];
  let curY = R.y;
  for (let r = 0; r < rows; r++) {
    rowY.push(curY);
    curY += rh[r]! + g;
  }

  const boxes: Box[] = [];
  const shapes: ShapeSpec[] = [];
  const rowShift = cols % ORGANIC_KINDS.length === 0 ? 1 : 0;
  let index = 0;
  for (let r = 0; r < rows; r++) {
    const remaining = n - r * cols;
    const inRow = Math.min(cols, remaining);
    const flex = r === rows - 1 && inRow < cols;
    const flexW = flex ? (R.w - g * (inRow - 1)) / inRow : 0;
    for (let c = 0; c < inRow; c++) {
      const x = flex ? R.x + c * (flexW + g) : colX[c]!;
      const w = flex ? flexW : cw[c]!;
      boxes.push({ x, y: rowY[r]!, w, h: rh[r]! });
      shapes.push({ kind: ORGANIC_KINDS[(index + r * rowShift) % ORGANIC_KINDS.length]! });
      index++;
    }
  }
  return { boxes, shapes };
}

// ---------------------------------------------------------------------------
// Auto preset selection (deterministic, based on count and aspect)
// ---------------------------------------------------------------------------

function isPrime(n: number): boolean {
  if (n < 2) return false;
  for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;
  return true;
}

function isPerfectSquare(n: number): boolean {
  const r = Math.round(Math.sqrt(n));
  return r > 0 && r * r === n;
}

/**
 * Deterministic preset choice from count and aspect. Never picks `fan` (its intentional
 * overlaps are an artistic choice made by hand, not a default).
 */
function resolveAutoPreset(n: number, aspect: number): Exclude<PresetId, 'auto'> {
  if (n <= 2) return 'hero';
  if (n <= 4) return 'bento';
  if (n <= 6) return aspect >= 1.5 ? 'bento' : 'mosaic';
  if (isPrime(n)) return aspect >= 1.45 && n >= 11 ? 'stairs' : 'grid';
  // Ultra-wide canvases: a few frames look best in a spotlight for small counts, cinema for many.
  if (aspect >= 2.05) return n <= 10 ? 'spotlight' : 'cinema';
  if (aspect >= 1.45) return 'cinema';
  if (aspect <= 0.8) {
    if (n % 3 === 0) return n >= 15 ? 'columns' : 'bento';
    return 'mosaic';
  }
  // Square-ish canvases.
  if (isPerfectSquare(n) && n >= 16) return 'tiles';
  if (n % 4 === 0) return 'bento';
  if (n === 10 || n === 14) return 'columns';
  return 'mosaic';
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function nextCellId(used: Set<ID>): ID {
  for (let i = 0; i < 64; i++) {
    const id = uid('cell');
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  let id = uid('cell');
  let k = 0;
  while (used.has(id)) {
    id = `${uid('cell')}_${k++}`;
  }
  used.add(id);
  return id;
}

function toCells(
  boxes: Box[],
  ctx: Ctx,
  shapeFor: (index: number) => ShapeSpec,
  rotationFor?: (index: number) => number | undefined,
): CellLayout[] {
  const used = new Set<ID>();
  const out: CellLayout[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const x = clamp(b.x / ctx.W, 0, 1);
    const y = clamp(b.y / ctx.H, 0, 1);
    const w = Math.max(0, Math.min(b.w / ctx.W, 1 - x));
    const h = Math.max(0, Math.min(b.h / ctx.H, 1 - y));
    const rotation = rotationFor ? rotationFor(i) : undefined;
    out.push({
      cellId: nextCellId(used),
      x,
      y,
      w,
      h,
      shape: cloneShape(shapeFor(i)),
      opacity: 1,
      ...(rotation !== undefined && Number.isFinite(rotation) ? { rotation } : {}),
    });
  }
  return out;
}

/**
 * Generates a fresh layout for `presetId`.
 * - `count` is clamped to >= 1.
 * - `aspect` is canvas width / height.
 * - Cells are normalized to 0..1, stay inside the canvas, do not overlap (bounding boxes),
 *   and use visually uniform gaps/margins (fractions of the shorter canvas side).
 */
export function generateLayout(
  presetId: PresetId,
  count: number,
  aspect: number,
  opts?: { gap?: number; margin?: number },
): CellLayout[] {
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  const ctx = makeCtx(aspect, opts);
  const resolved: Exclude<PresetId, 'auto'> =
    presetId === 'auto' ? resolveAutoPreset(n, ctx.aspect) : presetId;

  if (resolved === 'organic') {
    const { boxes, shapes } = organicLayout(ctx, n);
    return toCells(boxes, ctx, (i) => shapes[i] ?? { kind: 'ellipse' });
  }
  if (resolved === 'fan') {
    // Fan is the only preset that sets rotation (cards spread out like a hand fan).
    const { boxes, rotations } = fanLayout(ctx, n);
    return toCells(
      boxes,
      ctx,
      () => ({ kind: 'round', radius: 0.055 }),
      (i) => rotations[i],
    );
  }

  let boxes: Box[];
  let shape: ShapeSpec;
  switch (resolved) {
    case 'grid':
      boxes = gridBoxes(ctx.R, n, ctx.gap);
      shape = { kind: 'round', radius: 0.055 };
      break;
    case 'bento':
      boxes = bentoBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.058 };
      break;
    case 'hero':
      boxes = heroBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.055 };
      break;
    case 'mosaic':
      boxes = mosaicBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.05 };
      break;
    case 'stairs':
      boxes = stairsBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.055 };
      break;
    case 'cinema':
      boxes = cinemaBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.036 };
      break;
    case 'strip':
      boxes = stripBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.036 };
      break;
    case 'columns':
      boxes = columnsBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.055 };
      break;
    case 'tiles':
      boxes = tilesBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.055 };
      break;
    case 'spotlight':
      boxes = spotlightBoxes(ctx, n);
      shape = { kind: 'round', radius: 0.055 };
      break;
    default:
      boxes = gridBoxes(ctx.R, n, ctx.gap);
      shape = { kind: 'round', radius: 0.055 };
  }
  return toCells(boxes, ctx, () => shape);
}

function pxDims(aspect: number): { W: number; H: number } {
  const a = normAspect(aspect);
  return a >= 1 ? { W: a, H: 1 } : { W: 1, H: 1 / a };
}

/**
 * Splits the preferred (or largest) cell along its longer pixel side into two cells.
 * The original cell keeps its id, media and z-position; the new cell is appended on top.
 * `aspect` is the canvas width / height and is used to compare physical cell sides.
 * Returns a new array; the input is not mutated.
 */
export function addCellToLayout(
  cells: CellLayout[],
  newCellId: string,
  preferredCellId?: string,
  aspect = 1,
): CellLayout[] {
  const { W, H } = pxDims(aspect);
  if (cells.length === 0) {
    const m = BASE_MARGIN;
    return [
      {
        cellId: newCellId,
        x: m / W,
        y: m / H,
        w: 1 - (2 * m) / W,
        h: 1 - (2 * m) / H,
        shape: { kind: 'round', radius: 0.055 },
        opacity: 1,
      },
    ];
  }

  let targetIdx = -1;
  if (preferredCellId !== undefined) {
    targetIdx = cells.findIndex((c) => c.cellId === preferredCellId);
  }
  if (targetIdx < 0) {
    // Largest pixel area; w*h is proportional to pixel area for a fixed canvas.
    let bestArea = -Infinity;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!;
      const area = Math.max(0, c.w) * Math.max(0, c.h);
      if (area > bestArea) {
        bestArea = area;
        targetIdx = i;
      }
    }
  }
  const target = cells[targetIdx]!;
  const pxW = Math.max(0, target.w) * W;
  const pxH = Math.max(0, target.h) * H;

  let first: CellLayout;
  let second: CellLayout;
  if (pxW >= pxH) {
    // Cut across the longer (horizontal) dimension → two side-by-side cells.
    const gapPx = Math.min(BASE_GAP, pxW * 0.25);
    const gx = gapPx / W;
    const avail = Math.max(0, target.w - gx);
    const half = avail / 2;
    first = { ...target, shape: cloneShape(target.shape), x: target.x, w: half };
    second = {
      cellId: newCellId,
      x: target.x + half + gx,
      y: target.y,
      w: half,
      h: target.h,
      shape: cloneShape(target.shape),
      opacity: target.opacity,
    };
  } else {
    const gapPx = Math.min(BASE_GAP, pxH * 0.25);
    const gy = gapPx / H;
    const avail = Math.max(0, target.h - gy);
    const half = avail / 2;
    first = { ...target, shape: cloneShape(target.shape), y: target.y, h: half };
    second = {
      cellId: newCellId,
      x: target.x,
      y: target.y + half + gy,
      w: target.w,
      h: half,
      shape: cloneShape(target.shape),
      opacity: target.opacity,
    };
  }

  const out: CellLayout[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (i === targetIdx) {
      out.push(first);
    } else {
      const c = cells[i]!;
      out.push({ ...c, shape: cloneShape(c.shape) });
    }
  }
  out.push(second);
  return out;
}

/**
 * Removes the given cell (or the last one when `cellId` is omitted) without reflowing
 * the remaining cells — the freed area simply stays empty. Never mutates the input;
 * returns a copy when the cell is not found.
 */
export function removeCellFromLayout(cells: CellLayout[], cellId?: string, aspect = 1): CellLayout[] {
  void aspect;
  const copy = (): CellLayout[] => cells.map((c) => ({ ...c, shape: cloneShape(c.shape) }));
  if (cells.length === 0) return [];
  let idx = cells.length - 1;
  if (cellId !== undefined) {
    const found = cells.findIndex((c) => c.cellId === cellId);
    if (found < 0) return copy();
    idx = found;
  }
  const out: CellLayout[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (i === idx) continue;
    const c = cells[i]!;
    out.push({ ...c, shape: cloneShape(c.shape) });
  }
  return out;
}
