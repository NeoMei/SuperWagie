export type StreamPhase = 'streaming' | 'cooldown' | 'completed';

export type DiffViewMode = 'side-by-side' | 'unified';

export interface AgentMentionInfo {
    name: string;
    token: string;
}

export interface PopupImageSource {
    url: string;
    blob?: Blob;
    mimeType?: string;
    filename?: string;
    size?: number;
    load?: (signal?: AbortSignal) => Promise<Blob>;
    /** True when the picture requires authenticated byte fetching rather than a direct <img src>. */
    protected?: boolean;
}

export interface ToolPopupContent {
    open: boolean;
    title: string;
    content: string;
    language?: string;
    isDiff?: boolean;
    diffHunks?: Array<Record<string, unknown>>;
    metadata?: Record<string, unknown>;
    image?: PopupImageSource & {
        gallery?: PopupImageSource[];
        index?: number;
    };
    pdf?: { dataUrl: string };
    mermaid?: {
        url: string;
        mimeType?: string;
        filename?: string;
        source?: string;
    };
}

export type ShowToolPopup = (content: ToolPopupContent, returnFocus?: HTMLElement) => void;
