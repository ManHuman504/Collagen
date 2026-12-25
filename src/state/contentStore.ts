import { create } from 'zustand';

interface ContentModalsState {
  releaseNotesOpen: boolean;
  privacyOpen: boolean;
  openReleaseNotes: () => void;
  closeReleaseNotes: () => void;
  openPrivacy: () => void;
  closePrivacy: () => void;
}

export const useContentModals = create<ContentModalsState>((set) => ({
  releaseNotesOpen: false,
  privacyOpen: false,
  openReleaseNotes: () => set({ releaseNotesOpen: true }),
  closeReleaseNotes: () => set({ releaseNotesOpen: false }),
  openPrivacy: () => set({ privacyOpen: true }),
  closePrivacy: () => set({ privacyOpen: false }),
}));
