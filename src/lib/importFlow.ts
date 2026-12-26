import type { MediaAsset } from '../domain/types';
import { translateNow } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { useImportStatusStore } from '../state/importStatusStore';

let importChain: Promise<unknown> = Promise.resolve();

/** Imports files into the library and places them on the canvas (auto-layout or target cell). */
export function importAndPlaceFiles(
  files: File[],
  targetCellId: string | null = null,
  point: { x: number; y: number } | null = null,
  opts: { appendIfFull?: boolean } = {},
): Promise<MediaAsset[]> {
  if (files.length === 0) return Promise.resolve([]);
  const run = async (): Promise<MediaAsset[]> => {
    const names = files.map((f) => f.name);
    useImportStatusStore.setState({ active: true, names, startedAt: Date.now() });
    try {
      const store = useEditorStore.getState();
      const { assets, failed } = await store.importMedia(files);
      if (failed.length > 0) {
        const failedNames = failed.slice(0, 3).join(', ') + (failed.length > 3 ? '…' : '');
        useEditorStore.getState().showToast(translateNow('media.importFailed', { names: failedNames }), 'error');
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
    } finally {
      useImportStatusStore.setState({ active: false, names: [], startedAt: 0 });
    }
  };
  const next = importChain.then(run, run);
  importChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
