import type { LayoutKey, SceneFrame, SceneCell } from '../domain/types';

/** Returns the rectangle of the collage canvas inside the output frame (contain). */
export function getCanvasRect(
  frameW: number,
  frameH: number,
  frameAspect: number,
  canvasAspect: number,
): { x: number; y: number; w: number; h: number } {
  const fa = frameAspect > 0.01 ? frameAspect : frameW / Math.max(1, frameH);
  const ca = canvasAspect > 0.01 ? canvasAspect : fa;
  let cw: number;
  let ch: number;
  if (ca > fa) {
    cw = frameW;
    ch = frameW / ca;
  } else {
    ch = frameH;
    cw = frameH * ca;
  }
  return { x: (frameW - cw) / 2, y: (frameH - ch) / 2, w: cw, h: ch };
}

export function cellToFrameRect(
  cell: Pick<SceneCell, 'x' | 'y' | 'w' | 'h'>,
  frameW: number,
  frameH: number,
  frameAspect: number,
  canvasAspect: number,
) {
  const c = getCanvasRect(frameW, frameH, frameAspect, canvasAspect);
  return {
    x: c.x + cell.x * c.w,
    y: c.y + cell.y * c.h,
    w: cell.w * c.w,
    h: cell.h * c.h,
  };
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function isKeyAt(key: LayoutKey, time: number, eps = 0.01): boolean {
  return Math.abs(key.time - time) <= eps;
}

export function sceneHasCell(scene: SceneFrame, cellId: string | null): boolean {
  if (!cellId) return false;
  return scene.cells.some((c) => c.cellId === cellId);
}

export function cleanNumber(n: number, digits = 2): string {
  return String(Math.round(n * 10 ** digits) / 10 ** digits);
}
