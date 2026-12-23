import { useEffect, useMemo } from 'react';
import type { KeyBindSet } from '@project/common/settings';
import AppKeyBinder from '@project/common/app/services/app-key-binder';
import type ChromeExtension from '@project/common/app/services/chrome-extension';
import { DefaultKeyBinder } from '@project/common/key-binder';

export const useAppKeyBinder = (
    keyBindSet: KeyBindSet,
    extension: ChromeExtension,
    surface: 'page' | 'video' | 'popout' = 'page'
) => {
    const appKeyBinder = useMemo(() => {
        const binder = new DefaultKeyBinder(keyBindSet, (event) => {
            if (surface === 'popout') return true;
            // Inline video and the subtitle list share a document. Only one should process each shortcut.
            const target = document.fullscreenElement ?? event.target;
            const inVideo = target instanceof Element && Boolean(target.closest('[data-asb-video-player]'));
            return (surface === 'video') === inVideo;
        });
        return new AppKeyBinder(binder, extension);
    }, [keyBindSet, extension, surface]);
    useEffect(() => () => appKeyBinder.unsubscribeExtension(), [appKeyBinder]);
    return appKeyBinder;
};
