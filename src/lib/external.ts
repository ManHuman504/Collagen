function isTauri(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

/**
 * Opens a trusted external URL (donation page, privacy contact, etc.) in the system browser.
 * In Tauri uses the opener plugin; in browser previews — window.open.
 */
export async function openExternal(url: string): Promise<boolean> {
  const target = (url || '').trim();
  if (!/^https?:\/\//i.test(target) && !/^mailto:/i.test(target)) return false;
  if (isTauri()) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(target);
      return true;
    } catch {
      /* fall back to window.open below */
    }
  }
  try {
    window.open(target, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}
