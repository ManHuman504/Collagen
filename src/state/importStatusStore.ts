import { create } from 'zustand';

export interface ImportStatusState {
  active: boolean;
  names: string[];
  startedAt: number;
}

export const useImportStatusStore = create<ImportStatusState>(() => ({
  active: false,
  names: [],
  startedAt: 0,
}));
