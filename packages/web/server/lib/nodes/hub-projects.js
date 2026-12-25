const HUB_PROJECTS_TTL_MS = 60000;
export function createHubProjects({ readPaths, readProjects, onChange, now = Date.now }) {
  let value = null;
  let pending = null;
  let knownPaths = null;
  const read = () => {
    if (value && now() - value.at < HUB_PROJECTS_TTL_MS)
      return Promise.resolve(value.data);
    if (pending)
      return pending;
    const current = readProjects().then((data) => {
      if (pending === current)
        value = { at: now(), data };
      return data;
    }).finally(() => {
      if (pending === current)
        pending = null;
    });
    pending = current;
    return current;
  };
  const projectsSaved = async () => {
    const paths = JSON.stringify((await readPaths()).sort());
    if (paths === knownPaths)
      return;
    knownPaths = paths;
    value = null;
    pending = null;
    await onChange();
  };
  return { read, projectsSaved };
}
