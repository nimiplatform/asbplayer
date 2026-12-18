import { useCallback, useEffect, useRef, useState } from 'react';
import type { CopyHistoryItem } from '@project/common';
import {
    clearGuestCards,
    copyHistoryItemToStudyCard,
    mergeMinedCards,
    readGuestCards,
    readRuntimeMinedCards,
    uploadCardMediaAssets,
    writeGuestCards,
    writeRuntimeMinedCards,
    type MinedStudyCard,
} from './cards-storage';
import {
    guardNimiRuntime,
    isNimiConnectionRequiredResult,
    subscribePassiveNimiSession,
    type NimiSessionSnapshot,
} from './session';

export type DeckSyncStatus = 'guest' | 'loading' | 'synced' | 'saving' | 'unsynced' | 'error';

export interface NimiStudyDeckState {
    readonly session: NimiSessionSnapshot;
    readonly storageMode: 'guest' | 'nimi-pc';
    readonly cards: readonly MinedStudyCard[];
    readonly syncStatus: DeckSyncStatus;
    readonly lastSyncedAt: string | null;
    readonly syncError: string | null;
    readonly pendingGuestImportCount: number;
    readonly busy: boolean;
}

const INITIAL_SESSION: NimiSessionSnapshot = {
    shellReady: false,
    connected: false,
    viewKey: null,
    scope: null,
    revoked: false,
    pcDisplayName: null,
};

export function useNimiStudyDeck(options: { readonly enabled?: boolean; readonly onScopeCleared?: () => void } = {}) {
    const enabled = options.enabled ?? true;
    const [session, setSession] = useState<NimiSessionSnapshot>(INITIAL_SESSION);
    const [guestCards, setGuestCards] = useState<MinedStudyCard[]>(() => readGuestCards());
    const [accountCards, setAccountCards] = useState<MinedStudyCard[]>([]);
    const [syncStatus, setSyncStatus] = useState<DeckSyncStatus>('guest');
    const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
    const [syncError, setSyncError] = useState<string | null>(null);
    const [pendingGuestImportCount, setPendingGuestImportCount] = useState<number>(0);
    const [busy, setBusy] = useState<boolean>(false);

    const onScopeClearedRef = useRef(options.onScopeCleared);
    onScopeClearedRef.current = options.onScopeCleared;

    const activeViewKeyRef = useRef<string | null>(null);
    const promptedViewKeysRef = useRef<Set<string>>(new Set());
    const hydrateSeqRef = useRef<number>(0);

    const clearAuthenticatedCache = useCallback(() => {
        hydrateSeqRef.current += 1;
        activeViewKeyRef.current = null;
        setAccountCards([]);
        setPendingGuestImportCount(0);
        setLastSyncedAt(null);
        setSyncError(null);
        setSyncStatus('guest');
        setGuestCards(readGuestCards());
    }, []);

    useEffect(() => {
        if (!enabled) return;
        return subscribePassiveNimiSession(
            (nextSession) => {
                setSession(nextSession);
            },
            {
                onScopeCleared: () => {
                    clearAuthenticatedCache();
                    onScopeClearedRef.current?.();
                },
            }
        );
    }, [enabled, clearAuthenticatedCache]);

    const hydrateAccountCards = useCallback(async (targetSession: NimiSessionSnapshot) => {
        const scope = targetSession.scope;
        if (!targetSession.connected || !scope || scope.signal.aborted) {
            clearAuthenticatedCache();
            return;
        }

        const seq = ++hydrateSeqRef.current;
        const viewKey = targetSession.viewKey ?? '__connected__';
        const switchedAccount = activeViewKeyRef.current !== null && activeViewKeyRef.current !== viewKey;
        if (switchedAccount) {
            setAccountCards([]);
            setLastSyncedAt(null);
        }
        activeViewKeyRef.current = viewKey;
        setSyncStatus('loading');
        setSyncError(null);

        try {
            const loaded = await readRuntimeMinedCards(scope.client.storage);
            if (seq !== hydrateSeqRef.current || scope.signal.aborted) return;
            setAccountCards([...loaded.cards]);
            setSyncStatus('synced');
            setLastSyncedAt(new Date().toISOString());

            const currentGuestCards = readGuestCards();
            if (currentGuestCards.length > 0 && !promptedViewKeysRef.current.has(viewKey)) {
                promptedViewKeysRef.current.add(viewKey);
                setPendingGuestImportCount(currentGuestCards.length);
            } else if (currentGuestCards.length === 0) {
                setPendingGuestImportCount(0);
            }
        } catch (error) {
            if (seq !== hydrateSeqRef.current || scope.signal.aborted) return;
            const message = error instanceof Error ? error.message : String(error);
            setSyncStatus('error');
            setSyncError(`Failed to load study deck from Nimi PC: ${message}`);
        }
    }, [clearAuthenticatedCache]);

    useEffect(() => {
        if (!enabled) return;
        if (session.connected && session.scope && !session.scope.signal.aborted) {
            void hydrateAccountCards(session);
        } else {
            clearAuthenticatedCache();
        }
    }, [enabled, session, hydrateAccountCards, clearAuthenticatedCache]);

    const persistAccountCards = useCallback(
        async (nextCards: MinedStudyCard[], scope = session.scope) => {
            if (!scope || scope.signal.aborted) {
                setSyncStatus('unsynced');
                setSyncError('Disconnected from Nimi PC. Changes are NOT saved to Nimi PC.');
                return false;
            }
            setBusy(true);
            setSyncStatus('saving');
            setSyncError(null);
            try {
                const confirmed = await writeRuntimeMinedCards(scope.client.storage, nextCards);
                if (scope.signal.aborted) {
                    setSyncStatus('unsynced');
                    setSyncError('Nimi PC session closed before save confirmation.');
                    return false;
                }
                setAccountCards(nextCards);
                setSyncStatus('synced');
                setLastSyncedAt(confirmed.updatedAt);
                return true;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                setAccountCards(nextCards);
                setSyncStatus('unsynced');
                setSyncError(`Unsynced changes (failed to save to Nimi PC): ${message}`);
                return false;
            } finally {
                setBusy(false);
            }
        },
        [session.scope]
    );

    const saveCard = useCallback(
        async (
            card: MinedStudyCard,
            media?: {
                readonly audio?: { readonly base64: string; readonly extension: string };
                readonly image?: { readonly base64: string; readonly extension: string };
            }
        ): Promise<{ readonly ok: boolean; readonly storageMode: 'guest' | 'nimi-pc' }> => {
            const scope = session.connected && session.scope && !session.scope.signal.aborted ? session.scope : null;

            if (!scope) {
                const nextGuest = [card, ...guestCards.filter((existing) => existing.id !== card.id)];
                writeGuestCards(nextGuest);
                setGuestCards(nextGuest);
                setSyncStatus('guest');
                setSyncError(null);
                return { ok: true, storageMode: 'guest' };
            }

            setBusy(true);
            setSyncStatus('saving');
            setSyncError(null);
            try {
                let enrichedCard = card;
                if (media && (media.audio?.base64 || media.image?.base64)) {
                    const assetRefs = await uploadCardMediaAssets(scope.client.storage, card.id, media);
                    enrichedCard = {
                        ...card,
                        ...assetRefs,
                    };
                }
                const nextCards = [enrichedCard, ...accountCards.filter((existing) => existing.id !== enrichedCard.id)];
                const saved = await persistAccountCards(nextCards, scope);
                return { ok: saved, storageMode: 'nimi-pc' };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                setSyncStatus('unsynced');
                setSyncError(`Failed to save card to Nimi PC: ${message}`);
                setBusy(false);
                return { ok: false, storageMode: 'nimi-pc' };
            }
        },
        [session.connected, session.scope, guestCards, accountCards, persistAccountCards]
    );

    const deleteCard = useCallback(
        async (cardId: string): Promise<boolean> => {
            const scope = session.connected && session.scope && !session.scope.signal.aborted ? session.scope : null;
            if (!scope) {
                const nextGuest = guestCards.filter((card) => card.id !== cardId);
                writeGuestCards(nextGuest);
                setGuestCards(nextGuest);
                return true;
            }
            const nextAccount = accountCards.filter((card) => card.id !== cardId);
            return persistAccountCards(nextAccount, scope);
        },
        [session.connected, session.scope, guestCards, accountCards, persistAccountCards]
    );

    const importGuestCards = useCallback(async (): Promise<boolean> => {
        const scope = session.connected && session.scope && !session.scope.signal.aborted ? session.scope : null;
        if (!scope) return false;
        const currentGuest = readGuestCards();
        if (currentGuest.length === 0) {
            setPendingGuestImportCount(0);
            return true;
        }
        const merged = mergeMinedCards(accountCards, currentGuest);
        const confirmed = await persistAccountCards(merged, scope);
        if (confirmed) {
            clearGuestCards();
            setGuestCards([]);
            setPendingGuestImportCount(0);
        }
        return confirmed;
    }, [session.connected, session.scope, accountCards, persistAccountCards]);

    const discardGuestCards = useCallback(() => {
        clearGuestCards();
        setGuestCards([]);
        setPendingGuestImportCount(0);
    }, []);

    const importFromCopyHistory = useCallback(
        async (items: readonly CopyHistoryItem[]): Promise<{ readonly importedCount: number; readonly ok: boolean }> => {
            if (items.length === 0) return { importedCount: 0, ok: true };
            const scope = session.connected && session.scope && !session.scope.signal.aborted ? session.scope : null;
            const currentList = scope ? accountCards : guestCards;
            const existingIds = new Set(currentList.map((card) => card.id));
            const newItems = items.filter((item) => !existingIds.has(item.id));
            if (newItems.length === 0) return { importedCount: 0, ok: true };

            const converted: MinedStudyCard[] = [];
            for (const item of newItems) {
                let card = copyHistoryItemToStudyCard(item);
                if (scope && (item.audio?.base64 || item.image?.base64)) {
                    try {
                        const refs = await uploadCardMediaAssets(scope.client.storage, card.id, {
                            ...(item.audio?.base64
                                ? { audio: { base64: item.audio.base64, extension: item.audio.extension } }
                                : {}),
                            ...(item.image?.base64
                                ? { image: { base64: item.image.base64, extension: item.image.extension } }
                                : {}),
                        });
                        card = { ...card, ...refs };
                    } catch {
                        // Preserve text card even if optional media attachment upload fails.
                    }
                }
                converted.push(card);
            }

            const merged = mergeMinedCards(currentList, converted);
            if (!scope) {
                writeGuestCards(merged);
                setGuestCards(merged);
                return { importedCount: converted.length, ok: true };
            }

            const ok = await persistAccountCards(merged, scope);
            return { importedCount: ok ? converted.length : 0, ok };
        },
        [session.connected, session.scope, accountCards, guestCards, persistAccountCards]
    );

    const connectForStorage = useCallback(async (): Promise<{ readonly connected: boolean; readonly prompted: boolean }> => {
        const result = await guardNimiRuntime({
            feature: 'Nimi PC Study Deck',
            action: 'storage',
        });
        if (!result.ok) {
            if (isNimiConnectionRequiredResult(result)) {
                return { connected: false, prompted: result.prompted };
            }
            return { connected: false, prompted: false };
        }
        await hydrateAccountCards({
            shellReady: true,
            connected: true,
            viewKey: result.scope.viewKey,
            scope: result.scope,
            revoked: false,
            pcDisplayName: session.pcDisplayName,
        });
        return { connected: true, prompted: false };
    }, [hydrateAccountCards, session.pcDisplayName]);

    const refreshFromNimiPc = useCallback(async () => {
        if (!session.connected || !session.scope) {
            await connectForStorage();
            return;
        }
        await hydrateAccountCards(session);
    }, [session, connectForStorage, hydrateAccountCards]);

    const storageMode: 'guest' | 'nimi-pc' = session.connected && session.scope ? 'nimi-pc' : 'guest';
    const cards = storageMode === 'nimi-pc' ? accountCards : guestCards;

    return {
        state: {
            session,
            storageMode,
            cards,
            syncStatus,
            lastSyncedAt,
            syncError,
            pendingGuestImportCount,
            busy,
        } satisfies NimiStudyDeckState,
        saveCard,
        deleteCard,
        importGuestCards,
        discardGuestCards,
        importFromCopyHistory,
        connectForStorage,
        refreshFromNimiPc,
    };
}
