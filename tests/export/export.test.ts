import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportProgress, Project } from '../../src/domain/types';

// ---------------------------------------------------------------------------
// Моки Tauri-модулей и домена (evaluateScene не зависит от раскладки).
// ---------------------------------------------------------------------------

const mockState = vi.hoisted(() => ({
  invoke: vi.fn(),
  save: vi.fn(),
  evaluateTimes: [] as number[],
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mockState.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mockState.save }));
vi.mock('../../src/domain', () => ({
  BUILTIN_SHAPE_PATHS: {},
  evaluateScene: (project: any, time: number) => {
    mockState.evaluateTimes.push(time);
    return { time, canvasAspect: project.frameAspect, background: '#f2efe8', cells: [] };
  },
}));

import {
  ExportCancelledError,
  bytesToBase64,
  exportStill,
  exportVideo,
  isTauriRuntime,
  renderStillCanvas,
} from '../../src/export/index';

// ---------------------------------------------------------------------------
// Поддельный DOM: canvas, anchor, URL, video-заглушка.
// ---------------------------------------------------------------------------

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const JPEG_BYTES = new Uint8Array([255, 216, 255, 224, 1, 2, 3, 255, 217]);

interface BlobCall {
  type: string;
  quality: number | undefined;
}

const toBlobCalls: BlobCall[] = [];
const createdCanvases: FakeCanvas[] = [];
const clicks: Array<{ href: string; download: string }> = [];
const blobsByUrl = new Map<string, Blob>();
let blobUrlSeq = 0;

class FakeCtx {
  fillStyle = '#000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
  save(): void {}
  restore(): void {}
  setTransform(): void {}
  clearRect(): void {}
  fillRect(): void {}
  beginPath(): void {}
  rect(): void {}
  clip(): void {}
  drawImage(): void {}
}

class FakeCanvas {
  width = 0;
  height = 0;
  ctx = new FakeCtx();
  constructor() {
    createdCanvases.push(this);
  }
  getContext(type: string): unknown {
    return type === '2d' ? this.ctx : null;
  }
  captureStream(): { getTracks: () => Array<{ stop: () => void }> } {
    return { getTracks: () => [{ stop: () => undefined }] };
  }
  toBlob(cb: (blob: Blob | null) => void, type: string, quality?: number): void {
    toBlobCalls.push({ type, quality });
    const bytes = type === 'image/png' ? PNG_BYTES : JPEG_BYTES;
    setTimeout(() => cb(new Blob([bytes], { type })), 0);
  }
}

const fakeDocument = {
  createElement(tag: string): unknown {
    if (tag === 'canvas') return new FakeCanvas();
    if (tag === 'a') {
      const anchor = {
        href: '',
        download: '',
        rel: '',
        style: {} as Record<string, string>,
        click(): void {
          clicks.push({ href: anchor.href, download: anchor.download });
        },
        remove(): void {},
      };
      return anchor;
    }
    return {};
  },
  body: { appendChild(): void {}, removeChild(): void {} },
};

const g = globalThis as Record<string, unknown>;
const origDocument = g.document;
const origWindow = g.window;
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;
const origMediaRecorder = g.MediaRecorder;
const origHTMLCanvasElement = g.HTMLCanvasElement;

class FakeMediaRecorder {
  static isTypeSupported(type: string): boolean {
    return type === 'video/webm;codecs=vp9' || type === 'video/webm';
  }
  state = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(public stream: unknown, public options?: unknown) {}
  start(): void {
    this.state = 'recording';
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }) });
    }, 5);
  }
  stop(): void {
    this.state = 'inactive';
    setTimeout(() => this.onstop?.(), 5);
  }
}

class FakeHTMLCanvasElement {
  captureStream(): { getTracks: () => Array<{ stop: () => void }> } {
    return { getTracks: () => [{ stop: () => undefined }] };
  }
}

beforeAll(() => {
  g.document = fakeDocument;
  g.window = {};
  URL.createObjectURL = ((blob: Blob) => {
    const url = `blob:mock/${++blobUrlSeq}`;
    blobsByUrl.set(url, blob);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;
});

afterAll(() => {
  g.document = origDocument;
  g.window = origWindow;
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
  g.MediaRecorder = origMediaRecorder;
  g.HTMLCanvasElement = origHTMLCanvasElement;
});

beforeEach(() => {
  mockState.invoke.mockReset();
  mockState.save.mockReset();
  mockState.evaluateTimes.length = 0;
  toBlobCalls.length = 0;
  createdCanvases.length = 0;
  clicks.length = 0;
  blobsByUrl.clear();
  const w = g.window as Record<string, unknown>;
  delete w.__TAURI_INTERNALS__;
  delete w.__TAURI__;
  g.MediaRecorder = origMediaRecorder;
  g.HTMLCanvasElement = origHTMLCanvasElement;
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Фикстуры
// ---------------------------------------------------------------------------

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'Тест',
    frameAspect: 16 / 9,
    media: [],
    cells: {},
    layoutKeys: [],
    mediaKeys: {},
    duration: 1,
    presetId: 'auto',
    layoutManual: false,
    ...overrides,
  };
}

function makeDynamicProject(overrides: Partial<Project> = {}): Project {
  const p = makeProject(overrides);
  // Два ключа макета => коллаж считается анимированным (полный покадровый путь).
  return {
    ...p,
    layoutKeys: [
      { id: 'k0', time: 0, canvasAspect: p.frameAspect, background: '#f2efe8', cells: [] },
      { id: 'k1', time: Math.max(0.1, p.duration), canvasAspect: p.frameAspect, background: '#f2efe8', cells: [] },
    ] as unknown as Project['layoutKeys'],
  };
}

function setTauri(enable: boolean): void {
  const w = g.window as Record<string, unknown>;
  if (enable) w.__TAURI_INTERNALS__ = {};
  else {
    delete w.__TAURI_INTERNALS__;
    delete w.__TAURI__;
  }
}

interface InvokeCall {
  cmd: string;
  args: Record<string, unknown>;
}

function installVideoInvoke(opts: {
  onPush?: (args: Record<string, unknown>, count: number) => void;
  finishError?: string;
} = {}): InvokeCall[] {
  const calls: InvokeCall[] = [];
  let count = 0;
  mockState.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'video_begin':
      case 'video_cancel':
      case 'save_binary_file':
        return null;
      case 'video_push_frame':
        count += 1;
        opts.onPush?.(args, count);
        return count;
      case 'video_finish':
      case 'video_finish_still':
        if (opts.finishError) throw new Error(opts.finishError);
        return null;
      default:
        throw new Error(`Unexpected invoke: ${cmd}`);
    }
  });
  return calls;
}

async function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

// ---------------------------------------------------------------------------
// isTauriRuntime и base64
// ---------------------------------------------------------------------------

describe('isTauriRuntime / bytesToBase64', () => {
  it('определяет наличие Tauri по __TAURI_INTERNALS__', () => {
    expect(isTauriRuntime()).toBe(false);
    setTauri(true);
    expect(isTauriRuntime()).toBe(true);
    setTauri(false);
    expect(isTauriRuntime()).toBe(false);
  });

  it('кодирует байты в base64 без префикса data:', () => {
    expect(bytesToBase64(new Uint8Array([97, 98, 99]))).toBe('YWJj');
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    const big = new Uint8Array(100_000);
    for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
    const b64 = bytesToBase64(big);
    expect(Buffer.from(b64, 'base64').length).toBe(big.length);
    expect(Array.from(Buffer.from(b64, 'base64').subarray(0, 5))).toEqual([0, 1, 2, 3, 4]);
  });
});

// ---------------------------------------------------------------------------
// renderStillCanvas / exportStill
// ---------------------------------------------------------------------------

describe('renderStillCanvas', () => {
  it('создаёт canvas заданной ширины с высотой по frameAspect и оценивает сцену на времени', async () => {
    const project = makeProject({ frameAspect: 16 / 9 });
    const canvas = await renderStillCanvas(project, 2.5, { format: 'png', width: 1600, fileName: 'x' });
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(900);
    expect(mockState.evaluateTimes).toEqual([2.5]);
  });

  it('округляет высоту и не даёт ей стать меньше 1', async () => {
    const project = makeProject({ frameAspect: 21 / 9 });
    const canvas = await renderStillCanvas(project, 0, { format: 'jpeg', width: 1000, fileName: 'x' });
    expect(canvas.width).toBe(1000);
    expect(canvas.height).toBe(Math.round(1000 / (21 / 9)));
  });
});

describe('exportStill: браузерный путь (скачивание)', () => {
  it('PNG: рендерит, кодирует в image/png и скачивает файл с расширением', async () => {
    const progress: ExportProgress[] = [];
    const result = await exportStill(
      makeProject(),
      1.25,
      { format: 'png', width: 1600, fileName: 'Коллаген' },
      (p) => progress.push(p),
    );

    expect(result).toEqual({ fileName: 'Коллаген.png' });
    expect(createdCanvases).toHaveLength(1);
    expect(createdCanvases[0].width).toBe(1600);
    expect(createdCanvases[0].height).toBe(900);
    expect(toBlobCalls).toEqual([{ type: 'image/png', quality: undefined }]);
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe('Коллаген.png');
    expect(mockState.evaluateTimes).toEqual([1.25]);
    expect(progress).toEqual([
      { phase: 'preparing', ratio: 0 },
      { phase: 'rendering', ratio: 0.3 },
      { phase: 'saving', ratio: 0.8 },
      { phase: 'done', ratio: 1 },
    ]);
  });

  it('JPEG: передаёт quality (по умолчанию 0.92) и скачивает .jpg', async () => {
    await exportStill(
      makeProject({ frameAspect: 1 }),
      0,
      { format: 'jpeg', width: 800, fileName: 'афиша.png' },
      undefined,
    );
    expect(toBlobCalls).toEqual([{ type: 'image/jpeg', quality: 0.92 }]);
    expect(clicks[0].download).toBe('афиша.jpg'); // расширение из имени убрано, добавлено .jpg
    expect(createdCanvases[0].width).toBe(800);
    expect(createdCanvases[0].height).toBe(800);

    await exportStill(makeProject(), 0, { format: 'jpeg', width: 320, fileName: 'кадр', quality: 0.6 });
    expect(toBlobCalls[1]).toEqual({ type: 'image/jpeg', quality: 0.6 });
    expect(clicks[1].download).toBe('кадр.jpg');
  });

  it('PDF: встраивает JPEG в PDF с размером страницы по DPI', async () => {
    const result = await exportStill(makeProject(), 0, {
      format: 'pdf',
      width: 1600,
      fileName: 'Постер',
      dpi: 150,
      quality: 0.9,
    });
    expect(result).toEqual({ fileName: 'Постер.pdf' });
    expect(toBlobCalls).toEqual([{ type: 'image/jpeg', quality: 0.9 }]);
    expect(clicks[0].download).toBe('Постер.pdf');

    const click = clicks[0];
    // bytesToBase64 применяется только в Tauri; в браузере PDF уходит Blob-ом напрямую.
    // Проверяем содержимое через перехваченный blob: он создан из Uint8Array PDF.
    const blob = blobsByUrl.get(click.href)!;
    const bytes = await readBlob(blob);
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    // 1600 / 150 * 72 = 768 pt; 900 / 150 * 72 = 432 pt.
    expect(text).toContain('/MediaBox [0 0 768 432]');
    expect(text).toContain('768 0 0 432 0 0 cm');
    expect(text.endsWith('%%EOF\n')).toBe(true);

    // DPI по умолчанию — 300: 1600/300*72 = 384, 900/300*72 = 216.
    await exportStill(makeProject(), 0, { format: 'pdf', width: 1600, fileName: 'Постер' });
    const text2 = Buffer.from(await readBlob(blobsByUrl.get(clicks[1].href)!)).toString('latin1');
    expect(text2).toContain('/MediaBox [0 0 384 216]');
  });

  it('очищает недопустимые символы и подставляет имя по умолчанию', async () => {
    await exportStill(makeProject(), 0, { format: 'png', width: 100, fileName: '  ' });
    expect(clicks[0].download).toBe('Коллаген.png');

    // Случайно переданный путь: берётся только имя файла, недопустимые символы вырезаются.
    await exportStill(makeProject(), 0, { format: 'png', width: 100, fileName: 'a/b:c*?' });
    expect(clicks[1].download).toBe('bc.png');

    await exportStill(makeProject(), 0, { format: 'png', width: 100, fileName: 'dir/sub/имя' });
    expect(clicks[2].download).toBe('имя.png');

    await exportStill(makeProject(), 0, { format: 'png', width: 100, fileName: 'снимок.финал' });
    expect(clicks[3].download).toBe('снимок.финал.png');
  });
});

describe('exportStill: Tauri-путь (диалог + save_binary_file)', () => {
  beforeEach(() => {
    setTauri(true);
    mockState.invoke.mockResolvedValue(null);
  });

  it('PNG: вызывает save с defaultPath и сохраняет байты через save_binary_file', async () => {
    mockState.save.mockResolvedValue('/tmp/выгрузка/Коллаген');
    const result = await exportStill(makeProject(), 0.5, {
      format: 'png',
      width: 800,
      fileName: 'Коллаген',
    });

    expect(result).toEqual({ fileName: 'Коллаген.png', path: '/tmp/выгрузка/Коллаген.png' });
    expect(mockState.save).toHaveBeenCalledTimes(1);
    const saveOpts = mockState.save.mock.calls[0][0];
    expect(saveOpts.defaultPath).toBe('Коллаген.png');
    expect(saveOpts.filters).toEqual([{ name: 'PNG', extensions: ['png'] }]);
    expect(typeof saveOpts.title).toBe('string');

    expect(mockState.invoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = mockState.invoke.mock.calls[0];
    expect(cmd).toBe('save_binary_file');
    expect(args.path).toBe('/tmp/выгрузка/Коллаген.png');
    expect(Array.from(Buffer.from(args.base64Data, 'base64'))).toEqual(Array.from(PNG_BYTES));
    expect(String(args.base64Data).startsWith('data:')).toBe(false);
    expect(clicks).toHaveLength(0); // браузерное скачивание не используется
  });

  it('JPEG: не дублирует расширение, если пользователь оставил .jpeg', async () => {
    mockState.save.mockResolvedValue('/tmp/photo.jpeg');
    const result = await exportStill(makeProject(), 0, {
      format: 'jpeg',
      width: 400,
      fileName: 'photo',
    });
    expect(result).toEqual({ fileName: 'photo.jpeg', path: '/tmp/photo.jpeg' });
    expect(mockState.save.mock.calls[0][0].defaultPath).toBe('photo.jpg');
    expect(mockState.save.mock.calls[0][0].filters).toEqual([
      { name: 'JPEG', extensions: ['jpg', 'jpeg'] },
    ]);
    const args = mockState.invoke.mock.calls[0][1];
    expect(args.path).toBe('/tmp/photo.jpeg');
    expect(Array.from(Buffer.from(args.base64Data, 'base64'))).toEqual(Array.from(JPEG_BYTES));
  });

  it('PDF: сохраняет PDF-байты через save_binary_file', async () => {
    mockState.save.mockResolvedValue('/tmp/doc');
    const result = await exportStill(makeProject(), 0, {
      format: 'pdf',
      width: 1600,
      fileName: 'doc',
      dpi: 300,
      quality: 0.92,
    });
    expect(result).toEqual({ fileName: 'doc.pdf', path: '/tmp/doc.pdf' });
    expect(mockState.save.mock.calls[0][0].defaultPath).toBe('doc.pdf');
    expect(mockState.save.mock.calls[0][0].filters).toEqual([{ name: 'PDF', extensions: ['pdf'] }]);
    const args = mockState.invoke.mock.calls[0][1];
    const bytes = Buffer.from(args.base64Data, 'base64');
    expect(bytes.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(bytes.toString('latin1')).toContain('/MediaBox [0 0 384 216]');
    expect(bytes.toString('latin1').endsWith('%%EOF\n')).toBe(true);
  });

  it('отмена диалога → ExportCancelledError и фаза cancelled в прогрессе', async () => {
    mockState.save.mockResolvedValue(null);
    const progress: ExportProgress[] = [];
    await expect(
      exportStill(
        makeProject(),
        0,
        { format: 'png', width: 800, fileName: 'x' },
        (p) => progress.push(p),
      ),
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(mockState.invoke).not.toHaveBeenCalled();
    expect(progress[progress.length - 1]).toEqual({ phase: 'cancelled', ratio: 0 });
    expect(progress.some((p) => p.phase === 'done')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// exportVideo
// ---------------------------------------------------------------------------

describe('exportVideo: Tauri-путь', () => {
  beforeEach(() => {
    setTauri(true);
  });

  it('MP4: рендерит все кадры, шлёт их в video_push_frame и завершает video_finish', async () => {
    const calls = installVideoInvoke();
    mockState.save.mockResolvedValue('/tmp/видео/ролик.mp4');
    const progress: ExportProgress[] = [];

    const result = await exportVideo(
      makeDynamicProject({ duration: 1, frameAspect: 16 / 9 }),
      { format: 'mp4', width: 800, fps: 30, fileName: 'ролик', quality: 0.8 },
      (p) => progress.push(p),
    );

    expect(result).toEqual({ fileName: 'ролик.mp4', path: '/tmp/видео/ролик.mp4' });
    // Диалог сохранения.
    const saveOpts = mockState.save.mock.calls[0][0];
    expect(saveOpts.defaultPath).toBe('ролик.mp4');
    expect(saveOpts.filters).toEqual([{ name: 'MP4', extensions: ['mp4'] }]);

    // Размеры и начало задания.
    const begin = calls.find((c) => c.cmd === 'video_begin')!;
    expect(begin.args.width).toBe(800);
    expect(begin.args.height).toBe(450);
    const jobId = begin.args.jobId as string;
    expect(typeof jobId).toBe('string');
    expect(jobId.length).toBeGreaterThan(3);

    // 30 кадров JPEG, время t = i / fps.
    // Кадры кодируются в JPEG с quality 0.8 (передано в опциях), а не 0.92 по умолчанию.
    expect(toBlobCalls.length).toBe(30);
    expect(toBlobCalls.every((c) => c.type === 'image/jpeg' && c.quality === 0.8)).toBe(true);

    const pushes = calls.filter((c) => c.cmd === 'video_push_frame');
    expect(pushes).toHaveLength(30);
    expect(pushes.every((c) => c.args.jobId === jobId)).toBe(true);
    expect(Array.from(Buffer.from(pushes[0].args.jpegBase64 as string, 'base64'))).toEqual(
      Array.from(JPEG_BYTES),
    );
    expect(mockState.evaluateTimes).toHaveLength(30);
    expect(mockState.evaluateTimes[0]).toBe(0);
    expect(mockState.evaluateTimes[29]).toBeCloseTo(29 / 30, 10);

    // Кодирование.
    const finish = calls.find((c) => c.cmd === 'video_finish')!;
    expect(finish.args).toMatchObject({
      jobId,
      outputPath: '/tmp/видео/ролик.mp4',
      format: 'mp4',
      fps: 30,
      quality: 0.8,
    });
    expect(calls.some((c) => c.cmd === 'video_cancel')).toBe(false);

    // Прогресс: preparing → rendering (по кадрам) → encoding → saving → done.
    expect(progress[0]).toEqual({ phase: 'preparing', ratio: 0 });
    const rendering = progress.filter((p) => p.phase === 'rendering');
    expect(rendering).toHaveLength(30);
    expect(rendering[0]).toMatchObject({ frame: 1, totalFrames: 30 });
    expect(rendering[29]).toMatchObject({ frame: 30, totalFrames: 30 });
    expect(progress.some((p) => p.phase === 'encoding')).toBe(true);
    expect(progress[progress.length - 2]).toMatchObject({ phase: 'saving' });
    expect(progress[progress.length - 1]).toMatchObject({ phase: 'done', ratio: 1 });
    // Прогресс монотонно не убывает.
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i].ratio).toBeGreaterThanOrEqual(progress[i - 1].ratio);
    }
  });

  it('статичный коллаж: рендерит один кадр и вызывает video_finish_still с длительностью', async () => {
    const calls = installVideoInvoke();
    mockState.save.mockResolvedValue('/tmp/статик.mp4');
    const progress: ExportProgress[] = [];
    const result = await exportVideo(
      makeProject({ duration: 6, frameAspect: 1 }),
      { format: 'mp4', width: 800, fps: 24, fileName: 'статик', quality: 0.8 },
      (p) => progress.push(p),
    );
    expect(result).toEqual({ fileName: 'статик.mp4', path: '/tmp/статик.mp4' });
    // Макет без анимации, медиа и ключей => один рендер вместо 144 кадров.
    expect(mockState.evaluateTimes).toEqual([0]);
    expect(toBlobCalls).toHaveLength(1);
    expect(calls.filter((c) => c.cmd === 'video_push_frame')).toHaveLength(1);
    expect(calls.some((c) => c.cmd === 'video_finish')).toBe(false);
    const finish = calls.find((c) => c.cmd === 'video_finish_still')!;
    expect(finish.args).toMatchObject({
      outputPath: '/tmp/статик.mp4',
      format: 'mp4',
      fps: 24,
      quality: 0.8,
      duration: 6,
    });
    expect(progress.some((p) => p.phase === 'rendering' && p.frame === 1 && p.totalFrames === 1)).toBe(true);
    expect(progress[progress.length - 1]).toMatchObject({ phase: 'done', ratio: 1 });
  });

  it('округляет ширину и высоту до чётных и считает totalFrames = round(duration*fps)', async () => {
    const calls = installVideoInvoke();
    mockState.save.mockResolvedValue('/tmp/out.webm');

    const result = await exportVideo(
      makeDynamicProject({ duration: 1.25, frameAspect: 1 }),
      { format: 'webm', width: 1281, fps: 24, fileName: 'out' },
    );
    expect(result.fileName).toBe('out.webm');
    const begin = calls.find((c) => c.cmd === 'video_begin')!;
    expect(begin.args.width).toBe(1280);
    expect(begin.args.height).toBe(1280);
    expect(calls.filter((c) => c.cmd === 'video_push_frame')).toHaveLength(30); // 1.25 * 24 = 30
    const finish = calls.find((c) => c.cmd === 'video_finish')!;
    expect(finish.args).toMatchObject({ format: 'webm', fps: 24, quality: 0.85 });
    // Без явного quality: JPEG-кадры — 0.92, подсказка кодеку — 0.85.
    expect(toBlobCalls.length).toBe(30);
    expect(toBlobCalls.every((c) => c.type === 'image/jpeg' && c.quality === 0.92)).toBe(true);
    expect(mockState.save.mock.calls[0][0].filters).toEqual([
      { name: 'WEBM', extensions: ['webm'] },
    ]);
  });

  it('GIF: передаёт формат gif и расширение .gif', async () => {
    const calls = installVideoInvoke();
    mockState.save.mockResolvedValue('/tmp/гифка');
    const result = await exportVideo(
      makeDynamicProject({ duration: 0.5, frameAspect: 1 }),
      { format: 'gif', width: 320, fps: 24, fileName: 'гифка' },
    );
    expect(result).toEqual({ fileName: 'гифка.gif', path: '/tmp/гифка.gif' });
    expect(mockState.save.mock.calls[0][0].defaultPath).toBe('гифка.gif');
    expect(mockState.save.mock.calls[0][0].filters).toEqual([
      { name: 'GIF', extensions: ['gif'] },
    ]);
    const finish = calls.find((c) => c.cmd === 'video_finish')!;
    expect(finish.args).toMatchObject({ outputPath: '/tmp/гифка.gif', format: 'gif' });
    expect(calls.filter((c) => c.cmd === 'video_push_frame')).toHaveLength(12);
  });

  it('отмена диалога → ExportCancelledError, video_begin не вызывается', async () => {
    const calls = installVideoInvoke();
    mockState.save.mockResolvedValue(null);
    const progress: ExportProgress[] = [];
    await expect(
      exportVideo(
        makeProject(),
        { format: 'mp4', width: 640, fps: 30, fileName: 'x' },
        (p) => progress.push(p),
      ),
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(calls).toHaveLength(0);
    expect(progress[progress.length - 1]).toEqual({ phase: 'cancelled', ratio: 0 });
  });

  it('уже отменённый signal: ExportCancelledError до диалога', async () => {
    const calls = installVideoInvoke();
    const controller = new AbortController();
    controller.abort();
    await expect(
      exportVideo(
        makeProject(),
        { format: 'mp4', width: 640, fps: 30, fileName: 'x' },
        undefined,
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(mockState.save).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('отмена в процессе рендера: вызывает video_cancel и не вызывает video_finish', async () => {
    const controller = new AbortController();
    const progress: ExportProgress[] = [];
    const calls = installVideoInvoke({
      onPush: (_args, count) => {
        if (count === 3) controller.abort();
      },
    });
    mockState.save.mockResolvedValue('/tmp/ролик.mp4');

    await expect(
      exportVideo(
        makeDynamicProject({ duration: 0.5, frameAspect: 16 / 9 }),
        { format: 'mp4', width: 640, fps: 30, fileName: 'ролик' },
        (p) => progress.push(p),
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(ExportCancelledError);

    const pushes = calls.filter((c) => c.cmd === 'video_push_frame');
    expect(pushes).toHaveLength(3);
    const begin = calls.find((c) => c.cmd === 'video_begin')!;
    const cancel = calls.find((c) => c.cmd === 'video_cancel')!;
    expect(cancel.args.jobId).toBe(begin.args.jobId);
    expect(calls.some((c) => c.cmd === 'video_finish')).toBe(false);
    expect(progress[progress.length - 1]).toEqual({ phase: 'cancelled', ratio: 0 });
  });

  it('отмена во время кодирования: вызывает video_cancel и завершается ExportCancelledError', async () => {
    const controller = new AbortController();
    const calls: InvokeCall[] = [];
    let finishReject: ((e: Error) => void) | null = null;
    let markFinishStarted: () => void = () => {};
    const finishStarted = new Promise<void>((resolve) => {
      markFinishStarted = resolve;
    });
    mockState.save.mockResolvedValue('/tmp/ролик.mp4');
    mockState.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      calls.push({ cmd, args });
      if (cmd === 'video_begin' || cmd === 'video_push_frame' || cmd === 'video_cancel') {
        if (cmd === 'video_cancel' && finishReject) {
          // Имитируем Rust: отмена убивает ffmpeg, и video_finish завершается ошибкой.
          finishReject(new Error('Экспорт отменён'));
        }
        return cmd === 'video_push_frame' ? calls.filter((c) => c.cmd === 'video_push_frame').length : null;
      }
      if (cmd === 'video_finish') {
        markFinishStarted();
        return await new Promise<void>((_resolve, reject) => {
          finishReject = reject;
        });
      }
      throw new Error(`Unexpected invoke: ${cmd}`);
    });
    const progress: ExportProgress[] = [];
    const pending = exportVideo(
      makeDynamicProject({ duration: 0.1, frameAspect: 1 }),
      { format: 'mp4', width: 320, fps: 30, fileName: 'ролик' },
      (p) => progress.push(p),
      controller.signal,
    );
    await finishStarted;
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ExportCancelledError);
    const begin = calls.find((c) => c.cmd === 'video_begin')!;
    const cancels = calls.filter((c) => c.cmd === 'video_cancel');
    expect(cancels.length).toBeGreaterThanOrEqual(1);
    expect(cancels.every((c) => c.args.jobId === begin.args.jobId)).toBe(true);
    expect(progress[progress.length - 1]).toEqual({ phase: 'cancelled', ratio: 0 });
  });

  it('ошибка ffmpeg из video_finish пробрасывается с понятным сообщением', async () => {
    const calls = installVideoInvoke({
      finishError: 'Ошибка кодирования видео (ffmpeg): boom',
    });
    mockState.save.mockResolvedValue('/tmp/ролик.webm');
    await expect(
      exportVideo(
        makeDynamicProject({ duration: 0.1, frameAspect: 1 }),
        { format: 'webm', width: 320, fps: 24, fileName: 'ролик' },
      ),
    ).rejects.toThrow('Ошибка кодирования видео (ffmpeg): boom');
    // video_cancel вызывается для подстраховки (в Rust повторная отмена безвредна).
    const begin = calls.find((c) => c.cmd === 'video_begin')!;
    expect(calls.find((c) => c.cmd === 'video_cancel')?.args.jobId).toBe(begin.args.jobId);
  });
});

describe('exportVideo: браузерный путь', () => {
  it('MP4 и GIF в браузере недоступны — понятная ошибка', async () => {
    await expect(
      exportVideo(makeProject(), { format: 'mp4', width: 640, fps: 30, fileName: 'x' }),
    ).rejects.toThrow('Видеоэкспорт доступен в настольном приложении «Коллаген»');
    await expect(
      exportVideo(makeProject(), { format: 'gif', width: 640, fps: 30, fileName: 'x' }),
    ).rejects.toThrow('Видеоэкспорт доступен в настольном приложении «Коллаген»');
  });

  it('WebM без MediaRecorder в окружении — та же понятная ошибка', async () => {
    await expect(
      exportVideo(makeProject(), { format: 'webm', width: 640, fps: 30, fileName: 'x' }),
    ).rejects.toThrow('Видеоэкспорт доступен в настольном приложении «Коллаген»');
  });

  it('WebM с MediaRecorder записывает поток и скачивает .webm', async () => {
    g.MediaRecorder = FakeMediaRecorder;
    g.HTMLCanvasElement = FakeHTMLCanvasElement;
    const progress: ExportProgress[] = [];
    // 0.04 c * 30 fps = 1.2 → 1 кадр: тест занимает ~100 мс реального времени.
    const result = await exportVideo(
      makeProject({ duration: 0.04, frameAspect: 1 }),
      { format: 'webm', width: 160, fps: 30, fileName: 'клип' },
      (p) => progress.push(p),
    );
    expect(result).toEqual({ fileName: 'клип.webm' });
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe('клип.webm');
    const blob = blobsByUrl.get(clicks[0].href)!;
    expect(blob.type).toBe('video/webm');
    expect(progress[0]).toEqual({ phase: 'preparing', ratio: 0 });
    expect(progress[progress.length - 1]).toMatchObject({ phase: 'done', ratio: 1 });
    expect(progress.some((p) => p.phase === 'rendering' && p.frame === 1)).toBe(true);
  }, 5000);
});
