// The CLI owns its own upgrade: we only trigger it, surface its failure tail,
// and restart the daemon when that cannot interrupt a running task.
import type { RunResult } from './cli.ts';
import { InstallError } from './install.ts';
import { stderrTail } from './status.ts';

// The CLI's own download timeout is two minutes, so this only catches a hang.
export const CLI_UPDATE_TIMEOUT_MS = 5 * 60_000;

export type UpdateDeps = {
  runUpdate: () => Promise<RunResult>;
  /** Restart after a successful update: the daemon was running and had no task. */
  restart: boolean;
  restartDaemon: () => Promise<RunResult>;
  onPhase: (phase: 'start') => void;
};

export const cliUpdate = async (deps: UpdateDeps): Promise<void> => {
  const run = await deps.runUpdate();
  if (run.timedOut) throw new InstallError('cli-update-timeout', 'xuangene update 在 5 分钟内没有返回');
  if (run.code !== 0) {
    throw new InstallError('cli-update-failed', stderrTail(run.stderr) || `xuangene update 退出码 ${run.code}`);
  }
  if (!deps.restart) return;
  deps.onPhase('start');
  const restarted = await deps.restartDaemon();
  if (restarted.timedOut || restarted.code !== 0) {
    throw new InstallError(
      'cli-updated-daemon-down',
      stderrTail(restarted.stderr) || `xuangene daemon restart 退出码 ${restarted.code}`,
    );
  }
};
