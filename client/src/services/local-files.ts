import type { MediaSourcesController } from '@project/common/app/services/media-sources-controller';
import { resolveFiles, showFilePicker, supportsFileSystemAccess } from '@project/common/file-system-access';
import { audioExtensions, subtitleExtensions, videoExtensions } from '@project/common/media-sources';
import { asbError, asbWarn } from '@project/common/util/log';

export async function openLocalFiles(
    mediaSourcesController: MediaSourcesController,
    {
        forDraft,
        input,
        onError,
    }: { forDraft: boolean; input: HTMLInputElement | null; onError: (error: unknown) => void }
) {
    // Home exposes the picker API but does not grant access to file-system handles.
    if (import.meta.env.VITE_NIMI_CARRIER === 'managed-web' || !supportsFileSystemAccess()) {
        if (forDraft) mediaSourcesController.beginDraftFileInputRequest();
        input?.click();
        return;
    }

    const signal = mediaSourcesController.fileRequestSignal({ forDraft });
    try {
        const handles = await showFilePicker({
            videoExtensions: [...videoExtensions],
            audioExtensions: [...audioExtensions],
            subtitleExtensions: [...subtitleExtensions],
        });
        if (!handles || handles.length === 0) return;

        const { files, errors } = await resolveFiles(handles);
        if (signal.aborted) return;
        if (errors.length) onError(new Error(`Could not open ${errors.map(({ handle }) => handle.name).join(', ')}`));
        if (!files.length) return;
        const resolvedIds = new Set(files.map(({ id }) => id));
        const resolvedHandles = handles.filter(({ id }) => resolvedIds.has(id));

        return await mediaSourcesController.acceptFileRequest(files, resolvedHandles, { forDraft, signal });
    } catch (e) {
        asbError('app/files', 'Failed to pick files via File System Access API:', e);
        onError(e);
    }
}

export async function extractDropFileHandles(items: DataTransferItemList): Promise<FileSystemFileHandle[] | undefined> {
    if (import.meta.env.VITE_NIMI_CARRIER === 'managed-web' || !window.isSecureContext) return;
    const handlePromises: Promise<FileSystemHandle | null>[] = [];

    for (let i = 0; i < items.length; ++i) {
        const item = items[i] as DataTransferItem & {
            getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
        };
        if (item.kind !== 'file') {
            continue;
        }

        // Persist dropped handles only when the browser exposes getAsFileSystemHandle.
        if (typeof item.getAsFileSystemHandle !== 'function') {
            return undefined;
        }

        // Capture handle promises synchronously before DataTransfer gets cleared.
        handlePromises.push(item.getAsFileSystemHandle());
    }

    const handles: FileSystemFileHandle[] = [];
    for (const handlePromise of handlePromises) {
        try {
            const handle = await handlePromise;
            if (handle?.kind === 'file') {
                handles.push(handle as FileSystemFileHandle);
            }
        } catch (e) {
            // Best-effort only; if handle access fails, keep loading dropped files normally.
            asbWarn('app/files', 'Failed to read dropped file handle:', e);
            return undefined;
        }
    }

    return handles;
}
