export const isUnbornHeadTarget = async (runGit, target) => {
  const head = await runGit(['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.exitCode !== 1) return false;
  const symbolic = await runGit(['symbolic-ref', '--quiet', 'HEAD']);
  if (!symbolic.success) return false;
  const ref = symbolic.stdout.trim();
  return !target || target === 'HEAD' || target === ref || target === ref.replace(/^refs\/heads\//, '');
};
