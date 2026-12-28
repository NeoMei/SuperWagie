import React from 'react';

import { planSessionMove, type MoveDestination, type SessionMovePlan } from '@/lib/locations/machine-work-api';

const defaultMoveDestination = (plan: SessionMovePlan | null, directory: string | null): MoveDestination => {
  if (!plan?.worktreeSupported || !directory) return 'existing';
  const entry = plan.checkouts.find((candidate) => candidate.directory === directory);
  return entry?.holder?.dirty || entry?.holder?.diverged || entry?.branchDiverged || entry?.branchClash ? 'worktree' : 'existing';
};

export function useSessionMovePlan(machineId: string, sessionId: string, source: string | null) {
  const [plan, setPlan] = React.useState<SessionMovePlan | null>(null);
  const [checkout, setCheckout] = React.useState<string | null>(null);
  const [destination, setDestination] = React.useState<MoveDestination>('existing');
  const [push, setPush] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    setPlan(null);
    setCheckout(null);
    setDestination('existing');
    setError(null);
    void planSessionMove(machineId, sessionId, source, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      const first = next.checkouts[0]?.directory ?? null;
      setPlan(next);
      setCheckout(first);
      setDestination(defaultMoveDestination(next, first));
      setPush(false);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure : new Error(String(failure)));
    });
    return () => controller.abort();
  }, [machineId, sessionId, source]);

  const selectCheckout = React.useCallback((nextDirectory: string) => {
    setCheckout(nextDirectory);
    setDestination(defaultMoveDestination(plan, nextDirectory));
    setError(null);
  }, [plan]);

  const selectDestination = React.useCallback((nextDestination: MoveDestination) => {
    setDestination(nextDestination);
    setError(null);
  }, []);

  return { plan, checkout, selectCheckout, destination, selectDestination, push, setPush, error, setError };
}
