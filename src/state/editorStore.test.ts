import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateCrop, evaluateScene, findKeyAt } from '../domain';
import { useEditorStore } from './editorStore';

const store = () => useEditorStore.getState();
const reset = () => store().resetProject(1, true);

describe('editor store', () => {
  beforeEach(() => {
    reset();
  });

  it('auto-layouts imported media into preset cells and keeps media mapping', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    const p = store().project;
    expect(p.layoutKeys[0].cells).toHaveLength(6);
    expect(p.layoutManual).toBe(false);
    const scene = evaluateScene(p, 0);
    expect(scene.cells.map((c) => c.mediaId)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    expect(Object.keys(p.cells)).toHaveLength(6);
  });

  it('applies presets with their shapes and preserves media when count changes', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    store().applyPreset('organic');
    let p = store().project;
    expect(p.presetId).toBe('organic');
    expect(p.layoutManual).toBe(false);
    expect(p.layoutKeys[0].cells).toHaveLength(6);
    expect(p.layoutKeys[0].cells.some((c) => c.shape.kind !== 'round')).toBe(true);

    store().setCellCount(9);
    p = store().project;
    expect(p.layoutKeys[0].cells).toHaveLength(9);
    expect(Object.keys(p.cells)).toHaveLength(9);
    for (let i = 0; i < 6; i += 1) {
      const id = p.layoutKeys[0].cells[i].cellId;
      expect(p.cells[id].mediaId).toBe(`m${i + 1}`);
    }
    for (let i = 6; i < 9; i += 1) {
      const id = p.layoutKeys[0].cells[i].cellId;
      expect(p.cells[id].mediaId).toBeNull();
    }
  });

  it('supports manual edits and count changes without resetting custom geometry', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3', 'm4']);
    const firstId = store().project.layoutKeys[0].cells[0].cellId;
    store().beginTransaction();
    store().updateCellRectLive(firstId, { x: 0.1, y: 0.1, w: 0.3, h: 0.3 });
    store().updateCellRectLive(firstId, { x: 0.15, y: 0.12, w: 0.3, h: 0.3 });
    store().endTransaction();
    expect(store().project.layoutManual).toBe(true);
    expect(store().project.layoutKeys[0].cells[0].x).toBe(0.15);

    store().setCellCount(5);
    const p = store().project;
    expect(p.layoutKeys[0].cells).toHaveLength(5);
    expect(p.layoutKeys[0].cells[0].x).toBeCloseTo(0.15, 5);
    expect(p.layoutManual).toBe(true);

    store().undo();
    expect(store().project.layoutKeys[0].cells).toHaveLength(4);
  });

  it('sets fill mode as a media key at playhead in Motion and directly in Still', () => {
    store().autoLayoutWithMedia(['m1']);
    const cellId = store().project.layoutKeys[0].cells[0].cellId;

    store().setMode('motion');
    store().setPlayhead(2);
    store().setCellFillMode(cellId, 'contain');
    const keys = store().project.mediaKeys[cellId] ?? [];
    expect(keys).toHaveLength(2);
    expect(evaluateCrop(store().project, cellId, 0).mode).toBe('cover');
    expect(evaluateCrop(store().project, cellId, 2).mode).toBe('contain');
    // Undo убирает ключ заполнения.
    store().undo();
    expect((store().project.mediaKeys[cellId] ?? []).length).toBe(0);

    store().setMode('still');
    store().setCellFillMode(cellId, 'stretch');
    expect(evaluateCrop(store().project, cellId, 0).mode).toBe('stretch');
    expect(store().project.cells[cellId].crop.mode).toBe('stretch');
  });

  it('auto-keys layout changes at a non-key time in motion mode', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3', 'm4']);
    store().setMode('motion');
    store().setPlayhead(2);
    store().setCellCount(6);

    let p = store().project;
    expect(p.layoutKeys).toHaveLength(2);
    const k2 = findKeyAt(p.layoutKeys, 2, 0.02);
    expect(k2).toBeTruthy();
    expect(k2!.cells).toHaveLength(6);
    expect(evaluateScene(p, 0).cells).toHaveLength(4);
    expect(evaluateScene(p, 2).cells).toHaveLength(6);
    const mid = evaluateScene(p, 1);
    expect(mid.cells.length).toBeGreaterThanOrEqual(4);
    const appearing = mid.cells.filter((c) => c.opacity < 0.999);
    expect(appearing.length).toBeGreaterThan(0);

    store().undo();
    p = store().project;
    expect(p.layoutKeys).toHaveLength(1);
    expect(evaluateScene(p, 2).cells).toHaveLength(4);

    store().redo();
    expect(store().project.layoutKeys).toHaveLength(2);
  });

  it('materializes layout keys at exact times and stores easing/transition per segment', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3']);
    store().setMode('motion');
    store().setPlayhead(2);
    store().addLayoutKey();
    const key2 = findKeyAt(store().project.layoutKeys, 2, 0.02)!;
    expect(key2).toBeTruthy();
    store().setLayoutKeyMeta(key2.id, { easing: 'spring', transition: 'pop' });
    expect(findKeyAt(store().project.layoutKeys, 2, 0.02)!.easing).toBe('spring');
    expect(findKeyAt(store().project.layoutKeys, 2, 0.02)!.transition).toBe('pop');

    store().removeLayoutKey(key2.id);
    expect(store().project.layoutKeys).toHaveLength(1);
    store().undo();
    expect(store().project.layoutKeys).toHaveLength(2);
  });

  it('creates crop keyframes from base crop at time 0 to the edited time', () => {
    store().autoLayoutWithMedia(['m1', 'm2']);
    const id = store().project.layoutKeys[0].cells[0].cellId;
    store().setMode('motion');
    store().setPlayhead(2);
    store().beginTransaction();
    store().updateCropLive(id, { zoom: 1.5, offsetX: 0.1, offsetY: -0.1 });
    store().endTransaction();

    const p = store().project;
    expect(p.mediaKeys[id]).toHaveLength(2);
    expect(evaluateCrop(p, id, 0).zoom).toBeCloseTo(1, 5);
    expect(evaluateCrop(p, id, 2).zoom).toBeCloseTo(1.5, 5);
    expect(evaluateCrop(p, id, 2).offsetX).toBeCloseTo(0.1, 5);
    const mid = evaluateCrop(p, id, 1).zoom;
    expect(mid).toBeGreaterThan(1.0);
    expect(mid).toBeLessThan(1.5);

    store().undo();
    expect(store().project.mediaKeys[id]).toBeUndefined();
    expect(evaluateCrop(store().project, id, 2).zoom).toBeCloseTo(1, 5);
  });

  it('clamps duration so the last keyframe cannot be cut off', () => {
    store().autoLayoutWithMedia(['m1', 'm2']);
    store().setMode('motion');
    store().setPlayhead(4);
    store().addLayoutKey();
    expect(store().project.duration).toBe(6);
    store().setDuration(2);
    expect(store().project.duration).toBe(4);
    store().setDurationLive(10);
    expect(store().project.duration).toBe(10);
  });

  it('deletes cells across keys and restores them with undo', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3']);
    const id = store().project.layoutKeys[0].cells[1].cellId;
    store().deleteCell(id);
    expect(store().project.layoutKeys[0].cells).toHaveLength(2);
    expect(store().project.cells[id]).toBeUndefined();
    store().undo();
    expect(store().project.layoutKeys[0].cells).toHaveLength(3);
    expect(store().project.cells[id].mediaId).toBe('m2');
  });

  it('keeps the output frame fixed in motion while canvas format is keyed', () => {
    store().autoLayoutWithMedia(['m1', 'm2', 'm3', 'm4']);
    store().setFrameAspect(16 / 9);
    store().setMode('motion');
    store().setPlayhead(3);
    store().setFrameAspect(16 / 9);
    store().setCanvasAspect(1);
    const p = store().project;
    expect(p.frameAspect).toBeCloseTo(16 / 9, 4);
    expect(p.layoutKeys[0].canvasAspect).toBeCloseTo(16 / 9, 4);
    expect(p.layoutKeys[0].cells).toHaveLength(4);
    const key3 = findKeyAt(p.layoutKeys, 3, 0.02);
    expect(key3).toBeTruthy();
    expect(key3!.canvasAspect).toBe(1);
    const mid = evaluateScene(p, 1.5);
    expect(mid.canvasAspect).toBeGreaterThan(1);
    expect(mid.canvasAspect).toBeLessThan(16 / 9);
    expect(mid.cells).toHaveLength(4);
  });
});
