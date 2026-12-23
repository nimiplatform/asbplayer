import { useCallback, useEffect, useState } from 'react';
import type { RefObject } from 'react';

const isFullscreenSupported = () =>
    import.meta.env.VITE_NIMI_CARRIER !== 'managed-web' &&
    typeof document.documentElement.requestFullscreen === 'function' &&
    document.fullscreenEnabled !== false;

export const useFullscreen = (target?: RefObject<HTMLElement | null>) => {
    const [fullscreen, setFullscreen] = useState<boolean>(document.fullscreenElement != null);
    const supported = isFullscreenSupported();
    useEffect(() => {
        const listener = () => {
            setFullscreen(document.fullscreenElement != null);
        };
        document.addEventListener('fullscreenchange', listener);
        return () => document.removeEventListener('fullscreenchange', listener);
    }, []);
    const requestFullscreen = useCallback(
        (newFullscreen: boolean) => {
            if (newFullscreen && supported && !document.fullscreenElement) {
                const element = target ? target.current : document.documentElement;
                void element?.requestFullscreen();
            } else if (!newFullscreen && document.fullscreenElement) {
                void document.exitFullscreen?.();
            }
        },
        [supported, target]
    );
    return { fullscreen, requestFullscreen, supported };
};
