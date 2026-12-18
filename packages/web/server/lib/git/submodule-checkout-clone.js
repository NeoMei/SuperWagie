import { normalizeGitRemoteEndpoint } from './credential-resolver.js';

const SUBMODULE_REFERENCE_ATTEMPT_MS = 30_000;
const SUBMODULE_REFERENCE_TIP_LIMIT = 64;

export async function cloneSubmoduleCheckout({
  operationId, directory, childDirectory, childExists, gitlink, rawEndpoint, controls, deadline, fsImpl, pathImpl,
  openTransport, transferGit, localGit, ensureParentDirectories, findReferenceStore, sameAuxiliaryAuthority,
  safeRevoke, quarantineAndClean, birthtimeHoldsStill, directoryIdentity, operationError, rethrow, phaseError, awaitPhase, awaitMutation,
}) {
  const transfer = await openTransport(directory);
  if (transfer.authority.transportMode === 'managed') await controls.markStepCompleted('authenticated');
  let childHead = '';
  let keepChild = childExists;
  let childIdentity;
  let childBirthtimeHolds = false;
  let leasedContext = transfer.context;
  let clonedGitIdentity;
  let clonedGitBirthtimeHolds = false;
  try {
    if (!childExists) {
      await ensureParentDirectories();
      await awaitMutation(() => fsImpl.mkdir(childDirectory), controls, deadline, async () => {
        const stats = await fsImpl.lstat(childDirectory);
        if (stats.isSymbolicLink() || !stats.isDirectory()) {
          throw operationError('CONFLICT', 'Submodule checkout path ownership changed', 409);
        }
        childBirthtimeHolds = await birthtimeHoldsStill(fsImpl, pathImpl, childDirectory);
        childIdentity = directoryIdentity(await fsImpl.lstat(childDirectory), childBirthtimeHolds);
      });
    }
    const clone = (attempt, destination, cloneDeadline, ownAudit = false, reference) => {
      const env = { ...attempt.context.env, GIT_LFS_SKIP_SMUDGE: '1' };
      if (reference) {
        env.GIT_NO_REPLACE_OBJECTS = '1';
        env.GIT_NO_LAZY_FETCH = '1';
      }
      return transferGit(attempt, [
        ...(reference ? [
          '-c', 'fetch.negotiationAlgorithm=noop',
          '-c', `core.alternateRefsCommand=printf '${reference.advertisedTips.join('\\n')}\\n'`,
        ] : []),
        'clone', '--no-checkout', '--no-tags',
        ...(reference ? ['--reference-if-able', reference.store, '--dissociate'] : []),
        '--', rawEndpoint, destination,
      ], {
        ...attempt.context,
        env,
        secrets: reference ? [...attempt.context.secrets, reference.store, destination] : attempt.context.secrets,
      }, cloneDeadline, { ownAudit });
    };
    const renewTransfer = async () => {
      const previousContext = leasedContext;
      leasedContext = undefined;
      if (await safeRevoke(previousContext, operationId)) rethrow(operationError('UNKNOWN', 'Submodule credential cleanup failed', 500));
      const next = await openTransport(directory);
      leasedContext = next.context;
      if (!sameAuxiliaryAuthority(transfer.authority, next.authority)) {
        throw operationError('REMOTE_CHANGED', 'Git auxiliary endpoint grant changed', 409);
      }
      return next;
    };
    const recordClonedGit = async () => {
      if (!childExists) return;
      const clonedGit = pathImpl.join(childDirectory, '.git');
      clonedGitBirthtimeHolds = await birthtimeHoldsStill(fsImpl, pathImpl, clonedGit);
      clonedGitIdentity = directoryIdentity(await fsImpl.lstat(clonedGit), clonedGitBirthtimeHolds);
    };
    let cloned = false;
    const referenceStore = transfer.authority.transportMode !== 'system'
      && normalizeGitRemoteEndpoint(rawEndpoint).protocol === 'https'
      ? await findReferenceStore() : null;
    if (referenceStore) {
      const now = Date.now();
      const attemptDeadline = now + Math.min(SUBMODULE_REFERENCE_ATTEMPT_MS, Math.floor((deadline - now) / 2));
      const recoverable = (cause) => !phaseError(controls, deadline) && !cause?.cancelled
        && (cause?.timedOut || cause?.code === 'TRANSPORT_FAILED' || cause?.code === 'AUTHENTICATION_FAILED');
      const advertised = await transferGit(transfer, [
        'ls-remote', '--heads', '--', rawEndpoint,
      ], transfer.context, attemptDeadline, { ownAudit: true }).catch((cause) => {
        if (!recoverable(cause)) throw cause;
        return null;
      });
      const tips = Array.from(String(advertised?.stdout ?? '').matchAll(/^([0-9a-f]{40}(?:[0-9a-f]{24})?)\trefs\/heads\/\S+$/gm),
        (match) => match[1]).slice(0, SUBMODULE_REFERENCE_TIP_LIMIT);
      if (tips.length && !phaseError(controls, attemptDeadline)) {
        const assisted = await renewTransfer();
        cloned = await (async () => {
          const destination = await awaitPhase(() => fsImpl.lstat(childDirectory), controls, deadline);
          let staging;
          try {
            let running;
            try {
              await awaitMutation(() => fsImpl.mkdtemp(pathImpl.join(pathImpl.dirname(childDirectory), '.openchamber-submodule-')),
                controls, attemptDeadline, async (created) => { staging = created; });
              running = clone(assisted, staging, attemptDeadline, true, { store: referenceStore, advertisedTips: tips });
              await awaitPhase(() => running, controls, deadline);
            } catch (cause) {
              if (running && staging && phaseError(controls, deadline)) {
                const pendingDirectory = staging;
                staging = undefined;
                void running.catch(() => {}).then(() => fsImpl.rm(pendingDirectory, { recursive: true, force: true })).catch(() => {});
              }
              if (!recoverable(cause)) throw cause;
              return false;
            }
            const current = await awaitPhase(() => fsImpl.lstat(childDirectory), controls, deadline);
            if (!current.isDirectory() || directoryIdentity(current, false) !== directoryIdentity(destination, false)
              || (await awaitPhase(() => fsImpl.readdir(childDirectory), controls, deadline)).length) {
              throw operationError('CONFLICT', 'Submodule checkout path changed or is not empty', 409);
            }
            await awaitMutation(() => fsImpl.rename(
              pathImpl.join(staging, '.git'), pathImpl.join(childDirectory, '.git'),
            ), controls, deadline, recordClonedGit);
            return true;
          } finally {
            if (staging) await fsImpl.rm(staging, { recursive: true, force: true });
          }
        })();
      }
      if (!cloned) await clone(await renewTransfer(), childDirectory, deadline, true);
    } else {
      await clone(transfer, childDirectory, deadline);
    }
    if (!cloned) await recordClonedGit();
    await controls.markStepCompleted('transferred');
    const gitlinkObject = await localGit(childDirectory, ['cat-file', '--batch-check'], controls, deadline,
      { input: Buffer.from(`${gitlink}\n`) });
    if (gitlinkObject === `${gitlink} missing\n`) {
      const cloneContext = leasedContext;
      leasedContext = undefined;
      if (await safeRevoke(cloneContext, operationId)) rethrow(operationError('UNKNOWN', 'Submodule credential cleanup failed', 500));
      const fetchTransfer = await openTransport(childDirectory);
      leasedContext = fetchTransfer.context;
      await transferGit(fetchTransfer, [
        'fetch', '--no-tags', '--no-recurse-submodules', '--', rawEndpoint, gitlink,
      ], fetchTransfer.context, deadline, { ownAudit: true });
    }
    await localGit(childDirectory, ['checkout', '--force', '--detach', gitlink], controls, deadline, { disableLfsFilters: true });
    childHead = (await localGit(childDirectory, ['rev-parse', '--verify', 'HEAD'], controls, deadline)).trim().toLowerCase();
    if (childHead !== gitlink) {
      throw Object.assign(new Error('Submodule checkout does not match its gitlink'), { code: 'INVALID_SUBMODULE_GITLINK' });
    }
    keepChild = true;
  } finally {
    const cleanupFailed = await safeRevoke(leasedContext, operationId);
    if (!keepChild && childIdentity) {
      const cleanup = await quarantineAndClean(childDirectory, operationId, async (moved) => {
        const stats = await fsImpl.lstat(moved);
        return stats.isDirectory() && directoryIdentity(stats, childBirthtimeHolds) === childIdentity;
      });
      if (!cleanup.removed) rethrow(operationError('UNKNOWN', 'Submodule checkout cleanup failed', 500));
    }
    if (childHead !== gitlink && clonedGitIdentity) {
      const cleanup = await quarantineAndClean(pathImpl.join(childDirectory, '.git'), operationId, async (moved) => {
        const stats = await fsImpl.lstat(moved);
        return stats.isDirectory() && directoryIdentity(stats, clonedGitBirthtimeHolds) === clonedGitIdentity;
      });
      if (!cleanup.removed) rethrow(operationError('UNKNOWN', 'Submodule checkout cleanup failed', 500));
    }
    if (cleanupFailed) rethrow(operationError('UNKNOWN', 'Submodule credential cleanup failed', 500));
  }
}
