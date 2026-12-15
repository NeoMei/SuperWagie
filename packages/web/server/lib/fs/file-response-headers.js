const PREVIEW_SANDBOX_POLICY = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads';

const sandboxFileResponse = (res, policy) => {
  const existing = res.getHeader('Content-Security-Policy');
  res.setHeader(
    'Content-Security-Policy',
    existing ? [existing].flat().concat(policy).join(', ') : policy,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
};

export const setPreviewHeaders = (res) => {
  res.setHeader('Cache-Control', 'no-store');
  sandboxFileResponse(res, PREVIEW_SANDBOX_POLICY);
  if (!res.getHeader('Access-Control-Allow-Origin')) res.setHeader('Access-Control-Allow-Origin', 'null');
};

export const setRawFileHeaders = (res, mimeType, fileName, download) => {
  const html = mimeType === 'text/html' || mimeType === 'application/xhtml+xml';
  if (html || mimeType.endsWith('+xml') || mimeType.endsWith('/xml') || mimeType.endsWith('/javascript')) {
    sandboxFileResponse(res, 'sandbox');
  } else {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
  if (html || download) {
    // RFC 5987: use filename*= for non-ASCII filenames, with an ASCII-only
    // filename= fallback stripped of control characters, quotes, and backslashes.
    const asciiOnly = fileName.replace(/[^\p{ASCII}]|\p{Cc}|["\\]/gu, '');
    const fallback = asciiOnly || 'file';
    const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`);
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Accept-Ranges', 'bytes');
};
