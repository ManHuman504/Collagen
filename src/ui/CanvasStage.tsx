import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crop,
  ImagePlus,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Project, SceneCell } from '../domain/types';
import { evaluateCrop, evaluateScene } from '../domain';
import { renderScene } from '../render/renderScene';
import { useEditorStore } from '../state/editorStore';
import { useT } from '../i18n';
import { clamp, getCanvasRect } from '../lib/geometry';
import { importAndPlaceFiles } from '../lib/importFlow';

type Handle = 'nw' | 'ne' | 'sw' | 'se';
const MIN_CELL = 0.04;

interface RectNorm {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CellLayoutDisplay {
  cell: SceneCell;
  rect: { x: number; y: number; w: number; h: number };
  hasMedia: boolean;
}

function snapMove(
  rect: RectNorm,
  others: SceneCell[],
  thX: number,
  thY: number,
): { rect: RectNorm; guides: { v: number[]; h: number[] } } {
  const xLines = [0, 0.5, 1];
  const yLines = [0, 0.5, 1];
  for (const o of others) {
    xLines.push(o.x, o.x + o.w / 2, o.x + o.w);
    yLines.push(o.y, o.y + o.h / 2, o.y + o.h);
  }
  const movingX = [rect.x, rect.x + rect.w / 2, rect.x + rect.w];
  const movingY = [rect.y, rect.y + rect.h / 2, rect.y + rect.h];
  let bestX: { d: number; line: number } | null = null;
  for (const m of movingX) {
    for (const line of xLines) {
      const d = line - m;
      if (Math.abs(d) <= thX && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, line };
    }
  }
  let bestY: { d: number; line: number } | null = null;
  for (const m of movingY) {
    for (const line of yLines) {
      const d = line - m;
      if (Math.abs(d) <= thY && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, line };
    }
  }
  return {
    rect: {
      ...rect,
      x: rect.x + (bestX?.d ?? 0),
      y: rect.y + (bestY?.d ?? 0),
    },
    guides: { v: bestX ? [bestX.line] : [], h: bestY ? [bestY.line] : [] },
  };
}

function snapResize(
  rect: RectNorm,
  handle: Handle,
  others: SceneCell[],
  thX: number,
  thY: number,
): { rect: RectNorm; guides: { v: number[]; h: number[] } } {
  const xLines = [0, 0.5, 1];
  const yLines = [0, 0.5, 1];
  for (const o of others) {
    xLines.push(o.x, o.x + o.w / 2, o.x + o.w);
    yLines.push(o.y, o.y + o.h / 2, o.y + o.h);
  }
  const guides: { v: number[]; h: number[] } = { v: [], h: [] };
  let { x, y, w, h } = rect;
  const left = handle === 'nw' || handle === 'sw';
  const right = handle === 'ne' || handle === 'se';
  const top = handle === 'nw' || handle === 'ne';
  const bottom = handle === 'sw' || handle === 'se';

  if (left) {
    let best: { d: number; line: number } | null = null;
    for (const line of xLines) {
      const d = line - x;
      if (Math.abs(d) <= thX && w - d >= MIN_CELL && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line };
    }
    if (best) {
      x += best.d;
      w -= best.d;
      guides.v.push(best.line);
    }
  }
  if (right) {
    const edge = x + w;
    let best: { d: number; line: number } | null = null;
    for (const line of xLines) {
      const d = line - edge;
      if (Math.abs(d) <= thX && w + d >= MIN_CELL && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line };
    }
    if (best) {
      w += best.d;
      guides.v.push(best.line);
    }
  }
  if (top) {
    let best: { d: number; line: number } | null = null;
    for (const line of yLines) {
      const d = line - y;
      if (Math.abs(d) <= thY && h - d >= MIN_CELL && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line };
    }
    if (best) {
      y += best.d;
      h -= best.d;
      guides.h.push(best.line);
    }
  }
  if (bottom) {
    const edge = y + h;
    let best: { d: number; line: number } | null = null;
    for (const line of yLines) {
      const d = line - edge;
      if (Math.abs(d) <= thY && h + d >= MIN_CELL && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line };
    }
    if (best) {
      h += best.d;
      guides.h.push(best.line);
    }
  }
  return { rect: { x, y, w, h }, guides };
}

function radiusForCell(cell: SceneCell, rectW: number, rectH: number): string | number {
  const kind = cell.shape?.kind ?? 'round';
  if (kind === 'ellipse') return '50%';
  if (kind === 'pill') return '999px';
  if (kind === 'round') return Math.min(rectW, rectH) * (cell.shape.radius ?? 0.055);
  return 6;
}

export function CanvasStage() {
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => s.playhead);
  const selectedCellIds = useEditorStore((s) => s.selectedCellIds);
  const cropCellId = useEditorStore((s) => s.cropCellId);
  const leftTab = useEditorStore((s) => s.leftTab);
  const { t } = useT();

  const time = mode === 'motion' ? playhead : 0;
  const scene = useMemo(() => evaluateScene(project, time), [project, time]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const renderSeq = useRef(0);
  const activeJobRef = useRef(false);
  const latestJobRef = useRef<(() => Promise<void>) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingCellRef = useRef<string | null>(null);
  const wheelTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);

  const [viewport, setViewport] = useState({ w: 960, h: 620 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [dragOver, setDragOver] = useState(false);
  const [videoNudge, setVideoNudge] = useState(0);
  const playing = useEditorStore((s) => s.playing);

  const hasVideoCells = useMemo(
    () =>
      scene.cells.some((c) => {
        const meta = project.cells[c.cellId];
        const asset = meta?.mediaId ? project.media.find((m) => m.id === meta.mediaId) : null;
        return asset?.kind === 'video';
      }),
    [scene.cells, project.cells, project.media],
  );

  const frameAspect = project.frameAspect > 0 ? project.frameAspect : 1;

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const update = () => setViewport({ w: el.clientWidth || 960, h: el.clientHeight || 620 });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const padX = leftTab === 'layout' ? 84 : 72;
  const padY = 62;
  const availW = Math.max(140, viewport.w - padX * 2);
  const availH = Math.max(120, viewport.h - padY * 2);
  let fitW = availW;
  let fitH = fitW / frameAspect;
  if (fitH > availH) {
    fitH = availH;
    fitW = fitH * frameAspect;
  }
  const displayW = Math.max(120, fitW * zoom);
  const displayH = displayW / frameAspect;
  const canvasRect = getCanvasRect(displayW, displayH, frameAspect, scene.canvasAspect);

  const cellsDisplay: CellLayoutDisplay[] = useMemo(
    () =>
      scene.cells.map((cell) => {
        const meta = project.cells[cell.cellId];
        const hasMedia = !!(meta?.mediaId && project.media.some((m) => m.id === meta.mediaId));
        return {
          cell,
          hasMedia,
          rect: {
            x: canvasRect.x + cell.x * canvasRect.w,
            y: canvasRect.y + cell.y * canvasRect.h,
            w: cell.w * canvasRect.w,
            h: cell.h * canvasRect.h,
          },
        };
      }),
    [scene.cells, project.cells, project.media, canvasRect.x, canvasRect.y, canvasRect.w, canvasRect.h],
  );

  const latest = useRef({
    project,
    scene,
    displayW,
    displayH,
    frameAspect,
    canvasRect,
    cellsDisplay,
  });
  latest.current = { project, scene, displayW, displayH, frameAspect, canvasRect, cellsDisplay };

  // While paused with video cells, the renderer seeks video frames in the background.
  // Re-render periodically so freshly decoded preview frames appear without user input.
  useEffect(() => {
    if (!hasVideoCells || playing) return;
    const id = window.setInterval(() => setVideoNudge((n) => (n + 1) % 100000), 380);
    return () => window.clearInterval(id);
  }, [hasVideoCells, playing]);

  // --------------------------------------------------------------- preview render
  // Renders are serialized through a single offscreen canvas. Concurrent async renders
  // must never interleave (shared canvas + awaited media decode would mix cells).
  const pumpRender = () => {
    if (activeJobRef.current) return;
    const job = latestJobRef.current;
    if (!job) return;
    latestJobRef.current = null;
    activeJobRef.current = true;
    void job()
      .catch(() => {
        /* keep the previous frame on transient decode errors */
      })
      .finally(() => {
        activeJobRef.current = false;
        if (latestJobRef.current) pumpRender();
      });
  };

  useEffect(() => {
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const bw = Math.max(1, Math.round(displayW * dpr));
    const bh = Math.max(1, Math.round(displayH * dpr));
    const seq = ++renderSeq.current;
    latestJobRef.current = async () => {
      const off = offscreenRef.current ?? (offscreenRef.current = document.createElement('canvas'));
      if (off.width !== bw) off.width = bw;
      if (off.height !== bh) off.height = bh;
      const octx = off.getContext('2d');
      if (!octx) return;
      await renderScene(octx, project, scene, bw, bh, { preview: true });
      if (seq !== renderSeq.current) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, bw, bh);
      ctx.drawImage(off, 0, 0);
      ctx.restore();
    };
    pumpRender();
  }, [project, scene, displayW, displayH, videoNudge]);

  // --------------------------------------------------------------- crop wheel zoom
  useEffect(() => {
    if (!cropCellId) return;
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const st = useEditorStore.getState();
      if (!st.cropCellId) return;
      e.preventDefault();
      const tNow = st.mode === 'motion' ? st.playhead : 0;
      const cur = evaluateCrop(st.project, st.cropCellId, tNow);
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      const nextZoom = clamp(cur.zoom * factor, 1, 4);
      if (wheelTimerRef.current == null) st.beginTransaction();
      st.updateCropLive(st.cropCellId, { zoom: nextZoom, offsetX: cur.offsetX, offsetY: cur.offsetY });
      if (wheelTimerRef.current != null) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null;
        useEditorStore.getState().endTransaction();
      }, 350);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelTimerRef.current != null) {
        window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
        useEditorStore.getState().endTransaction();
      }
    };
  }, [cropCellId]);

  // --------------------------------------------------------------- interactions
  const startMove = (e: React.PointerEvent, cellId: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const st = useEditorStore.getState();
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    const sc = evaluateScene(st.project, tNow);
    const startCell = sc.cells.find((c) => c.cellId === cellId);
    if (!startCell) return;
    if (!st.selectedCellIds.includes(cellId)) st.selectCell(cellId, e.shiftKey);
    else if (e.shiftKey) {
      st.selectCell(cellId, true);
      return;
    }
    if (st.cropCellId === cellId) return;

    const info = latest.current;
    const startRect: RectNorm = { x: startCell.x, y: startCell.y, w: startCell.w, h: startCell.h };
    const others = sc.cells.filter((c) => c.cellId !== cellId);
    const cRect = info.canvasRect;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    const thX = 6 / Math.max(1, cRect.w);
    const thY = 6 / Math.max(1, cRect.h);

    const onMove = (ev: PointerEvent) => {
      const dxPx = ev.clientX - startX;
      const dyPx = ev.clientY - startY;
      if (!started) {
        if (Math.abs(dxPx) + Math.abs(dyPx) < 3) return;
        started = true;
        useEditorStore.getState().beginTransaction();
      }
      const dx = dxPx / Math.max(1, info.canvasRect.w);
      const dy = dyPx / Math.max(1, info.canvasRect.h);
      let next: RectNorm = {
        x: startRect.x + dx,
        y: startRect.y + dy,
        w: startRect.w,
        h: startRect.h,
      };
      if (!ev.altKey) {
        const snapped = snapMove(next, others, thX, thY);
        next = snapped.rect;
        setGuides(snapped.guides);
      } else {
        setGuides({ v: [], h: [] });
      }
      next.x = clamp(next.x, 0, 1 - next.w);
      next.y = clamp(next.y, 0, 1 - next.h);
      useEditorStore.getState().updateCellRectLive(cellId, next);
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setGuides({ v: [], h: [] });
      if (started) useEditorStore.getState().endTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const startResize = (e: React.PointerEvent, cellId: string, handle: Handle) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0) return;
    const st = useEditorStore.getState();
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    const sc = evaluateScene(st.project, tNow);
    const startCell = sc.cells.find((c) => c.cellId === cellId);
    if (!startCell) return;
    const info = latest.current;
    const startRect: RectNorm = { x: startCell.x, y: startCell.y, w: startCell.w, h: startCell.h };
    const others = sc.cells.filter((c) => c.cellId !== cellId);
    const cRect = info.canvasRect;
    const startX = e.clientX;
    const startY = e.clientY;
    const thX = 6 / Math.max(1, cRect.w);
    const thY = 6 / Math.max(1, cRect.h);
    st.beginTransaction();

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / Math.max(1, cRect.w);
      const dy = (ev.clientY - startY) / Math.max(1, cRect.h);
      let next: RectNorm = { ...startRect };
      const right = startRect.x + startRect.w;
      const bottom = startRect.y + startRect.h;
      if (handle === 'nw' || handle === 'sw') {
        next.x = Math.min(startRect.x + dx, right - MIN_CELL);
        next.x = Math.max(0, next.x);
        next.w = right - next.x;
      } else {
        next.w = Math.max(MIN_CELL, Math.min(1 - startRect.x, startRect.w + dx));
      }
      if (handle === 'nw' || handle === 'ne') {
        next.y = Math.min(startRect.y + dy, bottom - MIN_CELL);
        next.y = Math.max(0, next.y);
        next.h = bottom - next.y;
      } else {
        next.h = Math.max(MIN_CELL, Math.min(1 - startRect.y, startRect.h + dy));
      }
      if (!ev.altKey) {
        const snapped = snapResize(next, handle, others, thX, thY);
        next = {
          x: clamp(snapped.rect.x, 0, 1 - MIN_CELL),
          y: clamp(snapped.rect.y, 0, 1 - MIN_CELL),
          w: clamp(snapped.rect.w, MIN_CELL, 1),
          h: clamp(snapped.rect.h, MIN_CELL, 1),
        };
        if (next.x + next.w > 1) next.w = 1 - next.x;
        if (next.y + next.h > 1) next.h = 1 - next.y;
        setGuides(snapped.guides);
      } else {
        setGuides({ v: [], h: [] });
      }
      useEditorStore.getState().updateCellRectLive(cellId, next);
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setGuides({ v: [], h: [] });
      useEditorStore.getState().endTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const startCropPan = (e: React.PointerEvent, cellId: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const st = useEditorStore.getState();
    const info = latest.current;
    const disp = info.cellsDisplay.find((c) => c.cell.cellId === cellId);
    if (!disp) return;
    const cellW = Math.max(1, disp.rect.w);
    const cellH = Math.max(1, disp.rect.h);
    let lastX = e.clientX;
    let lastY = e.clientY;
    st.beginTransaction();

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      if (!dx && !dy) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      const cur = useEditorStore.getState();
      const tNow = cur.mode === 'motion' ? cur.playhead : 0;
      const crop = evaluateCrop(cur.project, cellId, tNow);
      cur.updateCropLive(cellId, {
        zoom: crop.zoom,
        offsetX: crop.offsetX + dx / cellW,
        offsetY: crop.offsetY + dy / cellH,
      });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      useEditorStore.getState().endTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const onStageBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('button, input, a, .empty-state, .crop-bar, .stage-zoom, [data-cell-id], [data-handle]')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const startPan = pan;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 3) return;
      moved = true;
      if (zoom > 1) {
        setPan({ x: startPan.x + ev.clientX - startX, y: startPan.y + ev.clientY - startY });
      }
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (!moved) useEditorStore.getState().clearSelection();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  // --------------------------------------------------------------- drops / files
  const hasDragPayload = (dt: DataTransfer | null): boolean => {
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.includes('Files') || types.includes('application/x-collagen-media');
  };

  const onDragEnter = (e: React.DragEvent) => {
    if (!hasDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!hasDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (!hasDragPayload(e.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };

  const onDrop = async (e: React.DragEvent) => {
    if (!hasDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);

    const info = latest.current;
    const frameEl = frameRef.current;
    let nx = 0.5;
    let ny = 0.5;
    let targetCellId: string | null = null;
    if (frameEl) {
      const r = frameEl.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      const cRect = info.canvasRect;
      nx = cRect.w > 0 ? (px - cRect.x) / cRect.w : 0.5;
      ny = cRect.h > 0 ? (py - cRect.y) / cRect.h : 0.5;
      for (let i = info.cellsDisplay.length - 1; i >= 0; i--) {
        const cd = info.cellsDisplay[i];
        if (px >= cd.rect.x && px <= cd.rect.x + cd.rect.w && py >= cd.rect.y && py <= cd.rect.y + cd.rect.h) {
          targetCellId = cd.cell.cellId;
          break;
        }
      }
    }

    const assetId = e.dataTransfer.getData('application/x-collagen-media');
    if (assetId) {
      const st = useEditorStore.getState();
      if (!st.project.media.some((m) => m.id === assetId)) return;
      if (targetCellId) {
        st.replaceCellMedia(targetCellId, assetId);
        st.selectCell(targetCellId);
      } else {
        st.autoPlaceMedia([assetId], null, { x: nx, y: ny });
      }
      return;
    }

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0) return;
    const st = useEditorStore.getState();
    const pending = pendingCellRef.current;
    pendingCellRef.current = null;
    if (targetCellId) {
      await importAndPlaceFiles(files, targetCellId, null);
      useEditorStore.getState().selectCell(targetCellId);
    } else if (pending) {
      await importAndPlaceFiles(files, pending, null);
    } else {
      await importAndPlaceFiles(files, null, { x: nx, y: ny });
    }
  };

  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const target = pendingCellRef.current;
    pendingCellRef.current = null;
    void importAndPlaceFiles(files, target, null);
  };

  const openPickerForCell = (cellId: string) => {
    pendingCellRef.current = cellId;
    fileInputRef.current?.click();
  };

  // --------------------------------------------------------------- zoom
  const changeZoom = (next: number) => {
    const z = Math.round(clamp(next, 0.5, 2.5) * 100) / 100;
    setZoom(z);
    if (z === 1) setPan({ x: 0, y: 0 });
  };

  const selectedSet = useMemo(() => new Set(selectedCellIds), [selectedCellIds]);
  const cropActive = !!cropCellId && cellsDisplay.some((c) => c.cell.cellId === cropCellId);
  const isEmpty = cellsDisplay.length === 0;

  const guidesRender = guides.v.length || guides.h.length ? (
    <>
      {guides.v.map((line, i) => (
        <div
          key={`v${i}`}
          className="snap-guide snap-guide-v"
          style={{
            left: canvasRect.x + line * canvasRect.w,
            top: canvasRect.y,
            height: canvasRect.h,
          }}
        />
      ))}
      {guides.h.map((line, i) => (
        <div
          key={`h${i}`}
          className="snap-guide snap-guide-h"
          style={{
            left: canvasRect.x,
            top: canvasRect.y + line * canvasRect.h,
            width: canvasRect.w,
          }}
        />
      ))}
    </>
  ) : null;

  return (
    <section
      className="stage-body"
      ref={bodyRef}
      onPointerDown={onStageBackgroundDown}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
    >
      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        accept="image/*,video/*"
        multiple
        onChange={onPickFiles}
      />

      <div
        ref={frameRef}
        className={`stage-frame${dragOver ? ' is-dragover' : ''}${cropActive ? ' is-cropping' : ''}${isEmpty ? ' is-empty' : ''}`}
        style={{
          width: displayW,
          height: displayH,
          transform: pan.x || pan.y ? `translate(${pan.x}px, ${pan.y}px)` : undefined,
          backgroundColor: scene.background,
        }}
      >
        <canvas ref={canvasRef} className="stage-canvas" style={{ width: '100%', height: '100%' }} />

        <div className="stage-overlay">
          {Math.abs(scene.canvasAspect - frameAspect) > 0.015 && (
            <div
              className="canvas-bounds"
              style={{
                left: canvasRect.x,
                top: canvasRect.y,
                width: canvasRect.w,
                height: canvasRect.h,
              }}
              aria-hidden="true"
            />
          )}
          {cellsDisplay.map(({ cell, rect, hasMedia }) => {
            const selected = selectedSet.has(cell.cellId);
            const cropping = cropCellId === cell.cellId;
            const radius = radiusForCell(cell, rect.w, rect.h);
            return (
              <div
                key={cell.cellId}
                data-cell-id={cell.cellId}
                className={[
                  'cell-hit',
                  hasMedia ? 'has-media' : 'is-empty',
                  selected ? 'is-selected' : '',
                  cropping ? 'is-cropping' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{
                  left: rect.x,
                  top: rect.y,
                  width: rect.w,
                  height: rect.h,
                  borderRadius: radius,
                }}
                onPointerDown={(e) => {
                  if (cropping) startCropPan(e, cell.cellId);
                  else startMove(e, cell.cellId);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (hasMedia) {
                    const st = useEditorStore.getState();
                    if (st.cropCellId === cell.cellId) st.setCropMode(null);
                    else st.setCropMode(cell.cellId);
                  } else {
                    openPickerForCell(cell.cellId);
                  }
                }}
                title={!hasMedia ? t('stage.chooseFiles') : undefined}
              >
                {!hasMedia && (
                  <span className="cell-empty-plus" aria-hidden="true">
                    <ImagePlus size={18} strokeWidth={1.6} />
                  </span>
                )}
              </div>
            );
          })}

          {cellsDisplay
            .filter(({ cell }) => selectedSet.has(cell.cellId))
            .map(({ cell, rect }) => (
              <div
                key={`sel-${cell.cellId}`}
                className="cell-selection"
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              >
                {(['nw', 'ne', 'sw', 'se'] as Handle[]).map((h) => (
                  <button
                    key={h}
                    type="button"
                    tabIndex={-1}
                    aria-label={h}
                    data-handle={h}
                    className={`resize-handle handle-${h}`}
                    onPointerDown={(e) => startResize(e, cell.cellId, h)}
                  />
                ))}
              </div>
            ))}

          {guidesRender}
        </div>

        {dragOver && (
          <div className="stage-drop-overlay" aria-hidden="true">
            <div className="stage-drop-pill">
              <ImagePlus size={16} />
              <span>{t('media.drop')}</span>
            </div>
          </div>
        )}
      </div>

      {isEmpty && (
        <div className="empty-state">
          <div className="empty-card">
            <div className="empty-icon">
              <ImagePlus size={26} strokeWidth={1.5} />
            </div>
            <h2>{t('stage.dropTitle')}</h2>
            <p>{t('stage.dropHint')}</p>
            <button type="button" className="btn-primary" onClick={() => fileInputRef.current?.click()}>
              {t('stage.chooseFiles')}
            </button>
          </div>
        </div>
      )}

      {cropActive && (
        <div className="crop-bar" role="status">
          <span className="crop-bar-badge">
            <Crop size={14} />
            {t('stage.cropBadge')}
          </span>
          <span className="crop-bar-hint">{t('stage.cropHint')}</span>
          <button
            type="button"
            className="btn-primary btn-small"
            onClick={() => useEditorStore.getState().setCropMode(null)}
          >
            <Check size={14} />
            {t('action.done')}
          </button>
        </div>
      )}

      <div className="stage-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="icon-btn"
          title={t('stage.zoomOut')}
          onClick={() => changeZoom(zoom - 0.25)}
          disabled={zoom <= 0.5}
        >
          <ZoomOut size={16} />
        </button>
        <span className="stage-zoom-value">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="icon-btn"
          title={t('stage.zoomIn')}
          onClick={() => changeZoom(zoom + 0.25)}
          disabled={zoom >= 2.5}
        >
          <ZoomIn size={16} />
        </button>
        <span className="stage-zoom-sep" />
        <button
          type="button"
          className="icon-btn"
          title={t('stage.zoomFit')}
          onClick={() => changeZoom(1)}
          disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
        >
          <Maximize2 size={15} />
        </button>
      </div>
    </section>
  );
}
