import type { MediaAsset } from '../domain/types';
import { translateNow } from '../i18n';
import { useEditorStore } from '../state/editorStore';

/** Imports files into the library and places them on the canvas (auto-layout or target cell). */
export async function importAndPlaceFiles(
  files: File[],
  targetCellId: string | null = null,
  point: { x: number; y: number } | null = null,
  opts: { appendIfFull?: boolean } = {},
): Promise<MediaAsset[]> {
  if (files.length === 0) return [];
  const store = useEditorStore.getState();
  const { assets, failed } = await store.importMedia(files);
  if (failed.length > 0) {
    const names = failed.slice(0, 3).join(', ') + (failed.length > 3 ? '…' : '');
    useEditorStore.getState().showToast(translateNow('media.importFailed', { names }), 'error');
  }
  if (assets.length > 0) {
    useEditorStore.getState().autoPlaceMedia(
      assets.map((a) => a.id),
      targetCellId,
      point,
      { appendIfFull: opts.appendIfFull !== false },
    );
  }
  return assets;
}
