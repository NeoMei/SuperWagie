import { create } from 'zustand';

/**
 * Which run the Workflows panel shows, per session (or per directory where
 * no session is open). Memory only: one the panel has not been pointed at
 * shows its session's newest run, else the project's.
 */
interface WorkflowPanelState {
  selectedBySession: Record<string, string>;
  select: (sessionId: string, runId: string) => void;
  reset: () => void;
}

const INITIAL = { selectedBySession: {} };

export const useWorkflowPanelStore = create<WorkflowPanelState>((set) => ({
  ...INITIAL,
  select: (sessionId, runId) => set((state) => ({ selectedBySession: { ...state.selectedBySession, [sessionId]: runId } })),
  reset: () => set(INITIAL),
}));
