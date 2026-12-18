import type { NimiRequireRuntimeReason } from '@nimiplatform/app-shell';
import type {
    NimiLocalAppArtifactStreamInput,
    NimiLocalAppScenarioJob,
    NimiLocalAppSpeechTranscript,
} from '@nimiplatform/sdk/app';
import { guardNimiRuntime, isNimiConnectionRequiredResult } from './session';

export type SupportedTranscribeMime = Extract<
    NimiLocalAppArtifactStreamInput['mimeType'],
    | 'audio/wav'
    | 'audio/mpeg'
    | 'audio/flac'
    | 'audio/ogg'
    | 'audio/mp4'
    | 'audio/aac'
    | 'audio/webm'
    | 'video/mp4'
    | 'video/webm'
    | 'video/quicktime'
>;

export interface TimedSubtitleCue {
    readonly index: number;
    readonly startMs: number;
    readonly endMs: number;
    readonly text: string;
}

export type TranscribeStage = 'uploading' | 'queued' | 'running' | 'completed';

export interface TranscribeProgress {
    readonly stage: TranscribeStage;
    readonly progressPercent?: number;
    readonly message: string;
}

export type TranscribeMediaResult =
    | {
          readonly status: 'completed';
          readonly srtContent: string;
          readonly vttContent: string;
          readonly cues: readonly TimedSubtitleCue[];
          readonly language: string;
          readonly suggestedFileName: string;
          readonly rawText: string;
      }
    | {
          readonly status: 'no-speech';
          readonly message: string;
      }
    | {
          readonly status: 'connection-required';
          readonly reason: NimiRequireRuntimeReason;
          readonly prompted: boolean;
      }
    | {
          readonly status: 'cancelled';
      }
    | {
          readonly status: 'failed';
          readonly message: string;
          readonly reasonCode?: string;
      };

const EXTENSION_MIME_MAP: Record<string, SupportedTranscribeMime> = {
    '.wav': 'audio/wav',
    '.wave': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.weba': 'audio/webm',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
};

const SUPPORTED_MIMES = new Set<string>(Object.values(EXTENSION_MIME_MAP));
const UPLOAD_CHUNK_BYTES = 512 * 1024;
const SENTENCE_END_PATTERN = /[.?!。？！…]$/u;
const CJK_PATTERN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u;

export function resolveSupportedTranscribeMime(file: Pick<File, 'name' | 'type'>): SupportedTranscribeMime | null {
    const normalizedType = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
    if (normalizedType === 'audio/mp3' || normalizedType === 'audio/x-mpeg') return 'audio/mpeg';
    if (normalizedType === 'audio/x-wav' || normalizedType === 'audio/wave') return 'audio/wav';
    if (normalizedType === 'audio/x-m4a') return 'audio/mp4';
    if (SUPPORTED_MIMES.has(normalizedType)) {
        return normalizedType as SupportedTranscribeMime;
    }

    const lowerName = file.name.toLowerCase();
    const dotIndex = lowerName.lastIndexOf('.');
    if (dotIndex !== -1) {
        const ext = lowerName.slice(dotIndex);
        if (ext in EXTENSION_MIME_MAP) {
            return EXTENSION_MIME_MAP[ext];
        }
    }

    return null;
}

export function formatSrtTimestamp(ms: number): string {
    const clamped = Math.max(0, Math.round(ms));
    const hours = Math.floor(clamped / 3_600_000);
    const minutes = Math.floor((clamped % 3_600_000) / 60_000);
    const seconds = Math.floor((clamped % 60_000) / 1_000);
    const millis = clamped % 1_000;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function formatVttTimestamp(ms: number): string {
    return formatSrtTimestamp(ms).replace(',', '.');
}

export function cuesToSrt(cues: readonly TimedSubtitleCue[]): string {
    return cues
        .map(
            (cue, idx) =>
                `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text.trim()}`
        )
        .join('\n\n')
        .concat(cues.length > 0 ? '\n' : '');
}

export function cuesToVtt(cues: readonly TimedSubtitleCue[]): string {
    const body = cues
        .map(
            (cue) =>
                `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}\n${cue.text.trim()}`
        )
        .join('\n\n');
    return `WEBVTT\n\n${body}${cues.length > 0 ? '\n' : ''}`;
}

function joinTokens(tokens: readonly string[]): string {
    let result = '';
    for (const raw of tokens) {
        const piece = raw.trim();
        if (!piece) continue;
        if (!result) {
            result = piece;
            continue;
        }
        const noLeadingSpace =
            /^[,.;:!?。、，．？！：；)）\]」』]/.test(piece) ||
            (CJK_PATTERN.test(result.slice(-1)) && CJK_PATTERN.test(piece.slice(0, 1)));
        result += noLeadingSpace ? piece : ` ${piece}`;
    }
    return result.trim();
}

export function transcriptToCues(
    transcript: NimiLocalAppSpeechTranscript,
    options: { readonly fallbackDurationMs?: number } = {}
): TimedSubtitleCue[] {
    if (transcript.status === 'no-speech') {
        return [];
    }

    if (transcript.words && transcript.words.length > 0) {
        const cues: TimedSubtitleCue[] = [];
        let bucketTexts: string[] = [];
        let bucketStartMs = 0;
        let bucketEndMs = 0;
        let bucketCharCount = 0;

        const flush = () => {
            const text = joinTokens(bucketTexts);
            if (!text) return;
            const startMs = Math.max(0, Math.round(bucketStartMs));
            const endMs = Math.max(startMs + 350, Math.round(bucketEndMs));
            cues.push({
                index: cues.length + 1,
                startMs,
                endMs,
                text,
            });
            bucketTexts = [];
            bucketCharCount = 0;
        };

        for (const word of transcript.words) {
            const text = word.text.trim();
            if (!text) continue;
            const startMs = Math.max(0, Math.round(word.startSeconds * 1000));
            const endMs = Math.max(startMs + 100, Math.round(word.endSeconds * 1000));

            if (bucketTexts.length > 0) {
                const gapMs = startMs - bucketEndMs;
                const nextDurationMs = endMs - bucketStartMs;
                const nextCharCount = bucketCharCount + text.length + 1;
                if (gapMs >= 700 || nextDurationMs > 5_500 || nextCharCount > 44 || bucketTexts.length >= 12) {
                    flush();
                }
            }

            if (bucketTexts.length === 0) {
                bucketStartMs = startMs;
            }
            bucketEndMs = Math.max(bucketEndMs, endMs);
            bucketTexts.push(text);
            bucketCharCount += text.length + 1;

            if (SENTENCE_END_PATTERN.test(text) && bucketTexts.length >= 2) {
                flush();
            }
        }
        flush();
        if (cues.length > 0) return cues;
    }

    const fullText = transcript.text.trim();
    if (!fullText) return [];

    const sentences = fullText
        .split(/(?<=[。？！\n])|(?<=[.?!])\s+/u)
        .map((segment) => segment.trim())
        .filter(Boolean);

    const segments = sentences.length > 0 ? sentences : [fullText];
    const totalChars = segments.reduce((sum, s) => sum + Math.max(1, s.length), 0);
    const estimatedTotalMs =
        options.fallbackDurationMs && options.fallbackDurationMs > 1_000
            ? options.fallbackDurationMs
            : Math.max(segments.length * 2_500, totalChars * 90);

    let cursorMs = 0;
    return segments.map((text, idx) => {
        const share = Math.max(1, text.length) / totalChars;
        const durationMs = Math.max(1_200, Math.round(estimatedTotalMs * share));
        const startMs = cursorMs;
        const endMs = idx === segments.length - 1 ? Math.max(startMs + 1_200, Math.round(estimatedTotalMs)) : startMs + durationMs;
        cursorMs = endMs;
        return {
            index: idx + 1,
            startMs,
            endMs,
            text,
        };
    });
}

async function* fileToChunks(file: File, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_BYTES) {
        if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        const slice = file.slice(offset, Math.min(file.size, offset + UPLOAD_CHUNK_BYTES));
        const buffer = await slice.arrayBuffer();
        yield new Uint8Array(buffer);
    }
}

function isMediaOptionUnsupported(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as { reasonCode?: unknown; code?: unknown; message?: unknown };
    const combined = `${String(record.reasonCode ?? '')} ${String(record.code ?? '')} ${String(record.message ?? '')}`.toUpperCase();
    return combined.includes('AI_MEDIA_OPTION_UNSUPPORTED') || combined.includes('TIMESTAMP');
}

function buildSuggestedSrtName(sourceFileName: string): string {
    const base = sourceFileName.replace(/\.[^.]+$/u, '') || 'subtitles';
    return `${base}.nimi-ai.srt`;
}

function extractTextArtifactSubtitles(job: NimiLocalAppScenarioJob): string | null {
    for (const artifact of job.artifacts) {
        if (
            artifact.bytes &&
            artifact.bytes.byteLength > 0 &&
            (artifact.mimeType.includes('subrip') ||
                artifact.mimeType.includes('vtt') ||
                artifact.mimeType.startsWith('text/'))
        ) {
            const decoded = new TextDecoder().decode(artifact.bytes).trim();
            if (decoded.includes('-->')) {
                return decoded;
            }
        }
    }
    return null;
}

export async function transcribeLocalMediaToSubtitles(
    input: {
        readonly file: File;
        readonly language?: string;
        readonly prompt?: string;
        readonly fallbackDurationMs?: number;
    },
    options: {
        readonly signal?: AbortSignal;
        readonly onProgress?: (progress: TranscribeProgress) => void;
    } = {}
): Promise<TranscribeMediaResult> {
    const mimeType = resolveSupportedTranscribeMime(input.file);
    if (!mimeType) {
        return {
            status: 'failed',
            message: `Unsupported media format for AI transcription ("${input.file.name}"). Supported formats: WAV, MP3, M4A, FLAC, OGG, AAC, WebM, MP4, MOV.`,
        };
    }

    const guard = await guardNimiRuntime({
        feature: 'AI Subtitle Transcriber',
        action: 'ai',
        slotId: 'transcribe',
    });

    if (!guard.ok) {
        if (isNimiConnectionRequiredResult(guard)) {
            return {
                status: 'connection-required',
                reason: guard.reason,
                prompted: guard.prompted,
            };
        }
        return {
            status: 'failed',
            message: 'Nimi Runtime is currently unavailable.',
        };
    }

    const { scope } = guard;
    if (options.signal?.aborted || scope.signal.aborted) {
        return { status: 'cancelled' };
    }

    const combinedController = new AbortController();
    let activeJobId: string | null = null;
    let cancelSubscription: (() => Promise<void>) | null = null;

    const handleAbort = () => {
        if (!combinedController.signal.aborted) {
            combinedController.abort();
        }
        void cancelSubscription?.().catch(() => undefined);
        if (activeJobId) {
            void scope.client.ai.scenarioJobs.cancel(activeJobId, 'user_cancelled').catch(() => undefined);
        }
    };

    options.signal?.addEventListener('abort', handleAbort, { once: true });
    scope.signal.addEventListener('abort', handleAbort, { once: true });

    try {
        options.onProgress?.({
            stage: 'uploading',
            progressPercent: 10,
            message: `Uploading ${input.file.name} to Nimi Runtime...`,
        });

        const uploaded = await scope.client.ai.artifacts.uploadStream({
            mimeType,
            body: fileToChunks(input.file, combinedController.signal),
            signal: combinedController.signal,
        });

        if (combinedController.signal.aborted) {
            return { status: 'cancelled' };
        }

        const language = (input.language ?? '').trim();
        const prompt = (input.prompt ?? '').trim();

        const submitJob = async (timestamps: boolean) =>
            scope.client.ai.scenarioJobs.submit(
                {
                    type: 'speech-transcribe',
                    mimeType,
                    language,
                    timestamps,
                    diarization: false,
                    prompt,
                    responseFormat: '',
                    inputs: [
                        {
                            role: 'source',
                            mediaKind: 'audio',
                            ref: {
                                artifactId: uploaded.artifactId,
                                displayName: input.file.name,
                            },
                        },
                    ],
                },
                {
                    selection: { slotId: 'transcribe' },
                }
            );

        options.onProgress?.({
            stage: 'queued',
            progressPercent: 25,
            message: 'Submitting speech transcription job...',
        });

        let submitted;
        try {
            submitted = await submitJob(true);
        } catch (error) {
            if (isMediaOptionUnsupported(error)) {
                submitted = await submitJob(false);
            } else {
                throw error;
            }
        }

        let finalJob: NimiLocalAppScenarioJob = submitted.job;
        activeJobId = finalJob.jobId;

        if (combinedController.signal.aborted) {
            await scope.client.ai.scenarioJobs.cancel(activeJobId, 'user_cancelled').catch(() => undefined);
            return { status: 'cancelled' };
        }

        const isTerminal = (status: NimiLocalAppScenarioJob['status']) =>
            status === 'completed' || status === 'failed' || status === 'canceled' || status === 'timeout';

        if (!isTerminal(finalJob.status)) {
            const subscription = await scope.client.ai.scenarioJobs.subscribe(finalJob.jobId);
            cancelSubscription = () => subscription.cancel();

            for await (const event of subscription) {
                if (combinedController.signal.aborted) {
                    await subscription.cancel().catch(() => undefined);
                    return { status: 'cancelled' };
                }

                finalJob = event.job;
                if (finalJob.status === 'queued' || finalJob.status === 'submitted') {
                    options.onProgress?.({
                        stage: 'queued',
                        progressPercent: Math.max(30, finalJob.progressPercent || 30),
                        message: 'Waiting for transcription worker...',
                    });
                } else if (finalJob.status === 'running') {
                    options.onProgress?.({
                        stage: 'running',
                        progressPercent: Math.max(40, finalJob.progressPercent || 55),
                        message: `Transcribing audio (${finalJob.progressPercent || 50}%)...`,
                    });
                }

                if (isTerminal(finalJob.status)) {
                    break;
                }
            }

            if (!isTerminal(finalJob.status) && !combinedController.signal.aborted) {
                const fetched = await scope.client.ai.scenarioJobs.get(finalJob.jobId);
                finalJob = fetched.job;
            }
        }

        if (combinedController.signal.aborted || finalJob.status === 'canceled') {
            return { status: 'cancelled' };
        }

        if (finalJob.status === 'failed' || finalJob.status === 'timeout') {
            return {
                status: 'failed',
                reasonCode: finalJob.reasonCode || finalJob.status,
                message: finalJob.reasonDetail || `Transcription failed (${finalJob.reasonCode || finalJob.status}).`,
            };
        }

        if (finalJob.transcription?.status === 'no-speech') {
            return {
                status: 'no-speech',
                message: 'No speech was detected in this media track.',
            };
        }

        const transcript = finalJob.transcription;
        const durationMs =
            input.fallbackDurationMs ??
            uploaded.audioInfo?.durationMs ??
            finalJob.artifacts.find((artifact) => artifact.durationMs > 0)?.durationMs;

        let cues: TimedSubtitleCue[] = [];
        let srtContent = '';
        let vttContent = '';
        let rawText = '';
        const detectedLanguage = transcript?.language || language || 'auto';

        if (transcript) {
            cues = transcriptToCues(transcript, { fallbackDurationMs: durationMs });
            srtContent = cuesToSrt(cues);
            vttContent = cuesToVtt(cues);
            rawText = transcript.text;
        } else {
            const rawSubtitleArtifact = extractTextArtifactSubtitles(finalJob);
            if (!rawSubtitleArtifact) {
                return {
                    status: 'failed',
                    message: 'Transcription completed without transcript output.',
                };
            }
            srtContent = rawSubtitleArtifact;
            vttContent = rawSubtitleArtifact.startsWith('WEBVTT')
                ? rawSubtitleArtifact
                : `WEBVTT\n\n${rawSubtitleArtifact.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/gu, '$1.$2')}\n`;
            rawText = rawSubtitleArtifact;
        }

        if (cues.length === 0 && !srtContent.trim()) {
            return {
                status: 'no-speech',
                message: 'No subtitle cues could be extracted from the transcription.',
            };
        }

        options.onProgress?.({
            stage: 'completed',
            progressPercent: 100,
            message: `Generated ${cues.length || 1} timed subtitle cues.`,
        });

        return {
            status: 'completed',
            srtContent,
            vttContent,
            cues,
            language: detectedLanguage,
            suggestedFileName: buildSuggestedSrtName(input.file.name),
            rawText,
        };
    } catch (error) {
        if (combinedController.signal.aborted) {
            return { status: 'cancelled' };
        }
        const message = error instanceof Error ? error.message : String(error);
        return {
            status: 'failed',
            message,
        };
    } finally {
        options.signal?.removeEventListener('abort', handleAbort);
        scope.signal.removeEventListener('abort', handleAbort);
    }
}
