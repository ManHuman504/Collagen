import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_SHAPE_PATHS, evaluateScene, generateLayout } from '../../src/domain';
import type { MediaAsset, Project, SceneCell, SceneFrame, ShapeKind, ShapeSpec } from '../../src/domain/types';
import { clearMediaCache, renderScene } from '../../src/render/renderScene';

// ---------------------------------------------------------------------------
// Поддельный 2D-контекст: записывает вызовы вместе с alpha и fillStyle.
// ---------------------------------------------------------------------------

interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface CtxCall {
  method: string;
  args: unknown[];
  alpha: number;
  fillStyle: string;
  /** Матрица трансформации контекста в момент вызова. */
  matrix: Matrix;
}

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

class FakeCtx {
  calls: CtxCall[] = [];
  fillStyle = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
  matrix: Matrix = { ...IDENTITY };
  private matrixStack: Matrix[] = [];

  private rec(method: string, args: unknown[]): void {
    this.calls.push({
      method,
      args,
      alpha: this.globalAlpha,
      fillStyle: String(this.fillStyle),
      matrix: { ...this.matrix },
    });
  }

  save(): void {
    this.matrixStack.push({ ...this.matrix });
    this.rec('save', []);
  }
  restore(): void {
    const prev = this.matrixStack.pop();
    if (prev) this.matrix = prev;
    this.rec('restore', []);
  }
  setTransform(...a: unknown[]): void {
    if (a.length === 1 && a[0] && typeof a[0] === 'object') {
      const m = a[0] as Partial<Matrix>;
      this.matrix = {
        a: m.a ?? 0,
        b: m.b ?? 0,
        c: m.c ?? 0,
        d: m.d ?? 0,
        e: m.e ?? 0,
        f: m.f ?? 0,
      };
    } else if (a.length >= 6) {
      const [a0, b0, c0, d0, e0, f0] = a as number[];
      this.matrix = { a: a0, b: b0, c: c0, d: d0, e: e0, f: f0 };
    }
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
  translate(x: number, y: number): void {
    const m = this.matrix;
    m.e += m.a * x + m.c * y;
    m.f += m.b * x + m.d * y;
    this.rec('translate', [x, y]);
  }
  scale(sx: number, sy: number): void {
    const m = this.matrix;
    m.a *= sx;
    m.b *= sx;
    m.c *= sy;
    m.d *= sy;
    this.rec('scale', [sx, sy]);
  }
  rotate(angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const m = this.matrix;
    const { a, b, c, d } = m;
    m.a = a * cos + c * sin;
    m.b = b * cos + d * sin;
    m.c = -a * sin + c * cos;
    m.d = -b * sin + d * cos;
    this.rec('rotate', [angle]);
  }
  fill(): void {
    this.rec('fill', []);
  }
  drawImage(...a: unknown[]): void {
    this.rec('drawImage', a);
  }
  getTransform(): Matrix {
    return { ...this.matrix };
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
let emptyVideoDims = new Set<string>();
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
  loop = false;
  paused = true;
  ended = false;
  playCalls = 0;
  pauseCalls = 0;
  playRejects = false;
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
    // Как в браузере: позиция обновляется сразу, а готового кадра во время seek нет.
    this._cur = t;
    if (this.readyState < 1) return;
    this.seeking = true;
    // Пока идёт seek, readyState падает до HAVE_METADATA.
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
      if (emptyVideoDims.has(url)) {
        this.videoWidth = 0;
        this.videoHeight = 0;
      }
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
  play(): Promise<void> {
    this.playCalls += 1;
    if (this.playRejects) {
      return Promise.reject(new Error('NotAllowedError'));
    }
    this.paused = false;
    this.ended = false;
    return Promise.resolve();
  }
  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }
  /** Подвинуть позицию, как будто видео играет (без события seek). */
  advance(dt: number): void {
    this._cur += dt;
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
  emptyVideoDims = new Set();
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

type DrawOpts = boolean | { preview?: boolean; playing?: boolean };

async function draw(project: Project, scene: SceneFrame, w: number, h: number, opts: DrawOpts = {}): Promise<FakeCtx> {
  const ctx = new FakeCtx();
  lastPageCtx = ctx;
  const renderOpts = typeof opts === 'boolean' ? (opts ? { preview: true } : undefined) : opts;
  await renderScene(ctx as unknown as CanvasRenderingContext2D, project, scene, w, h, renderOpts);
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
    // zoom < 1 теперь допустим: cover-база 1800×900 × 0.2 = 360×180 (меньше ячейки 400×900),
    // картинка центрируется: dx = 200 - 180 = 20, dy = 450 - 90 = 360.
    const scene3 = makeScene({
      ...base,
      cells: [makeCell({ mediaId: 'img3', w: 0.5, crop: { zoom: 0.2, offsetX: 0, offsetY: 0 } })],
    });
    const ctx3 = await draw(project, scene3, 800, 900);
    d = ctx3.draws();
    expect(d[0].args.slice(1)).toEqual([20, 360, 360, 180]);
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
  it('все SVG-формы из BUILTIN_SHAPE_PATHS (включая diamond/hexagon/triangle/leaf/flower) подхватываются без хардкода', async () => {
    imageSpecs.set('u', { w: 10, h: 10 });
    const project = makeProject([imgAsset('img1', 'u')], { frameAspect: 1 });
    const svgKinds = (Object.keys(BUILTIN_SHAPE_PATHS) as ShapeKind[]).filter(
      (k) => BUILTIN_SHAPE_PATHS[k]?.d,
    );
    expect(svgKinds.length).toBeGreaterThanOrEqual(9);
    for (const kind of ['diamond', 'hexagon', 'triangle', 'leaf', 'flower'] as ShapeKind[]) {
      expect(svgKinds).toContain(kind);
    }
    // Ячейка 400×300 внутри кадра 800×800 (canvasAspect 1) → viewBox растягивается на 400×300.
    for (const kind of svgKinds) {
      clearMediaCache();
      const def = BUILTIN_SHAPE_PATHS[kind]!;
      const scene = makeScene({
        canvasAspect: 1,
        cells: [makeCell({ w: 0.5, h: 0.375, shape: { kind } })],
      });
      const ctx = await draw(project, scene, 800, 800);
      expect(ctx.draws()).toHaveLength(1);
      const clipCall = ctx.calls.find((c) => c.method === 'clip' && c.args.length === 1);
      expect(clipCall, `clip(Path2D) для формы ${kind}`).toBeTruthy();
      expect((clipCall?.args[0] as FakePath2D).d).toBe(def.d);
      const scaleCall = ctx.calls.find((c) => c.method === 'scale');
      const vb = def.viewBox;
      expect(scaleCall?.args[0]).toBeCloseTo(400 / vb[2], 6);
      expect(scaleCall?.args[1]).toBeCloseTo(300 / vb[3], 6);
    }
  });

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

// ---------------------------------------------------------------------------
// Режимы заполнения (cover / contain / stretch) и zoom < 1
// ---------------------------------------------------------------------------

type CropWithMode = { zoom: number; offsetX: number; offsetY: number; mode?: string };

/** CropState с опциональным mode (домен может ещё не знать про поле — читаем структурно). */
function cropOf(zoom: number, offsetX = 0, offsetY = 0, mode?: string): SceneCell['crop'] {
  const c: CropWithMode = { zoom, offsetX, offsetY };
  if (mode !== undefined) c.mode = mode;
  return c as unknown as SceneCell['crop'];
}

describe('renderScene: режимы заполнения и zoom < 1', () => {
  // Кадр 800×800, canvasAspect 1, ячейка 0.5×0.5 в (0,0) → 400×400; изображение 200×100.
  async function cellDraw(crop: SceneCell['crop']): Promise<number[]> {
    imageSpecs.set('fill', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img1', 'fill', 200, 100)], { frameAspect: 1 });
    const scene = makeScene({
      canvasAspect: 1,
      cells: [makeCell({ w: 0.5, h: 0.5, crop })],
    });
    const ctx = await draw(project, scene, 800, 800);
    const draws = ctx.draws();
    expect(draws).toHaveLength(1);
    expect(draws[0].args[0]).toBeInstanceOf(FakeImage);
    return draws[0].args.slice(1) as number[];
  }

  it('cover (режим по умолчанию): zoom < 1 уменьшает картинку; сдвиг ограничен стенами ячейки', async () => {
    // cover-база 200×100 → 800×400; zoom 0.25 → 200×100, по центру ячейки 400×400: dx=100, dy=150.
    expect(await cellDraw(cropOf(0.25))).toEqual([100, 150, 200, 100]);
    // offsetX=1 ограничивается 0.25 → правый край картинки у правого края ячейки (dx=200).
    // offsetY=10 ограничивается 0.375 → нижний край у нижнего края ячейки (dy=300).
    expect(await cellDraw(cropOf(0.25, 1, 10))).toEqual([200, 300, 200, 100]);
    // Отрицательные смещения так же ограничиваются: картинка остаётся полностью внутри ячейки.
    expect(await cellDraw(cropOf(0.25, -99, -99))).toEqual([0, 0, 200, 100]);
    // Без mode (или mode='cover') — прежний cover: zoom 1 → 800×400, dx = 200 - 400 = -200.
    expect(await cellDraw(cropOf(1))).toEqual([-200, 0, 800, 400]);
    expect(await cellDraw(cropOf(1, 0, 0, 'cover'))).toEqual([-200, 0, 800, 400]);
    // Неизвестный режим трактуется как cover; нулевой/отрицательный zoom — как 1.
    expect(await cellDraw(cropOf(1, 0, 0, 'unknown-mode'))).toEqual([-200, 0, 800, 400]);
    expect(await cellDraw(cropOf(0))).toEqual([-200, 0, 800, 400]);
  });

  it('cover zoom 0.5: по ширине картинка ещё покрывает ячейку, по высоте — меньше', async () => {
    // drawW=400, drawH=200 → сдвиг по X невозможен (0), по Y — ±(|400-200|/2)/400 = ±0.25.
    expect(await cellDraw(cropOf(0.5))).toEqual([0, 100, 400, 200]);
    expect(await cellDraw(cropOf(0.5, 1, -5))).toEqual([0, 0, 400, 200]);
    expect(await cellDraw(cropOf(0.5, -1, 5))).toEqual([0, 200, 400, 200]);
  });

  it('contain: вписывает медиа целиком, центрирует и позволяет двигать в пределах ячейки', async () => {
    // contain zoom 1: baseScale = min(400/200, 400/100) = 2 → 400×200, центр: dy = 200 - 100 = 100.
    expect(await cellDraw(cropOf(1, 0, 0, 'contain'))).toEqual([0, 100, 400, 200]);
    // offsetY=1 → сдвиг 0.25 → dy=200 (нижний край у нижнего края ячейки); по X сдвига нет.
    expect(await cellDraw(cropOf(1, 1, 1, 'contain'))).toEqual([0, 200, 400, 200]);
    expect(await cellDraw(cropOf(1, -5, -5, 'contain'))).toEqual([0, 0, 400, 200]);
    // contain zoom 0.5 → 200×100; сдвиг ±0.25 по X и ±0.375 по Y.
    expect(await cellDraw(cropOf(0.5, 0, 0, 'contain'))).toEqual([100, 150, 200, 100]);
    expect(await cellDraw(cropOf(0.5, 1, -1, 'contain'))).toEqual([200, 0, 200, 100]);
    expect(await cellDraw(cropOf(0.5, -1, 1, 'contain'))).toEqual([0, 300, 200, 100]);
    // contain zoom 2 → 800×400: картинка больше ячейки, доступна панорама ±0.5 по X.
    expect(await cellDraw(cropOf(2, 0, 0, 'contain'))).toEqual([-200, 0, 800, 400]);
    expect(await cellDraw(cropOf(2, 1, 0, 'contain'))).toEqual([0, 0, 800, 400]);
    expect(await cellDraw(cropOf(2, -1, 0, 'contain'))).toEqual([-400, 0, 800, 400]);
  });

  it('stretch: растягивает непропорционально на всю ячейку; zoom масштабирует от размеров ячейки', async () => {
    // stretch zoom 1 → ровно 400×400; сдвиг невозможен (|400-400|/2 = 0).
    expect(await cellDraw(cropOf(1, 0, 0, 'stretch'))).toEqual([0, 0, 400, 400]);
    expect(await cellDraw(cropOf(1, 5, -5, 'stretch'))).toEqual([0, 0, 400, 400]);
    // stretch zoom 0.5 → 200×200: центр (100,100), сдвиг ±0.25.
    expect(await cellDraw(cropOf(0.5, 0, 0, 'stretch'))).toEqual([100, 100, 200, 200]);
    expect(await cellDraw(cropOf(0.5, 1, -1, 'stretch'))).toEqual([200, 0, 200, 200]);
    expect(await cellDraw(cropOf(0.5, -1, 1, 'stretch'))).toEqual([0, 200, 200, 200]);
    // stretch zoom 2 → 800×800, сдвиг ±0.5: offset (1,1) ставит левый верхний угол в (0,0).
    expect(await cellDraw(cropOf(2, 1, 1, 'stretch'))).toEqual([0, 0, 800, 800]);
  });

  it('видео: размеры из videoWidth/videoHeight, а при 0 — из asset.width/height; contain работает и для видео', async () => {
    videoDurations.set('zero', 4);
    emptyVideoDims.add('zero');
    const project = makeProject([vidAsset('v', 'zero', 200, 100, 4)], { frameAspect: 1 });
    const sceneAt = (time: number) =>
      makeScene({
        canvasAspect: 1,
        time,
        background: '#fff',
        cells: [makeCell({ mediaId: 'v', w: 0.5, h: 0.5, crop: cropOf(1, 0, 0, 'contain') })],
      });
    const ctx = await draw(project, sceneAt(0), 800, 800);
    const video = createdVideos.get('zero')![0];
    expect(video.videoWidth).toBe(0);
    expect(video.videoHeight).toBe(0);
    // Ячейка 400×400 в (0,0); contain 200×100 (из asset) → 400×200 по центру: dx=0, dy=100.
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(ctx.draws()[0].args.slice(1)).toEqual([0, 100, 400, 200]);
  });
});

// ---------------------------------------------------------------------------
// Live Photo (asset.live): still при time <= 0.001, видео-часть при time > 0.001
// ---------------------------------------------------------------------------

function liveAsset(
  id: string,
  stillUrl: string,
  videoUrl: string,
  opts: { stillW?: number; stillH?: number; duration?: number; source?: 'ios' | 'android' } = {},
): MediaAsset {
  const live: NonNullable<MediaAsset['live']> = {
    videoUrl,
    source: opts.source ?? 'ios',
  };
  if (opts.duration !== undefined) live.duration = opts.duration;
  return {
    id,
    name: id,
    kind: 'image',
    url: stillUrl,
    width: opts.stillW ?? 200,
    height: opts.stillH ?? 100,
    live,
  };
}

describe('renderScene: Live Photo (asset.live)', () => {
  // Кадр 1280×720 (16:9), canvasAspect 16:9, ячейка во весь холст.
  const liveSceneAt = (time: number) =>
    makeScene({ canvasAspect: 16 / 9, time, cells: [makeCell({ mediaId: 'live' })] });
  const stillArgs = [-80, 0, 1440, 720]; // still 200×100 cover в 1280×720: 1440×720, dx = 640 - 720
  const videoArgs = [0, 0, 1280, 720]; // видео 640×360 cover в 1280×720

  it('time=0 и 0.001 — статичный кадр (Image); time>0.001 — движущаяся часть (video) с точным seek', async () => {
    imageSpecs.set('still', { w: 200, h: 100 });
    videoDurations.set('motion', 4);
    const asset = liveAsset('live', 'still', 'motion', { duration: 2 });
    const project = makeProject([asset], { frameAspect: 16 / 9 });

    let ctx = await draw(project, liveSceneAt(0), 1280, 720);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBeInstanceOf(FakeImage);
    expect(ctx.draws()[0].args.slice(1)).toEqual(stillArgs);
    expect(createdImages.get('still')).toHaveLength(1);
    expect(createdVideos.get('motion')).toBeUndefined(); // видео-часть ещё не создана

    // Ровно на пороге 0.001 — всё ещё статичный кадр.
    ctx = await draw(project, liveSceneAt(0.001), 1280, 720);
    expect(ctx.draws()[0].args[0]).toBeInstanceOf(FakeImage);
    expect(createdVideos.get('motion')).toBeUndefined();

    // Чуть больше порога — движущаяся часть как видео.
    ctx = await draw(project, liveSceneAt(0.002), 1280, 720);
    const video = createdVideos.get('motion')![0];
    expect(video).toBeTruthy();
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(ctx.draws()[0].args.slice(1)).toEqual(videoArgs);
    expect(Math.abs(video.currentTime - 0.002)).toBeLessThanOrEqual(0.03);

    // Экспортный кадр t=1.25: точный seek (1.25 % 2 = 1.25), источник — видео.
    ctx = await draw(project, liveSceneAt(1.25), 1280, 720);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(1.25, 5);
    expect(video.paused).toBe(true); // экспорт всегда ставит видео на паузу
  });

  it('длительность: asset.live.duration важнее длительности клипа; без неё — длительность видео', async () => {
    imageSpecs.set('stillA', { w: 200, h: 100 });
    imageSpecs.set('stillB', { w: 200, h: 100 });
    videoDurations.set('motionA', 4);
    videoDurations.set('motionB', 4);

    // live.duration = 2 при длительности клипа 4: 2.5 % 2 = 0.5 (а не 2.5).
    const pA = makeProject([liveAsset('liveA', 'stillA', 'motionA', { duration: 2 })], { frameAspect: 16 / 9 });
    let ctx = await draw(
      pA,
      makeScene({ canvasAspect: 16 / 9, time: 2.5, cells: [makeCell({ mediaId: 'liveA' })] }),
      1280,
      720,
    );
    let video = createdVideos.get('motionA')![0];
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(0.5, 5);
    expect(ctx.draws()[0].args[0]).toBe(video);

    // Без live.duration: 5.0 % 4 = 1.0.
    const pB = makeProject([liveAsset('liveB', 'stillB', 'motionB')], { frameAspect: 16 / 9 });
    ctx = await draw(
      pB,
      makeScene({ canvasAspect: 16 / 9, time: 5.0, cells: [makeCell({ mediaId: 'liveB' })] }),
      1280,
      720,
    );
    video = createdVideos.get('motionB')![0];
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(1.0, 5);
    expect(ctx.draws()[0].args[0]).toBe(video);
  });

  it('превью Live-движения: фоновый seek, снимок во время seek и возврат к видео', async () => {
    imageSpecs.set('stillC', { w: 200, h: 100 });
    videoDurations.set('motionC', 4);
    const asset = liveAsset('live', 'stillC', 'motionC', { duration: 2 });
    const project = makeProject([asset], { frameAspect: 16 / 9 });

    // Экспорт на t=0.5 → видео-часть на позиции 0.5.
    await draw(project, liveSceneAt(0.5), 1280, 720);
    const video = createdVideos.get('motionC')![0];
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(0.5, 5);

    // Паузное превью на t=1.5 (target = 1.5 % 2): сразу рисует готовый кадр, seek — в фоне.
    const t0 = performance.now();
    let ctx = await draw(project, liveSceneAt(1.5), 1280, 720, true);
    expect(performance.now() - t0).toBeLessThan(SEEK_DELAY_MS / 2);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.seekCalls).toBe(1); // seek отложен на следующий тик

    await new Promise((r) => setTimeout(r, 10));
    expect(video.seekCalls).toBe(2);
    expect(video.currentTime).toBeCloseTo(1.5, 5);
    expect(video.readyState).toBe(1);
    // Во время seek превью рисует снимок последнего кадра, а не плейсхолдер.
    ctx = await draw(project, liveSceneAt(1.5), 1280, 720, true);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBeInstanceOf(FakeSnapshotCanvas);
    expect(ctx.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(false);

    await new Promise((r) => setTimeout(r, SEEK_DELAY_MS + 20));
    ctx = await draw(project, liveSceneAt(1.5), 1280, 720, true);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.currentTime).toBeCloseTo(1.5, 5);
    expect(video.seekCalls).toBe(2);
  });

  it('playing: Live-движение запускается через play() и не ищет кадр на каждом кадре; still при t=0 остаётся картинкой', async () => {
    imageSpecs.set('stillD', { w: 200, h: 100 });
    videoDurations.set('motionD', 4);
    const asset = liveAsset('live', 'stillD', 'motionD', { duration: 2 });
    const project = makeProject([asset], { frameAspect: 16 / 9 });

    // t = 0 в playback-режиме: статичный кадр (Image), видео-часть не создаётся и не играет.
    let ctx = await draw(project, liveSceneAt(0), 1280, 720, { playing: true });
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBeInstanceOf(FakeImage);
    expect(createdVideos.get('motionD')).toBeUndefined();

    // Подготовим видео-часть экспортом на t=0.5 → позиция 0.5, пауза.
    await draw(project, liveSceneAt(0.5), 1280, 720);
    const video = createdVideos.get('motionD')![0];
    expect(video.seekCalls).toBe(1);
    expect(video.paused).toBe(true);

    // Playback на том же времени: play(), loop=true, без нового seek.
    ctx = await draw(project, liveSceneAt(0.5), 1280, 720, { playing: true });
    expect(video.playCalls).toBe(1);
    expect(video.paused).toBe(false);
    expect(video.loop).toBe(true);
    expect(video.seekCalls).toBe(1);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);

    // Небольшой сдвиг таймлайна (0.1 c ≤ 0.25) — без seek и без повторного play().
    ctx = await draw(project, liveSceneAt(0.6), 1280, 720, { playing: true });
    expect(video.seekCalls).toBe(1);
    expect(video.playCalls).toBe(1);
    expect(ctx.draws()[0].args[0]).toBe(video);

    // Расхождение 0.7 c > 0.25 — позиция подтягивается одним seek (target = 1.2 % 2 = 1.2).
    ctx = await draw(project, liveSceneAt(1.2), 1280, 720, { playing: true });
    expect(video.seekCalls).toBe(2);
    expect(video.currentTime).toBeCloseTo(1.2, 5);
    expect(ctx.draws()).toHaveLength(0); // во время seek — плейсхолдер (снимка у этого видео ещё нет)
    await new Promise((r) => setTimeout(r, SEEK_DELAY_MS + 20));
    ctx = await draw(project, liveSceneAt(1.2), 1280, 720, { playing: true });
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.playCalls).toBe(1); // уже играет — повторный play() не нужен
    expect(video.seekCalls).toBe(2);

    // Видео всё ещё играет после playback. Экспорт статичного кадра при t=0 (still)
    // тоже обязан поставить кэшированное live-видео на паузу.
    ctx = await draw(project, liveSceneAt(1.2), 1280, 720, { playing: true });
    expect(video.paused).toBe(false);
    ctx = await draw(project, liveSceneAt(0), 1280, 720);
    expect(video.paused).toBe(true);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBeInstanceOf(FakeImage);
  });
});

// ---------------------------------------------------------------------------
// Плавное воспроизведение (opts.playing)
// ---------------------------------------------------------------------------

describe('renderScene: режим воспроизведения (playing)', () => {
  // Кадр 1280×720 (16:9), canvasAspect 16:9, ячейка во весь холст; видео 640×360.
  const videoSceneAt = (time: number) =>
    makeScene({ canvasAspect: 16 / 9, time, cells: [makeCell({ mediaId: 'v' })] });

  it('запускает видео через play(), ставит loop/muted, не делает seek на каждом кадре', async () => {
    videoDurations.set('p1', 4);
    const project = makeProject([vidAsset('v', 'p1', 640, 360, 4)], { frameAspect: 16 / 9 });

    // Подготовим видео экспортом t=0 (пауза; кадр уже на позиции 0, seek не нужен).
    await draw(project, videoSceneAt(0), 1280, 720);
    const video = createdVideos.get('p1')![0];
    expect(video.seekCalls).toBe(0);
    expect(video.paused).toBe(true);

    // Первый playback-кадр: play(), loop=true, muted, без seek.
    let ctx = await draw(project, videoSceneAt(0), 1280, 720, { playing: true });
    expect(video.playCalls).toBe(1);
    expect(video.paused).toBe(false);
    expect(video.loop).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.seekCalls).toBe(0);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);

    // Несколько кадров подряд с расхождением < 0.25 c — без seek и без повторного play().
    for (const t of [0.016, 0.1, 0.2]) {
      ctx = await draw(project, videoSceneAt(t), 1280, 720, { playing: true });
      expect(ctx.draws()).toHaveLength(1);
      expect(ctx.draws()[0].args[0]).toBe(video);
    }
    expect(video.seekCalls).toBe(0);
    expect(video.playCalls).toBe(1);

    // Расхождение 0.3 c > 0.25 — позиция подтягивается (один seek); пока идёт seek, кадра нет.
    ctx = await draw(project, videoSceneAt(0.3), 1280, 720, { playing: true });
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(0.3, 6);
    expect(ctx.draws()).toHaveLength(0);
    expect(ctx.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(true);

    await new Promise((r) => setTimeout(r, SEEK_DELAY_MS + 10));
    ctx = await draw(project, videoSceneAt(0.3), 1280, 720, { playing: true });
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.playCalls).toBe(1); // видео уже играет — повторный play() не нужен
    expect(video.seekCalls).toBe(1);
  });

  it('зацикливание: у стыка конца и начала клипа расхождение считается по кругу — лишнего seek нет', async () => {
    videoDurations.set('wrap', 4);
    const project = makeProject([vidAsset('v', 'wrap', 640, 360, 4)], { frameAspect: 16 / 9 });
    await draw(project, videoSceneAt(0), 1280, 720);
    const video = createdVideos.get('wrap')![0];
    let ctx = await draw(project, videoSceneAt(0), 1280, 720, { playing: true });
    expect(video.paused).toBe(false);
    expect(ctx.draws()).toHaveLength(1);

    // Видео «доиграло» до 3.98 c, таймлайн перешёл на 4.02 c → target 0.02 c.
    // Круговое расхождение = 0.04 c ≤ 0.25 → seek не нужен.
    video.advance(3.98);
    ctx = await draw(project, videoSceneAt(4.02), 1280, 720, { playing: true });
    expect(video.currentTime).toBeCloseTo(3.98, 5);
    expect(video.seekCalls).toBe(0);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);

    // А расхождение 0.52 c по кругу (4.28 → target 0.8) уже подтягивается.
    video.advance(0.3);
    ctx = await draw(project, videoSceneAt(4.8), 1280, 720, { playing: true });
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(0.8, 5);
  });

  it('две ячейки с одним видео — один video-элемент, синхронизация один раз за кадр', async () => {
    videoDurations.set('shared', 4);
    const project = makeProject([vidAsset('v', 'shared', 640, 360, 4)], { frameAspect: 1 });
    const cells = [
      makeCell({ cellId: 'a', mediaId: 'v', x: 0, y: 0, w: 0.5, h: 1 }),
      makeCell({ cellId: 'b', mediaId: 'v', x: 0.5, y: 0, w: 0.5, h: 1 }),
    ];
    const sceneAt = (time: number) => makeScene({ canvasAspect: 1, time, background: '#fff', cells });
    await draw(project, sceneAt(0), 800, 800);
    const video = createdVideos.get('shared')![0];
    expect(createdVideos.get('shared')).toHaveLength(1);
    expect(video.seekCalls).toBe(0);

    const ctx = await draw(project, sceneAt(0), 800, 800, { playing: true });
    expect(createdVideos.get('shared')).toHaveLength(1);
    expect(video.playCalls).toBe(1); // play() вызван один раз, а не на каждую ячейку
    expect(video.paused).toBe(false);
    expect(video.seekCalls).toBe(0);
    const draws = ctx.draws();
    expect(draws).toHaveLength(2);
    expect(draws[0].args[0]).toBe(video);
    expect(draws[1].args[0]).toBe(video);
  });

  it('паузное превью ставит видео на паузу после playback; экспорт — pause() и точный seek', async () => {
    videoDurations.set('pause', 4);
    const project = makeProject([vidAsset('v', 'pause', 640, 360, 4)], { frameAspect: 16 / 9 });
    await draw(project, videoSceneAt(0), 1280, 720);
    const video = createdVideos.get('pause')![0];
    const pauseCallsAfterExport = video.pauseCalls;

    // Playback: видео играет.
    let ctx = await draw(project, videoSceneAt(0), 1280, 720, { playing: true });
    expect(video.paused).toBe(false);
    expect(video.loop).toBe(true);
    expect(ctx.draws()).toHaveLength(1);

    // Паузное превью: все кэшированные видео ставятся на паузу, loop снимается.
    ctx = await draw(project, videoSceneAt(0.02), 1280, 720, { preview: true });
    expect(video.paused).toBe(true);
    expect(video.loop).toBe(false);
    expect(video.pauseCalls).toBeGreaterThan(pauseCallsAfterExport);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.seekCalls).toBe(0); // |0 - 0.02| ≤ 0.05 — фоновый seek не нужен

    // Снова playback: paused=false у видео → play() вызывается повторно.
    ctx = await draw(project, videoSceneAt(0.02), 1280, 720, { playing: true });
    expect(video.paused).toBe(false);
    expect(video.playCalls).toBe(2);
    expect(video.seekCalls).toBe(0);
    expect(ctx.draws()).toHaveLength(1);

    // Экспорт: видео ставится на паузу и получает точный seek.
    const pausesBefore = video.pauseCalls;
    ctx = await draw(project, videoSceneAt(1.2), 1280, 720);
    expect(video.paused).toBe(true);
    expect(video.loop).toBe(false);
    expect(video.pauseCalls).toBeGreaterThan(pausesBefore);
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(1.2, 5);
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
  });

  it('не ждёт метаданные: пока их нет — плейсхолдер и запрос play(), затем рисует видео без seek', async () => {
    videoDurations.set('fresh', 4);
    const project = makeProject([vidAsset('v', 'fresh', 640, 360, 4)], { frameAspect: 16 / 9 });

    const t0 = performance.now();
    let ctx = await draw(project, videoSceneAt(0.1), 1280, 720, { playing: true });
    expect(performance.now() - t0).toBeLessThan(25);
    const video = createdVideos.get('fresh')![0];
    expect(ctx.draws()).toHaveLength(0);
    expect(ctx.calls.some((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')).toBe(true);
    expect(video.playCalls).toBe(1); // play() запрошен сразу, не дожидаясь метаданных

    // Метаданные и первый кадр подъехали — следующий playback-кадр рисует видео без seek.
    await new Promise((r) => setTimeout(r, 30));
    ctx = await draw(project, videoSceneAt(0.1), 1280, 720, { playing: true });
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(video);
    expect(video.playCalls).toBe(1); // видео уже играет
    expect(video.seekCalls).toBe(0); // расхождение 0.1 c ≤ 0.25 — позиция не подтягивается
  });

  it('видео, выпавшее из кадра (скрытая ячейка), ставится на паузу', async () => {
    videoDurations.set('va', 4);
    videoDurations.set('vb', 4);
    const project = makeProject(
      [vidAsset('a', 'va', 640, 360, 4), vidAsset('b', 'vb', 640, 360, 4)],
      { frameAspect: 1 },
    );
    const cellA = makeCell({ cellId: 'ca', mediaId: 'a', x: 0, y: 0, w: 1, h: 1 });
    const cellB = makeCell({ cellId: 'cb', mediaId: 'b', x: 0, y: 0, w: 1, h: 1 });
    const both = (time: number) => makeScene({ canvasAspect: 1, time, background: '#fff', cells: [cellA, cellB] });
    const onlyA = (time: number) => makeScene({ canvasAspect: 1, time, background: '#fff', cells: [cellA] });
    await draw(project, both(0), 800, 800);
    const va = createdVideos.get('va')![0];
    const vb = createdVideos.get('vb')![0];

    let ctx = await draw(project, both(0), 800, 800, { playing: true });
    expect(va.paused).toBe(false);
    expect(vb.paused).toBe(false);
    expect(ctx.draws()).toHaveLength(2);

    ctx = await draw(project, onlyA(0.016), 800, 800, { playing: true });
    expect(va.paused).toBe(false); // продолжает играть
    expect(vb.paused).toBe(true); // выпало из кадра — на паузе
    expect(ctx.draws()).toHaveLength(1);
    expect(ctx.draws()[0].args[0]).toBe(va);
  });

  it('отклонённый play() (автоплей запрещён) не ломает рендер', async () => {
    videoDurations.set('deny', 4);
    const project = makeProject([vidAsset('v', 'deny', 640, 360, 4)], { frameAspect: 16 / 9 });
    await draw(project, videoSceneAt(0), 1280, 720);
    const video = createdVideos.get('deny')![0];
    video.playRejects = true;
    const ctx = await draw(project, videoSceneAt(0), 1280, 720, { playing: true });
    expect(video.playCalls).toBe(1);
    expect(video.paused).toBe(true); // play() отклонён — видео осталось на паузе
    expect(ctx.draws()).toHaveLength(1); // но готовый кадр всё равно нарисован
    expect(ctx.draws()[0].args[0]).toBe(video);
  });
});

// ---------------------------------------------------------------------------
// Поворот ячеек (SceneCell.rotation, градусы по часовой стрелке вокруг центра bbox)
// ---------------------------------------------------------------------------

function projectPoint(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

/** Экранный (device) bbox локального прямоугольника после матрицы m. */
function deviceBBox(
  m: Matrix,
  x: number,
  y: number,
  w: number,
  h: number,
): { minX: number; maxX: number; minY: number; maxY: number; width: number; height: number } {
  const pts = [
    projectPoint(m, x, y),
    projectPoint(m, x + w, y),
    projectPoint(m, x + w, y + h),
    projectPoint(m, x, y + h),
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

function expectMatrix(m: Matrix, expected: Partial<Matrix>): void {
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f'] as const) {
    if (expected[key] !== undefined) {
      expect(m[key], `matrix.${key}`).toBeCloseTo(expected[key] as number, 9);
    }
  }
}

describe('renderScene: поворот ячеек (rotation)', () => {
  // Кадр 800×800, canvasAspect 1; ячейка 0.5×0.25 в (0.25, 0.25) → 400×200 в (200,200), центр (400,300).
  const rotCell = (over: Partial<SceneCell> = {}): SceneCell =>
    makeCell({ cellId: 'cell', mediaId: 'img1', x: 0.25, y: 0.25, w: 0.5, h: 0.25, ...over });
  const rotScene = (cells: SceneCell[], time = 0): SceneFrame =>
    makeScene({ canvasAspect: 1, time, background: '#101014', cells });

  it('rotation=90: ячейка 2:1 поворачивается вокруг центра в вертикальный bbox; клип, медиа и соседняя ячейка корректны', async () => {
    imageSpecs.set('rot1', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img1', 'rot1', 200, 100)], { frameAspect: 1 });
    // Вторая ячейка — обычная (без поворота), внизу слева.
    const plain = rotCell({ cellId: 'plain', x: 0, y: 0.75, w: 0.5, h: 0.25, rotation: 0 });

    const ctx = await draw(project, rotScene([rotCell({ rotation: 90 }), plain]), 800, 800);
    const draws = ctx.draws();
    expect(draws).toHaveLength(2);

    // 1) Повёрнутая ячейка рисуется в локальных координатах (0,0,400,200).
    expect(draws[0].args.slice(1)).toEqual([0, 0, 400, 200]);
    // Матрица: translate(400,300) → rotate(π/2) → translate(-200,-100).
    const m = draws[0].matrix;
    expectMatrix(m, { a: 0, b: 1, c: -1, d: 0, e: 500, f: 100 });
    // В экранных координатах локальный прямоугольник 400×200 стал вертикальным 200×400:
    // x 300..500, y 100..500 — вокруг центра (400,300), позиция/размер ячейки не сместились.
    const bbox = deviceBBox(m, 0, 0, 400, 200);
    expect(bbox.minX).toBeCloseTo(300, 6);
    expect(bbox.maxX).toBeCloseTo(500, 6);
    expect(bbox.minY).toBeCloseTo(100, 6);
    expect(bbox.maxY).toBeCloseTo(500, 6);
    expect(bbox.width).toBeCloseTo(200, 6);
    expect(bbox.height).toBeCloseTo(400, 6);
    // По часовой стрелке: локальный левый верхний угол (0,0) → правый верхний (500,100).
    const tl = projectPoint(m, 0, 0);
    expect(tl.x).toBeCloseTo(500, 6);
    expect(tl.y).toBeCloseTo(100, 6);

    // Клип формы (rect) применён под повёрнутой матрицей: локальный rect (0,0,400,200).
    const clipRectCall = ctx.calls.find(
      (c) => c.method === 'rect' && c.args[2] === 400 && c.args[3] === 200,
    );
    expect(clipRectCall?.args).toEqual([0, 0, 400, 200]);
    expectMatrix(clipRectCall!.matrix, { a: 0, b: 1, c: -1, d: 0, e: 500, f: 100 });

    // Трансформации: ровно один rotate (π/2) и два translate (к центру и в локальные координаты).
    const rotates = ctx.calls.filter((c) => c.method === 'rotate');
    expect(rotates).toHaveLength(1);
    expect(rotates[0].args[0]).toBeCloseTo(Math.PI / 2, 9);
    expect(ctx.calls.filter((c) => c.method === 'translate').map((c) => c.args)).toEqual([
      [400, 300],
      [-200, -100],
    ]);

    // 2) Соседняя ячейка не затронута поворотом: абсолютные координаты, единичная матрица.
    // Ячейка (0,600,400,200), изображение 200×100 → cover 2× → [0,600,400,200].
    expect(draws[1].args.slice(1)).toEqual([0, 600, 400, 200]);
    expect(draws[1].matrix).toEqual(IDENTITY);
    // Стек save/restore сбалансирован, матрица после кадра — единичная.
    expect(ctx.matrix).toEqual(IDENTITY);
    expect(ctx.calls.filter((c) => c.method === 'save').length).toBe(
      ctx.calls.filter((c) => c.method === 'restore').length,
    );
    // Глобальная прозрачность не утекла из повёрнутой ячейки.
    expect(draws[1].alpha).toBe(1);
  });

  it('rotation=0 эквивалентна отсутствию поворота (как и 360°); rotation=180 переворачивает медиа, сохраняя bbox', async () => {
    imageSpecs.set('rot2', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img1', 'rot2', 200, 100)], { frameAspect: 1 });

    const ctxAbsent = await draw(project, rotScene([rotCell()]), 800, 800);
    clearMediaCache();
    const ctxZero = await draw(project, rotScene([rotCell({ rotation: 0 })]), 800, 800);

    // rotation=0: единичная матрица, никаких rotate/translate, вызовы совпадают с вариантом без поля.
    expect(ctxZero.draws()).toHaveLength(1);
    // Без поворота ячейка рисуется в абсолютных координатах: (200,200,400,200).
    expect(ctxZero.draws()[0].args.slice(1)).toEqual([200, 200, 400, 200]);
    expect(ctxZero.draws()[0].matrix).toEqual(IDENTITY);
    expect(ctxZero.calls.some((c) => c.method === 'rotate')).toBe(false);
    expect(ctxZero.calls.some((c) => c.method === 'translate')).toBe(false);
    const callShape = (c: FakeCtx) =>
      c.calls.map((call) => [
        call.method,
        call.method === 'drawImage' ? call.args.slice(1) : call.args,
      ]);
    expect(callShape(ctxZero)).toEqual(callShape(ctxAbsent));

    // 360° — эквивалент 0°: поворот не применяется.
    clearMediaCache();
    const ctx360 = await draw(project, rotScene([rotCell({ rotation: 360 })]), 800, 800);
    expect(ctx360.calls.some((c) => c.method === 'rotate')).toBe(false);
    expect(ctx360.draws()[0].matrix).toEqual(IDENTITY);
    expect(ctx360.draws()[0].args.slice(1)).toEqual([200, 200, 400, 200]);

    // rotation=180: (x,y) → (600 - x, 400 - y); bbox тот же, но картинка перевёрнута.
    clearMediaCache();
    const ctx180 = await draw(project, rotScene([rotCell({ rotation: 180 })]), 800, 800);
    const d180 = ctx180.draws()[0];
    expect(d180.args.slice(1)).toEqual([0, 0, 400, 200]);
    expectMatrix(d180.matrix, { a: -1, b: 0, c: 0, d: -1, e: 600, f: 400 });
    const bbox = deviceBBox(d180.matrix, 0, 0, 400, 200);
    expect(bbox.minX).toBeCloseTo(200, 6);
    expect(bbox.maxX).toBeCloseTo(600, 6);
    expect(bbox.minY).toBeCloseTo(200, 6);
    expect(bbox.maxY).toBeCloseTo(400, 6);
    // Локальный верхний левый угол (0,0) уходит в правый нижний (600,400); центр остаётся (400,300).
    const tl = projectPoint(d180.matrix, 0, 0);
    expect(tl.x).toBeCloseTo(600, 6);
    expect(tl.y).toBeCloseTo(400, 6);
    const center = projectPoint(d180.matrix, 200, 100);
    expect(center.x).toBeCloseTo(400, 6);
    expect(center.y).toBeCloseTo(300, 6);
  });

  it('rotation применяется к клипу формы (custom SVG, round), плейсхолдеру, Live Photo/видео и fill-режимам', async () => {
    // --- (a) custom SVG-клип и медиа: путь и drawImage — под одной повёрнутой матрицей ---
    imageSpecs.set('rot3', { w: 200, h: 100 });
    const project = makeProject([imgAsset('img1', 'rot3', 200, 100)], { frameAspect: 1 });
    const ctxSvg = await draw(
      project,
      rotScene([
        rotCell({
          rotation: 90,
          shape: { kind: 'custom', path: 'M0 0 L100 0 L100 100 L0 100 Z', viewBox: [0, 0, 100, 100] },
        }),
      ]),
      800,
      800,
    );
    const pathClip = ctxSvg.calls.find((c) => c.method === 'clip' && c.args[0] instanceof FakePath2D)!;
    expect(pathClip).toBeTruthy();
    // Матрица клипа = поворот 90° ([0,1;-1,0;500,100]) × растяжение viewBox 100×100 на 400×200 (scale 4×2).
    expectMatrix(pathClip.matrix, { a: 0, b: 4, c: -2, d: 0, e: 500, f: 100 });
    // После клипа трансформация восстановлена к повёрнутой матрице ячейки — медиа рисуется под ней же.
    expect(ctxSvg.draws()).toHaveLength(1);
    expect(ctxSvg.draws()[0].args.slice(1)).toEqual([0, 0, 400, 200]);
    expectMatrix(ctxSvg.draws()[0].matrix, { a: 0, b: 1, c: -1, d: 0, e: 500, f: 100 });

    // --- (b) скруглённая форма (round) поворачивается вместе с ячейкой ---
    clearMediaCache();
    const ctxRound = await draw(
      project,
      rotScene([rotCell({ rotation: 90, shape: { kind: 'round', radius: 0.1 } })]),
      800,
      800,
    );
    const arcTo = ctxRound.calls.find((c) => c.method === 'arcTo')!;
    expect(arcTo.args[4]).toBe(20); // min(400,200) * 0.1
    expectMatrix(arcTo.matrix, { a: 0, b: 1, c: -1, d: 0, e: 500, f: 100 });
    expect(ctxRound.draws()[0].args.slice(1)).toEqual([0, 0, 400, 200]);

    // --- (c) плейсхолдер (ошибка загрузки) тоже рисуется повёрнутым ---
    imageSpecs.set('broken-rot', 'error');
    const brokenProject = makeProject([imgAsset('img1', 'broken-rot', 200, 100)], { frameAspect: 1 });
    const ctxPh = await draw(brokenProject, rotScene([rotCell({ rotation: 90 })]), 800, 800);
    expect(ctxPh.draws()).toHaveLength(0);
    const dark = ctxPh.calls.find((c) => c.method === 'fillRect' && c.fillStyle === '#26262b')!;
    expect(dark.args).toEqual([0, 0, 400, 200]);
    const phBox = deviceBBox(dark.matrix, 0, 0, 400, 200);
    expect(phBox.minX).toBeCloseTo(300, 6);
    expect(phBox.maxX).toBeCloseTo(500, 6);
    expect(phBox.minY).toBeCloseTo(100, 6);
    expect(phBox.maxY).toBeCloseTo(500, 6);

    // --- (d) Live Photo + rotation=270° + contain: still при t=0, точный кадр видео при t>0.001 ---
    imageSpecs.set('rotStill', { w: 200, h: 200 });
    videoDurations.set('rotMotion', 4);
    const live = liveAsset('live', 'rotStill', 'rotMotion', { stillW: 200, stillH: 200, duration: 2 });
    const liveProject = makeProject([live], { frameAspect: 1 });
    const liveCell = (time: number): SceneFrame =>
      makeScene({
        canvasAspect: 1,
        time,
        background: '#101014',
        cells: [rotCell({ mediaId: 'live', rotation: 270, crop: cropOf(1, 0, 0, 'contain') })],
      });
    // 270° по часовой: (x,y) → (300 + y, 500 - x); локальный прямоугольник становится вертикальным.
    const m270 = { a: 0, b: -1, c: 1, d: 0, e: 300, f: 500 };

    const ctxStill = await draw(liveProject, liveCell(0), 800, 800);
    const stillDraw = ctxStill.draws()[0];
    expect(stillDraw.args[0]).toBeInstanceOf(FakeImage);
    // contain 200×200 в ячейке 400×200 → scale 1 → 200×200 по центру: локально (100, 0, 200, 200).
    expect(stillDraw.args.slice(1)).toEqual([100, 0, 200, 200]);
    expectMatrix(stillDraw.matrix, m270);
    const stillBox = deviceBBox(stillDraw.matrix, 100, 0, 200, 200);
    expect(stillBox.minX).toBeCloseTo(300, 6);
    expect(stillBox.maxX).toBeCloseTo(500, 6);
    expect(stillBox.minY).toBeCloseTo(200, 6);
    expect(stillBox.maxY).toBeCloseTo(400, 6);

    const ctxMotion = await draw(liveProject, liveCell(0.5), 800, 800);
    const videoDraw = ctxMotion.draws()[0];
    const video = createdVideos.get('rotMotion')![0];
    expect(videoDraw.args[0]).toBe(video);
    // Видео 640×360, contain в ячейке 400×200: scale = min(400/640, 200/360) = 0.5556 →
    // 355.56×200, локально dx = (400 - 355.56)/2 = 22.22, dy = 0.
    expect(videoDraw.args[1]).toBeCloseTo(22.2222, 3);
    expect(videoDraw.args[2]).toBeCloseTo(0, 6);
    expect(videoDraw.args[3]).toBeCloseTo(355.5556, 3);
    expect(videoDraw.args[4]).toBeCloseTo(200, 3);
    expectMatrix(videoDraw.matrix, m270);
    // В экранных координатах: по X — высота картинки 200 (300..500), по Y — ширина 355.56 (122.22..477.78).
    const videoBox = deviceBBox(videoDraw.matrix, 22.2222, 0, 355.5556, 200);
    expect(videoBox.minX).toBeCloseTo(300, 3);
    expect(videoBox.maxX).toBeCloseTo(500, 3);
    expect(videoBox.minY).toBeCloseTo(122.222, 3);
    expect(videoBox.maxY).toBeCloseTo(477.778, 3);
    // Live-видео получило точный экспортный seek (0.5 % 2 = 0.5) и стоит на паузе.
    expect(video.seekCalls).toBe(1);
    expect(video.currentTime).toBeCloseTo(0.5, 5);
    expect(video.paused).toBe(true);
  });
});
