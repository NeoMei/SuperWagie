import { resolveSidebarGrouping, useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useUIStore } from '@/stores/useUIStore';
import { create } from 'zustand';
import { captureRuntimeInstance } from '@/lib/runtime-switch';

type CheckoutReveal = {
  projectId: string;
  isCurrentRuntime: () => boolean;
};

const useMachineCheckoutReveal = create<{ request: CheckoutReveal | null }>(() => ({ request: null }));

export const revealMachineCheckout = (project: { id: string }, _checkout: string): void => {
  const display = useSessionDisplayStore.getState();
  if (resolveSidebarGrouping(display) === 'time') display.setSidebarGrouping('project');
  const projectId = project.id;
  if (display.projectDisplayMode === 'single') display.setSingleProjectId(projectId);
  useUIStore.getState().setSidebarOpen(true);
  useUIStore.getState().setSettingsDialogOpen(false);
  useMachineCheckoutReveal.setState({ request: { projectId, isCurrentRuntime: captureRuntimeInstance() } });
};
