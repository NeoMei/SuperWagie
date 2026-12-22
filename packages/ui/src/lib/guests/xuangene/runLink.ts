/** The platform opens the run page with the flow graph expanded when `focus=flow`. */
export const withXuangeneRunFocus = (url: string): string => {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('focus', 'flow');
    return parsed.toString();
  } catch {
    return url;
  }
};
