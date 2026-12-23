import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BroadcastChannel } from 'node:worker_threads';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpFetcher } from '@project/common';
import PlayerChannel from '@project/common/app/services/player-channel';
import WebsiteApp from '@project/client/src/components/WebsiteApp';

const nextMessage = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

it.each(['managed-web', 'web'])('opens local media in the main document on %s', async (carrier) => {
    vi.stubEnv('VITE_NIMI_CARRIER', carrier);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('BroadcastChannel', BroadcastChannel);
    // jsdom requires the target origin even when posting to the current document.
    const post = window.postMessage.bind(window);
    vi.spyOn(window, 'postMessage').mockImplementation((message) => post(message, window.location.origin));
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            disconnect() {}
            unobserve() {}
        }
    );
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const fullscreen = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: fullscreen });
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const resize = vi.spyOn(window, 'resizeTo').mockImplementation(() => {});
    const createUrl = vi.fn(() => 'blob:http://localhost/media');
    const revokeUrl = vi.fn();
    vi.stubGlobal(
        'URL',
        class extends URL {
            static createObjectURL = createUrl;
            static revokeObjectURL = revokeUrl;
        }
    );
    const rootElement = document.createElement('div');
    document.body.appendChild(rootElement);
    const root = createRoot(rootElement);
    try {
        await act(async () => {
            root.render(<WebsiteApp origin="/" logoUrl="/logo.png" fetcher={new HttpFetcher()} />);
        });
        const input = rootElement.querySelector<HTMLInputElement>('input[type="file"][accept*=".srt"]')!;
        const audio = readFileSync(resolve(import.meta.dirname, '../../../common/assets/test-card.mp3'));
        const media = new File([new Uint8Array(audio)], 'demo.mp3', { type: 'audio/mpeg' });
        const text = '1\n00:00:00,000 --> 00:00:01,900\nA quiet morning.\n';
        const subtitles = new File([text], 'lesson.srt');
        Object.defineProperty(subtitles, 'text', { value: async () => text });
        Object.defineProperty(input, 'files', { value: [media, subtitles], configurable: true });
        await act(async () => {
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const video = rootElement.querySelector<HTMLVideoElement>('video[preload="auto"]')!;
        expect(video?.src).toBe('blob:http://localhost/media');
        expect(rootElement.querySelector('iframe')).toBeNull();
        expect(rootElement.querySelector('header')?.textContent).toContain('lesson');
        expect(rootElement.querySelector('[data-testid="SaveAltIcon"]')).not.toBeNull();
        expect(rootElement.querySelector('[data-testid="PlayArrowIcon"]')).not.toBeNull();
        const player = video.closest<HTMLElement>('[data-asb-video-player]')!;
        const play = vi.spyOn(video, 'play').mockResolvedValue();
        Object.defineProperties(video, {
            duration: { value: 6 },
            readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA },
        });
        await act(async () => {
            video.dispatchEvent(new Event('loadeddata'));
            video.dispatchEvent(new Event('canplay'));
            await nextMessage();
            await nextMessage();
        });
        expect(player.textContent).toContain('0:06');
        const popOut = rootElement.querySelector('[data-testid="OpenInNewIcon"]')?.closest('button');
        expect(Boolean(popOut)).toBe(carrier === 'web');
        expect(open).not.toHaveBeenCalled();
        expect(resize).not.toHaveBeenCalled();
        const full = player.querySelector('[data-testid="FullscreenIcon"]')?.closest('button');
        expect(Boolean(full)).toBe(carrier === 'web');
        if (full) {
            Object.defineProperty(player, 'requestFullscreen', { value: fullscreen });
            act(() => full.click());
            expect(fullscreen.mock.contexts).toEqual([player]);
        }
        await act(async () => {
            video.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ', code: 'Space', keyCode: 32 }));
            video.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ', code: 'Space', keyCode: 32 }));
            await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
        });
        if (popOut) {
            await act(async () => {
                popOut.click();
                await nextMessage();
            });
            expect(open).toHaveBeenCalledOnce();
            expect(open.mock.calls[0][0]).toContain('&popout=true');
            // The browser blocked the new window. Playback must remain available inline.
            expect(rootElement.querySelector('video[preload="auto"]')).not.toBeNull();

            open.mockReturnValueOnce(window);
            await act(async () => {
                rootElement.querySelector('[data-testid="OpenInNewIcon"]')!.closest('button')!.click();
                await nextMessage();
            });
            expect(open).toHaveBeenCalledTimes(2);
            expect(rootElement.querySelector('video')).toBeNull();
            const params = new URL(String(open.mock.calls[1][0]), location.href).searchParams;
            expect(params.get('video')).toBe(video.src);
            const popup = new PlayerChannel(params.get('channel')!);
            await act(async () => {
                popup.popOutToggle();
                await nextMessage();
            });
            popup.close();
            expect(rootElement.querySelector<HTMLVideoElement>('video[preload="auto"]')?.src).toBe(video.src);
        }
        const active = rootElement.querySelector<HTMLVideoElement>('video[preload="auto"]')!;
        Object.defineProperty(active, 'paused', { value: false });
        const pause = vi.spyOn(active, 'pause').mockImplementation(() => {});
        const closeMedia = rootElement.querySelector('[data-testid="CloseIcon"]')!.closest('button')!;
        act(() => closeMedia.click());
        expect(rootElement.querySelector('video[preload="auto"]')).not.toBeNull();
        act(() => closeMedia.click());
        expect(rootElement.querySelector('video')).toBeNull();
        expect(pause).toHaveBeenCalledOnce();
        expect(revokeUrl).toHaveBeenCalledWith('blob:http://localhost/media');
        expect(close).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
        rootElement.remove();
    }
});
