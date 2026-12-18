import type { NimiRequireRuntimeReason } from '@nimiplatform/app-shell';
import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';
import { guardNimiRuntime, isNimiConnectionRequiredResult } from './session';

export type TutorExplanationLanguage = 'en' | 'zh';

export interface SubtitleTutorRequest {
    readonly sentence: string;
    readonly focusTerm?: string;
    readonly beforeContext?: readonly string[];
    readonly afterContext?: readonly string[];
    readonly sourceName?: string;
    readonly displayTime?: string;
    readonly explanationLanguage: TutorExplanationLanguage;
    readonly followUpQuestion?: string;
    readonly previousExplanation?: string;
}

export interface ParsedStudyCardDraft {
    readonly word: string;
    readonly reading: string;
    readonly translation: string;
    readonly grammarNotes: string;
    readonly nuance: string;
    readonly tags: readonly string[];
}

export type SubtitleTutorResult =
    | {
          readonly status: 'completed';
          readonly text: string;
          readonly displayMarkdown: string;
          readonly cardDraft: ParsedStudyCardDraft | null;
          readonly traceId?: string;
      }
    | {
          readonly status: 'connection-required';
          readonly reason: NimiRequireRuntimeReason;
          readonly prompted: boolean;
      }
    | {
          readonly status: 'cancelled';
          readonly partialText: string;
      }
    | {
          readonly status: 'failed';
          readonly message: string;
          readonly reasonCode?: string;
          readonly partialText: string;
      };

export function buildTutorMessages(request: SubtitleTutorRequest): NimiLocalAppTextMessage[] {
    const langInstruction =
        request.explanationLanguage === 'zh'
            ? 'Respond in clear, natural Simplified Chinese (keep target-language expressions, readings/furigana/IPA, and pitch notes in their original language).'
            : 'Respond in clear, natural English (keep target-language expressions, readings/furigana/IPA, and pitch notes in their original language).';

    const contextLines: string[] = [];
    if (request.sourceName) {
        contextLines.push(`Media / Subtitle Source: ${request.sourceName}${request.displayTime ? ` @ ${request.displayTime}` : ''}`);
    }
    if (request.beforeContext && request.beforeContext.length > 0) {
        contextLines.push(`Previous subtitle lines:\n${request.beforeContext.map((line) => `- ${line}`).join('\n')}`);
    }
    contextLines.push(`Target subtitle line:\n> ${request.sentence.trim()}`);
    if (request.afterContext && request.afterContext.length > 0) {
        contextLines.push(`Following subtitle lines:\n${request.afterContext.map((line) => `- ${line}`).join('\n')}`);
    }
    if (request.focusTerm?.trim()) {
        contextLines.push(`Learner's focus word / phrase: ${request.focusTerm.trim()}`);
    }

    if (request.followUpQuestion?.trim()) {
        const messages: NimiLocalAppTextMessage[] = [
            {
                role: 'system',
                text: `You are an expert immersion language tutor inside asbplayer. ${langInstruction} Be concise, accurate, and grounded in the subtitle line and surrounding dialogue.`,
            },
            {
                role: 'user',
                text: contextLines.join('\n\n'),
            },
        ];
        if (request.previousExplanation?.trim()) {
            messages.push({
                role: 'assistant',
                text: request.previousExplanation.trim(),
            });
        }
        messages.push({
            role: 'user',
            text: request.followUpQuestion.trim(),
        });
        return messages;
    }

    const systemPrompt = [
        'You are an expert language immersion tutor and sentence-mining flashcard coach inside asbplayer.',
        langInstruction,
        'Structure your explanation cleanly with concise Markdown sections:',
        '1. **Translation**: Natural contextual translation of the target line.',
        '2. **Vocabulary & Reading**: Key words/expressions with readings (furigana/pinyin/IPA) and pitch/stress hints when relevant.',
        '3. **Grammar & Idioms**: Exact grammatical constructions, conjugations, particles, or idiomatic phrasing used in this context.',
        '4. **Tone, Register & Nuance**: Formality level, speaker attitude, or cultural nuance informed by surrounding lines.',
        '',
        'At the very end, output a single fenced JSON block labeled ```json containing a ready-to-save flashcard summary with keys:',
        '`word` (string: the focus term or most valuable mineable expression from the line),',
        '`reading` (string: pronunciation/reading/pitch hint, or empty string),',
        '`translation` (string: natural translation of the sentence),',
        '`grammarNotes` (string: 1-2 concise sentences summarizing key grammar/idioms),',
        '`nuance` (string: concise register/tone/cultural note),',
        '`tags` (array of 2-4 short lowercase tags without spaces, e.g. ["casual", "idiom"]).',
    ].join('\n');

    return [
        { role: 'system', text: systemPrompt },
        { role: 'user', text: contextLines.join('\n\n') },
    ];
}

export function extractStudyCardDraft(markdown: string): {
    displayMarkdown: string;
    cardDraft: ParsedStudyCardDraft | null;
} {
    const fencedJsonRegex = /```json\s*([\s\S]*?)\s*```/giu;
    let lastMatch: RegExpExecArray | null = null;
    let match: RegExpExecArray | null;
    while ((match = fencedJsonRegex.exec(markdown)) !== null) {
        lastMatch = match;
    }

    if (!lastMatch) {
        return { displayMarkdown: markdown.trim(), cardDraft: null };
    }

    try {
        const parsed = JSON.parse(lastMatch[1]) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') {
            return { displayMarkdown: markdown.trim(), cardDraft: null };
        }

        const asString = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
        const rawTags = Array.isArray(parsed.tags)
            ? parsed.tags
                  .filter((tag): tag is string => typeof tag === 'string')
                  .map((tag) => tag.trim().replace(/\s+/gu, '-'))
                  .filter(Boolean)
                  .slice(0, 8)
            : [];

        const cardDraft: ParsedStudyCardDraft = {
            word: asString(parsed.word),
            reading: asString(parsed.reading),
            translation: asString(parsed.translation),
            grammarNotes: asString(parsed.grammarNotes),
            nuance: asString(parsed.nuance),
            tags: rawTags,
        };

        const before = markdown.slice(0, lastMatch.index).trimEnd();
        const after = markdown.slice(lastMatch.index + lastMatch[0].length).trimStart();
        const displayMarkdown = [before, after].filter(Boolean).join('\n\n').trim();

        return {
            displayMarkdown: displayMarkdown || markdown.trim(),
            cardDraft,
        };
    } catch {
        return { displayMarkdown: markdown.trim(), cardDraft: null };
    }
}

export async function runSubtitleTutor(
    request: SubtitleTutorRequest,
    options: {
        readonly signal?: AbortSignal;
        readonly onDelta?: (delta: string, accumulated: string) => void;
    } = {}
): Promise<SubtitleTutorResult> {
    const trimmedSentence = request.sentence.trim();
    if (!trimmedSentence) {
        return {
            status: 'failed',
            message: 'Select or enter a subtitle line to explain.',
            partialText: '',
        };
    }

    const guard = await guardNimiRuntime({
        feature: 'AI Subtitle Tutor',
        action: 'ai',
        slotId: 'tutor',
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
            partialText: '',
        };
    }

    const { scope } = guard;
    if (options.signal?.aborted || scope.signal.aborted) {
        return { status: 'cancelled', partialText: '' };
    }

    const messages = buildTutorMessages({ ...request, sentence: trimmedSentence });
    let accumulated = '';
    let cancelled = false;
    let cancelStream: (() => Promise<void>) | null = null;

    const triggerCancel = () => {
        cancelled = true;
        void cancelStream?.().catch(() => undefined);
    };

    options.signal?.addEventListener('abort', triggerCancel, { once: true });
    scope.signal.addEventListener('abort', triggerCancel, { once: true });

    try {
        const stream = await scope.client.ai.text.streamTurn({
            selection: { slotId: 'tutor' },
            messages,
            temperature: 0.35,
        });
        cancelStream = () => stream.cancel();

        if (cancelled || options.signal?.aborted || scope.signal.aborted) {
            await stream.cancel().catch(() => undefined);
            return { status: 'cancelled', partialText: accumulated };
        }

        let traceId: string | undefined;
        let sawTerminal = false;

        for await (const event of stream) {
            if (cancelled || options.signal?.aborted || scope.signal.aborted) {
                await stream.cancel().catch(() => undefined);
                return { status: 'cancelled', partialText: accumulated };
            }

            traceId = event.traceId || traceId;

            if (event.type === 'delta') {
                accumulated += event.text;
                options.onDelta?.(event.text, accumulated);
            } else if (event.type === 'completed') {
                sawTerminal = true;
                const { displayMarkdown, cardDraft } = extractStudyCardDraft(accumulated);
                return {
                    status: 'completed',
                    text: accumulated,
                    displayMarkdown,
                    cardDraft,
                    traceId,
                };
            } else if (event.type === 'failed') {
                sawTerminal = true;
                const detail = event.actionHint
                    ? `${event.reasonCode}: ${event.actionHint}`
                    : `AI Tutor failed (${event.reasonCode})`;
                return {
                    status: 'failed',
                    message: detail,
                    reasonCode: event.reasonCode,
                    partialText: accumulated,
                };
            }
        }

        if (!sawTerminal) {
            return {
                status: 'failed',
                message: 'AI Tutor stream ended before completion.',
                partialText: accumulated,
            };
        }

        const { displayMarkdown, cardDraft } = extractStudyCardDraft(accumulated);
        return {
            status: 'completed',
            text: accumulated,
            displayMarkdown,
            cardDraft,
            traceId,
        };
    } catch (error) {
        if (cancelled || options.signal?.aborted || scope.signal.aborted) {
            return { status: 'cancelled', partialText: accumulated };
        }
        const message = error instanceof Error ? error.message : String(error);
        return {
            status: 'failed',
            message,
            partialText: accumulated,
        };
    } finally {
        options.signal?.removeEventListener('abort', triggerCancel);
        scope.signal.removeEventListener('abort', triggerCancel);
    }
}
