import { useEffect } from 'react';
import { CheckCircle2, CircleAlert, Info } from 'lucide-react';
import { useEditorStore } from '../state/editorStore';

export function ToastViewport() {
  const toast = useEditorStore((s) => s.toast);
  const dismiss = useEditorStore((s) => s.dismissToast);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => dismiss(toast.id), 3200);
    return () => window.clearTimeout(id);
  }, [toast?.id, dismiss]);

  if (!toast) return null;
  return (
    <div className={`toast is-${toast.kind}`} role="status">
      {toast.kind === 'success' ? (
        <CheckCircle2 size={16} />
      ) : toast.kind === 'error' ? (
        <CircleAlert size={16} />
      ) : (
        <Info size={16} />
      )}
      <span>{toast.message}</span>
    </div>
  );
}
