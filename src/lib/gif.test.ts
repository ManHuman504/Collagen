import { describe, expect, it } from 'vitest';
import { gifFrameIndexAt, isGifAsset, type GifAnimation } from './gif';

const anim = (delaysMs: number[]): GifAnimation => ({
  width: 10,
  height: 10,
  frames: delaysMs.map(() => ({}) as HTMLCanvasElement),
  delaysMs,
  totalMs: delaysMs.reduce((a, b) => a + b, 0),
});

describe('gif helpers', () => {
  it('detects GIF assets by mime or file name', () => {
    expect(isGifAsset({ kind: 'image', name: 'cat.gif', mime: 'image/gif' })).toBe(true);
    expect(isGifAsset({ kind: 'image', name: 'CAT.GIF' })).toBe(true);
    expect(isGifAsset({ kind: 'image', name: 'photo.jpg', mime: 'image/jpeg' })).toBe(false);
    expect(isGifAsset({ kind: 'video', name: 'clip.gif' })).toBe(false);
  });

  it('picks frames by time and loops around the cycle', () => {
    const a = anim([100, 200, 300]);
    expect(gifFrameIndexAt(a, 0)).toBe(0);
    expect(gifFrameIndexAt(a, 99)).toBe(0);
    expect(gifFrameIndexAt(a, 100)).toBe(1);
    expect(gifFrameIndexAt(a, 299)).toBe(1);
    expect(gifFrameIndexAt(a, 300)).toBe(2);
    expect(gifFrameIndexAt(a, 599)).toBe(2);
    // 600 ms = full cycle → back to the first frame
    expect(gifFrameIndexAt(a, 600)).toBe(0);
    expect(gifFrameIndexAt(a, 725)).toBe(1);
    // negative times still wrap safely
    expect(gifFrameIndexAt(a, -1)).toBe(2);
  });

  it('always returns frame 0 for a single-frame GIF', () => {
    const still = anim([100]);
    expect(gifFrameIndexAt(still, 0)).toBe(0);
    expect(gifFrameIndexAt(still, 5000)).toBe(0);
  });
});
