/**
 * Core data model for «Коллаген».
 * All geometry is normalized: x/y/w/h live in a 0..1 collage-canvas space.
 * The collage canvas itself is fitted inside the fixed output frame (project.frameAspect)
 * during video export when canvasAspect differs from the frame aspect.
 */

export type ID = string;

export type MediaKind = 'image' | 'video';

export interface LiveInfo {
  /** Runtime object URL of the motion clip (video). Not persisted in project file. */
  videoUrl: string;
  /** Motion clip duration in seconds. */
  duration?: number;
  /** Where the Live Photo came from. */
  source: 'ios' | 'android';
}

export interface MediaAsset {
  id: ID;
  name: string;
  kind: MediaKind;
  /** Runtime object URL (blob:) or other loadable URL. Not persisted in project file. */
  url: string;
  width: number;
  height: number;
  /** Seconds, videos only. */
  duration?: number;
  /** MIME-тип исходного файла (например, image/gif), если известен. */
  mime?: string;
  /**
   * Present for Live Photos / Motion Photos.
   * `kind` stays 'image' and `url` points to the still frame; the motion clip lives here.
   * In Motion (scene time > 0) the renderer draws the motion clip instead of the still.
   */
  live?: LiveInfo;
  /** Служебный флаг: JPEG уже проверялся на встроенный Motion Photo при загрузке. */
  motionChecked?: boolean;
}

export type FillMode = 'cover' | 'contain' | 'stretch';

export interface CropState {
  /** Zoom factor (1 = base size). Values below 1 zoom out; must be > 0. */
  zoom: number;
  /** Shift of the image center, normalized by cell width/height. */
  offsetX: number;
  offsetY: number;
  /** How the media fills the cell shape. Missing on legacy data → treated as 'cover'. */
  mode?: FillMode;
}

export type ShapeKind =
  | 'rect'
  | 'round'
  | 'ellipse'
  | 'pill'
  | 'arch'
  | 'heart'
  | 'star'
  | 'blob'
  | 'diamond'
  | 'hexagon'
  | 'triangle'
  | 'leaf'
  | 'flower'
  | 'custom';

export interface ShapeSpec {
  kind: ShapeKind;
  /** For 'round': corner radius as a fraction of min(w,h), 0..0.5. */
  radius?: number;
  /** For 'custom': SVG path data. */
  path?: string;
  /** For 'custom': [minX, minY, width, height] of the path coordinate system. */
  viewBox?: [number, number, number, number];
}

export type Easing = 'smooth' | 'linear' | 'sharp' | 'spring';

/** How cells appear and disappear in the segment that ends at a layout key. */
export type CellTransition = 'morph' | 'split' | 'pop';

export interface CellLayout {
  cellId: ID;
  x: number;
  y: number;
  w: number;
  h: number;
  shape: ShapeSpec;
  /** 0..1 */
  opacity: number;
  /** Clockwise rotation in degrees around the cell centre. Missing → 0. */
  rotation?: number;
}

export interface LayoutKey {
  id: ID;
  /** Seconds from the start. First key is always at 0. */
  time: number;
  /** Aspect ratio (width / height) of the collage canvas at this key. */
  canvasAspect: number;
  /** CSS hex color, e.g. #f4f1ea */
  background: string;
  /** Draw order = z order: later cells are on top. */
  cells: CellLayout[];
  /** Easing applied to the segment ending at this key. Ignored at the first key. */
  easing: Easing;
  /** Appearance/disappearance style applied to the segment ending at this key. */
  transition: CellTransition;
}

/** Persistent per-cell data that survives layout changes and keyframes. */
export interface CellMeta {
  id: ID;
  mediaId: ID | null;
  /** Base crop, used when there are no media keys yet (and as the value at t=0). */
  crop: CropState;
}

/** Keyframe for zoom/pan inside a cell. */
export interface MediaKey {
  id: ID;
  time: number;
  crop: CropState;
}

export type PresetId =
  | 'auto'
  | 'grid'
  | 'bento'
  | 'hero'
  | 'mosaic'
  | 'stairs'
  | 'cinema'
  | 'strip'
  | 'organic'
  | 'columns'
  | 'tiles'
  | 'fan'
  | 'spotlight';

export interface Project {
  id: ID;
  name: string;
  /** Fixed output frame aspect ratio (width / height). */
  frameAspect: number;
  media: MediaAsset[];
  cells: Record<ID, CellMeta>;
  /** Always sorted by time, always has a key at time 0. */
  layoutKeys: LayoutKey[];
  /** Per-cell crop keyframes, sorted by time. */
  mediaKeys: Record<ID, MediaKey[]>;
  /** Total timeline duration in seconds. */
  duration: number;
  presetId: PresetId;
  /** True after the user manually moves/resizes a cell; affects count changes. */
  layoutManual: boolean;
  /** Optional link to a user-defined custom preset. Not interpreted by the domain logic. */
  activeCustomPresetId?: string | null;
}

/** Fully evaluated frame ready for the renderer. */
export interface SceneCell {
  cellId: ID;
  x: number;
  y: number;
  w: number;
  h: number;
  shape: ShapeSpec;
  opacity: number;
  /** Clockwise rotation in degrees around the cell centre. Missing → 0. */
  rotation?: number;
  mediaId: ID | null;
  crop: CropState;
}

export interface SceneFrame {
  time: number;
  canvasAspect: number;
  background: string;
  cells: SceneCell[];
}

export interface ExportStillOptions {
  format: 'png' | 'jpeg' | 'pdf';
  /** Output width in pixels. Height is derived from project.frameAspect. */
  width: number;
  /** JPEG quality 0..1. */
  quality?: number;
  /** PDF rasterization DPI (page size is derived from pixels / dpi). */
  dpi?: number;
  fileName: string;
  /** Готовый путь сохранения (для очереди экспорта — без повторного диалога). */
  savePath?: string;
}

export interface ExportVideoOptions {
  format: 'mp4' | 'webm' | 'gif';
  /** Output width in pixels. Height is derived from project.frameAspect (rounded to even). */
  width: number;
  fps: number;
  /** Video bitrate/quality hint 0..1; higher = better. */
  quality?: number;
  fileName: string;
  /** Готовый путь сохранения (для очереди экспорта — без повторного диалога). */
  savePath?: string;
}

export type ExportPhase =
  | 'preparing'
  | 'rendering'
  | 'encoding'
  | 'saving'
  | 'done'
  | 'cancelled';

export interface ExportProgress {
  phase: ExportPhase;
  /** 0..1 */
  ratio: number;
  frame?: number;
  totalFrames?: number;
  message?: string;
}

export interface ExportResult {
  fileName: string;
  /** Where the file was saved, if known. */
  path?: string;
}
