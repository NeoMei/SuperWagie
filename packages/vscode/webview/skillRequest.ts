export function skillRequest<T>(url: URL, method: string, body: T, directory?: string) {
  const name = decodeURIComponent(url.pathname.slice('/api/config/skills/'.length));
  const location = method === 'DELETE'
    ? {
        scope: url.searchParams.get('scope'),
        source: url.searchParams.get('source'),
        installationId: url.searchParams.get('installationId') ?? undefined,
        directory,
      }
    : undefined;
  return { method, name, body, location };
}
