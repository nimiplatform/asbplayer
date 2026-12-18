import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNimiSlotReady, NIMI_CONNECTION_REQUIRED_REASON_CODE } from '@nimiplatform/app-shell';
import type {
    NimiAppScope,
    NimiRequireRuntimeResult,
    NimiShellElement,
    NimiShellSlotState,
} from '@nimiplatform/app-shell';
import { isNimiStorageNotFoundError } from '@nimiplatform/sdk/app';
import {
    clearGuestCards,
    exportCardsToAnkiTsv,
    GUEST_CARDS_LOCAL_KEY,
    MINED_CARDS_STORAGE_PATH,
    normalizeNimiJsonPayload,
    readGuestCards,
    readRuntimeMinedCards,
    uploadCardMediaAssets,
    writeGuestCards,
    writeRuntimeMinedCards,
} from '@project/client/src/nimi/cards-storage';
import type { MinedStudyCard } from '@project/client/src/nimi/cards-storage';
import NimiLabDrawer from '@project/client/src/nimi/NimiLabDrawer';
import {
    isNimiAppSlotReady,
    isTransientScopeLoss,
    setGetShellOverride,
    setRequireRuntimeOverride,
    subscribePassiveNimiSession,
} from '@project/client/src/nimi/session';
import { extractStudyCardDraft, runSubtitleTutor } from '@project/client/src/nimi/tutor';
import {
    cuesToSrt,
    cuesToVtt,
    resolveSupportedTranscribeMime,
    transcribeLocalMediaToSubtitles,
    transcriptToCues,
} from '@project/client/src/nimi/transcribe';
import { useNimiStudyDeck } from '@project/client/src/nimi/use-nimi-study-deck';

const reactActEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

function createMockShell(
    initialScope: NimiAppScope | null = null,
    initialSlots: Partial<Record<'tutor' | 'transcribe', NimiShellSlotState | null>> = {}
): NimiShellElement & {
    _setScope: (next: NimiAppScope | null, options?: { retainedViewKey?: string | null }) => void;
    _setSlot: (slotId: 'tutor' | 'transcribe', state: NimiShellSlotState | null) => void;
    _dispatch: (type: string, detail?: unknown) => void;
    openCenter: ReturnType<typeof vi.fn>;
} {
    const target = new EventTarget();
    let currentScope = initialScope;
    const slots = new Map<string, NimiShellSlotState | null>(Object.entries(initialSlots));
    const openCenter = vi.fn();

    const shell = {
        ready: true,
        get scope() {
            return currentScope;
        },
        snapshot: {
            identity: { status: currentScope ? 'signed-in' : 'signed-out' },
            runtime: currentScope ? { status: 'connected', displayName: 'Test Nimi PC' } : { status: 'disconnected' },
            busy: 'none',
            issue: null,
            pendingRevocation: false,
            webView: (currentScope ? { viewKey: currentScope.viewKey, scope: currentScope } : null) as {
                viewKey: string;
                scope: NimiAppScope | null;
            } | null,
        },
        getSlotState(slotId: string) {
            return slots.get(slotId) ?? null;
        },
        openCenter,
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
        _setScope(next: NimiAppScope | null, options?: { retainedViewKey?: string | null }) {
            currentScope = next;
            const retainedViewKey = options?.retainedViewKey ?? (next ? next.viewKey : null);
            this.snapshot = {
                ...this.snapshot,
                identity: { status: next || retainedViewKey ? 'signed-in' : 'signed-out' },
                runtime: next ? { status: 'connected', displayName: 'Test Nimi PC' } : { status: 'disconnected' },
                webView: retainedViewKey ? { viewKey: retainedViewKey, scope: next } : null,
            };
        },
        _setSlot(slotId: 'tutor' | 'transcribe', state: NimiShellSlotState | null) {
            slots.set(slotId, state);
        },
        _dispatch(type: string, detail?: unknown) {
            target.dispatchEvent(new CustomEvent(type, { detail }));
        },
    };

    return shell as unknown as NimiShellElement & {
        _setScope: (next: NimiAppScope | null, options?: { retainedViewKey?: string | null }) => void;
        _setSlot: (slotId: 'tutor' | 'transcribe', state: NimiShellSlotState | null) => void;
        _dispatch: (type: string, detail?: unknown) => void;
        openCenter: ReturnType<typeof vi.fn>;
    };
}

function createSampleCard(overrides: Partial<MinedStudyCard> = {}): MinedStudyCard {
    return {
        id: 'card-1',
        deck: 'Japanese',
        sentence: 'それって本当ですか？',
        surroundingContext: ['昨日聞いたんだけど'],
        word: 'それって',
        reading: 'sorette',
        translation: 'Is that really true?',
        explanationMarkdown: 'Casual topic marker って.',
        grammarNotes: 'って contracts というのは / とは.',
        nuance: 'Conversational polite tone.',
        tags: ['casual', 'spoken'],
        sourceName: 'episode01.srt',
        timestampMs: 12_340,
        displayTime: '00:12',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
    };
}

describe('Nimi adaptation for asbplayer', () => {
    beforeEach(() => {
        reactActEnv.IS_REACT_ACT_ENVIRONMENT = true;
        window.localStorage.clear();
        setRequireRuntimeOverride(null);
        setGetShellOverride(null);
    });

    afterEach(() => {
        setRequireRuntimeOverride(null);
        setGetShellOverride(null);
        window.localStorage.clear();
        reactActEnv.IS_REACT_ACT_ENVIRONMENT = false;
        vi.restoreAllMocks();
    });

    it('stays passive on startup without calling requireNimiRuntime or opening Nimi Center and reads slots via isNimiSlotReady', () => {
        const mockRequire = vi.fn();
        setRequireRuntimeOverride(mockRequire);
        const readySlot: NimiShellSlotState = {
            slotId: 'tutor',
            capabilityContract: 'text.generate',
            label: 'AI Subtitle Tutor',
            modelName: 'qwen2.5-7b',
            source: 'local',
            posture: 'local-configured',
            ready: true,
        };
        const unsetSlot: NimiShellSlotState = {
            slotId: 'transcribe',
            capabilityContract: 'audio.transcribe',
            label: 'AI Subtitle Transcriber',
            modelName: '',
            source: 'unset',
            posture: 'unset',
            ready: false,
        };
        const shell = createMockShell(null, { tutor: readySlot, transcribe: unsetSlot });
        setGetShellOverride(() => shell);

        expect(isNimiSlotReady(readySlot)).toBe(true);
        expect(isNimiSlotReady(unsetSlot)).toBe(false);
        expect(isNimiAppSlotReady('tutor', shell)).toBe(true);
        expect(isNimiAppSlotReady('transcribe', shell)).toBe(false);

        const snapshots: Array<{ connected: boolean; shellReady: boolean; tutorReady: boolean; transcribeReady: boolean }> = [];
        const unsubscribe = subscribePassiveNimiSession((snap) => {
            snapshots.push({
                connected: snap.connected,
                shellReady: snap.shellReady,
                tutorReady: snap.slots.tutor,
                transcribeReady: snap.slots.transcribe,
            });
        });

        expect(snapshots.length).toBeGreaterThanOrEqual(1);
        expect(snapshots[snapshots.length - 1]).toEqual({
            connected: false,
            shellReady: true,
            tutorReady: true,
            transcribeReady: false,
        });
        expect(mockRequire).not.toHaveBeenCalled();
        expect(shell.openCenter).not.toHaveBeenCalled();

        unsubscribe();
    });

    it('returns quietly on requireNimiRuntime connection-required in Tutor, Transcribe, and Deck with zero redundant alerts or intrusive chrome', async () => {
        const mockRequire = vi.fn(
            async (options?: { slotId?: string }): Promise<NimiRequireRuntimeResult> => ({
                ok: false,
                reason: 'disconnected',
                reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
                prompted: true,
                ...(options?.slotId ? { slotId: options.slotId } : {}),
            })
        );
        setRequireRuntimeOverride(mockRequire);

        const tutorResult = await runSubtitleTutor({
            sentence: 'おはようございます',
            explanationLanguage: 'en',
        });
        expect(mockRequire).toHaveBeenCalledWith({
            feature: 'AI Subtitle Tutor',
            action: 'ai',
            slotId: 'tutor',
        });
        expect(tutorResult).toEqual({
            status: 'connection-required',
            reason: 'disconnected',
            prompted: true,
        });

        const fakeWav = new File([new Uint8Array([82, 73, 70, 70])], 'sample.wav', { type: 'audio/wav' });
        const txResult = await transcribeLocalMediaToSubtitles({ file: fakeWav });
        expect(txResult).toEqual({
            status: 'connection-required',
            reason: 'disconnected',
            prompted: true,
        });

        // Verify NimiLabDrawer renders zero Guest Preview / status banners, zero guest-import-prompt,
        // keeps static "Save to Deck" button copy, and shows zero redundant alerts on connection-required.
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root: Root = createRoot(container);

        const emptyDeckState = {
            session: {
                shellReady: true,
                connected: false,
                retained: false,
                viewKey: null,
                scope: null,
                revoked: false,
                pcDisplayName: null,
                slots: { tutor: false, transcribe: false },
            },
            storageMode: 'local' as const,
            cards: [],
            localCardsCount: 0,
            syncStatus: 'local' as const,
            lastSyncedAt: null,
            syncError: null,
            busy: false,
        };

        await act(async () => {
            root.render(
                <NimiLabDrawer
                    open
                    asDialog
                    drawerWidth={400}
                    activeTab="tutor"
                    onTabChange={vi.fn()}
                    onClose={vi.fn()}
                    uiLanguage="en"
                    subtitles={[]}
                    sourceName="demo.srt"
                    tutorTarget={{
                        subtitle: {
                            text: 'おはようございます',
                            start: 1000,
                            end: 2000,
                            originalStart: 1000,
                            originalEnd: 2000,
                            track: 0,
                        },
                        surroundingSubtitles: [],
                        sourceName: 'demo.srt',
                    }}
                    copyHistoryItems={[]}
                    deckState={emptyDeckState}
                    onSaveCard={vi.fn(async () => ({ ok: true, storageMode: 'local' as const }))}
                    onDeleteCard={vi.fn(async () => true)}
                    onImportLocalCards={vi.fn(async () => ({ ok: false, importedCount: 0, connectionRequired: true }))}
                    onImportCopyHistory={vi.fn(async () => ({ importedCount: 0, ok: true }))}
                    onSaveDeckToNimiPc={vi.fn(async () => ({ ok: false, savedCount: 0, connectionRequired: true }))}
                    onLoadDeckFromNimiPc={vi.fn(async () => ({ ok: false, connectionRequired: true }))}
                    onLoadGeneratedSubtitles={vi.fn()}
                    abortSignalVersion={0}
                />
            );
        });

        expect(document.body.textContent).toContain('Save to Deck');
        expect(document.body.textContent).not.toContain('Save to Guest Draft');
        expect(document.body.textContent).not.toContain('Guest Draft (Local Only)');
        expect(document.body.textContent).not.toContain('Not synced to Nimi PC');
        expect(document.body.querySelector('[data-testid="guest-import-prompt"]')).toBeNull();

        // Click "Explain & Draft Card" while disconnected -> connection-required must produce zero MUI Alert.
        const explainButton = Array.from(document.body.querySelectorAll('button')).find((btn) =>
            btn.textContent?.includes('Explain & Draft Card')
        );
        expect(explainButton).toBeTruthy();
        await act(async () => {
            explainButton!.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(document.body.querySelector('[role="alert"]')).toBeNull();

        // Switch to Deck tab and verify zero status banner / guest import prompt
        await act(async () => {
            root.render(
                <NimiLabDrawer
                    open
                    asDialog
                    drawerWidth={400}
                    activeTab="deck"
                    onTabChange={vi.fn()}
                    onClose={vi.fn()}
                    uiLanguage="en"
                    subtitles={[]}
                    sourceName="demo.srt"
                    copyHistoryItems={[]}
                    deckState={emptyDeckState}
                    onSaveCard={vi.fn(async () => ({ ok: true, storageMode: 'local' as const }))}
                    onDeleteCard={vi.fn(async () => true)}
                    onImportLocalCards={vi.fn(async () => ({ ok: false, importedCount: 0, connectionRequired: true }))}
                    onImportCopyHistory={vi.fn(async () => ({ importedCount: 0, ok: true }))}
                    onSaveDeckToNimiPc={vi.fn(async () => ({ ok: false, savedCount: 0, connectionRequired: true }))}
                    onLoadDeckFromNimiPc={vi.fn(async () => ({ ok: false, connectionRequired: true }))}
                    onLoadGeneratedSubtitles={vi.fn()}
                    abortSignalVersion={0}
                />
            );
        });

        expect(document.body.textContent).toContain('Save to Nimi PC');
        expect(document.body.textContent).toContain('Load from Nimi PC');
        expect(document.body.textContent).not.toContain('Guest Draft (Local Only)');
        expect(document.body.textContent).not.toContain('Not synced to Nimi PC');
        expect(document.body.querySelector('[data-testid="guest-import-prompt"]')).toBeNull();

        await act(async () => {
            root.unmount();
        });
        container.remove();
    });

    it('streams AI Tutor deltas, parses structured card draft, and supports AbortSignal cancellation', async () => {
        const cancelMock = vi.fn(async () => undefined);
        const streamTurnMock = vi.fn(async () => ({
            cancel: cancelMock,
            async *[Symbol.asyncIterator]() {
                yield { type: 'delta', sequence: '1', traceId: 'trace-1', itemIndex: 0, text: '**Translation**: Is that true?\n\n' };
                yield {
                    type: 'delta',
                    sequence: '2',
                    traceId: 'trace-1',
                    itemIndex: 0,
                    text: '```json\n{"word":"本当","reading":"ほんとう","translation":"true / really","grammarNotes":"Used with ですか","nuance":"Polite disbelief","tags":["polite","daily"]}\n```',
                };
                yield { type: 'completed', sequence: '3', traceId: 'trace-1', finishReason: 'stop' };
            },
        }));

        const controller = new AbortController();
        const scope = {
            viewKey: 'acct-1',
            signal: controller.signal,
            features: {},
            client: {
                ai: {
                    text: { streamTurn: streamTurnMock },
                },
            },
        } as unknown as NimiAppScope;

        setRequireRuntimeOverride(async () => ({ ok: true, scope }));

        const deltas: string[] = [];
        const result = await runSubtitleTutor(
            {
                sentence: '本当ですか？',
                beforeContext: ['さっき聞いたよ'],
                afterContext: ['もちろん！'],
                sourceName: 'demo.srt',
                displayTime: '00:05',
                explanationLanguage: 'en',
            },
            {
                onDelta: (delta) => deltas.push(delta),
            }
        );

        expect(streamTurnMock).toHaveBeenCalledTimes(1);
        expect(deltas.length).toBe(2);
        expect(result.status).toBe('completed');
        if (result.status === 'completed') {
            expect(result.displayMarkdown).toContain('**Translation**: Is that true?');
            expect(result.displayMarkdown).not.toContain('```json');
            expect(result.cardDraft).toEqual({
                word: '本当',
                reading: 'ほんとう',
                translation: 'true / really',
                grammarNotes: 'Used with ですか',
                nuance: 'Polite disbelief',
                tags: ['polite', 'daily'],
            });
        }

        // Test user cancellation wires stream.cancel()
        const abortCtrl = new AbortController();
        const hangCancel = vi.fn(async () => undefined);
        const slowStreamMock = vi.fn(async () => ({
            cancel: hangCancel,
            async *[Symbol.asyncIterator]() {
                yield { type: 'delta', sequence: '1', traceId: 'trace-2', itemIndex: 0, text: 'Partial...' };
                abortCtrl.abort();
                yield { type: 'delta', sequence: '2', traceId: 'trace-2', itemIndex: 0, text: 'More...' };
            },
        }));
        (scope.client.ai.text as { streamTurn: unknown }).streamTurn = slowStreamMock;

        const cancelledResult = await runSubtitleTutor(
            { sentence: 'テスト', explanationLanguage: 'zh' },
            { signal: abortCtrl.signal }
        );
        expect(cancelledResult.status).toBe('cancelled');
        expect(hangCancel).toHaveBeenCalled();
    });

    it('extractStudyCardDraft safely handles missing or invalid JSON blocks', () => {
        const plain = extractStudyCardDraft('Simple explanation without JSON.');
        expect(plain.cardDraft).toBeNull();
        expect(plain.displayMarkdown).toBe('Simple explanation without JSON.');

        const invalid = extractStudyCardDraft('Notes\n```json\n{not-json}\n```');
        expect(invalid.cardDraft).toBeNull();
    });

    it('transcribes local audio via Nimi Runtime speech-transcribe and produces valid SRT/VTT cues', async () => {
        expect(resolveSupportedTranscribeMime({ name: 'clip.mp3', type: '' })).toBe('audio/mpeg');
        expect(resolveSupportedTranscribeMime({ name: 'episode.mkv', type: 'video/x-matroska' })).toBeNull();

        const uploadStream = vi.fn(async () => ({
            artifactId: 'art-audio-1',
            sizeBytes: 1024,
            mimeType: 'audio/wav',
            audioInfo: { sampleRateHz: 16000, channels: 1, frameCount: 32000, durationMs: 4000 },
        }));

        const submit = vi.fn(async () => ({
            job: {
                jobId: 'job-transcribe-1',
                scenarioType: 'speech-transcribe',
                status: 'running',
                progressPercent: 20,
                progressCurrentStep: 0,
                progressTotalSteps: 1,
                reasonCode: '',
                reasonDetail: '',
                artifacts: [],
                traceId: 'trace-tx',
                createdAt: null,
                updatedAt: null,
            },
        }));

        const subscribe = vi.fn(async () => ({
            cancel: vi.fn(async () => undefined),
            async *[Symbol.asyncIterator]() {
                yield {
                    eventType: 'completed',
                    sequence: '1',
                    traceId: 'trace-tx',
                    timestamp: null,
                    job: {
                        jobId: 'job-transcribe-1',
                        scenarioType: 'speech-transcribe',
                        status: 'completed',
                        progressPercent: 100,
                        progressCurrentStep: 1,
                        progressTotalSteps: 1,
                        reasonCode: '',
                        reasonDetail: '',
                        artifacts: [],
                        traceId: 'trace-tx',
                        createdAt: null,
                        updatedAt: null,
                        transcription: {
                            status: 'transcribed',
                            language: 'en',
                            text: 'Hello world. Welcome to asbplayer.',
                            words: [
                                { text: 'Hello', startSeconds: 0.2, endSeconds: 0.6 },
                                { text: 'world.', startSeconds: 0.65, endSeconds: 1.1 },
                                { text: 'Welcome', startSeconds: 2.0, endSeconds: 2.4 },
                                { text: 'to', startSeconds: 2.45, endSeconds: 2.6 },
                                { text: 'asbplayer.', startSeconds: 2.65, endSeconds: 3.3 },
                            ],
                        },
                    },
                };
            },
        }));

        const scope = {
            viewKey: 'acct-1',
            signal: new AbortController().signal,
            features: {},
            client: {
                ai: {
                    artifacts: { uploadStream },
                    scenarioJobs: { submit, subscribe, get: vi.fn(), cancel: vi.fn() },
                },
            },
        } as unknown as NimiAppScope;

        setRequireRuntimeOverride(async () => ({ ok: true, scope }));

        const fakeWav = new File([new Uint8Array([82, 73, 70, 70])], 'lesson01.wav', { type: 'audio/wav' });
        const result = await transcribeLocalMediaToSubtitles({ file: fakeWav, language: 'en' });

        expect(uploadStream).toHaveBeenCalledTimes(1);
        expect(submit).toHaveBeenCalledTimes(1);
        expect(result.status).toBe('completed');
        if (result.status === 'completed') {
            expect(result.suggestedFileName).toBe('lesson01.nimi-ai.srt');
            expect(result.cues.length).toBe(2);
            expect(result.srtContent).toContain('00:00:00,200 --> 00:00:01,100');
            expect(result.srtContent).toContain('Hello world.');
            expect(result.vttContent.startsWith('WEBVTT')).toBe(true);
            expect(result.vttContent).toContain('00:00:02.000 --> 00:00:03.300');
        }

        // Verify fallback plain-text cue generation without word timestamps
        const fallbackCues = transcriptToCues(
            { status: 'transcribed', language: 'ja', text: 'こんにちは。元気ですか？', words: [] },
            { fallbackDurationMs: 6000 }
        );
        expect(fallbackCues.length).toBe(2);
        expect(cuesToSrt(fallbackCues)).toContain('こんにちは。');
        expect(cuesToVtt(fallbackCues)).toContain('WEBVTT');
    });

    it('uses official isNimiStorageNotFoundError and strict JSON normalization in Nimi PC storage', async () => {
        const liveBridgeNotFound = {
            name: 'BridgeError',
            code: 'not-found',
            message: 'not-found',
        };
        expect(isNimiStorageNotFoundError(liveBridgeNotFound)).toBe(true);
        expect(isNimiStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' })).toBe(true);
        expect(isNimiStorageNotFoundError({ grpcCode: 5 })).toBe(true);
        expect(isNimiStorageNotFoundError(new Error('permission denied'))).toBe(false);

        const readJson = vi.fn(async () => {
            throw liveBridgeNotFound;
        });
        const loaded = await readRuntimeMinedCards({ readJson });
        expect(loaded).toEqual({ found: false, cards: [], sizeBytes: 0 });

        const readJsonRemote = vi.fn(async () => {
            throw { reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' };
        });
        expect(await readRuntimeMinedCards({ readJson: readJsonRemote })).toEqual({
            found: false,
            cards: [],
            sizeBytes: 0,
        });

        type StorageJsonInput = Parameters<NimiAppScope['client']['storage']['writeJson']>[1];
        const writeJson = vi.fn(async (_path: string, value: StorageJsonInput) => ({
            value,
            sizeBytes: JSON.stringify(value).length,
        }));
        const cardWithUndefined = {
            ...createSampleCard(),
            audioAsset: undefined,
            imageAsset: undefined,
        };
        await writeRuntimeMinedCards({ writeJson }, [cardWithUndefined]);
        expect(writeJson).toHaveBeenCalledTimes(1);
        const [writtenPath, writtenPayload] = writeJson.mock.calls[0];
        expect(writtenPath).toBe(MINED_CARDS_STORAGE_PATH);
        expect(JSON.stringify(writtenPayload)).toBe(JSON.stringify(normalizeNimiJsonPayload(writtenPayload)));
        expect('audioAsset' in ((writtenPayload as { cards: Record<string, unknown>[] }).cards[0])).toBe(false);

        // Optional binary media assets upload
        const assetsWrite = vi.fn(async ({ relativePath, body }: { relativePath: string; body: Uint8Array }) => ({
            relativePath,
            sizeBytes: body.byteLength,
            sha256: 'sha256:abc',
        }));
        const refs = await uploadCardMediaAssets(
            { assets: { write: assetsWrite } as unknown as NimiAppScope['client']['storage']['assets'] },
            'card-1',
            {
                audio: { base64: btoa('audio-bytes'), extension: 'mp3' },
                image: { base64: btoa('img-bytes'), extension: 'jpeg' },
            }
        );
        expect(refs.audioAsset?.relativePath).toBe('asbplayer/v1/assets/card-1-audio.mp3');
        expect(refs.imageAsset?.relativePath).toBe('asbplayer/v1/assets/card-1-image.jpeg');

        // Anki TSV export sanity
        const tsv = exportCardsToAnkiTsv([createSampleCard()]);
        expect(tsv).toContain('Word\tReading\tSentence');
        expect(tsv).toContain('それって本当ですか？');
    });

    it('preserves local mined cards and retained Nimi PC deck on transient nimi:scope-change and clears only private cache on explicit sign-out / revocation', async () => {
        expect(isTransientScopeLoss({ scope: null, retained: true, reason: 'transient-disconnect' })).toBe(true);
        expect(isTransientScopeLoss({ scope: null })).toBe(true);
        expect(isTransientScopeLoss({ scope: null, retained: false, reason: 'signed-out' })).toBe(false);
        expect(isTransientScopeLoss({ scope: null, retained: false, reason: 'revoked' })).toBe(false);
        expect(isTransientScopeLoss({ scope: null, retained: false, reason: 'manual-disconnect' })).toBe(false);

        const localCard = createSampleCard({ id: 'local-only-1', sentence: 'Local mined sentence' });
        writeGuestCards([localCard]);
        expect(readGuestCards().length).toBe(1);
        expect(window.localStorage.getItem(GUEST_CARDS_LOCAL_KEY)).toContain('Local mined sentence');

        const shell = createMockShell(null);
        setGetShellOverride(() => shell);

        let latestHook: ReturnType<typeof useNimiStudyDeck> | null = null;
        const onCancelInFlight = vi.fn();

        function Harness() {
            latestHook = useNimiStudyDeck({ onCancelInFlight });
            return null;
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root: Root = createRoot(container);

        await act(async () => {
            root.render(<Harness />);
        });

        // Cold start shows local mined card with zero login wall
        expect(latestHook!.state.storageMode).toBe('local');
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['local-only-1']);

        // Connect to Nimi PC containing an existing remote card
        const remoteCard = createSampleCard({ id: 'remote-pc-1', sentence: 'Synced on Nimi PC' });
        let remoteDoc: unknown = {
            format: 'asbplayer.mined-cards/v1',
            version: 1,
            updatedAt: '2026-01-02T00:00:00.000Z',
            cards: [remoteCard],
        };
        const scopeController = new AbortController();
        const connectedScope = {
            viewKey: 'acct-alpha',
            signal: scopeController.signal,
            features: {},
            client: {
                storage: {
                    readJson: vi.fn(async () => {
                        if (!remoteDoc) {
                            throw { name: 'BridgeError', code: 'not-found', message: 'not-found' };
                        }
                        return { value: remoteDoc, sizeBytes: JSON.stringify(remoteDoc).length };
                    }),
                    writeJson: vi.fn(async (_path: string, value: unknown) => {
                        remoteDoc = value;
                        return { value, sizeBytes: JSON.stringify(value).length };
                    }),
                    assets: {
                        write: vi.fn(),
                    },
                },
            },
        } as unknown as NimiAppScope;

        await act(async () => {
            shell._setScope(connectedScope);
            shell._dispatch('nimi:scope-change', {
                scope: connectedScope,
                viewKey: 'acct-alpha',
                retained: true,
                reason: 'connected',
            });
            await Promise.resolve();
            await Promise.resolve();
        });

        // Account deck stays isolated from local cards (never silently merged)
        expect(latestHook!.state.storageMode).toBe('nimi-pc');
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['remote-pc-1']);
        expect(latestHook!.state.localCardsCount).toBe(1);
        expect(readGuestCards().map((c) => c.id)).toEqual(['local-only-1']);

        // Transient disconnect MUST cancel in-flight AI streams ONLY and NEVER wipe loaded deck or local mined cards!
        await act(async () => {
            shell._setScope(null, { retainedViewKey: 'acct-alpha' });
            scopeController.abort();
            shell._dispatch('nimi:disconnected', { manual: false, retained: true });
            shell._dispatch('nimi:scope-change', {
                scope: null,
                viewKey: 'acct-alpha',
                retained: true,
                reason: 'transient-disconnect',
            });
            await Promise.resolve();
        });

        expect(onCancelInFlight).toHaveBeenCalled();
        expect(latestHook!.state.storageMode).toBe('nimi-pc');
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['remote-pc-1']);
        expect(readGuestCards().map((c) => c.id)).toEqual(['local-only-1']);

        // Explicit sign-out MUST clear private in-memory Nimi PC account cache while preserving local mined cards!
        await act(async () => {
            shell._setScope(null, { retainedViewKey: null });
            shell._dispatch('nimi:scope-change', {
                scope: null,
                viewKey: null,
                retained: false,
                reason: 'signed-out',
            });
            await Promise.resolve();
        });

        expect(latestHook!.state.storageMode).toBe('local');
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['local-only-1']);
        expect(readGuestCards().map((c) => c.id)).toEqual(['local-only-1']);

        // Explicit saveDeckToNimiPc gates via requireNimiRuntime and returns quietly on connection-required
        setRequireRuntimeOverride(async () => ({
            ok: false,
            reason: 'signed-out',
            reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
            prompted: true,
        }));
        await act(async () => {
            const blocked = await latestHook!.saveDeckToNimiPc();
            expect(blocked).toEqual({ ok: false, savedCount: 0, connectionRequired: true });
        });
        expect(latestHook!.state.syncError).toBeNull();

        // Explicit saveDeckToNimiPc when connected merges local cards into Nimi PC deck and clears local store on confirm
        const freshScope = {
            ...connectedScope,
            signal: new AbortController().signal,
        } as unknown as NimiAppScope;
        setRequireRuntimeOverride(async () => ({ ok: true, scope: freshScope }));

        await act(async () => {
            const saved = await latestHook!.saveDeckToNimiPc();
            expect(saved).toEqual({ ok: true, savedCount: 2, connectionRequired: false });
        });
        expect(latestHook!.state.cards.map((c) => c.id).sort()).toEqual(['local-only-1', 'remote-pc-1']);
        expect(readGuestCards()).toEqual([]);

        // Revocation clears authenticated in-memory cache immediately
        await act(async () => {
            shell._setScope(null, { retainedViewKey: null });
            shell._dispatch('nimi:revoked', { reasonCode: 'AUTH_REVOKED' });
            await Promise.resolve();
        });
        expect(latestHook!.state.storageMode).toBe('local');
        expect(latestHook!.state.cards).toEqual([]);

        clearGuestCards();
        await act(async () => {
            root.unmount();
        });
        container.remove();
    });
});
