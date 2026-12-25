import { DONATE_URL } from '../config';
import { translateNow } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { openExternal } from './external';

/** Opens the donation page or explains that the link has not been configured yet. */
export function openDonate(): void {
  if (!DONATE_URL) {
    useEditorStore.getState().showToast(translateNow('support.notConfigured'), 'info');
    return;
  }
  void openExternal(DONATE_URL);
}
