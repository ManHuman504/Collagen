import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Check,
  Crop,
  Eraser,
  ImagePlus,
  Maximize2,
  RotateCcw,
  RotateCw,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Project, SceneCell, SceneFrame } from '../domain/types';
import { evaluateCrop, evaluateScene } from '../domain';
import { renderScene } from '../render/renderScene';
import { useEditorStore } from '../state/editorStore';
import { useT } from '../i18n';
import { clamp, getCanvasRect } from '../lib/geometry';
import { importAndPlaceFiles } from '../lib/importFlow';
import { isGifAsset } from '../lib/gif';

function rafThrottle<T>(fn: (arg: T) => void) {
  let raf: number | null = null;
  let pending: T | null = null;
  let hasPending = false;
  const run = () => {
    raf = null;
    if (hasPending) {
      const arg = pending as T;
      pending = null;
      hasPending = false;
      fn(arg);
    }
  };
  return {
    push(arg: T) {
      pending = arg;
      hasPending = true;
      if (raf == null) raf = requestAnimationFrame(run);
    },
    flush() {
      if (raf != null) {
        cancelAnimationFrame(raf);
        raf = null;
      }
      if (hasPending) {
        const arg = pending as T;
        pending = null;
        hasPending = false;
        fn(arg);
      }
    },
    cancel() {
      if (raf != null) {
        cancelAnimationFrame(raf);
        raf = null;
      }
      pending = null;
      hasPending = false;
    },
  };
}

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
  const playing = useEditorStore((s) => s.playing);
  // While playing, time is driven by the imperative playback loop below; React must not
  // re-render the whole stage 60 times per second.
  const playhead = useEditorStore((s) => (s.playing ? 0 : s.playhead));
  const selectedCellIds = useEditorStore((s) => s.selectedCellIds);
  const cropCellId = useEditorStore((s) => s.cropCellId);
  const leftTab = useEditorStore((s) => s.leftTab);
  const { t } = useT();

  const time = mode === 'motion' && !playing ? playhead : 0;
  const scene = useMemo(() => evaluateScene(project, time), [project, time]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const renderSeq = useRef(0);
  const activeJobRef = useRef(false);
  const latestJobRef = useRef<(() => Promise<void>) | null>(null);
  const previewRenderRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingCellRef = useRef<string | null>(null);
  const wheelTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);

  const [viewport, setViewport] = useState({ w: 960, h: 620 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCtxMenu(null);
  }, [project.id]);
  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [dragOver, setDragOver] = useState(false);
  const [videoNudge, setVideoNudge] = useState(0);
  const [interacting, setInteracting] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ cellId: string; x: number; y: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const renderCtxRef = useRef({
    displayW: 0,
    displayH: 0,
    playing: false,
    mode: 'still' as 'still' | 'motion',
    interacting: false,
  });

  const hasVideoCells = useMemo(
    () =>
      scene.cells.some((c) => {
        const meta = project.cells[c.cellId];
        const asset = meta?.mediaId ? project.media.find((m) => m.id === meta.mediaId) : null;
        return asset?.kind === 'video' || !!asset?.live;
      }),
    [scene.cells, project.cells, project.media],
  );

  const hasGifCells = useMemo(
    () =>
      scene.cells.some((c) => {
        const meta = project.cells[c.cellId];
        const asset = meta?.mediaId ? project.media.find((m) => m.id === meta.mediaId) : null;
        return !!asset && isGifAsset(asset);
      }),
    [scene.cells, project.cells, project.media],
  );

  const hasLiveCells = useMemo(
    () =>
      scene.cells.some((c) => {
        const meta = project.cells[c.cellId];
        const asset = meta?.mediaId ? project.media.find((m) => m.id === meta.mediaId) : null;
        return !!asset?.live?.videoUrl;
      }),
    [scene.cells, project.cells, project.media],
  );
  const needsRealtimeLoop = hasGifCells || (hasLiveCells && mode === 'still');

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

  useEffect(() => {
    const reset = () => {
      dragDepthRef.current = 0;
      setDragOver(false);
    };
    const start = () => setDragOver(true);
    window.addEventListener('collagen:external-drag-start', start);
    window.addEventListener('collagen:external-drag-end', reset);
    return () => {
      window.removeEventListener('collagen:external-drag-start', start);
      window.removeEventListener('collagen:external-drag-end', reset);
    };
  }, []);

  // Dismiss the cell context menu on outside click / Escape.
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!ctxMenuRef.current?.contains(e.target as Node)) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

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
  // Jobs are grouped into sessions: a job only blits if its session is still current.
  // During playback the session stays the same for all frames, so completed frames are
  // shown immediately even when rendering runs slower than rAF.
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

  const makeFrameJob = (
    p: Project,
    sc: SceneFrame,
    bw: number,
    bh: number,
    session: number,
    playingFrame: boolean,
    liveRealtime = false,
    gifTimeMs?: number,
  ): (() => Promise<void>) => {
    return async () => {
      const off = offscreenRef.current ?? (offscreenRef.current = document.createElement('canvas'));
      if (off.width !== bw) off.width = bw;
      if (off.height !== bh) off.height = bh;
      const octx = off.getContext('2d');
      if (!octx) return;
      await renderScene(octx, p, sc, bw, bh, {
        preview: true,
        playing: playingFrame,
        liveRealtime,
        ...(gifTimeMs !== undefined ? { gifTimeMs } : {}),
      });
      if (session !== renderSeq.current) return;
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
  };

  // Paused / still preview.
  useEffect(() => {
    if (playing && mode === 'motion') return;
    const ctx = renderCtxRef.current;
    if (
      ctx.displayW !== displayW ||
      ctx.displayH !== displayH ||
      ctx.playing !== playing ||
      ctx.mode !== mode ||
      ctx.interacting !== interacting
    ) {
      renderSeq.current += 1;
      ctx.displayW = displayW;
      ctx.displayH = displayH;
      ctx.playing = playing;
      ctx.mode = mode;
      ctx.interacting = interacting;
    }
    const session = renderSeq.current;

    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    // While dragging/resizing/rotating, render at a lighter resolution; crisp frame follows on release.
    const lightScale = Math.min(1, 1280 / Math.max(1, displayW, displayH));
    let scale: number;
    if (interacting) {
      scale = lightScale;
    } else {
      const cap = 2400 / Math.max(1, displayW, displayH);
      scale = Math.min(dpr, Math.max(0.5, cap));
    }
    const bw = Math.max(1, Math.round(displayW * scale));
    const bh = Math.max(1, Math.round(displayH * scale));
    const staticGifTime = mode === 'motion' ? scene.time * 1000 : undefined;
    latestJobRef.current = makeFrameJob(project, scene, bw, bh, session, false, mode === 'still', staticGifTime);
    pumpRender();
    // Imperative re-render hook for animated GIF/Live Photo: advances frames at ~30 fps
    // without triggering React re-renders of the whole stage.
    previewRenderRef.current = () => {
      latestJobRef.current = makeFrameJob(project, scene, bw, bh, session, false, mode === 'still', staticGifTime);
      pumpRender();
    };
    return () => {
      previewRenderRef.current = null;
    };
  }, [project, scene, displayW, displayH, videoNudge, playing, mode, interacting]);

  // While the canvas contains GIF / Live Photo cells in still mode (or GIF in paused Motion),
  // keep re-rendering so their frames animate in real time. During Motion playback the
  // playback loop does it.
  useEffect(() => {
    if (!needsRealtimeLoop || (playing && mode === 'motion')) return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (now - last < 33) return;
      last = now;
      previewRenderRef.current?.();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [needsRealtimeLoop, playing, mode]);

  // Imperative playback loop: reads the current playhead directly from the store and
  // renders frames without React re-renders or overlay DOM work.
  useEffect(() => {
    if (!playing || mode !== 'motion') return;
    const session = ++renderSeq.current;
    const playbackScale = Math.min(1, 1280 / Math.max(1, displayW, displayH));
    const bw = Math.max(1, Math.round(displayW * playbackScale));
    const bh = Math.max(1, Math.round(displayH * playbackScale));
    let raf = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      const st = useEditorStore.getState();
      if (st.mode !== 'motion' || !st.playing) return;
      const sc = evaluateScene(st.project, st.playhead);
      latestJobRef.current = makeFrameJob(st.project, sc, bw, bh, session, true, false, sc.time * 1000);
      pumpRender();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      // Invalidate in-flight playback frames; the paused effect (or the next playback
      // session) bumps the session again when it takes over.
      if (renderSeq.current === session) renderSeq.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, mode, displayW, displayH]);

  // --------------------------------------------------------------- crop wheel zoom
  useEffect(() => {
    if (!cropCellId) return;
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const st = useEditorStore.getState();
      if (!st.cropCellId || !isCropCellVisible()) return;
      e.preventDefault();
      const tNow = st.mode === 'motion' ? st.playhead : 0;
      const cur = evaluateCrop(st.project, st.cropCellId, tNow);
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      const nextZoom = clamp(cur.zoom * factor, 0.2, 4);
      if (wheelTimerRef.current == null) {
        st.beginTransaction();
        setInteracting(true);
      }
      st.updateCropLive(st.cropCellId, {
        zoom: nextZoom,
        offsetX: cur.offsetX,
        offsetY: cur.offsetY,
        mode: cur.mode ?? 'cover',
      });
      if (wheelTimerRef.current != null) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null;
        useEditorStore.getState().endTransaction();
        setInteracting(false);
      }, 350);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelTimerRef.current != null) {
        window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
        useEditorStore.getState().endTransaction();
        setInteracting(false);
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

    const applyMove = rafThrottle<{ x: number; y: number; alt: boolean }>(({ x, y, alt }) => {
      const dx = (x - startX) / Math.max(1, info.canvasRect.w);
      const dy = (y - startY) / Math.max(1, info.canvasRect.h);
      let next: RectNorm = {
        x: startRect.x + dx,
        y: startRect.y + dy,
        w: startRect.w,
        h: startRect.h,
      };
      if (!alt) {
        const snapped = snapMove(next, others, thX, thY);
        next = snapped.rect;
        setGuides(snapped.guides);
      } else {
        setGuides({ v: [], h: [] });
      }
      next.x = clamp(next.x, 0, 1 - next.w);
      next.y = clamp(next.y, 0, 1 - next.h);
      useEditorStore.getState().updateCellRectLive(cellId, next);
    });

    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 3) return;
        started = true;
        useEditorStore.getState().beginTransaction();
        setInteracting(true);
      }
      applyMove.push({ x: ev.clientX, y: ev.clientY, alt: ev.altKey });
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (started) {
        applyMove.flush();
      }
      applyMove.cancel();
      setGuides({ v: [], h: [] });
      if (started) {
        useEditorStore.getState().endTransaction();
        setInteracting(false);
      }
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
    const Wpx = Math.max(1, cRect.w);
    const Hpx = Math.max(1, cRect.h);
    const startX = e.clientX;
    const startY = e.clientY;
    const thX = 6 / Wpx;
    const thY = 6 / Hpx;
    const rot = ((startCell.rotation ?? 0) * Math.PI) / 180;
    const rotated = Math.abs(rot) > 0.002;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const sx = handle === 'ne' || handle === 'se' ? 1 : -1;
    const sy = handle === 'sw' || handle === 'se' ? 1 : -1;
    const w0px = startRect.w * Wpx;
    const h0px = startRect.h * Hpx;
    const minWpx = MIN_CELL * Wpx;
    const minHpx = MIN_CELL * Hpx;
    const center0px = {
      x: cRect.x + (startRect.x + startRect.w / 2) * Wpx,
      y: cRect.y + (startRect.y + startRect.h / 2) * Hpx,
    };
    const rotateVec = (x: number, y: number) => ({ x: x * cos - y * sin, y: x * sin + y * cos });
    const oppVec = rotateVec((-sx * w0px) / 2, (-sy * h0px) / 2);
    const fixedOpp = { x: center0px.x + oppVec.x, y: center0px.y + oppVec.y };
    st.beginTransaction();
    setInteracting(true);

    const applyResize = rafThrottle<{ x: number; y: number; alt: boolean }>(({ x, y, alt }) => {
      let next: RectNorm;
      if (!rotated) {
        const dx = (x - startX) / Wpx;
        const dy = (y - startY) / Hpx;
        next = { ...startRect };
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
        if (!alt) {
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
      } else {
        // Rotated cell: work in canvas pixel space, keeping the opposite corner fixed.
        const dx = x - startX;
        const dy = y - startY;
        const ldx = dx * cos + dy * sin;
        const ldy = -dx * sin + dy * cos;
        const newWpx = clamp(w0px + sx * ldx, minWpx, Wpx);
        const newHpx = clamp(h0px + sy * ldy, minHpx, Hpx);
        const oppLocal = rotateVec((-sx * newWpx) / 2, (-sy * newHpx) / 2);
        const newCenter = { x: fixedOpp.x - oppLocal.x, y: fixedOpp.y - oppLocal.y };
        next = {
          x: (newCenter.x - newWpx / 2 - cRect.x) / Wpx,
          y: (newCenter.y - newHpx / 2 - cRect.y) / Hpx,
          w: newWpx / Wpx,
          h: newHpx / Hpx,
        };
        setGuides({ v: [], h: [] });
      }
      useEditorStore.getState().updateCellRectLive(cellId, next);
    });

    let moved = false;
    const onMove = (ev: PointerEvent) => {
      moved = true;
      applyResize.push({ x: ev.clientX, y: ev.clientY, alt: ev.altKey });
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (moved) applyResize.flush();
      applyResize.cancel();
      setGuides({ v: [], h: [] });
      if (moved) useEditorStore.getState().endTransaction();
      else useEditorStore.getState().cancelTransaction();
      setInteracting(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const startRotate = (e: React.PointerEvent, cellId: string) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0) return;
    const st = useEditorStore.getState();
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    const sc = evaluateScene(st.project, tNow);
    const startCell = sc.cells.find((c) => c.cellId === cellId);
    const disp = latest.current.cellsDisplay.find((c) => c.cell.cellId === cellId);
    const frameEl = frameRef.current;
    if (!startCell || !disp || !frameEl) return;
    const fr = frameEl.getBoundingClientRect();
    const cx = fr.left + disp.rect.x + disp.rect.w / 2;
    const cy = fr.top + disp.rect.y + disp.rect.h / 2;
    const startAngle = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
    const rot0 = startCell.rotation ?? 0;
    st.beginTransaction();
    let moved = false;

    const applyRotate = rafThrottle<{ x: number; y: number; shift: boolean }>(({ x, y, shift }) => {
      const angle = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
      let next = rot0 + (angle - startAngle);
      if (shift) next = Math.round(next / 15) * 15;
      else next = Math.round(next * 10) / 10;
      useEditorStore.getState().updateCellRotationLive(cellId, next);
    });

    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        moved = true;
        setInteracting(true);
      }
      applyRotate.push({ x: ev.clientX, y: ev.clientY, shift: ev.shiftKey });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (moved) {
        applyRotate.flush();
        applyRotate.cancel();
        useEditorStore.getState().endTransaction();
        setInteracting(false);
      } else {
        applyRotate.cancel();
        useEditorStore.getState().cancelTransaction();
      }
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
    let moved = false;
    st.beginTransaction();

    const applyPan = rafThrottle<{ x: number; y: number }>(({ x, y }) => {
      const dx = x - lastX;
      const dy = y - lastY;
      if (!dx && !dy) return;
      lastX = x;
      lastY = y;
      const cur = useEditorStore.getState();
      const tNow = cur.mode === 'motion' ? cur.playhead : 0;
      const crop = evaluateCrop(cur.project, cellId, tNow);
      cur.updateCropLive(cellId, {
        zoom: crop.zoom,
        offsetX: crop.offsetX + dx / cellW,
        offsetY: crop.offsetY + dy / cellH,
        mode: crop.mode ?? 'cover',
      });
    });

    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        moved = true;
        setInteracting(true);
      }
      applyPan.push({ x: ev.clientX, y: ev.clientY });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (moved) {
        applyPan.flush();
        applyPan.cancel();
        useEditorStore.getState().endTransaction();
        setInteracting(false);
      } else {
        applyPan.cancel();
        useEditorStore.getState().cancelTransaction();
      }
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
        const rad = ((cd.cell.rotation ?? 0) * Math.PI) / 180;
        const dx = px - (cd.rect.x + cd.rect.w / 2);
        const dy = py - (cd.rect.y + cd.rect.h / 2);
        const lx = rad ? dx * Math.cos(rad) + dy * Math.sin(rad) : dx;
        const ly = rad ? -dx * Math.sin(rad) + dy * Math.cos(rad) : dy;
        if (Math.abs(lx) <= cd.rect.w / 2 && Math.abs(ly) <= cd.rect.h / 2) {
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
    const target = pendingCellRef.current;
    pendingCellRef.current = null;
    if (files.length === 0) return;
    void importAndPlaceFiles(files, target, null).catch(() => {
      /* ошибка уже показана/перехвачена importFlow */
    });
  };

  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    const onCancel = () => {
      pendingCellRef.current = null;
    };
    input.addEventListener('cancel', onCancel);
    return () => input.removeEventListener('cancel', onCancel);
  }, []);

  const openPickerForCell = (cellId: string) => {
    pendingCellRef.current = cellId;
    fileInputRef.current?.click();
  };

  // --------------------------------------------------------------- zoom
  const changeZoom = (next: number) => {
    const z = Math.round(clamp(next, 0.5, 2.5) * 100) / 100;
    setZoom(z);
    if (z <= 1) setPan({ x: 0, y: 0 });
  };

  /** В кадрировании только видимая в текущем кадре ячейка перехватывает Ctrl+колесо. */
  const isCropCellVisible = () => {
    const st = useEditorStore.getState();
    if (!st.cropCellId) return false;
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    return evaluateScene(st.project, tNow).cells.some((c) => c.cellId === st.cropCellId);
  };

  // Ctrl + колесо мыши — зум холста (как в графических редакторах).
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      // В режиме кадрирования Ctrl+колесо над видимой ячейкой зумит саму ячейку.
      if (isCropCellVisible()) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom((prev) => {
        const next = Math.round(clamp(prev * factor, 0.5, 2.5) * 100) / 100;
        if (next <= 1) setPan({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const selectedSet = useMemo(() => new Set(selectedCellIds), [selectedCellIds]);
  const cropActive = !!cropCellId && cellsDisplay.some((c) => c.cell.cellId === cropCellId);
  const isEmpty = cellsDisplay.length === 0;
  const ctxEntry = ctxMenu ? cellsDisplay.find((c) => c.cell.cellId === ctxMenu.cellId) ?? null : null;
  const closeCtx = () => setCtxMenu(null);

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
      onDrop={(e) => void onDrop(e).catch(() => { /* ошибка импорта уже обработана */ })}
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
          transform: zoom > 1 && (pan.x || pan.y) ? `translate(${pan.x}px, ${pan.y}px)` : undefined,
          backgroundColor: scene.background,
        }}
      >
        <canvas ref={canvasRef} className="stage-canvas" style={{ width: '100%', height: '100%' }} />

        <div
          className={`stage-overlay${playing ? ' is-hidden' : ''}`}
          aria-hidden={playing}
          data-canvas-x={canvasRect.x}
          data-canvas-y={canvasRect.y}
          data-canvas-w={canvasRect.w}
          data-canvas-h={canvasRect.h}
        >
          {!playing && Math.abs(scene.canvasAspect - frameAspect) > 0.015 && (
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
            const rot = cell.rotation ?? 0;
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
                  transform: rot ? `rotate(${rot}deg)` : undefined,
                }}
                onPointerDown={(e) => {
                  if (cropping) startCropPan(e, cell.cellId);
                  else startMove(e, cell.cellId);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const st = useEditorStore.getState();
                  if (!st.selectedCellIds.includes(cell.cellId)) st.selectCell(cell.cellId);
                  setCtxMenu({
                    cellId: cell.cellId,
                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 236)),
                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 330)),
                  });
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
            .map(({ cell, rect }) => {
              const rot = cell.rotation ?? 0;
              return (
                <div
                  key={`sel-${cell.cellId}`}
                  className="cell-selection"
                  style={{
                    left: rect.x,
                    top: rect.y,
                    width: rect.w,
                    height: rect.h,
                    transform: rot ? `rotate(${rot}deg)` : undefined,
                  }}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('inspector.rotate')}
                    title={`${t('inspector.rotate')} · ${t('inspector.rotateStep')}`}
                    className="rotate-handle"
                    onPointerDown={(e) => startRotate(e, cell.cellId)}
                  >
                    <RotateCw size={12} />
                  </button>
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
              );
            })}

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

      {ctxMenu && ctxEntry && (
        <div
          ref={ctxMenuRef}
          className="context-menu"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {ctxEntry.hasMedia ? (
            <>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => {
                  const st = useEditorStore.getState();
                  closeCtx();
                  st.setCropMode(st.cropCellId === ctxEntry.cell.cellId ? null : ctxEntry.cell.cellId);
                }}
              >
                <Crop size={15} />
                <span>
                  {cropCellId === ctxEntry.cell.cellId ? t('inspector.cropActive') : t('inspector.crop')}
                </span>
              </button>
              <button
                type="button"
                className="ctx-item"
                role="menuitem"
                onClick={() => {
                  closeCtx();
                  openPickerForCell(ctxEntry.cell.cellId);
                }}
              >
                <Upload size={15} />
                <span>{t('action.replace')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => {
                closeCtx();
                openPickerForCell(ctxEntry.cell.cellId);
              }}
            >
              <ImagePlus size={15} />
              <span>{t('stage.chooseFiles')}</span>
            </button>
          )}
          {ctxEntry.hasMedia && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => {
                closeCtx();
                useEditorStore.getState().removeMediaFromCell(ctxEntry.cell.cellId);
              }}
            >
              <Eraser size={15} />
              <span>{t('inspector.clearMedia')}</span>
            </button>
          )}
          <div className="ctx-divider" />
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => {
              closeCtx();
              useEditorStore.getState().bringForward(ctxEntry.cell.cellId, 'front');
            }}
          >
            <ArrowUpToLine size={15} />
            <span>{t('inspector.layer.front')}</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => {
              closeCtx();
              useEditorStore.getState().bringForward(ctxEntry.cell.cellId, 'back');
            }}
          >
            <ArrowDownToLine size={15} />
            <span>{t('inspector.layer.back')}</span>
          </button>
          {Math.abs(ctxEntry.cell.rotation ?? 0) > 0.05 && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => {
                closeCtx();
                const st = useEditorStore.getState();
                st.beginTransaction();
                st.updateCellRotationLive(ctxEntry.cell.cellId, 0);
                st.endTransaction();
              }}
            >
              <RotateCcw size={15} />
              <span>{t('inspector.rotateReset')}</span>
            </button>
          )}
          <div className="ctx-divider" />
          <button
            type="button"
            className="ctx-item is-danger"
            role="menuitem"
            onClick={() => {
              closeCtx();
              useEditorStore.getState().deleteCell(ctxEntry.cell.cellId);
            }}
          >
            <Trash2 size={15} />
            <span>{t('inspector.delete')}</span>
          </button>
        </div>
      )}
    </section>
  );
}
