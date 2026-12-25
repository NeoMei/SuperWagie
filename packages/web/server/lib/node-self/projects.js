import { repositoryIdentityOfRemotes } from "../projects/repository-identity.js";
const toForwardSlashes = (value) => value.replace(/\\/g, "/");
const baseName = (directory) => toForwardSlashes(directory).replace(/\/+$/, "").split("/").pop() || directory;
export function createNodeProjectsReader(dependencies) {
  const readOne = async ({ id, path, label, icon, color }) => {
    const [remotes, prefix, defaultBranch, worktrees] = await Promise.all([
      dependencies.readRemotes(path).catch(() => null),
      dependencies.readPrefix(path).catch(() => {
        return;
      }),
      dependencies.readDefaultBranch(path).catch(() => null),
      dependencies.readWorktrees(path).catch(() => null)
    ]);
    const root = toForwardSlashes(path);
    return {
      directory: root,
      ...id && { projectId: id },
      name: label || baseName(path),
      ...icon && { icon },
      ...color && { color },
      identity: remotes && repositoryIdentityOfRemotes(remotes),
      identityUnread: !remotes,
      ...prefix !== undefined && { prefix },
      defaultBranch,
      ...worktrees === null && { worktreesUnread: true },
      worktrees: (worktrees ?? []).map(({ path, branch, ...details }) => ({ directory: toForwardSlashes(path), branch: branch || null, ...details })).filter((worktree) => worktree.directory !== root)
    };
  };
  return async () => Promise.all((await dependencies.readProjects()).map(readOne));
}
