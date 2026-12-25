import { parseNodeKey } from "./paths.js";
import { atSamePathInRepository } from "./sessions.js";
const HUB_PROJECTS_WAIT_MS = 1000;
const normalize = (directory) => directory.replace(/\\/g, "/").replace(/^([a-z]):/, (_, drive) => `${drive.toUpperCase()}:`).replace(/(.)\/+$/, "$1");
const deepestEnclosing = (roots, directory) => {
  let found = null;
  for (const root of roots) {
    if ((directory === root || directory.startsWith(`${root}/`)) && root.length > (found?.length ?? -1))
      found = root;
  }
  return found;
};
const machineProjectOf = (projects, directory) => {
  const byRoot = new Map(projects.map((project) => [normalize(project.directory), project]));
  const checkout = deepestEnclosing(byRoot.keys(), directory);
  if (checkout)
    return byRoot.get(checkout) ?? null;
  const claimants = new Map;
  for (const project of projects) {
    for (const worktree of project.worktrees) {
      const root = normalize(worktree.directory);
      if (root !== normalize(project.directory))
        claimants.set(root, (claimants.get(root) ?? new Set).add(project));
    }
  }
  const worktree = deepestEnclosing(claimants.keys(), directory);
  const owners = worktree ? claimants.get(worktree) : undefined;
  return owners?.size === 1 ? [...owners][0] ?? null : null;
};
const within = (promise, ms, fallback) => {
  let timer;
  return Promise.race([promise, new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  })]).catch(() => fallback).finally(() => clearTimeout(timer));
};
export const machineProjectName = async (projects, readHubProjects, directory) => {
  const target = normalize(parseNodeKey(directory)?.path ?? directory);
  const project = machineProjectOf(projects, target);
  if (!project)
    return target.split("/").filter(Boolean).pop() || target;
  const { identity, name, prefix } = project;
  if (!identity)
    return name;
  const sameRepository = (await within(readHubProjects(), HUB_PROJECTS_WAIT_MS, [])).filter((candidate) => candidate.identity === identity);
  const samePath = sameRepository.filter((candidate) => atSamePathInRepository(candidate.prefix, prefix));
  return (samePath[0] ?? sameRepository[0])?.name || name;
};
