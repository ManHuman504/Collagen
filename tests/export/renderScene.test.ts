import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_SHAPE_PATHS, evaluateScene, generateLayout } from '../../src/domain';
import type { MediaAsset, Project, SceneCell, SceneFrame, ShapeSpec } from '../../src/domain/types';
import { clearMediaCache, renderScene } from '../../src/render/renderScene';

// ---------------------------------------------------------------------------
// Поддельный 2D-контекст: записывает вызовы вместе с alpha и fillStyle.
// ---------------------------------------------------------------------------

interface CtxCall {
  method: string;
  args: unknown[];
  alpha: number;
  fillStyle: string;
}

class FakeCtx {
  calls: CtxCall[] = [];
  fillStyle = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';

  private rec(method: string, args: unknown[]): void {
    this.calls.push({ method, args, alpha: this.globalAlpha, fillStyle: String(this.fillStyle) });
  }

  save(): void {
    this.rec('save', []);
  }
  restore(): void {
    this.rec('restore', []);
  }
  setTransform(...a: unknown[]): void {
    this.rec('setTransform', a);
  }
  clearRect(...a: number[]): void {
    this.rec('clearRect', a);
  }
  fillRect(...a: number[]): void {
    this.rec('fillRect', a);
  }
  beginPath(): void {
    this.rec('beginPath', []);
  }
  rect(...a: number[]): void {
    this.rec('rect', a);
  }
  arcTo(...a: number[]): void {
    this.rec('arcTo', a);
  }
  closePath(): void {
    this.rec('closePath', []);
  }
  clip(p?: unknown): void {
    this.rec('clip', p === undefined ? [] : [p]);
  }
  ellipse(...a: number[]): void {
    this.rec('ellipse', a);
  }
  moveTo(...a: number[]): void {
    this.rec('moveTo', a);
  }
  arc(...a: number[]): void {
    this.rec('arc', a);
  }
  translate(...a: number[]): void {
    this.rec('translate', a);
  }
  scale(...a: number[]): void {
    this.rec('scale', a);
  }
  fill(): void {
    this.rec('fill', []);
  }
  drawImage(...a: unknown[]): void {
    this.rec('drawImage', a);
  }
  getTransform(): unknown {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }

  draws(): CtxCall[] {
    return this.calls.filter((c) => c.method === 'drawImage');
  }
}

// ---------------------------------------------------------------------------
// Поддельные Image / Path2D / video / document
// ---------------------------------------------------------------------------

const IMAGE_LOAD_DELAY_MS = 2;
const SEEK_DELAY_MS = 30;

type ImageSpec = { w: number; h: number } | 'error';
let imageSpecs = new Map<string, ImageSpec>();
let createdImages = new Map<string, FakeImage[]>();

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  complete = false;
  private _src = '';

  get src(): string {
    return this._src;
  }
  set src(url: string) {
    this._src = url;
    const spec = imageSpecs.get(url);
    const list = createdImages.get(url) ?? [];
    list.push(this);
    createdImages.set(url, list);
    if (!spec || spec === 'error') {
      setTimeout(() => {
        if (spec === 'error') this.onerror?.();
        else this.onerror?.();
      }, IMAGE_LOAD_DELAY_MS);
      return;
    }
    setTimeout(() => {
      this.naturalWidth = spec.w;
      this.naturalHeight = spec.h;
      this.complete = true;
      this.onload?.();
    }, IMAGE_LOAD_DELAY_MS);
  }
  decode(): Promise<void> {
    return Promise.resolve();
  }
}

class FakePath2D {
  constructor(public readonly d: string) {}
}

class FakeSnapshotCanvas {
  width = 0;
  height = 0;
  ops: Array<{ op: string; args: unknown[] }> = [];
  getContext(type: string): unknown {
    if (type !== '2d') return null;
    const self = this;
    return {
      drawImage: (...args: unknown[]) => {
        self.ops.push({ op: 'drawImage', args });
      },
    };
  }
}

let videoDurations = new Map<string, number>();
let failedVideos = new Set<string>();
let createdVideos = new Map<string, FakeVideo[]>();

class FakeVideo {
  listeners = new Map<string, Array<() => void>>();
  readyState = 0;
  seeking = false;
  videoWidth = 640;
  videoHeight = 360;
  muted = false;
  defaultMuted = false;
  playsInline = false;
  preload = '';
  tabIndex = 0;
  style = { cssText: '' };
  removed = false;
  seekCalls = 0;
  activeSeeks = 0;
  maxActiveSeeks = 0;
  private _duration = NaN;
  private _cur = 0;
  private _src = '';
  private _loaded = false;

  constructor() {
    // регистрируется в src-сеттере, когда известен url
  }

  get src(): string {
    return this._src;
  }
  set src(url: string) {
    this._src = url;
    if (!url) return;
    const list = createdVideos.get(url) ?? [];
    list.push(this);
    createdVideos.set(url, list);
  }

  get duration(): number {
    return this._duration;
  }
  get currentTime(): number {
    return this._cur;
  }
  set currentTime(t: number) {
    if (this.readyState < 1) {
      this._cur = t;
      return;
    }
    this.seeking = true;
    // Как в браузере: пока идёт seek, готового кадра нет (readyState падает до HAVE_METADATA).
    this.readyState = 1;
    this.seekCalls += 1;
    this.activeSeeks += 1;
    this.maxActiveSeeks = Math.max(this.maxActiveSeeks, this.activeSeeks);
    const target = t;
    setTimeout(() => {
      this._cur = target;
      this.seeking = false;
      this.readyState = Math.max(this.readyState, 2);
      this.activeSeeks -= 1;
      this.emit('loadeddata');
      this.emit('seeked');
    }, SEEK_DELAY_MS);
  }

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((f) => f !== fn),
    );
  }
  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  setAttribute(): void {
    /* noop */
  }
  removeAttribute(name: string): void {
    if (name === 'src') {
      this._src = '';
      this._loaded = false;
    }
  }
  load(): void {
    if (!this._src || this._loaded) return;
    this._loaded = true;
    const url = this._src;
    setTimeout(() => {
      if (failedVideos.has(url)) {
        this.emit('error');
        return;
      }
      this._duration = videoDurations.get(url) ?? 4;
      this.readyState = 1;
      this.emit('loadedmetadata');
      // Обычная предзагрузка первого кадра (если не начат seek).
      setTimeout(() => {
        if (this.readyState === 1 && !this.seeking) {
          this.readyState = 2;
          this.emit('loadeddata');
        }
      }, 4);
    }, 2);
  }
  pause(): void {
    /* noop */
  }
  remove(): void {
    this.removed = true;
  }
}

let lastPageCtx: FakeCtx | null = null;

const fakeDocument = {
  createElement(tag: string): unknown {
    if (tag === 'video') return new FakeVideo();
    if (tag === 'canvas') return new FakeSnapshotCanvas();
    throw new Error(`FakeDocument: неожиданный тег ${tag}`);
  },
  body: {
    appendChild(): void {
      /* noop */
    },
  },
};

// ---------------------------------------------------------------------------
// Фикстуры
// ---------------------------------------------------------------------------

const origImage = (globalThis as Record<string, unknown>).Image;
const origPath2D = (globalThis as Record<string, unknown>).Path2D;
const origDocument = (globalThis as Record<string, unknown>).document;

beforeAll(() => {
  (globalThis as Record<string, unknown>).Image = FakeImage;
  (globalThis as Record<string, unknown>).Path2D = FakePath2D;
  (globalThis as Record<string, unknown>).document = fakeDocument;
});

afterAll(() => {
  (globalThis as Record<string, unknown>).Image = origImage;
  (globalThis as Record<string, unknown>).Path2D = origPath2D;
  (globalThis as Record<string, unknown>).document = origDocument;
});

beforeEach(() => {
  imageSpecs = new Map();
  createdImages = new Map();
  videoDurations = new Map();
  failedVideos = new Set();
  createdVideos = new Map();
  lastPageCtx = null;
});

afterEach(() => {
  clearMediaCache();
});

function makeProject(media: MediaAsset[], overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'Тест',
    frameAspect: 16 / 9,
    media,
    cells: {},
    layoutKeys: [],
    mediaKeys: {},
    duration: 6,
    presetId: 'auto',
    layoutManual: false,
    ...overrides,
  };
}

function makeScene(overrides: Partial<SceneFrame> = {}): SceneFrame {
  return { time: 0, canvasAspect: 1, background: '#f0f0f0', cells: [], ...overrides };
}

function makeCell(overrides: Partial<SceneCell> = {}): SceneCell {
  return {
    cellId: 'c1',
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    shape: { kind: 'rect' },
    opacity: 1,
    mediaId: 'img1',
    crop: { zoom: 1, offsetX: 0, offsetY: 0 },
    ...overrides,
  };
}

function imgAsset(id: string, url: string, w = 100, h = 100): MediaAsset {
  return { id, name: id, kind: 'image', url, width: w, height: h };
}

function vidAsset(id: string, url: string, w = 640, h = 360, duration = 4): MediaAsset {
  return { id, name: id, kind: 'video', url, width: w, height: h, duration };
}

async function draw(project: Project, scene: SceneFrame, w: number, h: number, preview = false): Promise<FakeCtx> {
  const ctx = new FakeCtx();
  lastPageCtx = ctx;
  await renderScene(ctx as unknown as CanvasRenderingContext2D, project, scene, w, h, preview ? { preview: true } : undefined);
  return ctx;
}

// ---------------------------------------------------------------------------
// Тесты изображений и геометрии
// ---------------------------------------------------------------------------

describe('renderScene: фон, вписывание холста и медиа', () => {
  it('заливает фон и вписывает квадратный холст в кадр 16:9 по высоте', async () => {
    imageSpecs.set('u1', { w: 100, h: 100 });
    const project = makeProject([imgAsset('img1', 'u1')]);
    const scene = makeScene({ cells: [makeCell()] });

    const ctx = await draw(project, scene, 1600, 900);

    const clear = ctx.calls.find((c) => c.method === 'clearRect');
    expect(clear?.args).toEqual([0, 0, 1600, 900]);
    // Первая заливка — фон кадра.
    const firstFill = ctx.calls.find((c) => c.method === 'fillRect');
    expect(firstFill?.args).toEqual([0, 0, 1600, 900]);
    expect(firstFill?.fillStyle).toBe('#f0f0f0');

    // Холст 900×900 по центру: x = 350.
    const draws = ctx.draws();
    expect(draws).toHaveLength(1);
    const [source, dx, dy, dw, dh] = draws[0].args;
    expect(source).toBeInstanceOf(FakeImage);
    expect([dx, dy, dw, dh]).toEqual([350, 0, 900, 900]);
    expect(draws[0].alpha).toBe(1);

    // Ячейка обрезана прямоугольником формы.
    const clips = ctx.calls.filter((c) => c.method === 'clip');
    const rectClip = clips.find((c) => c.args.length === 0);
    expect(rectClip).toBeTruthy();
    const cellRect = ctx.calls.find((c) => c.method === 'rect' && (c.args[2] === 900 && c.args[3] === 900));
    expect(cellRect?.args).toEqual([350, 0, 900, 900]);
  });

  it('вписывает широкий холст 2:1 в квадратный кадр по ширине (поля сверху и снизу)', async () => {
    imageSpecs.set('u2', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img2', 'u2', 200, 100)], { frameAspect: 1 });
    const scene = makeScene({ canvasAspect: 2, cells: [makeCell({ mediaId: 'img2' })] });

    const ctx = await draw(project, scene, 800, 800);

    // canvasW = 800, canvasH = 400, canvasY = 200; изображение 200×100 → scale 4 → 800×400.
    const draws = ctx.draws();
    expect(draws).toHaveLength(1);
    expect(draws[0].args.slice(1)).toEqual([0, 200, 800, 400]);
  });

  it('учитывает zoom, смещение кропа и ограничивает сдвиг покрытием ячейки', async () => {
    imageSpecs.set('u3', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img3', 'u3', 200, 100)], { frameAspect: 800 / 900 });
    const base = { canvasAspect: 800 / 900, time: 0, background: '#fff' };

    // Ячейка 0.5×1 → 400×900. baseScale = max(400/200, 900/100) = 9 → 1800×900.
    // zoom 2 → 3600×1800. offsetX = 1 → центр 200 + 400 = 600 → dx = -1200.
    // offsetY = 5 ограничивается 0.5 → центр 450 + 450 = 900 → dy = 0.
    const scene = makeScene({
      ...base,
      cells: [
        makeCell({
          mediaId: 'img3',
          w: 0.5,
          crop: { zoom: 2, offsetX: 1, offsetY: 5 },
        }),
      ],
    });
    const ctx = await draw(project, scene, 800, 900);
    let d = ctx.draws();
    expect(d).toHaveLength(1);
    expect(d[0].args.slice(1)).toEqual([-1200, 0, 3600, 1800]);

    clearMediaCache();
    // Отрицательный offsetX = -99 ограничивается -4: центр 200 - 1600 = -1400 → dx = -3200.
    const scene2 = makeScene({
      ...base,
      cells: [
        makeCell({
          mediaId: 'img3',
          w: 0.5,
          crop: { zoom: 2, offsetX: -99, offsetY: -99 },
        }),
      ],
    });
    const ctx2 = await draw(project, scene2, 800, 900);
    d = ctx2.draws();
    expect(d[0].args.slice(1)).toEqual([-3200, -900, 3600, 1800]);

    clearMediaCache();
    // zoom < 1 трактуется как 1.
    const scene3 = makeScene({
      ...base,
      cells: [makeCell({ mediaId: 'img3', w: 0.5, crop: { zoom: 0.2, offsetX: 0, offsetY: 0 } })],
    });
    const ctx3 = await draw(project, scene3, 800, 900);
    d = ctx3.draws();
    expect(d[0].args.slice(1)).toEqual([-700, 0, 1800, 900]);
  });

  it('пропускает ячейки без медиа, с opacity <= 0.002 и рисует в порядке z', async () => {
    imageSpecs.set('a', { w: 50, h: 50 });
    imageSpecs.set('b', { w: 50, h: 50 });
    const project = makeProject([imgAsset('img1', 'a'), imgAsset('img2', 'b')]);
    const scene = makeScene({
      cells: [
        makeCell({ cellId: 'zero', mediaId: 'img1', opacity: 0.001 }),
        makeCell({ cellId: 'empty', mediaId: null }),
        makeCell({ cellId: 'missing', mediaId: 'нет-такого' }),
        makeCell({ cellId: 'second', mediaId: 'img2', opacity: 0.5 }),
        makeCell({ cellId: 'first', mediaId: 'img1', opacity: 0.9 }),
      ],
    });

    const ctx = await draw(project, scene, 800, 800);
    const draws = ctx.draws();
    expect(draws).toHaveLength(2);
    // Порядок z: последний в массиве рисуется позже (первый — img2, затем img1).
    expect(draws[0].alpha).toBe(0.5);
    expect(draws[1].alpha).toBe(0.9);
    expect((draws[0].args[0] as FakeImage).src).toBe('b');
    expect((draws[1].args[0] as FakeImage).src).toBe('a');
  });

  it('рисует тёмный плейсхолдер, если изображение не загрузилось', async () => {
    imageSpecs.set('broken', 'error');
    const project = makeProject([imgAsset('img1', 'broken')]);
    const scene = makeScene({ cells: [makeCell()] });

    const ctx = await draw(project, scene, 800, 450);
    expect(ctx.draws()).toHaveLength(0);
    // Холст 1:1 вписан в кадр 800×450 по высоте: x = 175, размер 450×450.
    const dark = ctx.calls.find((c) => c.method === 'fillRect' && c.fillStyle === '#26262b');
    expect(dark).toBeTruthy();
    expect(dark?.args).toEqual([175, 0, 450, 450]);
  });

  it('кэширует изображения между кадрами и освобождается по clearMediaCache', async () => {
    imageSpecs.set('same', { w: 40, h: 40 });
    const project = makeProject([imgAsset('img1', 'same')]);
    const scene = makeScene({ cells: [makeCell()] });

    await draw(project, scene, 400, 225);
    await draw(project, scene, 400, 225);
    expect(createdImages.get('same')).toHaveLength(1);

    clearMediaCache();
    await draw(project, scene, 400, 225);
    expect(createdImages.get('same')).toHaveLength(2);
  });

  it('fallback на прямоугольник для неизвестной формы и для custom без path', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')]);
    const scene = makeScene({
      cells: [
        makeCell({ shape: { kind: 'неизвестно' } as unknown as ShapeSpec }),
        makeCell({ shape: { kind: 'custom' } }),
      ],
    });
    const ctx = await draw(project, scene, 400, 400);
    const rectClips = ctx.calls.filter(
      (c) => c.method === 'rect' && c.args[2] === 400 && c.args[3] === 400,
    );
    expect(rectClips.length).toBe(2);
  });
});

describe('renderScene: формы-клипы', () => {
  it('round: радиус = min(w,h) * radius и ограничен половиной меньшей стороны', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')], { frameAspect: 1 });
    const scene = makeScene({
      canvasAspect: 1,
      cells: [makeCell({ w: 0.5, h: 0.5, shape: { kind: 'round', radius: 0.1 } })],
    });
    const ctx = await draw(project, scene, 800, 800);
    const arcTos = ctx.calls.filter((c) => c.method === 'arcTo');
    expect(arcTos.length).toBe(4);
    expect(arcTos[0].args[4]).toBe(40); // 400 * 0.1

    clearMediaCache();
    const sceneClamped = makeScene({
      canvasAspect: 1,
      cells: [makeCell({ w: 0.5, h: 0.5, shape: { kind: 'round', radius: 5 } })],
    });
    const ctx2 = await draw(project, sceneClamped, 800, 800);
    const arcTos2 = ctx2.calls.filter((c) => c.method === 'arcTo');
    expect(arcTos2[0].args[4]).toBe(200); // ограничено min(w,h)/2

    clearMediaCache();
    const sceneDefault = makeScene({
      canvasAspect: 1,
      cells: [makeCell({ w: 0.5, h: 0.5, shape: { kind: 'round' } })],
    });
    const ctx3 = await draw(project, sceneDefault, 800, 800);
    const arcTos3 = ctx3.calls.filter((c) => c.method === 'arcTo');
    expect(arcTos3[0].args[4]).toBeCloseTo(22, 5); // 400 * 0.055
  });

  it('pill: радиус = min(w,h)/2; ellipse: рисует эллипс по границам ячейки', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')], { frameAspect: 1 });

    const ctxPill = await draw(
      project,
      makeScene({
        canvasAspect: 1,
        cells: [makeCell({ w: 0.5, h: 0.25, shape: { kind: 'pill' } })], // 400×200 → r = 100
      }),
      800,
      800,
    );
    expect(ctxPill.calls.filter((c) => c.method === 'arcTo')[0].args[4]).toBe(100);

    clearMediaCache();
    const ctxEllipse = await draw(
      project,
      makeScene({
        canvasAspect: 1,
        cells: [makeCell({ w: 0.5, h: 0.25, shape: { kind: 'ellipse' } })],
      }),
      800,
      800,
    );
    const ell = ctxEllipse.calls.find((c) => c.method === 'ellipse');
    expect(ell?.args).toEqual([200, 100, 200, 100, 0, 0, Math.PI * 2]);
    expect(ctxEllipse.calls.some((c) => c.method === 'clip')).toBe(true);
  });

  it('custom: SVG-путь вписывается в ячейку через scale и clip(Path2D)', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')], { frameAspect: 1 });
    const scene = makeScene({
      canvasAspect: 1,
      cells: [
        makeCell({
          w: 0.5,
          h: 0.5,
          shape: { kind: 'custom', path: 'M0 0 L100 0 L100 100 Z', viewBox: [0, 0, 100, 100] },
        }),
      ],
    });
    const ctx = await draw(project, scene, 800, 800);
    const clipCall = ctx.calls.find((c) => c.method === 'clip' && c.args.length === 1);
    expect(clipCall?.args[0]).toBeInstanceOf(FakePath2D);
    expect((clipCall?.args[0] as FakePath2D).d).toBe('M0 0 L100 0 L100 100 Z');
    const scaleCall = ctx.calls.find((c) => c.method === 'scale');
    expect(scaleCall?.args).toEqual([4, 4]); // ячейка 400×400, viewBox 100×100
    // После клипа трансформация возвращается к исходной.
    const transforms = ctx.calls.filter((c) => c.method === 'setTransform');
    expect(transforms[transforms.length - 1].args[0]).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  });

  it('custom без viewBox использует 0 0 100 100; встроенные формы рисуются, если заданы', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')], { frameAspect: 1 });

    const ctx = await draw(
      project,
      makeScene({
        canvasAspect: 1,
        cells: [makeCell({ w: 0.5, h: 0.25, shape: { kind: 'custom', path: 'M0 0 H100 V100 Z' } })],
      }),
      800,
      800,
    );
    const scale = ctx.calls.find((c) => c.method === 'scale');
    expect(scale?.args).toEqual([4, 2]);

    const builtin = BUILTIN_SHAPE_PATHS.arch;
    if (builtin && builtin.d) {
      clearMediaCache();
      const ctxArch = await draw(
        project,
        makeScene({
          canvasAspect: 1,
          cells: [makeCell({ w: 0.5, h: 0.5, shape: { kind: 'arch' } })],
        }),
        800,
        800,
      );
      const clipPathCall = ctxArch.calls.find((c) => c.method === 'clip' && c.args.length === 1);
      expect(clipPathCall).toBeTruthy();
      expect((clipPathCall?.args[0] as FakePath2D).d).toBe(builtin.d);
      const vb = builtin.viewBox;
      const archScale = ctxArch.calls.find((c) => c.method === 'scale');
      expect(archScale?.args).toEqual([400 / vb[2], 400 / vb[3]]);
    }
  });
});

// ---------------------------------------------------------------------------
// Тесты видео
// ---------------------------------------------------------------------------

describe('renderScene: видео', () => {
  it('экспорт ждёт метаданные и seek к нужному времени (с учётом modulo duration)', async () => {
    videoDurations.set('v1', 4);
    const project = makeProject([vidAsset('v1', 'v1')]);
    const scene = makeScene({ canvasAspect: 16 / 9, time: 5.0, cells: [makeCell({ mediaId: 'v1' })] });

    const ctx = await draw(project, scene, 1280, 720);
    const video = createdVideos.get('v1')![0];

    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(1.0, 5); // 5.0 % 4 = 1.0
    const draws = ctx.draws();
    expect(draws).toHaveLength(1);
    expect(draws[0].args[0]).toBe(video);
    expect(draws[0].args.slice(1)).toEqual([0, 0, 1280, 720]);
  });

  it('отрицательное время корректно заворачивается в [0, duration)', async () => {
    videoDurations.set('v2', 4);
    const project = makeProject([vidAsset('v2', 'v2')]);
    const scene = makeScene({ canvasAspect: 16 / 9, time: -0.5, cells: [makeCell({ mediaId: 'v2' })] });

    await draw(project, scene, 640, 360);
    const video = createdVideos.get('v2')![0];
    expect(video.currentTime).toBeCloseTo(3.5, 5);
  });

  it('сериализует seek-запросы: параллельные вызовы не перебивают друг друга', async () => {
    videoDurations.set('v3', 4);
    const project = makeProject([vidAsset('v3', 'v3')]);
    const sceneA = makeScene({ canvasAspect: 16 / 9, time: 0.5, cells: [makeCell({ mediaId: 'v3' })] });
    const sceneB = makeScene({ canvasAspect: 16 / 9, time: 1.5, cells: [makeCell({ mediaId: 'v3' })] });

    const ctxA = new FakeCtx();
    const ctxB = new FakeCtx();
    await Promise.all([
      renderScene(ctxA as unknown as CanvasRenderingContext2D, project, sceneA, 640, 360),
      renderScene(ctxB as unknown as CanvasRenderingContext2D, project, sceneB, 640, 360),
    ]);

    const video = createdVideos.get('v3')![0];
    expect(createdVideos.get('v3')).toHaveLength(1);
    expect(video.maxActiveSeeks).toBe(1);
    expect(video.seekCalls).toBe(2);
    expect(video.currentTime).toBeCloseTo(1.5, 5);
    expect(ctxA.draws()).toHaveLength(1);
    expect(ctxB.draws()).toHaveLength(1);
  });

  it('повторный кадр на том же времени не делает лишний seek', async () => {
    videoDurations.set('v4', 4);
    const project = makeProject([vidAsset('v4', 'v4')]);
    const scene = makeScene({ canvasAspect: 16 / 9, time: 2.0, cells: [makeCell({ mediaId: 'v4' })] });

    await draw(project, scene, 640, 360);
    await draw(project, scene, 640, 360);
    const video = createdVideos.get('v4')![0];
    expect(video.seekCalls).toBe(1);
  });

  it('превью не блокируется на seek: рисует готовый кадр и догоняет позицию в фоне', async () => {
    videoDurations.set('v5', 4);
    const project = makeProject([vidAsset('v5', 'v5')]);
    // Сначала подготовим видео (экспортный кадр в t=0).
    await draw(project, makeScene({ canvasAspect: 16 / 9, time: 0, cells: [makeCell({ mediaId: 'v5' })] }), 640, 360);
    const video = createdVideos.get('v5')![0];
    expect(video.currentTime).toBeCloseTo(0, 5);
    expect(video.seekCalls).toBe(0);

    // Превью на t=2: не ждёт SEEK_DELAY_MS, сразу рисует текущий кадр.
    const t0 = performance.now();
    const ctxPreview = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 2.0, cells: [makeCell({ mediaId: 'v5' })] }),
      640,
      360,
      true,
    );
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(SEEK_DELAY_MS / 2);
    expect(ctxPreview.draws()).toHaveLength(1);
    expect(ctxPreview.draws()[0].args[0]).toBe(video); // нарисован готовый кадр видео
    // seek отложен на следующий тик, чтобы не перевести видео в seeking до drawImage
    expect(video.seekCalls).toBe(0);

    // Следующий тик: seek стартует, видео в состоянии seeking (readyState = 1).
    await new Promise((r) => setTimeout(r, 10));
    expect(video.seekCalls).toBe(1);
    expect(video.readyState).toBe(1);

    // Превью во время seek рисует снимок последнего удачного кадра, а не плейсхолдер.
    const ctxDuringSeek = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 2.0, cells: [makeCell({ mediaId: 'v5' })] }),
      640,
      360,
      true,
    );
    expect(ctxDuringSeek.draws()).toHaveLength(1);
    expect(ctxDuringSeek.draws()[0].args[0]).toBeInstanceOf(FakeSnapshotCanvas);
    expect(ctxDuringSeek.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(false);
    // Снимок сделан из видео 640×360.
    const snapshot = ctxDuringSeek.draws()[0].args[0] as FakeSnapshotCanvas;
    expect([snapshot.width, snapshot.height]).toEqual([640, 360]);
    expect(snapshot.ops.length).toBeGreaterThan(0);

    // В фоне seek доезжает до целевой позиции.
    await new Promise((r) => setTimeout(r, SEEK_DELAY_MS + 30));
    expect(video.currentTime).toBeCloseTo(2.0, 5);
    expect(video.readyState).toBe(2);

    // После завершения seek снова рисуется само видео (лишних seek нет).
    const ctxAfter = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 2.0, cells: [makeCell({ mediaId: 'v5' })] }),
      640,
      360,
      true,
    );
    expect(ctxAfter.draws()).toHaveLength(1);
    expect(ctxAfter.draws()[0].args[0]).toBe(video);
    expect(video.seekCalls).toBe(1);
  });

  it('превью при ещё не загруженном видео рисует плейсхолдер и не зависает', async () => {
    videoDurations.set('v6', 4);
    const project = makeProject([vidAsset('v6', 'v6')]);
    const t0 = performance.now();
    const ctx1 = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 1.0, cells: [makeCell({ mediaId: 'v6' })] }),
      640,
      360,
      true,
    );
    expect(performance.now() - t0).toBeLessThan(25);
    expect(ctx1.draws()).toHaveLength(0);
    expect(ctx1.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(true);

    // Ждём загрузку; превью на том же времени рисует кадр и ставит seek.
    await new Promise((r) => setTimeout(r, 60));
    const ctx2 = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 1.0, cells: [makeCell({ mediaId: 'v6' })] }),
      640,
      360,
      true,
    );
    expect(ctx2.draws()).toHaveLength(1);
    await new Promise((r) => setTimeout(r, SEEK_DELAY_MS + 30));
    const video = createdVideos.get('v6')![0];
    expect(video.currentTime).toBeCloseTo(1.0, 5);
  });

  it('недоступное видео (ошибка декодирования) даёт плейсхолдер и не зависает', async () => {
    failedVideos.add('bad-video');
    const project = makeProject([vidAsset('bad', 'bad-video')]);
    const t0 = performance.now();
    const ctx = await draw(
      project,
      makeScene({ canvasAspect: 16 / 9, time: 1.0, cells: [makeCell({ mediaId: 'bad' })] }),
      640,
      360,
    );
    expect(performance.now() - t0).toBeLessThan(200);
    expect(ctx.draws()).toHaveLength(0);
    expect(ctx.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(true);

    // Повторный кадр тоже быстро даёт плейсхолдер (не ждёт таймаут повторно).
    const t1 = performance.now();
    await draw(project, makeScene({ canvasAspect: 16 / 9, time: 2.0, cells: [makeCell({ mediaId: 'bad' })] }), 640, 360);
    expect(performance.now() - t1).toBeLessThan(50);
  });

  it('clearMediaCache освобождает видео-элементы', async () => {
    videoDurations.set('v7', 4);
    const project = makeProject([vidAsset('v7', 'v7')]);
    await draw(project, makeScene({ canvasAspect: 16 / 9, time: 0, cells: [makeCell({ mediaId: 'v7' })] }), 640, 360);
    const first = createdVideos.get('v7')![0];
    expect(first.removed).toBe(false);

    clearMediaCache();
    expect(first.removed).toBe(true);

    // Кэш очищен: создаётся новый элемент.
    await draw(project, makeScene({ canvasAspect: 16 / 9, time: 0, cells: [makeCell({ mediaId: 'v7' })] }), 640, 360);
    expect(createdVideos.get('v7')).toHaveLength(2);
    expect(createdVideos.get('v7')![1]).not.toBe(first);
  });

  it('освобождает медиа, удалённые из проекта, и пересоздаёт их при возврате', async () => {
    videoDurations.set('vp', 4);
    const withMedia = makeProject([vidAsset('vp', 'vp')]);
    const scene = makeScene({ canvasAspect: 16 / 9, time: 0, cells: [makeCell({ mediaId: 'vp' })] });
    await draw(withMedia, scene, 640, 360);
    const first = createdVideos.get('vp')![0];
    expect(first.removed).toBe(false);

    // Рендер проекта, из которого медиа удалили, освобождает видео-элемент.
    await draw(makeProject([]), makeScene({ canvasAspect: 16 / 9, time: 0, cells: [] }), 640, 360);
    expect(first.removed).toBe(true);

    // Медиа вернули — создаётся новый элемент и кадр снова рисуется.
    const ctx = await draw(withMedia, scene, 640, 360);
    expect(createdVideos.get('vp')).toHaveLength(2);
    expect(ctx.draws()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Интеграция с настоящим доменом: evaluateScene + generateLayout + renderScene
// ---------------------------------------------------------------------------

describe('renderScene: интеграция с реальным доменом', () => {
  it('рисует сцены с разными пресетами, формами и аспектами без ошибок и NaN', async () => {
    imageSpecs.set('u1', { w: 800, h: 600 });
    imageSpecs.set('u2', { w: 600, h: 900 });
    imageSpecs.set('u3', { w: 1000, h: 1000 });
    imageSpecs.set('u4', { w: 1200, h: 800 });
    const assets = [
      imgAsset('img1', 'u1', 800, 600),
      imgAsset('img2', 'u2', 600, 900),
      imgAsset('img3', 'u3', 1000, 1000),
      imgAsset('img4', 'u4', 1200, 800),
    ];

    const first = generateLayout('grid', 4, 1);
    first[0].shape = { kind: 'arch' };
    first[1].shape = { kind: 'heart' };
    first[2].shape = { kind: 'star' };
    first[3].shape = { kind: 'blob' };

    const second = generateLayout('bento', 4, 16 / 9);
    // id ячеек генерируются случайно — связываем раскладки по устойчивым id.
    second.forEach((cell, i) => {
      cell.cellId = first[i].cellId;
    });
    second[0].shape = { kind: 'pill' };
    second[1].shape = { kind: 'ellipse' };
    second[2].shape = { kind: 'round', radius: 0.2 };
    second[3].shape = {
      kind: 'custom',
      path: 'M50 0 C80 0 100 20 100 50 C100 80 80 100 50 100 C20 100 0 80 0 50 C0 20 20 0 50 0 Z',
      viewBox: [0, 0, 100, 100],
    };

    const cellsMeta = Object.fromEntries(
      first.map((cell, i) => [
        cell.cellId,
        { id: cell.cellId, mediaId: `img${i + 1}`, crop: { zoom: 1, offsetX: 0, offsetY: 0 } },
      ]),
    );

    const project: Project = {
      id: 'proj',
      name: 'Интеграционный',
      frameAspect: 16 / 9,
      media: assets,
      cells: cellsMeta,
      layoutKeys: [
        {
          id: 'k0',
          time: 0,
          canvasAspect: 1,
          background: '#f2efe8',
          cells: first,
          easing: 'smooth',
          transition: 'morph',
        },
        {
          id: 'k1',
          time: 3,
          canvasAspect: 16 / 9,
          background: '#1c1c22',
          cells: second,
          easing: 'spring',
          transition: 'morph',
        },
      ],
      mediaKeys: {},
      duration: 3,
      presetId: 'grid',
      layoutManual: false,
    };

    const times = [0, 0.4, 1.5, 2.6, 3.0];
    for (const [w, h] of [
      [1280, 720],
      [900, 900],
      [500, 800],
    ] as const) {
      for (const t of times) {
        clearMediaCache();
        const scene = evaluateScene(project, t);
        const ctx = await draw(project, scene, w, h);
        const draws = ctx.draws();
        if (t === 0 || t === 3.0) {
          expect(draws.length).toBe(4);
        } else {
          expect(draws.length).toBeGreaterThanOrEqual(1);
        }
        for (const c of draws) {
          for (const arg of c.args.slice(1)) {
            expect(typeof arg).toBe('number');
            expect(Number.isFinite(arg as number)).toBe(true);
          }
        }
        // Клип по SVG-пути должен встречаться (arch/heart/star/blob/custom).
        expect(ctx.calls.some((c) => c.method === 'clip' && c.args[0] instanceof FakePath2D)).toBe(true);
      }
    }
  });
});
