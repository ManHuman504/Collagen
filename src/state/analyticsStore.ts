import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export type AnalyticsConsent = 'unknown' | 'granted' | 'denied';

interface AnalyticsPersisted {
  consent: AnalyticsConsent;
  installationId: string;
  firstSeen: number;
  lastSeen: number;
  sessions: number;
  projectsCreated: number;
  exportsDone: number;
  ratingShownAt: number | null;
  ratingSnoozedUntil: number | null;
  ratedAt: number | null;
}

interface AnalyticsState extends AnalyticsPersisted {
  setConsent: (consent: AnalyticsConsent) => void;
  noteSessionStart: () => void;
  touchLastSeen: () => void;
  noteProjectCreated: () => void;
  noteExportDone: () => void;
  noteRatingShown: () => void;
  snoozeRating: (days?: number) => void;
  markRated: () => void;
  resetInstallationId: () => void;
}

function newInstallationId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `inst_${crypto.randomUUID()}`;
    }
  } catch {
    /* ignore */
  }
  return `inst_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function safeStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* ignore */
  }
  return null;
}

const noopStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

export const useAnalyticsStore = create<AnalyticsState>()(
  persist(
    (set) => {
      const now = Date.now();
      return {
        consent: 'unknown',
        installationId: newInstallationId(),
        firstSeen: now,
        lastSeen: now,
        sessions: 0,
        projectsCreated: 0,
        exportsDone: 0,
        ratingShownAt: null,
        ratingSnoozedUntil: null,
        ratedAt: null,

        setConsent: (consent) => set({ consent }),

        noteSessionStart: () =>
          set((s) => ({
            sessions: s.sessions + 1,
            lastSeen: Date.now(),
          })),

        touchLastSeen: () => set({ lastSeen: Date.now() }),

        noteProjectCreated: () => set((s) => ({ projectsCreated: s.projectsCreated + 1 })),

        noteExportDone: () => set((s) => ({ exportsDone: s.exportsDone + 1 })),

        noteRatingShown: () => set({ ratingShownAt: Date.now() }),

        snoozeRating: (days = 30) =>
          set({
            ratingSnoozedUntil: Date.now() + days * 24 * 60 * 60 * 1000,
          }),

        markRated: () => set({ ratedAt: Date.now() }),

        resetInstallationId: () =>
          set({
            installationId: newInstallationId(),
            firstSeen: Date.now(),
            lastSeen: Date.now(),
            sessions: 0,
          }),
      };
    },
    {
      name: 'collagen-analytics',
      storage: createJSONStorage(() => safeStorage() ?? noopStorage),
      partialize: (state): AnalyticsPersisted => ({
        consent: state.consent,
        installationId: state.installationId,
        firstSeen: state.firstSeen,
        lastSeen: state.lastSeen,
        sessions: state.sessions,
        projectsCreated: state.projectsCreated,
        exportsDone: state.exportsDone,
        ratingShownAt: state.ratingShownAt,
        ratingSnoozedUntil: state.ratingSnoozedUntil,
        ratedAt: state.ratedAt,
      }),
    },
  ),
);

/** Local-only heuristic: when it's reasonable to show the optional rating prompt. */
export function shouldShowRatingPrompt(
  state: Pick<
    AnalyticsPersisted,
    'consent' | 'projectsCreated' | 'exportsDone' | 'sessions' | 'ratingShownAt' | 'ratingSnoozedUntil' | 'ratedAt'
  >,
  now: number,
): boolean {
  if (state.consent !== 'granted') return false;
  if (state.ratedAt) return false;
  if (state.ratingSnoozedUntil && state.ratingSnoozedUntil > now) return false;
  // Don't ask more than once per 14 days even if the prompt was closed without an explicit snooze.
  if (state.ratingShownAt && now - state.ratingShownAt < 14 * 24 * 60 * 60 * 1000) return false;
  const usedEnough =
    (state.projectsCreated >= 1 && state.exportsDone >= 1) ||
    (state.projectsCreated >= 2 && state.sessions >= 2) ||
    (state.exportsDone >= 2 && state.sessions >= 2);
  return usedEnough;
}
