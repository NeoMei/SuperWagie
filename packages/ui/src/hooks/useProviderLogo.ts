import { useState, useCallback, useEffect, useSyncExternalStore } from 'react';
import productMarkUrl from '@/assets/provider-logos/superwagie.png?url';
import { getCachedProviderLogo, subscribeProviderLogo } from '@/lib/providerLogoCache';

// Vite rewrites `import.meta.glob` at build time into the matching modules. A runtime without
// that transform (the bun test runner) throws on the call instead, so keep it failable and let
// the hook fall back to the remote logo URL it already supports.
const loadLocalLogoModules = (): Record<string, string> => {
    try {
        return import.meta.glob<string>('../assets/provider-logos/*.svg', {
            eager: true,
            import: 'default',
        });
    } catch {
        return {};
    }
};

const localLogoModules = loadLocalLogoModules();

const LOCAL_PROVIDER_LOGO_MAP = new Map<string, string>();
const PRELOADED_LOGO_SRCS = new Set<string>();

const LOGO_ALIAS = new Map<string, string>([
    ['codex', 'openai'],
    ['chatgpt', 'openai'],
    ['claude', 'anthropic'],
    ['cline-pass', 'cline'],
    ['gemini', 'google'],
    ['evroc-ai', 'evroc'],
    ['evrocai', 'evroc'],
    ['ollama-cloud', 'ollama'],
    ['wafer-ai', 'wafer.ai'],
    ['wafer', 'wafer.ai'],
    ['copilot', 'github-copilot'],
]);

// Account-backed SuperWagie models keep their provider's rotating operation id
// in the native provider id. The product mark is the provider's logo for every
// one of those instances; making the renderer guess from the model family would
// put another vendor's mark on SuperWagie's account connection.
const SUPERWAGIE_PROVIDER_PREFIX = 'superwagie-account-';
const SUPERWAGIE_LOGO_SRC = productMarkUrl;

const normalizeProviderId = (providerId: string | null | undefined) => {
    return (providerId ?? '')
        .toLowerCase()
        .trim()
        .replace(/^models\./, '')
        .replace(/^provider\./, '')
        .replace(/\s+/g, '-');
};

const isSuperWagieProvider = (providerId: string | null | undefined): boolean => {
    const normalized = normalizeProviderId(providerId);
    return normalized === 'superwagie' || normalized.startsWith(SUPERWAGIE_PROVIDER_PREFIX);
};

const buildLogoCandidates = (providerId: string | null | undefined) => {
    const normalized = normalizeProviderId(providerId);
    if (!normalized) {
        return [] as string[];
    }

    const compact = normalized.replace(/[^a-z0-9_\-./:]/g, '');
    const primary = compact.split(/[/:]/)[0] || compact;
    const prefixAlias = compact.startsWith('exe-') ? 'exe-dev' : undefined;
    const candidates = [prefixAlias, LOGO_ALIAS.get(compact), LOGO_ALIAS.get(primary), compact, primary]
        .filter((value): value is string => Boolean(value && value.length > 0));

    return [...new Set(candidates)];
};

export function providerLogoSources(providerId: string | null | undefined) {
    if (isSuperWagieProvider(providerId)) {
        return {
            localLogoSrc: SUPERWAGIE_LOGO_SRC,
            remoteLogoSrc: null,
        };
    }
    const candidates = buildLogoCandidates(providerId);
    const localResolvedId = candidates.find((candidate) => LOCAL_PROVIDER_LOGO_MAP.has(candidate)) ?? null;
    const remoteResolvedId = candidates[0] ?? null;
    return {
        localLogoSrc: localResolvedId ? LOCAL_PROVIDER_LOGO_MAP.get(localResolvedId) ?? null : null,
        remoteLogoSrc: remoteResolvedId ? `https://models.dev/logos/${remoteResolvedId}.svg` : null,
    };
}

const preloadProviderLogo = (providerId: string | null | undefined): void => {
    if (typeof Image === 'undefined') return;
    const { localLogoSrc: src } = providerLogoSources(providerId);
    if (!src || PRELOADED_LOGO_SRCS.has(src)) return;

    PRELOADED_LOGO_SRCS.add(src);
    const image = new Image();
    image.decoding = 'async';
    image.onerror = () => {
        PRELOADED_LOGO_SRCS.delete(src);
    };
    image.src = src;
    void image.decode?.().catch(() => undefined);
};

export const preloadProviderLogos = (providerIds: readonly (string | null | undefined)[]): void => {
    for (const providerId of providerIds) {
        preloadProviderLogo(providerId);
    }
};

for (const [path, url] of Object.entries(localLogoModules)) {
    const match = path.match(/provider-logos\/([^/]+)\.svg$/i);
    if (match?.[1] && url) {
        LOCAL_PROVIDER_LOGO_MAP.set(match[1].toLowerCase(), url);
    }
}

const useCachedProviderLogo = (url: string | null) => {
    const subscribe = useCallback(
        (listener: () => void) => (url ? subscribeProviderLogo(url, listener) : () => undefined),
        [url],
    );
    const getSnapshot = useCallback(() => (url ? getCachedProviderLogo(url) : null), [url]);
    return useSyncExternalStore(subscribe, getSnapshot, () => null);
};

export function useProviderLogo(providerId: string | null | undefined, enabled = true) {
    const { localLogoSrc, remoteLogoSrc } = providerLogoSources(providerId);
    const [failedLocalLogo, setFailedLocalLogo] = useState<string | null>(null);
    useEffect(() => { setFailedLocalLogo(null); }, [providerId]);

    const bundledSrc = localLogoSrc === failedLocalLogo ? null : localLogoSrc;
    const cachedSrc = useCachedProviderLogo(enabled && !bundledSrc ? remoteLogoSrc : null);
    const src = bundledSrc ?? cachedSrc;
    return {
        src,
        isBundled: bundledSrc !== null,
        onError: () => setFailedLocalLogo(bundledSrc),
    };
}
