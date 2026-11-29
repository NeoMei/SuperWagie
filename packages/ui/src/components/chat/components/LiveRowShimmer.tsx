import React from 'react';
import { ClockPausedContext } from '@/hooks/clockPausedContext';
import { isShimmerAllowed, watchHeaderShimmer } from '@/hooks/liveHeaderShimmer';

/** Mounted inside a positioned row for the lifetime of its live status. */
export function LiveRowShimmer({ identity }: { identity: string }) {
    const paused = React.useContext(ClockPausedContext);
    const rowLayerRef = React.useRef<HTMLSpanElement>(null);
    const [allowed, setAllowed] = React.useState(isShimmerAllowed);
    const [readyIdentity, setReadyIdentity] = React.useState<string | null>(null);
    const active = allowed && !paused;
    React.useEffect(() => watchHeaderShimmer(rowLayerRef.current, setAllowed), []);
    React.useEffect(() => {
        setReadyIdentity(null);
        if (!active) return;
        const timer = setTimeout(() => setReadyIdentity(identity), 1000);
        return () => clearTimeout(timer);
    }, [active, identity]);
    return <span ref={rowLayerRef} className="oc-live-row-shimmer" aria-hidden="true"
        data-shimmer={active && readyIdentity === identity ? 'true' : undefined} />;
}
