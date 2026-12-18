import type { ChildProcess } from 'node:child_process';

type SpawnedManagedChild = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'>;

interface ManagedProcessRegistration {
  pid?: number;
  child?: SpawnedManagedChild;
  ownerPid?: number;
  port?: number | null;
  binary?: string | null;
  runtime?: string;
  darwinLease?: boolean;
  darwinDirect?: boolean;
}

interface ManagedProcessReapOptions {
  log?: (message: string) => void;
  signal?: AbortSignal;
}

export function registerManagedProcess(entry?: ManagedProcessRegistration): Promise<void>;

export function unregisterManagedProcess(pid?: number, child?: SpawnedManagedChild): Promise<void>;

export function reapOrphanedProcesses(options?: ManagedProcessReapOptions): Promise<{ inspected: number; reaped: number }>;

export function readLinuxProcessIdentity(pid: number): { id: string; exited: boolean } | null;
