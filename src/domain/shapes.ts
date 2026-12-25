import type { ShapeKind, ShapeSpec } from './types';

export interface ShapeOption {
  id: string;
  kind: ShapeKind;
  shape: ShapeSpec;
  labelKey: string;
}

/**
 * Shape choices offered in the UI (non-custom shapes).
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
  // Soft organic pebble/drop built from a closed Catmull-Rom spline.
  blob: {
    d:
      'M 50 5 C 58 5.33 69.5 6.67 77 12 C 84.5 17.33 92.5 28.17 95 37 ' +
      'C 97.5 45.83 95.83 56.17 92 65 C 88.17 73.83 79.67 85 72 90 ' +
      'C 64.33 95 54.67 96.17 46 95 C 37.33 93.83 26.83 89.33 20 83 ' +
      'C 13.17 76.67 6.5 66.33 5 57 C 3.5 47.67 7 34.83 11 27 ' +
      'C 15 19.17 22.5 13.67 29 10 C 35.5 6.33 42 4.67 50 5 Z',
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
