import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import BookmarkAddIcon from '@mui/icons-material/BookmarkAdd';
import CancelIcon from '@mui/icons-material/Cancel';
import CloudDoneIcon from '@mui/icons-material/CloudDone';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DownloadIcon from '@mui/icons-material/Download';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import LibraryBooksIcon from '@mui/icons-material/LibraryBooks';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SendIcon from '@mui/icons-material/Send';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import Drawer from '@project/common/ui/components/Drawer';
import PanelDialog from '@project/common/ui/components/PanelDialog';
import type { CardModel, CopyHistoryItem, DisplaySubtitleModel, SubtitleModel } from '@project/common';
import { download, humanReadableTime } from '@project/common/util';
import { v4 as uuidv4 } from 'uuid';
import {
    exportCardsToAnkiTsv,
    MINED_CARDS_STORAGE_PATH,
    type MinedStudyCard,
} from './cards-storage';
import {
    runSubtitleTutor,
    type ParsedStudyCardDraft,
    type TutorExplanationLanguage,
} from './tutor';
import {
    resolveSupportedTranscribeMime,
    transcribeLocalMediaToSubtitles,
    type TranscribeProgress,
    type TimedSubtitleCue,
} from './transcribe';
import type { NimiStudyDeckState } from './use-nimi-study-deck';

export type NimiLabTab = 'tutor' | 'transcribe' | 'deck';

export interface ActiveTutorTarget {
    readonly subtitle: SubtitleModel;
    readonly surroundingSubtitles: readonly SubtitleModel[];
    readonly sourceName: string;
}

export interface NimiLabDrawerProps {
    readonly open: boolean;
    readonly asDialog?: boolean;
    readonly drawerWidth: number;
    readonly activeTab: NimiLabTab;
    readonly onTabChange: (tab: NimiLabTab) => void;
    readonly onClose: () => void;
    readonly uiLanguage: string;
    readonly subtitles: readonly DisplaySubtitleModel[];
    readonly sourceName: string;
    readonly activeVideoFile?: File;
    readonly tutorTarget?: ActiveTutorTarget;
    readonly copyHistoryItems: readonly CopyHistoryItem[];
    readonly deckState: NimiStudyDeckState;
    readonly onSaveCard: (card: MinedStudyCard) => Promise<{ readonly ok: boolean; readonly storageMode: 'guest' | 'nimi-pc' }>;
    readonly onDeleteCard: (cardId: string) => Promise<boolean>;
    readonly onImportGuestCards: () => Promise<boolean>;
    readonly onDiscardGuestCards: () => void;
    readonly onImportCopyHistory: (items: readonly CopyHistoryItem[]) => Promise<{ readonly importedCount: number; readonly ok: boolean }>;
    readonly onConnectForStorage: () => Promise<{ readonly connected: boolean; readonly prompted: boolean }>;
    readonly onRefreshDeck: () => Promise<void>;
    readonly onLoadGeneratedSubtitles: (srtFile: File, mediaFile?: File) => void;
    readonly onJumpToSubtitle?: (subtitle: SubtitleModel, sourceName: string) => void;
    readonly onOpenInAnkiDialog?: (card: CardModel) => void;
    readonly abortSignalVersion: number;
}

const TRANSCRIBE_LANGUAGES = [
    { value: '', label: 'Auto-detect / 自动检测' },
    { value: 'ja', label: 'Japanese (ja)' },
    { value: 'en', label: 'English (en)' },
    { value: 'zh', label: 'Chinese (zh)' },
    { value: 'ko', label: 'Korean (ko)' },
    { value: 'es', label: 'Spanish (es)' },
    { value: 'fr', label: 'French (fr)' },
    { value: 'de', label: 'German (de)' },
    { value: 'pt', label: 'Portuguese (pt)' },
    { value: 'ru', label: 'Russian (ru)' },
];

function stripHtmlTags(text: string): string {
    return text.replace(/<[^>]+>/gu, '').trim();
}

export default function NimiLabDrawer({
    open,
    asDialog = false,
    drawerWidth,
    activeTab,
    onTabChange,
    onClose,
    uiLanguage,
    subtitles,
    sourceName,
    activeVideoFile,
    tutorTarget,
    copyHistoryItems,
    deckState,
    onSaveCard,
    onDeleteCard,
    onImportGuestCards,
    onDiscardGuestCards,
    onImportCopyHistory,
    onConnectForStorage,
    onRefreshDeck,
    onLoadGeneratedSubtitles,
    onJumpToSubtitle,
    onOpenInAnkiDialog,
    abortSignalVersion,
}: NimiLabDrawerProps) {
    const isZhUi = uiLanguage.toLowerCase().startsWith('zh');

    // --- AI Tutor state ---
    const [explanationLang, setExplanationLang] = useState<TutorExplanationLanguage>(() => (isZhUi ? 'zh' : 'en'));
    const [selectedSubtitleIdx, setSelectedSubtitleIdx] = useState<string>('');
    const [sentenceText, setSentenceText] = useState<string>('');
    const [focusTerm, setFocusTerm] = useState<string>('');
    const [beforeContext, setBeforeContext] = useState<string[]>([]);
    const [afterContext, setAfterContext] = useState<string[]>([]);
    const [targetTimestampMs, setTargetTimestampMs] = useState<number>(0);
    const [targetDisplayTime, setTargetDisplayTime] = useState<string>('');
    const [targetSourceName, setTargetSourceName] = useState<string>(sourceName);

    const [tutorStreaming, setTutorStreaming] = useState<boolean>(false);
    const [tutorOutput, setTutorOutput] = useState<string>('');
    const [tutorCardDraft, setTutorCardDraft] = useState<ParsedStudyCardDraft | null>(null);
    const [tutorError, setTutorError] = useState<string | null>(null);
    const [tutorInfo, setTutorInfo] = useState<string | null>(null);
    const [followUpInput, setFollowUpInput] = useState<string>('');
    const [deckNameInput, setDeckNameInput] = useState<string>('Immersion');
    const tutorAbortRef = useRef<AbortController | null>(null);

    // --- AI Transcribe state ---
    const [pickedMediaFile, setPickedMediaFile] = useState<File | null>(null);
    const [transcribeLang, setTranscribeLang] = useState<string>('');
    const [transcribePrompt, setTranscribePrompt] = useState<string>('');
    const [transcribing, setTranscribing] = useState<boolean>(false);
    const [transcribeProgress, setTranscribeProgress] = useState<TranscribeProgress | null>(null);
    const [transcribeError, setTranscribeError] = useState<string | null>(null);
    const [transcribeNotice, setTranscribeNotice] = useState<string | null>(null);
    const [generatedSrt, setGeneratedSrt] = useState<{
        readonly fileName: string;
        readonly srtContent: string;
        readonly vttContent: string;
        readonly cues: readonly TimedSubtitleCue[];
        readonly language: string;
        readonly sourceFile: File;
    } | null>(null);
    const transcribeAbortRef = useRef<AbortController | null>(null);
    const mediaFileInputRef = useRef<HTMLInputElement>(null);

    // --- Study Deck state ---
    const [deckSearch, setDeckSearch] = useState<string>('');
    const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
    const [deckNotice, setDeckNotice] = useState<string | null>(null);

    // Cancel active AI operations whenever scope is revoked / signed out / cleared.
    useEffect(() => {
        if (abortSignalVersion === 0) return;
        tutorAbortRef.current?.abort();
        tutorAbortRef.current = null;
        transcribeAbortRef.current?.abort();
        transcribeAbortRef.current = null;
        setTutorStreaming(false);
        setTranscribing(false);
    }, [abortSignalVersion]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            tutorAbortRef.current?.abort();
            transcribeAbortRef.current?.abort();
        };
    }, []);

    // Sync incoming subtitle target (e.g., clicked AI Sparkle on a subtitle row)
    useEffect(() => {
        if (!tutorTarget) return;
        const cleanMain = stripHtmlTags(tutorTarget.subtitle.text);
        setSentenceText(cleanMain);
        setTargetTimestampMs(tutorTarget.subtitle.start);
        setTargetDisplayTime(tutorTarget.subtitle.displayTime || humanReadableTime(tutorTarget.subtitle.start));
        setTargetSourceName(tutorTarget.sourceName || sourceName);
        if (tutorTarget.subtitle.index !== undefined) {
            setSelectedSubtitleIdx(String(tutorTarget.subtitle.index));
        }

        const before: string[] = [];
        const after: string[] = [];
        for (const item of tutorTarget.surroundingSubtitles) {
            const cleaned = stripHtmlTags(item.text);
            if (!cleaned || cleaned === cleanMain) continue;
            if (item.start < tutorTarget.subtitle.start) {
                before.push(cleaned);
            } else {
                after.push(cleaned);
            }
        }
        setBeforeContext(before.slice(-2));
        setAfterContext(after.slice(0, 2));
        setTutorError(null);
        setTutorInfo(null);
    }, [tutorTarget, sourceName]);

    // Keep sourceName synced if user hasn't picked a specific target yet
    useEffect(() => {
        if (!tutorTarget && sourceName) {
            setTargetSourceName(sourceName);
        }
    }, [tutorTarget, sourceName]);

    const handleSelectSubtitleFromList = useCallback(
        (rawIdx: string) => {
            setSelectedSubtitleIdx(rawIdx);
            const idx = Number(rawIdx);
            const chosen = subtitles[idx];
            if (!chosen) return;
            setSentenceText(stripHtmlTags(chosen.text));
            setTargetTimestampMs(chosen.start);
            setTargetDisplayTime(chosen.displayTime || humanReadableTime(chosen.start));
            setTargetSourceName(sourceName);
            setBeforeContext(
                subtitles
                    .slice(Math.max(0, idx - 2), idx)
                    .map((s) => stripHtmlTags(s.text))
                    .filter(Boolean)
            );
            setAfterContext(
                subtitles
                    .slice(idx + 1, idx + 3)
                    .map((s) => stripHtmlTags(s.text))
                    .filter(Boolean)
            );
            setTutorError(null);
        },
        [subtitles, sourceName]
    );

    const handleExplainLine = useCallback(
        async (followUp?: string) => {
            const trimmed = sentenceText.trim();
            if (!trimmed) {
                setTutorError(isZhUi ? '请先选择一条字幕或输入想解析的句子。' : 'Select a subtitle line or enter a sentence first.');
                return;
            }

            tutorAbortRef.current?.abort();
            const controller = new AbortController();
            tutorAbortRef.current = controller;

            setTutorStreaming(true);
            setTutorError(null);
            setTutorInfo(null);
            if (!followUp) {
                setTutorOutput('');
                setTutorCardDraft(null);
            } else {
                setTutorOutput((prev) => `${prev}\n\n---\n**Q:** ${followUp}\n\n`);
            }

            const baseOutput = followUp ? `${tutorOutput}\n\n---\n**Q:** ${followUp}\n\n` : '';
            const result = await runSubtitleTutor(
                {
                    sentence: trimmed,
                    focusTerm: focusTerm.trim() || undefined,
                    beforeContext,
                    afterContext,
                    sourceName: targetSourceName || sourceName || undefined,
                    displayTime: targetDisplayTime || undefined,
                    explanationLanguage: explanationLang,
                    followUpQuestion: followUp,
                    previousExplanation: followUp ? tutorOutput : undefined,
                },
                {
                    signal: controller.signal,
                    onDelta: (_delta, accumulated) => {
                        setTutorOutput(followUp ? `${baseOutput}${accumulated}` : accumulated);
                    },
                }
            );

            if (tutorAbortRef.current === controller) {
                tutorAbortRef.current = null;
            }
            setTutorStreaming(false);

            if (result.status === 'connection-required') {
                // `<nimi-shell>` already slid out contextual Nimi Center guidance; cancel quietly without error toast.
                setTutorInfo(
                    isZhUi
                        ? '请在 Nimi Center 中连接 Nimi PC 并配置 tutor 模型后重试。'
                        : 'Connect your Nimi PC and configure the "tutor" model in Nimi Center to run AI Tutor.'
                );
                return;
            }

            if (result.status === 'cancelled') {
                setTutorInfo(isZhUi ? '已取消 AI 解析。' : 'AI Tutor generation cancelled.');
                return;
            }

            if (result.status === 'failed') {
                setTutorError(result.message);
                return;
            }

            if (followUp) {
                setTutorOutput(`${baseOutput}${result.displayMarkdown}`);
                setFollowUpInput('');
            } else {
                setTutorOutput(result.displayMarkdown);
                setTutorCardDraft(result.cardDraft);
            }
        },
        [
            sentenceText,
            isZhUi,
            focusTerm,
            beforeContext,
            afterContext,
            targetSourceName,
            sourceName,
            targetDisplayTime,
            explanationLang,
            tutorOutput,
        ]
    );

    const handleCancelTutor = useCallback(() => {
        tutorAbortRef.current?.abort();
    }, []);

    const handleSaveCurrentTutorCard = useCallback(async () => {
        const trimmed = sentenceText.trim();
        if (!trimmed) return;
        const now = new Date().toISOString();
        const card: MinedStudyCard = {
            id: uuidv4(),
            deck: deckNameInput.trim() || 'Immersion',
            sentence: trimmed,
            surroundingContext: [...beforeContext, ...afterContext],
            word: tutorCardDraft?.word || focusTerm.trim(),
            reading: tutorCardDraft?.reading || '',
            translation: tutorCardDraft?.translation || '',
            explanationMarkdown: tutorOutput,
            grammarNotes: tutorCardDraft?.grammarNotes || '',
            nuance: tutorCardDraft?.nuance || '',
            tags: tutorCardDraft?.tags?.length ? [...tutorCardDraft.tags] : ['ai-tutor'],
            sourceName: targetSourceName || sourceName || '',
            timestampMs: targetTimestampMs,
            displayTime: targetDisplayTime,
            createdAt: now,
            updatedAt: now,
        };
        const result = await onSaveCard(card);
        if (result.ok) {
            setTutorInfo(
                result.storageMode === 'nimi-pc'
                    ? isZhUi
                        ? '已保存至 Nimi PC 生词卡组。'
                        : 'Saved card to your Nimi PC study deck.'
                    : isZhUi
                      ? '已保存至本地访客草稿（连接 Nimi PC 后可同步）。'
                      : 'Saved to Guest local draft (connect Nimi PC to sync).'
            );
        }
    }, [
        sentenceText,
        deckNameInput,
        beforeContext,
        afterContext,
        tutorCardDraft,
        focusTerm,
        tutorOutput,
        targetSourceName,
        sourceName,
        targetTimestampMs,
        targetDisplayTime,
        onSaveCard,
        isZhUi,
    ]);

    const handleOpenTutorCardInAnki = useCallback(() => {
        if (!onOpenInAnkiDialog || !sentenceText.trim()) return;
        const definitionParts = [
            tutorCardDraft?.reading ? `[${tutorCardDraft.reading}]` : '',
            tutorCardDraft?.translation ?? '',
            tutorCardDraft?.grammarNotes ?? '',
            tutorCardDraft?.nuance ?? '',
        ].filter(Boolean);
        const card: CardModel = {
            id: uuidv4(),
            subtitle: tutorTarget?.subtitle ?? {
                text: sentenceText.trim(),
                start: targetTimestampMs,
                end: targetTimestampMs + 2000,
                originalStart: targetTimestampMs,
                originalEnd: targetTimestampMs + 2000,
                track: 0,
            },
            surroundingSubtitles: tutorTarget?.surroundingSubtitles ? [...tutorTarget.surroundingSubtitles] : [],
            subtitleFileName: targetSourceName || sourceName || '',
            mediaTimestamp: targetTimestampMs,
            word: tutorCardDraft?.word || focusTerm.trim(),
            definition: definitionParts.join('\n') || tutorOutput,
        };
        onOpenInAnkiDialog(card);
    }, [
        onOpenInAnkiDialog,
        sentenceText,
        tutorCardDraft,
        tutorTarget,
        targetTimestampMs,
        targetSourceName,
        sourceName,
        focusTerm,
        tutorOutput,
    ]);

    // --- Transcribe handlers ---
    const effectiveMediaFile = pickedMediaFile ?? activeVideoFile ?? null;
    const effectiveMediaMime = effectiveMediaFile ? resolveSupportedTranscribeMime(effectiveMediaFile) : null;

    const handleStartTranscribe = useCallback(async () => {
        if (!effectiveMediaFile) {
            setTranscribeError(
                isZhUi ? '请先在播放器中打开或选择一个本地音视频文件。' : 'Open or select a local audio/video file first.'
            );
            return;
        }

        transcribeAbortRef.current?.abort();
        const controller = new AbortController();
        transcribeAbortRef.current = controller;

        setTranscribing(true);
        setTranscribeError(null);
        setTranscribeNotice(null);
        setTranscribeProgress({
            stage: 'uploading',
            progressPercent: 5,
            message: isZhUi ? '正在准备转写音频...' : 'Preparing audio for transcription...',
        });

        const result = await transcribeLocalMediaToSubtitles(
            {
                file: effectiveMediaFile,
                language: transcribeLang,
                prompt: transcribePrompt,
            },
            {
                signal: controller.signal,
                onProgress: (progress) => setTranscribeProgress(progress),
            }
        );

        if (transcribeAbortRef.current === controller) {
            transcribeAbortRef.current = null;
        }
        setTranscribing(false);

        if (result.status === 'connection-required') {
            setTranscribeProgress(null);
            setTranscribeNotice(
                isZhUi
                    ? '请在 Nimi Center 中连接 Nimi PC 并为 transcribe 槽位配置语音转写模型。'
                    : 'Connect Nimi PC and select a speech-to-text model for the "transcribe" slot in Nimi Center.'
            );
            return;
        }

        if (result.status === 'cancelled') {
            setTranscribeProgress(null);
            setTranscribeNotice(isZhUi ? '已取消语音转写。' : 'Transcription cancelled.');
            return;
        }

        if (result.status === 'no-speech') {
            setTranscribeProgress(null);
            setTranscribeNotice(result.message);
            return;
        }

        if (result.status === 'failed') {
            setTranscribeProgress(null);
            setTranscribeError(result.message);
            return;
        }

        setGeneratedSrt({
            fileName: result.suggestedFileName,
            srtContent: result.srtContent,
            vttContent: result.vttContent,
            cues: result.cues,
            language: result.language,
            sourceFile: effectiveMediaFile,
        });

        const srtFile = new File([result.srtContent], result.suggestedFileName, { type: 'text/plain' });
        const mediaToAlsoLoad = activeVideoFile === effectiveMediaFile ? undefined : effectiveMediaFile;
        onLoadGeneratedSubtitles(srtFile, mediaToAlsoLoad);
        setTranscribeNotice(
            isZhUi
                ? `已生成 ${result.cues.length} 条时间轴字幕并载入播放器。`
                : `Generated ${result.cues.length} timed subtitle cues and loaded them into asbplayer.`
        );
    }, [effectiveMediaFile, isZhUi, transcribeLang, transcribePrompt, activeVideoFile, onLoadGeneratedSubtitles]);

    const handleCancelTranscribe = useCallback(() => {
        transcribeAbortRef.current?.abort();
    }, []);

    // --- Filtered deck cards ---
    const filteredCards = useMemo(() => {
        const query = deckSearch.trim().toLowerCase();
        if (!query) return deckState.cards;
        return deckState.cards.filter(
            (card) =>
                card.sentence.toLowerCase().includes(query) ||
                card.word.toLowerCase().includes(query) ||
                card.translation.toLowerCase().includes(query) ||
                card.deck.toLowerCase().includes(query) ||
                card.tags.some((tag) => tag.toLowerCase().includes(query))
        );
    }, [deckState.cards, deckSearch]);

    const handleExportJson = useCallback(() => {
        const payload = JSON.stringify(
            {
                format: 'asbplayer.mined-cards/v1',
                exportedAt: new Date().toISOString(),
                cards: deckState.cards,
            },
            null,
            2
        );
        download(new Blob([payload], { type: 'application/json' }), `asbplayer-study-deck-${Date.now()}.json`);
    }, [deckState.cards]);

    const handleExportTsv = useCallback(() => {
        const tsv = exportCardsToAnkiTsv(deckState.cards);
        download(new Blob([tsv], { type: 'text/tab-separated-values' }), `asbplayer-study-deck-${Date.now()}.tsv`);
    }, [deckState.cards]);

    const handleImportHistoryClick = useCallback(async () => {
        const result = await onImportCopyHistory(copyHistoryItems);
        setDeckNotice(
            result.importedCount > 0
                ? isZhUi
                    ? `已从采句历史导入 ${result.importedCount} 张卡片。`
                    : `Imported ${result.importedCount} cards from Mining History.`
                : isZhUi
                  ? '没有新的采句历史记录需要导入。'
                  : 'All Mining History items are already in your study deck.'
        );
    }, [onImportCopyHistory, copyHistoryItems, isZhUi]);

    const label = isZhUi ? 'Nimi AI 精听工坊' : 'Nimi AI Lab';

    const content = (
        <Box
            data-testid="nimi-lab-drawer"
            onKeyDown={(e) => {
                if (
                    e.target instanceof HTMLInputElement ||
                    e.target instanceof HTMLTextAreaElement ||
                    e.target instanceof HTMLSelectElement
                ) {
                    e.stopPropagation();
                }
            }}
            sx={{
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                minHeight: 0,
                overflow: 'hidden',
            }}
        >
            <Tabs
                value={activeTab}
                onChange={(_e, nextValue: NimiLabTab) => onTabChange(nextValue)}
                variant="fullWidth"
                sx={{ borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}
            >
                <Tab
                    value="tutor"
                    icon={<AutoAwesomeIcon fontSize="small" />}
                    iconPosition="start"
                    label={isZhUi ? 'AI 精讲' : 'Tutor'}
                    sx={{ minHeight: 44 }}
                />
                <Tab
                    value="transcribe"
                    icon={<GraphicEqIcon fontSize="small" />}
                    iconPosition="start"
                    label={isZhUi ? 'AI 字幕' : 'Subtitles'}
                    sx={{ minHeight: 44 }}
                />
                <Tab
                    value="deck"
                    icon={<LibraryBooksIcon fontSize="small" />}
                    iconPosition="start"
                    label={`${isZhUi ? '卡组' : 'Deck'} (${deckState.cards.length})`}
                    sx={{ minHeight: 44 }}
                />
            </Tabs>

            <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', p: 2 }}>
                {activeTab === 'tutor' && (
                    <Stack spacing={1.5}>
                        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                            <nimi-model-pill slot-id="tutor" />
                            <Stack direction="row" spacing={0.5}>
                                <Chip
                                    size="small"
                                    label="EN"
                                    color={explanationLang === 'en' ? 'primary' : 'default'}
                                    variant={explanationLang === 'en' ? 'filled' : 'outlined'}
                                    onClick={() => setExplanationLang('en')}
                                />
                                <Chip
                                    size="small"
                                    label="中文"
                                    color={explanationLang === 'zh' ? 'primary' : 'default'}
                                    variant={explanationLang === 'zh' ? 'filled' : 'outlined'}
                                    onClick={() => setExplanationLang('zh')}
                                />
                            </Stack>
                        </Box>

                        {subtitles.length > 0 && (
                            <TextField
                                select
                                size="small"
                                fullWidth
                                label={isZhUi ? '从已加载字幕中选句' : 'Pick a loaded subtitle line'}
                                value={selectedSubtitleIdx}
                                onChange={(e) => handleSelectSubtitleFromList(e.target.value)}
                            >
                                {subtitles.slice(0, 300).map((sub, idx) => (
                                    <MenuItem key={`${sub.index}-${sub.start}`} value={String(idx)}>
                                        <Typography variant="body2" noWrap>
                                            [{sub.displayTime}] {stripHtmlTags(sub.text)}
                                        </Typography>
                                    </MenuItem>
                                ))}
                            </TextField>
                        )}

                        <TextField
                            multiline
                            minRows={2}
                            maxRows={4}
                            size="small"
                            fullWidth
                            label={isZhUi ? '目标字幕台词' : 'Target subtitle line'}
                            placeholder={
                                isZhUi
                                    ? '点击字幕行旁的星标，或在此粘贴任意外语句子...'
                                    : 'Click the AI Tutor icon on a subtitle line, or paste any sentence...'
                            }
                            value={sentenceText}
                            onChange={(e) => setSentenceText(e.target.value)}
                        />

                        {(beforeContext.length > 0 || afterContext.length > 0) && (
                            <Paper variant="outlined" sx={{ p: 1, bgcolor: 'action.hover' }}>
                                <Typography variant="caption" color="text.secondary" display="block" gutterBottom>
                                    {isZhUi ? '前后语境（将一并发给 AI 精讲）' : 'Surrounding dialogue context'}
                                </Typography>
                                {beforeContext.map((line, i) => (
                                    <Typography key={`before-${i}`} variant="caption" color="text.secondary" display="block" noWrap>
                                        ↑ {line}
                                    </Typography>
                                ))}
                                {afterContext.map((line, i) => (
                                    <Typography key={`after-${i}`} variant="caption" color="text.secondary" display="block" noWrap>
                                        ↓ {line}
                                    </Typography>
                                ))}
                            </Paper>
                        )}

                        <TextField
                            size="small"
                            fullWidth
                            label={isZhUi ? '重点词/短语（可选）' : 'Focus word or phrase (optional)'}
                            value={focusTerm}
                            onChange={(e) => setFocusTerm(e.target.value)}
                        />

                        <Stack direction="row" spacing={1}>
                            <Button
                                variant="contained"
                                startIcon={<AutoAwesomeIcon />}
                                onClick={() => void handleExplainLine()}
                                disabled={tutorStreaming || !sentenceText.trim()}
                                fullWidth
                            >
                                {tutorStreaming
                                    ? isZhUi
                                        ? '正在精讲...'
                                        : 'Explaining...'
                                    : isZhUi
                                      ? 'AI 精讲并生成学习卡'
                                      : 'Explain & Draft Card'}
                            </Button>
                            {tutorStreaming && (
                                <Button
                                    variant="outlined"
                                    color="warning"
                                    startIcon={<CancelIcon />}
                                    onClick={handleCancelTutor}
                                >
                                    {isZhUi ? '取消' : 'Cancel'}
                                </Button>
                            )}
                        </Stack>

                        {tutorStreaming && <LinearProgress />}
                        {tutorError && <Alert severity="error">{tutorError}</Alert>}
                        {tutorInfo && <Alert severity="info">{tutorInfo}</Alert>}

                        {tutorCardDraft && (
                            <Paper variant="outlined" sx={{ p: 1.5 }}>
                                <Typography variant="subtitle2" gutterBottom>
                                    {isZhUi ? '结构化学习卡草稿' : 'Structured Flashcard Draft'}
                                </Typography>
                                {tutorCardDraft.word && (
                                    <Typography variant="body2">
                                        <strong>{tutorCardDraft.word}</strong>
                                        {tutorCardDraft.reading ? ` · ${tutorCardDraft.reading}` : ''}
                                    </Typography>
                                )}
                                {tutorCardDraft.translation && (
                                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                                        {tutorCardDraft.translation}
                                    </Typography>
                                )}
                                {tutorCardDraft.tags.length > 0 && (
                                    <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ mt: 1 }}>
                                        {tutorCardDraft.tags.map((tag) => (
                                            <Chip key={tag} size="small" label={tag} variant="outlined" />
                                        ))}
                                    </Stack>
                                )}
                            </Paper>
                        )}

                        {tutorOutput && (
                            <Paper variant="outlined" sx={{ p: 1.5 }}>
                                <Typography
                                    variant="body2"
                                    component="div"
                                    sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6 }}
                                >
                                    {tutorOutput}
                                </Typography>
                            </Paper>
                        )}

                        {sentenceText.trim() && (
                            <Stack spacing={1}>
                                <Stack direction="row" spacing={1}>
                                    <TextField
                                        size="small"
                                        label={isZhUi ? '卡组名' : 'Deck'}
                                        value={deckNameInput}
                                        onChange={(e) => setDeckNameInput(e.target.value)}
                                        sx={{ width: 130 }}
                                    />
                                    <Button
                                        variant="outlined"
                                        startIcon={<BookmarkAddIcon />}
                                        onClick={() => void handleSaveCurrentTutorCard()}
                                        disabled={deckState.busy}
                                        fullWidth
                                    >
                                        {deckState.storageMode === 'nimi-pc'
                                            ? isZhUi
                                                ? '保存到 Nimi PC 卡组'
                                                : 'Save to Nimi PC Deck'
                                            : isZhUi
                                              ? '保存到访客草稿'
                                              : 'Save to Guest Draft'}
                                    </Button>
                                </Stack>
                                {onOpenInAnkiDialog && (
                                    <Button
                                        size="small"
                                        variant="text"
                                        startIcon={<OpenInNewIcon fontSize="small" />}
                                        onClick={handleOpenTutorCardInAnki}
                                    >
                                        {isZhUi ? '填入可选 Anki 导出对话框' : 'Open in Optional Anki Dialog'}
                                    </Button>
                                )}
                            </Stack>
                        )}

                        {tutorOutput && !tutorStreaming && (
                            <Stack direction="row" spacing={1} alignItems="center">
                                <TextField
                                    size="small"
                                    fullWidth
                                    label={isZhUi ? '继续追问这一句...' : 'Ask a follow-up about this line...'}
                                    value={followUpInput}
                                    onChange={(e) => setFollowUpInput(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && followUpInput.trim()) {
                                            e.preventDefault();
                                            void handleExplainLine(followUpInput.trim());
                                        }
                                    }}
                                />
                                <IconButton
                                    color="primary"
                                    aria-label={isZhUi ? '发送追问' : 'Send follow-up'}
                                    disabled={!followUpInput.trim()}
                                    onClick={() => void handleExplainLine(followUpInput.trim())}
                                >
                                    <SendIcon />
                                </IconButton>
                            </Stack>
                        )}
                    </Stack>
                )}

                {activeTab === 'transcribe' && (
                    <Stack spacing={1.5}>
                        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                            <nimi-model-pill slot-id="transcribe" />
                            <Chip
                                size="small"
                                variant="outlined"
                                label={isZhUi ? '可选能力' : 'Optional'}
                            />
                        </Box>

                        <Typography variant="body2" color="text.secondary">
                            {isZhUi
                                ? '使用 Nimi Runtime 语音转写能力将本地音视频转成带时间轴的 SRT/VTT 字幕，并直接加载到当前播放器中。'
                                : 'Transcribe a local audio or video file through Nimi Runtime into timed SRT/VTT cues loaded directly into asbplayer.'}
                        </Typography>

                        <input
                            ref={mediaFileInputRef}
                            type="file"
                            accept="audio/*,video/mp4,video/webm,video/quicktime,.wav,.mp3,.m4a,.flac,.ogg,.aac,.mp4,.webm,.mov"
                            hidden
                            onChange={(e) => {
                                const file = e.target.files?.[0] ?? null;
                                setPickedMediaFile(file);
                                setTranscribeError(null);
                                e.target.value = '';
                            }}
                        />

                        <Paper variant="outlined" sx={{ p: 1.5 }}>
                            <Typography variant="caption" color="text.secondary" display="block">
                                {isZhUi ? '当前转写目标文件' : 'Target local media file'}
                            </Typography>
                            <Typography variant="body2" sx={{ fontWeight: 500, wordBreak: 'break-all', mt: 0.5 }}>
                                {effectiveMediaFile
                                    ? `${effectiveMediaFile.name} (${(effectiveMediaFile.size / (1024 * 1024)).toFixed(2)} MiB)`
                                    : isZhUi
                                      ? '尚未加载本地音视频'
                                      : 'No local audio/video file selected'}
                            </Typography>
                            {effectiveMediaFile && !effectiveMediaMime && (
                                <Alert severity="warning" sx={{ mt: 1 }}>
                                    {isZhUi
                                        ? '该容器格式无法直接上传转写，请改选 WAV/MP3/M4A/OGG/FLAC/MP4/WebM/MOV 文件。'
                                        : 'This container format is not directly supported for transcription. Pick a WAV, MP3, M4A, OGG, FLAC, MP4, WebM, or MOV file.'}
                                </Alert>
                            )}
                            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                                <Button
                                    size="small"
                                    variant="outlined"
                                    startIcon={<UploadFileIcon />}
                                    onClick={() => mediaFileInputRef.current?.click()}
                                >
                                    {isZhUi ? '选择本地音视频' : 'Choose Audio / Video'}
                                </Button>
                                {pickedMediaFile && activeVideoFile && (
                                    <Button size="small" variant="text" onClick={() => setPickedMediaFile(null)}>
                                        {isZhUi ? '使用当前播放媒体' : 'Use Active Media'}
                                    </Button>
                                )}
                            </Stack>
                        </Paper>

                        <TextField
                            select
                            size="small"
                            fullWidth
                            label={isZhUi ? '音频语言提示' : 'Spoken language hint'}
                            value={transcribeLang}
                            onChange={(e) => setTranscribeLang(e.target.value)}
                        >
                            {TRANSCRIBE_LANGUAGES.map((item) => (
                                <MenuItem key={item.value || 'auto'} value={item.value}>
                                    {item.label}
                                </MenuItem>
                            ))}
                        </TextField>

                        <TextField
                            size="small"
                            fullWidth
                            label={isZhUi ? '术语/人名提示（可选）' : 'Vocabulary or speaker prompt (optional)'}
                            value={transcribePrompt}
                            onChange={(e) => setTranscribePrompt(e.target.value)}
                        />

                        <Stack direction="row" spacing={1}>
                            <Button
                                variant="contained"
                                startIcon={<GraphicEqIcon />}
                                disabled={transcribing || !effectiveMediaFile || !effectiveMediaMime}
                                onClick={() => void handleStartTranscribe()}
                                fullWidth
                            >
                                {transcribing
                                    ? isZhUi
                                        ? '正在转写...'
                                        : 'Transcribing...'
                                    : isZhUi
                                      ? '生成时间轴字幕并载入'
                                      : 'Generate & Load Subtitles'}
                            </Button>
                            {transcribing && (
                                <Button
                                    variant="outlined"
                                    color="warning"
                                    startIcon={<CancelIcon />}
                                    onClick={handleCancelTranscribe}
                                >
                                    {isZhUi ? '取消' : 'Cancel'}
                                </Button>
                            )}
                        </Stack>

                        {transcribeProgress && (
                            <Box>
                                <Typography variant="caption" color="text.secondary">
                                    {transcribeProgress.message}
                                </Typography>
                                <LinearProgress
                                    sx={{ mt: 0.5 }}
                                    variant={
                                        typeof transcribeProgress.progressPercent === 'number'
                                            ? 'determinate'
                                            : 'indeterminate'
                                    }
                                    value={transcribeProgress.progressPercent ?? 0}
                                />
                            </Box>
                        )}

                        {transcribeError && <Alert severity="error">{transcribeError}</Alert>}
                        {transcribeNotice && <Alert severity="info">{transcribeNotice}</Alert>}

                        {generatedSrt && (
                            <Paper variant="outlined" sx={{ p: 1.5 }}>
                                <Typography variant="subtitle2" gutterBottom>
                                    {generatedSrt.fileName} ({generatedSrt.cues.length} cues · {generatedSrt.language})
                                </Typography>
                                <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ mb: 1 }}>
                                    <Button
                                        size="small"
                                        variant="outlined"
                                        startIcon={<PlayArrowIcon />}
                                        onClick={() => {
                                            const srtFile = new File([generatedSrt.srtContent], generatedSrt.fileName, {
                                                type: 'text/plain',
                                            });
                                            const mediaToAlsoLoad =
                                                activeVideoFile === generatedSrt.sourceFile
                                                    ? undefined
                                                    : generatedSrt.sourceFile;
                                            onLoadGeneratedSubtitles(srtFile, mediaToAlsoLoad);
                                        }}
                                    >
                                        {isZhUi ? '重新载入' : 'Reload'}
                                    </Button>
                                    <Button
                                        size="small"
                                        variant="outlined"
                                        startIcon={<DownloadIcon />}
                                        onClick={() =>
                                            download(
                                                new Blob([generatedSrt.srtContent], { type: 'text/plain' }),
                                                generatedSrt.fileName
                                            )
                                        }
                                    >
                                        .srt
                                    </Button>
                                    <Button
                                        size="small"
                                        variant="outlined"
                                        startIcon={<DownloadIcon />}
                                        onClick={() =>
                                            download(
                                                new Blob([generatedSrt.vttContent], { type: 'text/vtt' }),
                                                generatedSrt.fileName.replace(/\.srt$/iu, '.vtt')
                                            )
                                        }
                                    >
                                        .vtt
                                    </Button>
                                </Stack>
                                <Box sx={{ maxHeight: 180, overflowY: 'auto' }}>
                                    {generatedSrt.cues.slice(0, 12).map((cue) => (
                                        <Typography key={cue.index} variant="caption" display="block" sx={{ mb: 0.5 }}>
                                            [{humanReadableTime(cue.startMs)}] {cue.text}
                                        </Typography>
                                    ))}
                                </Box>
                            </Paper>
                        )}
                    </Stack>
                )}

                {activeTab === 'deck' && (
                    <Stack spacing={1.5}>
                        <Paper variant="outlined" sx={{ p: 1.5 }}>
                            <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                                <Stack direction="row" spacing={1} alignItems="center">
                                    {deckState.storageMode === 'nimi-pc' ? (
                                        <CloudDoneIcon color="success" fontSize="small" />
                                    ) : (
                                        <CloudOffIcon color="action" fontSize="small" />
                                    )}
                                    <Box>
                                        <Typography variant="subtitle2">
                                            {deckState.storageMode === 'nimi-pc'
                                                ? isZhUi
                                                    ? 'Nimi PC 托管卡组'
                                                    : 'Nimi PC Managed Deck'
                                                : isZhUi
                                                  ? '访客草稿模式（仅本地）'
                                                  : 'Guest Draft (Local Only)'}
                                        </Typography>
                                        <Typography variant="caption" color="text.secondary" display="block">
                                            {deckState.storageMode === 'nimi-pc'
                                                ? `${MINED_CARDS_STORAGE_PATH}${deckState.syncStatus === 'unsynced' ? ' · UNSYNCED' : ''}`
                                                : isZhUi
                                                  ? '未同步至 Nimi PC；连接后可显式导入'
                                                  : 'Not synced to Nimi PC; connect to sync'}
                                        </Typography>
                                    </Box>
                                </Stack>
                                {deckState.storageMode === 'nimi-pc' ? (
                                    <Tooltip title={isZhUi ? '从 Nimi PC 刷新' : 'Refresh from Nimi PC'}>
                                        <IconButton
                                            size="small"
                                            disabled={deckState.busy}
                                            onClick={() => void onRefreshDeck()}
                                        >
                                            <RefreshIcon fontSize="small" />
                                        </IconButton>
                                    </Tooltip>
                                ) : (
                                    <Button
                                        size="small"
                                        variant="contained"
                                        onClick={() => void onConnectForStorage()}
                                    >
                                        {isZhUi ? '连接 Nimi PC' : 'Connect Nimi PC'}
                                    </Button>
                                )}
                            </Stack>
                        </Paper>

                        {deckState.syncStatus === 'loading' || deckState.syncStatus === 'saving' ? (
                            <LinearProgress />
                        ) : null}

                        {deckState.syncError && <Alert severity="warning">{deckState.syncError}</Alert>}
                        {deckNotice && (
                            <Alert severity="info" onClose={() => setDeckNotice(null)}>
                                {deckNotice}
                            </Alert>
                        )}

                        {deckState.storageMode === 'nimi-pc' && deckState.pendingGuestImportCount > 0 && (
                            <Alert
                                severity="info"
                                data-testid="guest-import-prompt"
                                action={
                                    <Stack direction="row" spacing={0.5}>
                                        <Button
                                            size="small"
                                            variant="contained"
                                            disabled={deckState.busy}
                                            onClick={() => void onImportGuestCards()}
                                        >
                                            {isZhUi ? '导入' : 'Import'}
                                        </Button>
                                        <Button
                                            size="small"
                                            color="inherit"
                                            disabled={deckState.busy}
                                            onClick={onDiscardGuestCards}
                                        >
                                            {isZhUi ? '丢弃' : 'Discard'}
                                        </Button>
                                    </Stack>
                                }
                            >
                                {isZhUi
                                    ? `检测到 ${deckState.pendingGuestImportCount} 张未登录时的本地访客卡片。是否导入到当前 Nimi PC 卡组？`
                                    : `Found ${deckState.pendingGuestImportCount} local guest cards created before connecting. Import them into your Nimi PC deck?`}
                            </Alert>
                        )}

                        <Stack direction="row" spacing={1} flexWrap="wrap">
                            {copyHistoryItems.length > 0 && (
                                <Button
                                    size="small"
                                    variant="outlined"
                                    disabled={deckState.busy}
                                    onClick={() => void handleImportHistoryClick()}
                                >
                                    {isZhUi
                                        ? `导入采句历史 (${copyHistoryItems.length})`
                                        : `Import Mining History (${copyHistoryItems.length})`}
                                </Button>
                            )}
                            <Button
                                size="small"
                                variant="outlined"
                                startIcon={<DownloadIcon />}
                                disabled={deckState.cards.length === 0}
                                onClick={handleExportTsv}
                            >
                                {isZhUi ? '导出 Anki TSV' : 'Export TSV'}
                            </Button>
                            <Button
                                size="small"
                                variant="outlined"
                                startIcon={<DownloadIcon />}
                                disabled={deckState.cards.length === 0}
                                onClick={handleExportJson}
                            >
                                JSON
                            </Button>
                        </Stack>

                        <TextField
                            size="small"
                            fullWidth
                            label={isZhUi ? '搜索卡片 / 标签 / 卡组' : 'Filter cards by sentence, word, or tag'}
                            value={deckSearch}
                            onChange={(e) => setDeckSearch(e.target.value)}
                        />

                        <Divider />

                        {filteredCards.length === 0 ? (
                            <Typography variant="body2" color="text.secondary" textAlign="center" sx={{ py: 3 }}>
                                {isZhUi
                                    ? '还没有保存的学习卡片。使用「AI 精讲」或从「采句历史」导入即可开始积累。'
                                    : 'No study cards yet. Explain a subtitle line in Tutor or import items from Mining History.'}
                            </Typography>
                        ) : (
                            <Stack spacing={1}>
                                {filteredCards.map((card) => {
                                    const expanded = expandedCardId === card.id;
                                    return (
                                        <Paper key={card.id} variant="outlined" sx={{ p: 1.25 }}>
                                            <Stack direction="row" spacing={1} alignItems="flex-start" justifyContent="space-between">
                                                <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                                                    <Typography variant="body2" sx={{ fontWeight: 500, wordBreak: 'break-word' }}>
                                                        {card.sentence}
                                                    </Typography>
                                                    {(card.word || card.reading) && (
                                                        <Typography variant="caption" color="primary" display="block" sx={{ mt: 0.25 }}>
                                                            {card.word}
                                                            {card.reading ? ` · ${card.reading}` : ''}
                                                        </Typography>
                                                    )}
                                                    {card.translation && (
                                                        <Typography variant="caption" color="text.secondary" display="block">
                                                            {card.translation}
                                                        </Typography>
                                                    )}
                                                    <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ mt: 0.75 }}>
                                                        <Chip size="small" label={card.deck} />
                                                        {card.displayTime && (
                                                            <Chip size="small" variant="outlined" label={card.displayTime} />
                                                        )}
                                                        {card.audioAsset && (
                                                            <Chip size="small" variant="outlined" label="Audio" />
                                                        )}
                                                        {card.imageAsset && (
                                                            <Chip size="small" variant="outlined" label="Image" />
                                                        )}
                                                    </Stack>
                                                </Box>
                                                <Stack direction="row" spacing={0}>
                                                    {onJumpToSubtitle && card.sourceName && (
                                                        <Tooltip title={isZhUi ? '跳转到字幕' : 'Jump to subtitle'}>
                                                            <IconButton
                                                                size="small"
                                                                onClick={() =>
                                                                    onJumpToSubtitle(
                                                                        {
                                                                            text: card.sentence,
                                                                            start: card.timestampMs,
                                                                            end: card.timestampMs + 1000,
                                                                            originalStart: card.timestampMs,
                                                                            originalEnd: card.timestampMs + 1000,
                                                                            track: 0,
                                                                        },
                                                                        card.sourceName
                                                                    )
                                                                }
                                                            >
                                                                <PlayArrowIcon fontSize="small" />
                                                            </IconButton>
                                                        </Tooltip>
                                                    )}
                                                    {(card.explanationMarkdown || card.grammarNotes || card.nuance) && (
                                                        <IconButton
                                                            size="small"
                                                            aria-label={isZhUi ? '展开笔记' : 'Toggle notes'}
                                                            onClick={() => setExpandedCardId(expanded ? null : card.id)}
                                                        >
                                                            <ExpandMoreIcon
                                                                fontSize="small"
                                                                sx={{
                                                                    transform: expanded ? 'rotate(180deg)' : 'none',
                                                                    transition: 'transform 150ms',
                                                                }}
                                                            />
                                                        </IconButton>
                                                    )}
                                                    <Tooltip title={isZhUi ? '删除卡片' : 'Delete card'}>
                                                        <IconButton
                                                            size="small"
                                                            disabled={deckState.busy}
                                                            onClick={() => void onDeleteCard(card.id)}
                                                        >
                                                            <DeleteOutlineIcon fontSize="small" />
                                                        </IconButton>
                                                    </Tooltip>
                                                </Stack>
                                            </Stack>
                                            <Collapse in={expanded}>
                                                <Divider sx={{ my: 1 }} />
                                                <Typography
                                                    variant="caption"
                                                    component="div"
                                                    sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                                                >
                                                    {card.explanationMarkdown ||
                                                        [card.grammarNotes, card.nuance].filter(Boolean).join('\n\n')}
                                                </Typography>
                                            </Collapse>
                                        </Paper>
                                    );
                                })}
                            </Stack>
                        )}
                    </Stack>
                )}
            </Box>
        </Box>
    );

    if (asDialog) {
        return (
            <PanelDialog open={open} title={label} onClose={onClose}>
                {content}
            </PanelDialog>
        );
    }

    return (
        <Drawer showBackButton label={label} open={open} drawerWidth={drawerWidth} onClose={onClose}>
            {content}
        </Drawer>
    );
}
