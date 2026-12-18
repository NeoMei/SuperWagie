import type { ChildProcessByStdio, SpawnOptions } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

type LeasedChild = ChildProcessByStdio<Writable, Readable, Readable>;

export function canUseDarwinProcessLease(options: Pick<SpawnOptions, 'cwd' | 'env'>): Promise<boolean>;

export function spawnDarwinLeasedProcess(
  binary: string,
  args: string[],
  options?: Pick<SpawnOptions, 'cwd' | 'env'> & { ipc?: boolean },
): LeasedChild;
