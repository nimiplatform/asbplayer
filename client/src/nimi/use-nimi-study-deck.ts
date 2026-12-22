import { useCallback, useEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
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
} from '@project/client/src/nimi/cards-storage';
import type { MinedStudyCard } from '@project/client/src/nimi/cards-storage';
import {
    getActiveNimiShell,
    guardNimiRuntime,
    isNimiConnectionRequiredResult,
    resolveStableNimiViewKey,
    subscribePassiveNimiSession,
} from '@project/client/src/nimi/session';
import type { NimiSessionSnapshot } from '@project/client/src/nimi/session';

export type DeckSyncStatus = 'local' | 'loading' | 'synced' | 'saving' | 'unsynced' | 'error';

export interface NimiStudyDeckState {
    readonly session: NimiSessionSnapshot;
    readonly storageMode: 'local' | 'nimi-pc';
    readonly cards: readonly MinedStudyCard[];
    readonly localCardsCount: number;
    readonly syncStatus: DeckSyncStatus;
    readonly lastSyncedAt: string | null;
    readonly syncError: string | null;
    readonly busy: boolean;
}

const INITIAL_SESSION: NimiSessionSnapshot = {
    shellReady: false,
    connected: false,
    retained: false,
    viewKey: null,
    scope: null,
    revoked: false,
    pcDisplayName: null,
    slots: { tutor: false, transcribe: false },
};

export function useNimiStudyDeck(
    options: {
        readonly enabled?: boolean;
        readonly onCancelInFlight?: () => void;
    } = {}
) {
    const enabled = options.enabled ?? true;
    const [session, setSession] = useState<NimiSessionSnapshot>(INITIAL_SESSION);
    const [localCards, setLocalCards] = useState<MinedStudyCard[]>(() => readGuestCards());
    const [accountCards, setAccountCards] = useState<MinedStudyCard[]>([]);
    const [activeAccountViewKey, setActiveAccountViewKey] = useState<string | null>(null);
    const [syncStatus, setSyncStatus] = useState<DeckSyncStatus>('local');
    const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
    const [syncError, setSyncError] = useState<string | null>(null);
    const [busy, setBusy] = useState<boolean>(false);

    const onCancelInFlightRef = useRef(options.onCancelInFlight);
    onCancelInFlightRef.current = options.onCancelInFlight;

    const activeViewKeyRef = useRef<string | null>(null);
    const hydratedScopeRef = useRef<NimiAppScope | null>(null);
    const hydrateSeqRef = useRef<number>(0);

    const clearAuthenticatedCache = useCallback(() => {
        hydrateSeqRef.current += 1;
        activeViewKeyRef.current = null;
        hydratedScopeRef.current = null;
        setActiveAccountViewKey(null);
        setAccountCards([]);
        setLastSyncedAt(null);
        setSyncError(null);
        setSyncStatus('local');
        setLocalCards(readGuestCards());
    }, []);

    useEffect(() => {
        if (!enabled) return;
        return subscribePassiveNimiSession(
            (nextSession) => {
                setSession(nextSession);
            },
            {
                onCancelInFlight: () => {
                    onCancelInFlightRef.current?.();
                },
                onPrivateCacheClear: () => {
                    clearAuthenticatedCache();
                },
            }
        );
    }, [enabled, clearAuthenticatedCache]);

    const adoptLiveScope = useCallback((scope: NimiAppScope, viewKeyOverride?: string | null) => {
        const resolvedViewKey = resolveStableNimiViewKey(getActiveNimiShell(), scope, viewKeyOverride);
        setSession((prev) => {
            if (
                prev.scope === scope &&
                prev.connected &&
                prev.retained &&
                !prev.revoked &&
                prev.viewKey === resolvedViewKey
            ) {
                return prev;
            }
            return {
                ...prev,
                shellReady: true,
                connected: true,
                retained: true,
                viewKey: resolvedViewKey,
                scope,
                revoked: false,
            };
        });
    }, []);

    const hydrateAccountCards = useCallback(
        async (scope: NimiAppScope, viewKeyOverride?: string | null) => {
            if (scope.signal.aborted) {
                return false;
            }

            const viewKey = resolveStableNimiViewKey(getActiveNimiShell(), scope, viewKeyOverride) ?? '__connected__';
            adoptLiveScope(scope, viewKey);
            const seq = ++hydrateSeqRef.current;
            const switchedAccount = activeViewKeyRef.current !== null && activeViewKeyRef.current !== viewKey;
            if (switchedAccount) {
                setAccountCards([]);
                setLastSyncedAt(null);
            }
            activeViewKeyRef.current = viewKey;
            hydratedScopeRef.current = scope;
            setActiveAccountViewKey(viewKey);
            setSyncStatus('loading');
            setSyncError(null);

            try {
                const loaded = await readRuntimeMinedCards(scope.client.storage);
                if (seq !== hydrateSeqRef.current || scope.signal.aborted) return false;
                setAccountCards([...loaded.cards]);
                setLocalCards(readGuestCards());
                setSyncStatus('synced');
                setLastSyncedAt(new Date().toISOString());
                return true;
            } catch (error) {
                if (seq !== hydrateSeqRef.current || scope.signal.aborted) return false;
                const message = error instanceof Error ? error.message : String(error);
                setSyncStatus('error');
                setSyncError(`Failed to load study deck from Nimi PC: ${message}`);
                return false;
            }
        },
        [adoptLiveScope]
    );

    useEffect(() => {
        if (!enabled) return;
        if (session.connected && session.scope && !session.scope.signal.aborted) {
            const nextViewKey =
                resolveStableNimiViewKey(getActiveNimiShell(), session.scope, session.viewKey) ?? '__connected__';
            if (
                hydratedScopeRef.current !== session.scope ||
                (activeViewKeyRef.current !== null && activeViewKeyRef.current !== nextViewKey)
            ) {
                void hydrateAccountCards(session.scope, nextViewKey);
            }
        } else if (!session.retained && activeViewKeyRef.current !== null) {
            clearAuthenticatedCache();
        }
    }, [enabled, session, hydrateAccountCards, clearAuthenticatedCache]);

    const persistAccountCards = useCallback(async (nextCards: MinedStudyCard[], scope: NimiAppScope) => {
        if (scope.signal.aborted) {
            setBusy(false);
            setSyncStatus('unsynced');
            setSyncError('Disconnected from Nimi PC. Changes are not saved to Nimi PC.');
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
    }, []);

    const hasAccountView = Boolean(
        (session.connected && session.scope && !session.scope.signal.aborted) ||
            (session.retained && activeAccountViewKey !== null)
    );

    const resolveActiveAccountScope = useCallback(async (): Promise<
        | { readonly ok: true; readonly scope: NimiAppScope }
        | { readonly ok: false; readonly connectionRequired: boolean }
    > => {
        if (session.connected && session.scope && !session.scope.signal.aborted) {
            return { ok: true, scope: session.scope };
        }
        const guard = await guardNimiRuntime({
            feature: 'Nimi PC Study Deck',
            action: 'storage',
        });
        if (!guard.ok) {
            return {
                ok: false,
                connectionRequired: isNimiConnectionRequiredResult(guard),
            };
        }
        return { ok: true, scope: guard.scope };
    }, [session.connected, session.scope]);

    const ensureBaseAccountCardsForScope = useCallback(
        async (scope: NimiAppScope): Promise<MinedStudyCard[]> => {
            const nextViewKey =
                resolveStableNimiViewKey(
                    getActiveNimiShell(),
                    scope,
                    scope === session.scope ? session.viewKey : null
                ) ?? '__connected__';
            const sameAccount = activeViewKeyRef.current !== null && activeViewKeyRef.current === nextViewKey;
            if (sameAccount && hydratedScopeRef.current !== null) {
                adoptLiveScope(scope, nextViewKey);
                hydratedScopeRef.current = scope;
                return accountCards;
            }
            if (activeViewKeyRef.current !== null && activeViewKeyRef.current !== nextViewKey) {
                setAccountCards([]);
                setLastSyncedAt(null);
            }
            activeViewKeyRef.current = nextViewKey;
            hydratedScopeRef.current = scope;
            setActiveAccountViewKey(nextViewKey);
            adoptLiveScope(scope, nextViewKey);
            const loaded = await readRuntimeMinedCards(scope.client.storage);
            return [...loaded.cards];
        },
        [accountCards, adoptLiveScope, session.scope, session.viewKey]
    );

    const saveCard = useCallback(
        async (
            card: MinedStudyCard,
            media?: {
                readonly audio?: { readonly base64: string; readonly extension: string };
                readonly image?: { readonly base64: string; readonly extension: string };
            }
        ): Promise<{
            readonly ok: boolean;
            readonly storageMode: 'local' | 'nimi-pc';
            readonly connectionRequired?: boolean;
        }> => {
            if (!hasAccountView) {
                const nextLocal = [card, ...localCards.filter((existing) => existing.id !== card.id)];
                writeGuestCards(nextLocal);
                setLocalCards(nextLocal);
                setSyncStatus('local');
                setSyncError(null);
                return { ok: true, storageMode: 'local' };
            }

            const resolved = await resolveActiveAccountScope();
            if (!resolved.ok) {
                return {
                    ok: false,
                    storageMode: 'nimi-pc',
                    connectionRequired: resolved.connectionRequired,
                };
            }

            const { scope } = resolved;
            setBusy(true);
            setSyncStatus('saving');
            setSyncError(null);
            try {
                const baseCards = await ensureBaseAccountCardsForScope(scope);
                let enrichedCard = card;
                if (media && (media.audio?.base64 || media.image?.base64)) {
                    const assetRefs = await uploadCardMediaAssets(scope.client.storage, card.id, media);
                    enrichedCard = {
                        ...card,
                        ...assetRefs,
                    };
                }
                const nextCards = [enrichedCard, ...baseCards.filter((existing) => existing.id !== enrichedCard.id)];
                const saved = await persistAccountCards(nextCards, scope);
                return { ok: saved, storageMode: 'nimi-pc' };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                setSyncStatus('unsynced');
                setSyncError(`Failed to save card to Nimi PC: ${message}`);
                return { ok: false, storageMode: 'nimi-pc' };
            } finally {
                setBusy(false);
            }
        },
        [hasAccountView, localCards, resolveActiveAccountScope, ensureBaseAccountCardsForScope, persistAccountCards]
    );

    const deleteCard = useCallback(
        async (cardId: string): Promise<boolean> => {
            if (!hasAccountView) {
                const nextLocal = localCards.filter((card) => card.id !== cardId);
                writeGuestCards(nextLocal);
                setLocalCards(nextLocal);
                return true;
            }
            const resolved = await resolveActiveAccountScope();
            if (!resolved.ok) {
                return false;
            }
            const baseCards = await ensureBaseAccountCardsForScope(resolved.scope);
            const nextAccount = baseCards.filter((card) => card.id !== cardId);
            return persistAccountCards(nextAccount, resolved.scope);
        },
        [hasAccountView, localCards, resolveActiveAccountScope, ensureBaseAccountCardsForScope, persistAccountCards]
    );

    const importLocalCardsToNimiPc = useCallback(async (): Promise<{
        readonly ok: boolean;
        readonly importedCount: number;
        readonly connectionRequired: boolean;
    }> => {
        const resolved = await resolveActiveAccountScope();
        if (!resolved.ok) {
            return { ok: false, importedCount: 0, connectionRequired: resolved.connectionRequired };
        }
        const { scope } = resolved;
        const currentLocal = readGuestCards();
        if (currentLocal.length === 0) {
            setLocalCards([]);
            return { ok: true, importedCount: 0, connectionRequired: false };
        }

        const baseCards = await ensureBaseAccountCardsForScope(scope);
        const merged = mergeMinedCards(baseCards, currentLocal);

        const confirmed = await persistAccountCards(merged, scope);
        if (confirmed) {
            clearGuestCards();
            setLocalCards([]);
        }
        return {
            ok: confirmed,
            importedCount: confirmed ? currentLocal.length : 0,
            connectionRequired: false,
        };
    }, [resolveActiveAccountScope, ensureBaseAccountCardsForScope, persistAccountCards]);

    const importFromCopyHistory = useCallback(
        async (
            items: readonly CopyHistoryItem[]
        ): Promise<{ readonly importedCount: number; readonly ok: boolean; readonly connectionRequired?: boolean }> => {
            if (items.length === 0) return { importedCount: 0, ok: true };

            let activeScope: NimiAppScope | null = null;
            if (hasAccountView) {
                const resolved = await resolveActiveAccountScope();
                if (!resolved.ok) {
                    return {
                        importedCount: 0,
                        ok: false,
                        connectionRequired: resolved.connectionRequired,
                    };
                }
                activeScope = resolved.scope;
            }

            const currentList = activeScope ? await ensureBaseAccountCardsForScope(activeScope) : localCards;
            const existingIds = new Set(currentList.map((card) => card.id));
            const newItems = items.filter((item) => !existingIds.has(item.id));
            if (newItems.length === 0) return { importedCount: 0, ok: true };

            const converted: MinedStudyCard[] = [];
            for (const item of newItems) {
                let card = copyHistoryItemToStudyCard(item);
                if (activeScope && (item.audio?.base64 || item.image?.base64)) {
                    try {
                        const refs = await uploadCardMediaAssets(activeScope.client.storage, card.id, {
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
            if (!activeScope) {
                writeGuestCards(merged);
                setLocalCards(merged);
                return { importedCount: converted.length, ok: true };
            }

            const ok = await persistAccountCards(merged, activeScope);
            return { importedCount: ok ? converted.length : 0, ok };
        },
        [hasAccountView, resolveActiveAccountScope, ensureBaseAccountCardsForScope, localCards, persistAccountCards]
    );

    const saveDeckToNimiPc = useCallback(async (): Promise<{
        readonly ok: boolean;
        readonly savedCount: number;
        readonly connectionRequired: boolean;
    }> => {
        const guard = await guardNimiRuntime({
            feature: 'Nimi PC Study Deck',
            action: 'storage',
        });
        if (!guard.ok) {
            return {
                ok: false,
                savedCount: 0,
                connectionRequired: isNimiConnectionRequiredResult(guard),
            };
        }

        const { scope } = guard;
        try {
            const nextViewKey =
                resolveStableNimiViewKey(
                    getActiveNimiShell(),
                    scope,
                    scope === session.scope ? session.viewKey : null
                ) ?? '__connected__';
            if (!hasAccountView) {
                const currentLocal = readGuestCards();
                const remote = await readRuntimeMinedCards(scope.client.storage);
                const merged = mergeMinedCards(remote.cards, currentLocal);
                activeViewKeyRef.current = nextViewKey;
                hydratedScopeRef.current = scope;
                setActiveAccountViewKey(nextViewKey);
                adoptLiveScope(scope, nextViewKey);
                const confirmed = await persistAccountCards(merged, scope);
                if (confirmed && currentLocal.length > 0) {
                    clearGuestCards();
                    setLocalCards([]);
                }
                return {
                    ok: confirmed,
                    savedCount: confirmed ? merged.length : 0,
                    connectionRequired: false,
                };
            }

            if (activeViewKeyRef.current !== null && activeViewKeyRef.current !== nextViewKey) {
                // Account changed before save: hydrate the new account's deck without writing the prior account's cache.
                await hydrateAccountCards(scope, nextViewKey);
                return {
                    ok: false,
                    savedCount: 0,
                    connectionRequired: false,
                };
            }

            hydratedScopeRef.current = scope;
            adoptLiveScope(scope, nextViewKey);
            const confirmed = await persistAccountCards(accountCards, scope);
            return {
                ok: confirmed,
                savedCount: confirmed ? accountCards.length : 0,
                connectionRequired: false,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setSyncStatus('unsynced');
            setSyncError(`Failed to save study deck to Nimi PC: ${message}`);
            return { ok: false, savedCount: 0, connectionRequired: false };
        }
    }, [
        hasAccountView,
        accountCards,
        adoptLiveScope,
        hydrateAccountCards,
        persistAccountCards,
        session.scope,
        session.viewKey,
    ]);

    const loadDeckFromNimiPc = useCallback(async (): Promise<{
        readonly ok: boolean;
        readonly connectionRequired: boolean;
    }> => {
        const guard = await guardNimiRuntime({
            feature: 'Nimi PC Study Deck',
            action: 'storage',
        });
        if (!guard.ok) {
            return {
                ok: false,
                connectionRequired: isNimiConnectionRequiredResult(guard),
            };
        }
        const nextViewKey = resolveStableNimiViewKey(
            getActiveNimiShell(),
            guard.scope,
            guard.scope === session.scope ? session.viewKey : null
        );
        const ok = await hydrateAccountCards(guard.scope, nextViewKey);
        return { ok, connectionRequired: false };
    }, [hydrateAccountCards, session.scope, session.viewKey]);

    const storageMode: 'local' | 'nimi-pc' = hasAccountView ? 'nimi-pc' : 'local';
    const cards = hasAccountView ? accountCards : localCards;

    return {
        state: {
            session,
            storageMode,
            cards,
            localCardsCount: localCards.length,
            syncStatus,
            lastSyncedAt,
            syncError,
            busy,
        } satisfies NimiStudyDeckState,
        saveCard,
        deleteCard,
        importLocalCardsToNimiPc,
        importFromCopyHistory,
        saveDeckToNimiPc,
        loadDeckFromNimiPc,
    };
}
