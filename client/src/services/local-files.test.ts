import { afterEach, expect, it, vi } from 'vitest';
import { MediaSourcesController } from '@project/common/app/services/media-sources-controller';
import { extractDropFileHandles, openLocalFiles } from '@project/client/src/services/local-files';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

function setup() {
    const onError = vi.fn();
    const controller = new MediaSourcesController({ subtitleHost: { extractSubtitles: async () => [] }, onError });
    const input = document.createElement('input');
    input.type = 'file';
    const clicked = vi.fn();
    input.addEventListener('click', clicked);
    const picker = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('showOpenFilePicker', picker);
    return { controller, onError, input, clicked, picker };
}

it.each([false, true])(
    'uses a file input in Home even when a handle picker is present (draft=%s)',
    async (forDraft) => {
        vi.stubEnv('VITE_NIMI_CARRIER', 'managed-web');
        const { controller, onError, input, clicked, picker } = setup();
        if (forDraft) controller.openPicker();
        await openLocalFiles(controller, { forDraft, input, onError });
        expect(clicked).toHaveBeenCalledOnce();
        expect(picker).not.toHaveBeenCalled();
        expect(controller.draftFileInputIsCurrent()).toBe(forDraft);
        expect(onError).not.toHaveBeenCalled();
    }
);

it('requests dropped handles only on the Web', async () => {
    vi.stubGlobal('isSecureContext', true);
    const handle = { kind: 'file', name: 'demo.srt' };
    const getAsFileSystemHandle = vi.fn().mockResolvedValue(handle);
    const items = [{ kind: 'file', getAsFileSystemHandle }] as unknown as DataTransferItemList;
    vi.stubEnv('VITE_NIMI_CARRIER', 'managed-web');
    expect(await extractDropFileHandles(items)).toBeUndefined();
    expect(getAsFileSystemHandle).not.toHaveBeenCalled();
    vi.stubEnv('VITE_NIMI_CARRIER', 'web');
    expect(await extractDropFileHandles(items)).toEqual([handle]);
});

it('keeps imported files when multiple Web drop handles reject and saves none of the handles', async () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubEnv('VITE_NIMI_CARRIER', 'web');
    const { controller, onError } = setup();
    const files = ['one', 'two', 'three'].map((id) => ({ id, file: new File(['subtitle'], id + '.srt') }));
    const requests: string[] = [];
    const items = files.map(({ id, file }) => ({
        kind: 'file',
        getAsFileSystemHandle: async () => {
            requests.push(id);
            if (id !== 'one') throw new DOMException('Denied ' + id, 'NotAllowedError');
            return { kind: 'file', name: file.name };
        },
    })) as unknown as DataTransferItemList;
    expect(controller.importManualFiles(files)).toBe(true);
    const pending = extractDropFileHandles(items);
    expect(requests).toEqual(['one', 'two', 'three']);
    await controller.rememberDroppedHandles(files, pending);
    expect(await pending).toBeUndefined();
    expect(controller.getState().sources.subtitleFileNames).toEqual(['one.srt', 'two.srt', 'three.srt']);
    expect(onError).not.toHaveBeenCalled();
});

it('does not retain a partial set of Web drop handles when one item has no file handle', async () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubEnv('VITE_NIMI_CARRIER', 'web');
    const items = [
        { kind: 'file', getAsFileSystemHandle: async () => ({ kind: 'file', name: 'one.srt' }) },
        { kind: 'file', getAsFileSystemHandle: async () => null },
    ] as unknown as DataTransferItemList;
    expect(await extractDropFileHandles(items)).toBeUndefined();
});

it('opens readable Web files and names any unreadable selections', async () => {
    vi.stubEnv('VITE_NIMI_CARRIER', 'web');
    const { controller, onError, input, clicked, picker } = setup();
    const file = new File(['1\n00:00:00,000 --> 00:00:01,900\nA quiet morning.\n'], 'demo.srt');
    picker.mockResolvedValue([
        { name: file.name, getFile: async () => file },
        { name: 'blocked.srt', getFile: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')) },
    ]);
    await openLocalFiles(controller, { forDraft: false, input, onError });
    expect(clicked).not.toHaveBeenCalled();
    expect(controller.getState().sources.subtitleFileNames).toEqual(['demo.srt']);
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('Could not open blocked.srt'));
});

it('distinguishes an inaccessible Web subtitle from a cancelled selection', async () => {
    vi.stubEnv('VITE_NIMI_CARRIER', 'web');
    const { controller, onError, input, clicked, picker } = setup();
    controller.openPicker();
    picker.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await openLocalFiles(controller, { forDraft: true, input, onError });
    expect(onError).not.toHaveBeenCalled();
    picker.mockResolvedValueOnce([
        { name: 'demo.srt', getFile: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')) },
    ]);
    await openLocalFiles(controller, { forDraft: true, input, onError });
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('Could not open demo.srt'));
    expect(controller.getState().picker.externalTracks).toEqual([]);
    expect(clicked).not.toHaveBeenCalled();
});
