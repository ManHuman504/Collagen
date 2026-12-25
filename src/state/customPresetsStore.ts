import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { CellLayout } from '../domain/types';
import { uid } from '../domain/defaults';

export type CustomPresetCell = Omit<CellLayout, 'cellId'>;

export interface CustomPreset {
  id: string;
  name: string;
  aspect: number;
  cells: CustomPresetCell[];
  createdAt: number;
}

interface CustomPresetsState {
  presets: CustomPreset[];
  addPreset: (input: { name: string; aspect: number; cells: CustomPresetCell[] }) => string;
  removePreset: (id: string) => void;
  renamePreset: (id: string, name: string) => void;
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

export function clonePresetCells(cells: CellLayout[]): CustomPresetCell[] {
  return cells.map((c) => ({
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
    shape: { ...c.shape, ...(c.shape.viewBox ? { viewBox: [...c.shape.viewBox] as [number, number, number, number] } : {}) },
    opacity: c.opacity,
    ...(c.rotation != null ? { rotation: c.rotation } : {}),
  }));
}

export const useCustomPresetsStore = create<CustomPresetsState>()(
  persist(
    (set) => ({
      presets: [],
      addPreset: ({ name, aspect, cells }) => {
        const id = uid('preset');
        const next: CustomPreset = {
          id,
          name: name.trim().slice(0, 48),
          aspect,
          cells: cells.map((c) => ({
            ...c,
            shape: {
              ...c.shape,
              ...(c.shape.viewBox ? { viewBox: [...c.shape.viewBox] as [number, number, number, number] } : {}),
            },
          })),
          createdAt: Date.now(),
        };
        set((s) => ({ presets: [next, ...s.presets].slice(0, 40) }));
        return id;
      },
      removePreset: (id) => set((s) => ({ presets: s.presets.filter((p) => p.id !== id) })),
      renamePreset: (id, name) =>
        set((s) => ({
          presets: s.presets.map((p) => (p.id === id ? { ...p, name: name.trim().slice(0, 48) || p.name } : p)),
        })),
    }),
    {
      name: 'collagen-custom-presets',
      storage: createJSONStorage(() => safeStorage() ?? noopStorage),
      partialize: (s) => ({ presets: s.presets }),
    },
  ),
);
