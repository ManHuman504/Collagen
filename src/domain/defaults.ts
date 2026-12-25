import type { CropState, ShapeSpec } from './types';

export const DEFAULT_CROP: CropState = { zoom: 1, offsetX: 0, offsetY: 0, mode: 'cover' };
export const DEFAULT_SHAPE: ShapeSpec = { kind: 'round', radius: 0.055 };
export const DEFAULT_BACKGROUND = '#f2efe8';
export const DEFAULT_FRAME_ASPECT = 1;
export const DEFAULT_DURATION = 6;
export const MIN_DURATION = 1;
export const MAX_DURATION = 60;

export const ASPECT_PRESETS: { id: string; w: number; h: number; labelKey: string }[] = [
  { id: 'square', w: 1, h: 1, labelKey: 'aspect.square' },
  { id: 'portrait', w: 4, h: 5, labelKey: 'aspect.portrait' },
  { id: 'story', w: 9, h: 16, labelKey: 'aspect.story' },
  { id: 'threeFour', w: 3, h: 4, labelKey: 'aspect.threeFour' },
  { id: 'twoThree', w: 2, h: 3, labelKey: 'aspect.twoThree' },
  { id: 'fiveFour', w: 5, h: 4, labelKey: 'aspect.fiveFour' },
  { id: 'fourThree', w: 4, h: 3, labelKey: 'aspect.fourThree' },
  { id: 'landscape', w: 3, h: 2, labelKey: 'aspect.landscape' },
  { id: 'sixteenTen', w: 16, h: 10, labelKey: 'aspect.sixteenTen' },
  { id: 'wide', w: 16, h: 9, labelKey: 'aspect.wide' },
  { id: 'twoOne', w: 2, h: 1, labelKey: 'aspect.twoOne' },
  { id: 'cinema', w: 21, h: 9, labelKey: 'aspect.cinema' },
];

export function uid(prefix = 'id'): string {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

export function aspectLabel(aspect: number): string {
  const preset = ASPECT_PRESETS.find((p) => Math.abs(p.w / p.h - aspect) < 0.015);
  if (preset) return `${preset.w}:${preset.h}`;
  return `${aspect.toFixed(2)}:1`;
}
