import React from 'react';

type ViewportSize = { width: number; height: number };

const getWindowViewport = (): ViewportSize => ({
    width: globalThis.window?.innerWidth ?? 0,
    height: globalThis.window?.innerHeight ?? 0,
});

export const usePreviewViewport = (open: boolean): ViewportSize => {
    const [viewport, setViewport] = React.useState<ViewportSize>(getWindowViewport);

    React.useEffect(() => {
        const win = globalThis.window;
        if (!open || !win) {
            return;
        }

        const onResize = () => {
            setViewport(getWindowViewport());
        };

        onResize();
        win.addEventListener('resize', onResize);
        return () => {
            win.removeEventListener('resize', onResize);
        };
    }, [open]);

    return viewport;
};
