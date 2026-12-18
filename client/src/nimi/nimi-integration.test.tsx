import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    type NimiAppScope,
    type NimiRequireRuntimeResult,
    type NimiShellElement,
} from '@nimiplatform/app-shell';
import {
    clearGuestCards,
    exportCardsToAnkiTsv,
    GUEST_CARDS_LOCAL_KEY,
    isNotFoundError,
    MINED_CARDS_STORAGE_PATH,
    normalizeNimiJsonPayload,
    readGuestCards,
    readRuntimeMinedCards,
    uploadCardMediaAssets,
    writeGuestCards,
    writeRuntimeMinedCards,
    type MinedStudyCard,
} from './cards-storage';
import {
    setGetShellOverride,
    setRequireRuntimeOverride,
    subscribePassiveNimiSession,
} from './session';
import { extractStudyCardDraft, runSubtitleTutor } from './tutor';
import {
    cuesToSrt,
    cuesToVtt,
    resolveSupportedTranscribeMime,
    transcribeLocalMediaToSubtitles,
    transcriptToCues,
} from './transcribe';
import { useNimiStudyDeck } from './use-nimi-study-deck';

const reactActEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

function createMockShell(initialScope: NimiAppScope | null = null): NimiShellElement & {
    _setScope: (next: NimiAppScope | null) => void;
    _dispatch: (type: string, detail?: unknown) => void;
    openCenter: ReturnType<typeof vi.fn>;
} {
    const target = new EventTarget();
    let currentScope = initialScope;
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
            webView: null,
        },
        openCenter,
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
        _setScope(next: NimiAppScope | null) {
            currentScope = next;
            this.snapshot = {
                ...this.snapshot,
                runtime: next ? { status: 'connected', displayName: 'Test Nimi PC' } : { status: 'disconnected' },
            };
        },
        _dispatch(type: string, detail?: unknown) {
            target.dispatchEvent(new CustomEvent(type, { detail }));
        },
    };

    return shell as unknown as NimiShellElement & {
        _setScope: (next: NimiAppScope | null) => void;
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

    it('stays passive on guest-preview startup without calling requireNimiRuntime or opening Nimi Center', () => {
        const mockRequire = vi.fn();
        setRequireRuntimeOverride(mockRequire);
        const shell = createMockShell(null);
        setGetShellOverride(() => shell);

        const snapshots: Array<{ connected: boolean; shellReady: boolean }> = [];
        const unsubscribe = subscribePassiveNimiSession((snap) => {
            snapshots.push({ connected: snap.connected, shellReady: snap.shellReady });
        });

        expect(snapshots.length).toBeGreaterThanOrEqual(1);
        expect(snapshots[snapshots.length - 1]).toEqual({ connected: false, shellReady: true });
        expect(mockRequire).not.toHaveBeenCalled();
        expect(shell.openCenter).not.toHaveBeenCalled();

        unsubscribe();
    });

    it('handles requireNimiRuntime connection-required result cleanly in AI Tutor', async () => {
        const mockRequire = vi.fn(
            async (): Promise<NimiRequireRuntimeResult> => ({
                ok: false,
                reason: 'disconnected',
                reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
                prompted: true,
                slotId: 'tutor',
            })
        );
        setRequireRuntimeOverride(mockRequire);

        const result = await runSubtitleTutor({
            sentence: 'おはようございます',
            explanationLanguage: 'en',
        });

        expect(mockRequire).toHaveBeenCalledWith({
            feature: 'AI Subtitle Tutor',
            action: 'ai',
            slotId: 'tutor',
        });
        expect(result).toEqual({
            status: 'connection-required',
            reason: 'disconnected',
            prompted: true,
        });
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

    it('handles BridgeError hyphenated not-found and strict JSON normalization in Nimi PC storage', async () => {
        const liveBridgeNotFound = {
            name: 'BridgeError',
            code: 'not-found',
            message: 'not-found',
        };
        expect(isNotFoundError(liveBridgeNotFound)).toBe(true);
        expect(isNotFoundError({ status: 404 })).toBe(true);
        expect(isNotFoundError(new Error('permission denied'))).toBe(false);

        const readJson = vi.fn(async () => {
            throw liveBridgeNotFound;
        });
        const loaded = await readRuntimeMinedCards({ readJson });
        expect(loaded).toEqual({ found: false, cards: [], sizeBytes: 0 });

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

    it('enforces guest isolation, one-time guest import prompt, and revocation cache cleanup', async () => {
        const guestCard = createSampleCard({ id: 'guest-only-1', sentence: 'Guest draft line' });
        writeGuestCards([guestCard]);
        expect(readGuestCards().length).toBe(1);
        expect(window.localStorage.getItem(GUEST_CARDS_LOCAL_KEY)).toContain('Guest draft line');

        const shell = createMockShell(null);
        setGetShellOverride(() => shell);

        let latestHook: ReturnType<typeof useNimiStudyDeck> | null = null;
        const onScopeCleared = vi.fn();

        function Harness() {
            latestHook = useNimiStudyDeck({ onScopeCleared });
            return null;
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root: Root = createRoot(container);

        await act(async () => {
            root.render(<Harness />);
        });

        // Cold guest start shows guest card in guest mode
        expect(latestHook!.state.storageMode).toBe('guest');
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['guest-only-1']);
        expect(latestHook!.state.pendingGuestImportCount).toBe(0);

        // Connect to Nimi PC where remote deck does not exist yet (BridgeError 'not-found')
        let remoteDoc: unknown = null;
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
            shell._dispatch('nimi:scope-change', { scope: connectedScope, viewKey: 'acct-alpha' });
            await Promise.resolve();
            await Promise.resolve();
        });

        // Account deck MUST stay isolated (NOT silently merged) and prompt once for guest import
        expect(latestHook!.state.storageMode).toBe('nimi-pc');
        expect(latestHook!.state.cards).toEqual([]);
        expect(latestHook!.state.pendingGuestImportCount).toBe(1);

        // Explicitly import guest cards -> confirmed write + guest storage cleared
        await act(async () => {
            const imported = await latestHook!.importGuestCards();
            expect(imported).toBe(true);
        });
        expect(latestHook!.state.cards.map((c) => c.id)).toEqual(['guest-only-1']);
        expect(latestHook!.state.pendingGuestImportCount).toBe(0);
        expect(readGuestCards()).toEqual([]);

        // Revocation / sign-out MUST clear authenticated in-memory cache immediately and fire abort callback
        await act(async () => {
            shell._setScope(null);
            scopeController.abort();
            shell._dispatch('nimi:revoked', { reasonCode: 'AUTH_REVOKED' });
            await Promise.resolve();
        });

        expect(onScopeCleared).toHaveBeenCalled();
        expect(latestHook!.state.storageMode).toBe('guest');
        expect(latestHook!.state.cards).toEqual([]);

        clearGuestCards();
        await act(async () => {
            root.unmount();
        });
        container.remove();
    });
});
