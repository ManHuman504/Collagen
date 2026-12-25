import type { ShapeKind, ShapeSpec } from './types';

export interface ShapeOption {
  id: string;
  kind: ShapeKind;
  shape: ShapeSpec;
  labelKey: string;
}

/**
 * Shape choices offered in the UI (non-custom shapes), in display order.
 * `round` uses a modest radius so tiles read as rounded cards rather than pills.
 */
export const SHAPE_OPTIONS: ShapeOption[] = [
  { id: 'rect', kind: 'rect', shape: { kind: 'rect' }, labelKey: 'shape.rect' },
  { id: 'round', kind: 'round', shape: { kind: 'round', radius: 0.055 }, labelKey: 'shape.round' },
  { id: 'ellipse', kind: 'ellipse', shape: { kind: 'ellipse' }, labelKey: 'shape.ellipse' },
  { id: 'pill', kind: 'pill', shape: { kind: 'pill' }, labelKey: 'shape.pill' },
  { id: 'arch', kind: 'arch', shape: { kind: 'arch' }, labelKey: 'shape.arch' },
  { id: 'heart', kind: 'heart', shape: { kind: 'heart' }, labelKey: 'shape.heart' },
  { id: 'star', kind: 'star', shape: { kind: 'star' }, labelKey: 'shape.star' },
  { id: 'blob', kind: 'blob', shape: { kind: 'blob' }, labelKey: 'shape.blob' },
  { id: 'diamond', kind: 'diamond', shape: { kind: 'diamond' }, labelKey: 'shape.diamond' },
  { id: 'hexagon', kind: 'hexagon', shape: { kind: 'hexagon' }, labelKey: 'shape.hexagon' },
  { id: 'triangle', kind: 'triangle', shape: { kind: 'triangle' }, labelKey: 'shape.triangle' },
  { id: 'leaf', kind: 'leaf', shape: { kind: 'leaf' }, labelKey: 'shape.leaf' },
  { id: 'flower', kind: 'flower', shape: { kind: 'flower' }, labelKey: 'shape.flower' },
];

export interface BuiltinShapePath {
  /** SVG path data in the shape's viewBox coordinate system. */
  d: string;
  /** [minX, minY, width, height]; always 0 0 100 100 for built-ins. */
  viewBox: [number, number, number, number];
}

const VB100: [number, number, number, number] = [0, 0, 100, 100];

/**
 * Fill-ready contours for shapes that cannot be expressed as a plain CSS/SVG primitive.
 * All paths are closed, simple (non self-intersecting) and live in a 100x100 viewBox.
 */
export const BUILTIN_SHAPE_PATHS: Partial<Record<ShapeKind, BuiltinShapePath>> = {
  // Round-topped doorway: semicircle on top of straight sides.
  arch: {
    d: 'M 0 100 L 0 50 A 50 50 0 0 1 100 50 L 100 100 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Classic symmetrical heart with a soft top dip and pointed bottom.
  heart: {
    d:
      'M 50 95.74 C 30.38 76.12 3.13 56.5 3.13 32.44 C 3.13 16.19 16.19 5.3 32.44 5.3 ' +
      'C 41.28 5.3 47.28 10.2 50 17.85 C 52.72 10.2 58.72 5.3 67.44 5.3 ' +
      'C 83.81 5.3 96.87 16.19 96.87 32.44 C 96.87 56.5 69.62 76.12 50 95.74 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Five-pointed star: outer radius 46, inner radius 20, centre (50, 53).
  star: {
    d:
      'M 50 7 L 61.76 36.82 L 93.75 38.79 L 69.02 59.18 L 77.04 90.21 ' +
      'L 50 73 L 22.96 90.21 L 30.98 59.18 L 6.25 38.79 L 38.24 36.82 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Expressive asymmetric pebble: a heavy lower-right belly, a crest on top
  // and a soft "bite" (concave notch) on the upper-left side. Closed Catmull-Rom spline.
  blob: {
    d:
      'M 56 4 C 63 2.5 70 6.33 76 10 C 82 13.67 88.5 19.67 92 26 ' +
      'C 95.5 32.33 97.17 40.33 97 48 C 96.83 55.67 94.5 65.17 91 72 ' +
      'C 87.5 78.83 82.17 84.83 76 89 C 69.83 93.17 61.5 96.33 54 97 ' +
      'C 46.5 97.67 37.83 96 31 93 C 24.17 90 17.33 84.83 13 79 ' +
      'C 8.67 73.17 5.33 65 5 58 C 4.67 51 7.67 41.17 11 37 ' +
      'C 14.33 32.83 21.17 36 25 33 C 28.83 30 28.83 23.83 34 19 ' +
      'C 39.17 14.17 49 5.5 56 4 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Rhombus with vertices on the edge midpoints.
  diamond: {
    d: 'M 50 3 L 97 50 L 50 97 L 3 50 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Regular hexagon, flat top/bottom, pointy left/right (circumradius 48, centre 50,50).
  hexagon: {
    d: 'M 98 50 L 74 8.43 L 26 8.43 L 2 50 L 26 91.57 L 74 91.57 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Upright triangle with generously rounded corners (quadratic corners, flat base).
  triangle: {
    d:
      'M 56.36 12.47 L 93.18 84.64 Q 100 98 85 98 L 15 98 Q 0 98 6.82 84.64 ' +
      'L 43.64 12.47 Q 50 0 56.36 12.47 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Leaf: two bulging arcs meeting at pointed top and bottom tips.
  leaf: {
    d: 'M 50 3 C 95 24 95 76 50 97 C 5 76 5 24 50 3 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
  // Five-petal flower (smooth polar rose sampled into a closed Catmull-Rom spline).
  flower: {
    d:
      'M 50 4.5 C 52.32 4.5 55.1 6.27 56.96 8.56 C 58.81 10.86 60.2 15.02 61.12 18.26 ' +
      'C 62.05 21.5 61.99 25.51 62.49 27.98 C 62.99 30.45 62.95 32.24 64.11 33.08 ' +
      'C 65.27 33.93 66.95 33.33 69.46 33.04 C 71.96 32.75 75.76 31.46 79.12 31.34 ' +
      'C 82.49 31.22 86.88 31.25 89.64 32.3 C 92.39 33.36 94.93 35.46 95.65 37.67 ' +
      'C 96.37 39.87 95.55 43.07 93.94 45.54 C 92.33 48.01 88.79 50.62 86 52.5 ' +
      'C 83.21 54.38 79.37 55.57 77.18 56.8 C 74.98 58.04 73.27 58.55 72.83 59.92 ' +
      'C 72.38 61.28 73.47 62.7 74.52 64.99 C 75.57 67.28 77.97 70.5 79.12 73.66 ' +
      'C 80.28 76.82 81.61 81.01 81.46 83.96 C 81.3 86.9 80.09 89.97 78.21 91.33 ' +
      'C 76.34 92.7 73.04 92.9 70.2 92.14 C 67.35 91.37 63.77 88.81 61.12 86.74 ' +
      'C 58.48 84.66 56.16 81.38 54.3 79.68 C 52.45 77.97 51.43 76.5 50 76.5 ' +
      'C 48.57 76.5 47.55 77.97 45.7 79.68 C 43.84 81.38 41.52 84.66 38.88 86.74 ' +
      'C 36.23 88.81 32.65 91.37 29.8 92.14 C 26.96 92.9 23.66 92.7 21.79 91.33 ' +
      'C 19.91 89.97 18.7 86.9 18.54 83.96 C 18.39 81.01 19.72 76.82 20.88 73.66 ' +
      'C 22.03 70.5 24.43 67.28 25.48 64.99 C 26.53 62.7 27.62 61.28 27.17 59.92 ' +
      'C 26.73 58.55 25.02 58.04 22.82 56.8 C 20.63 55.57 16.79 54.38 14 52.5 ' +
      'C 11.21 50.62 7.67 48.01 6.06 45.54 C 4.45 43.07 3.63 39.87 4.35 37.67 ' +
      'C 5.07 35.46 7.61 33.36 10.36 32.3 C 13.12 31.25 17.51 31.22 20.88 31.34 ' +
      'C 24.24 31.46 28.04 32.75 30.54 33.04 C 33.05 33.33 34.73 33.93 35.89 33.08 ' +
      'C 37.05 32.24 37.01 30.45 37.51 27.98 C 38.01 25.51 37.95 21.5 38.88 18.26 ' +
      'C 39.8 15.02 41.19 10.86 43.04 8.56 C 44.9 6.27 47.68 4.5 50 4.5 Z',
    viewBox: [...VB100] as [number, number, number, number],
  },
};

function parseViewBox(value: string): [number, number, number, number] | null {
  const parts = value.trim().split(/[\s,]+/).filter((p) => p.length > 0).map(Number);
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) return null;
  const [x, y, w, h] = parts;
  if (w <= 0 || h <= 0) return null;
  return [x, y, w, h];
}

/** Reads a leading CSS-like length (e.g. "240", "240px") and keeps positive values only. */
function parseLength(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(value);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Extracts a mask shape from arbitrary user SVG markup without using the DOM:
 * viewBox (falling back to width/height, then 0 0 100 100) and every `<path d="...">`
 * concatenated into a single custom path. Transforms and other primitives are ignored.
 * Throws a descriptive Error when the markup contains no usable path.
 */
export function parseSvgMask(svgText: string): ShapeSpec {
  if (typeof svgText !== 'string' || svgText.trim() === '') {
    throw new Error('parseSvgMask: empty SVG input');
  }
  const text = svgText.replace(/<!--[\s\S]*?-->/g, '');

  let viewBox: [number, number, number, number] | null = null;
  const vbMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(text);
  if (vbMatch) viewBox = parseViewBox(vbMatch[1] ?? vbMatch[2] ?? '');

  if (!viewBox) {
    const svgOpen = /<svg\b[^>]*>/i.exec(text);
    const svgTag = svgOpen ? svgOpen[0] : text;
    const wm = /\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgTag);
    const hm = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgTag);
    const w = parseLength(wm?.[1] ?? wm?.[2]);
    const h = parseLength(hm?.[1] ?? hm?.[2]);
    if (w !== null && h !== null) viewBox = [0, 0, w, h];
  }
  if (!viewBox) viewBox = [0, 0, 100, 100];

  const parts: string[] = [];
  const tagRe = /<path\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRe.exec(text)) !== null) {
    const attrs = tagMatch[1] ?? '';
    const dMatch = /\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    if (!dMatch) continue;
    const d = (dMatch[1] ?? dMatch[2] ?? '').replace(/\s+/g, ' ').trim();
    if (d) parts.push(d);
  }

  if (parts.length === 0) {
    throw new Error('parseSvgMask: no <path d="..."> elements found in the SVG');
  }

  return { kind: 'custom', path: parts.join(' '), viewBox };
}
