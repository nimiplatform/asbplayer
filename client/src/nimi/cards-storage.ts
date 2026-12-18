import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiJsonValue } from '@nimiplatform/sdk/contracts';
import type { CopyHistoryItem } from '@project/common';
import { humanReadableTime } from '@project/common/util';

export const MINED_CARDS_STORAGE_PATH = 'asbplayer/v1/mined-cards.json';
export const MINED_ASSETS_PREFIX = 'asbplayer/v1/assets/';
export const GUEST_CARDS_LOCAL_KEY = 'asbplayer-nimi-guest-cards-v1';
export const MAX_JSON_DOCUMENT_BYTES = 256 * 1024;

export interface MinedCardAssetRef {
    readonly relativePath: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly sha256?: string;
}

export interface MinedStudyCard {
    readonly id: string;
    readonly deck: string;
    readonly sentence: string;
    readonly surroundingContext: readonly string[];
    readonly word: string;
    readonly reading: string;
    readonly translation: string;
    readonly explanationMarkdown: string;
    readonly grammarNotes: string;
    readonly nuance: string;
    readonly tags: readonly string[];
    readonly sourceName: string;
    readonly timestampMs: number;
    readonly displayTime: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly audioAsset?: MinedCardAssetRef;
    readonly imageAsset?: MinedCardAssetRef;
}

export interface MinedCardsDocumentV1 {
    readonly format: 'asbplayer.mined-cards/v1';
    readonly version: 1;
    readonly updatedAt: string;
    readonly cards: readonly MinedStudyCard[];
}

export type RuntimeStorageSurface = Pick<NimiAppScope['client']['storage'], 'readJson' | 'writeJson' | 'assets'>;

/**
 * Live Nimi Runtime `storage.readJson` / `assets.stat` / `assets.read` throws
 * `BridgeError` with hyphenated `code: 'not-found'` and `message: 'not-found'` (no `.status`).
 */
export function isNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as {
        name?: unknown;
        code?: unknown;
        reasonCode?: unknown;
        status?: unknown;
        statusCode?: unknown;
        message?: unknown;
    };
    if (record.status === 404 || record.statusCode === 404) return true;
    const combined =
        `${String(record.name ?? '')} ${String(record.code ?? '')} ${String(record.reasonCode ?? '')} ${String(record.message ?? '')}`.toLowerCase();
    return (
        combined.includes('not-found') ||
        combined.includes('not_found') ||
        combined.includes('not found') ||
        combined.includes('enoent')
    );
}

/**
 * Normalizes payloads to strict `NimiJsonValue` via JSON round-trip so `undefined`
 * optional fields or non-plain objects never trigger strict Runtime validation failures.
 */
export function normalizeNimiJsonPayload<T>(payload: T): NimiJsonValue {
    return JSON.parse(JSON.stringify(payload)) as NimiJsonValue;
}

function sanitizeCard(raw: unknown): MinedStudyCard | null {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : '';
    const sentence = typeof record.sentence === 'string' ? record.sentence.trim() : '';
    if (!id || !sentence) return null;

    const str = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
    const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    const strArray = (value: unknown) =>
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

    const parseAssetRef = (value: unknown): MinedCardAssetRef | undefined => {
        if (!value || typeof value !== 'object') return undefined;
        const asset = value as Record<string, unknown>;
        if (typeof asset.relativePath !== 'string' || typeof asset.mimeType !== 'string') return undefined;
        const ref: MinedCardAssetRef = {
            relativePath: asset.relativePath,
            mimeType: asset.mimeType,
            sizeBytes: num(asset.sizeBytes),
            ...(typeof asset.sha256 === 'string' ? { sha256: asset.sha256 } : {}),
        };
        return ref;
    };

    const audioAsset = parseAssetRef(record.audioAsset);
    const imageAsset = parseAssetRef(record.imageAsset);
    const now = new Date().toISOString();

    return {
        id,
        deck: str(record.deck, 'Default'),
        sentence,
        surroundingContext: strArray(record.surroundingContext),
        word: str(record.word),
        reading: str(record.reading),
        translation: str(record.translation),
        explanationMarkdown: str(record.explanationMarkdown),
        grammarNotes: str(record.grammarNotes),
        nuance: str(record.nuance),
        tags: strArray(record.tags),
        sourceName: str(record.sourceName),
        timestampMs: num(record.timestampMs),
        displayTime: str(record.displayTime),
        createdAt: str(record.createdAt, now),
        updatedAt: str(record.updatedAt, now),
        ...(audioAsset ? { audioAsset } : {}),
        ...(imageAsset ? { imageAsset } : {}),
    };
}

export function parseMinedCardsDocument(raw: unknown): MinedStudyCard[] {
    if (!raw || typeof raw !== 'object') return [];
    const record = raw as { cards?: unknown };
    if (!Array.isArray(record.cards)) return [];
    return record.cards.map(sanitizeCard).filter((card): card is MinedStudyCard => card !== null);
}

export function buildMinedCardsDocument(cards: readonly MinedStudyCard[], now = new Date().toISOString()): MinedCardsDocumentV1 {
    return {
        format: 'asbplayer.mined-cards/v1',
        version: 1,
        updatedAt: now,
        cards: [...cards],
    };
}

export function readGuestCards(storage: Pick<Storage, 'getItem'> | null = getBrowserLocalStorage()): MinedStudyCard[] {
    if (!storage) return [];
    try {
        const raw = storage.getItem(GUEST_CARDS_LOCAL_KEY);
        if (!raw) return [];
        return parseMinedCardsDocument(JSON.parse(raw));
    } catch {
        return [];
    }
}

export function writeGuestCards(
    cards: readonly MinedStudyCard[],
    storage: Pick<Storage, 'setItem'> | null = getBrowserLocalStorage()
): void {
    if (!storage) return;
    const doc = buildMinedCardsDocument(cards);
    storage.setItem(GUEST_CARDS_LOCAL_KEY, JSON.stringify(doc));
}

export function clearGuestCards(storage: Pick<Storage, 'removeItem'> | null = getBrowserLocalStorage()): void {
    if (!storage) return;
    storage.removeItem(GUEST_CARDS_LOCAL_KEY);
}

function getBrowserLocalStorage(): Storage | null {
    try {
        return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch {
        return null;
    }
}

export async function readRuntimeMinedCards(
    storage: Pick<RuntimeStorageSurface, 'readJson'>
): Promise<{ readonly found: boolean; readonly cards: readonly MinedStudyCard[]; readonly sizeBytes: number }> {
    try {
        const doc = await storage.readJson(MINED_CARDS_STORAGE_PATH);
        return {
            found: true,
            cards: parseMinedCardsDocument(doc.value),
            sizeBytes: doc.sizeBytes,
        };
    } catch (error) {
        if (isNotFoundError(error)) {
            return {
                found: false,
                cards: [],
                sizeBytes: 0,
            };
        }
        throw error;
    }
}

export async function writeRuntimeMinedCards(
    storage: Pick<RuntimeStorageSurface, 'writeJson'>,
    cards: readonly MinedStudyCard[]
): Promise<{ readonly sizeBytes: number; readonly updatedAt: string }> {
    const updatedAt = new Date().toISOString();
    const document = buildMinedCardsDocument(cards, updatedAt);
    const normalized = normalizeNimiJsonPayload(document);
    const encodedSize = new TextEncoder().encode(JSON.stringify(normalized)).byteLength;

    if (encodedSize > MAX_JSON_DOCUMENT_BYTES) {
        throw new Error(
            `Mined study deck JSON (${Math.round(encodedSize / 1024)} KiB) exceeds the 256 KiB single-document limit. Export or prune older cards before syncing.`
        );
    }

    const result = await storage.writeJson(MINED_CARDS_STORAGE_PATH, normalized);
    return {
        sizeBytes: result.sizeBytes,
        updatedAt,
    };
}

function base64ToBytes(base64: string): Uint8Array {
    const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export async function uploadCardMediaAssets(
    storage: Pick<RuntimeStorageSurface, 'assets'>,
    cardId: string,
    media: {
        readonly audio?: { readonly base64: string; readonly extension: string };
        readonly image?: { readonly base64: string; readonly extension: string };
    }
): Promise<{ readonly audioAsset?: MinedCardAssetRef; readonly imageAsset?: MinedCardAssetRef }> {
    const safeId = cardId.replace(/[^a-zA-Z0-9_-]/gu, '_');
    let audioAsset: MinedCardAssetRef | undefined;
    let imageAsset: MinedCardAssetRef | undefined;

    if (media.audio?.base64) {
        const ext = media.audio.extension || 'mp3';
        const mimeType = ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : 'audio/webm';
        const bytes = base64ToBytes(media.audio.base64);
        const relativePath = `${MINED_ASSETS_PREFIX}${safeId}-audio.${ext}`;
        const record = await storage.assets.write({
            relativePath,
            body: bytes,
            mediaType: mimeType,
            overwrite: true,
        });
        audioAsset = {
            relativePath: record.relativePath,
            mimeType,
            sizeBytes: record.sizeBytes,
            sha256: record.sha256,
        };
    }

    if (media.image?.base64) {
        const ext = media.image.extension || 'jpeg';
        const mimeType = ext === 'webp' ? 'image/webp' : ext === 'webm' ? 'video/webm' : 'image/jpeg';
        const bytes = base64ToBytes(media.image.base64);
        const relativePath = `${MINED_ASSETS_PREFIX}${safeId}-image.${ext}`;
        const record = await storage.assets.write({
            relativePath,
            body: bytes,
            mediaType: mimeType,
            overwrite: true,
        });
        imageAsset = {
            relativePath: record.relativePath,
            mimeType,
            sizeBytes: record.sizeBytes,
            sha256: record.sha256,
        };
    }

    return {
        ...(audioAsset ? { audioAsset } : {}),
        ...(imageAsset ? { imageAsset } : {}),
    };
}

export function mergeMinedCards(
    existing: readonly MinedStudyCard[],
    incoming: readonly MinedStudyCard[]
): MinedStudyCard[] {
    const byId = new Map<string, MinedStudyCard>();
    for (const card of existing) {
        byId.set(card.id, card);
    }
    for (const card of incoming) {
        if (!byId.has(card.id)) {
            byId.set(card.id, card);
        }
    }
    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function copyHistoryItemToStudyCard(item: CopyHistoryItem, deck = 'Immersion'): MinedStudyCard {
    const now = new Date(item.timestamp || Date.now()).toISOString();
    const surrounding = (item.surroundingSubtitles ?? [])
        .map((sub) => sub.text?.trim())
        .filter((text): text is string => Boolean(text) && text !== item.subtitle.text.trim());

    return {
        id: item.id,
        deck,
        sentence: item.subtitle.text.trim(),
        surroundingContext: surrounding,
        word: item.word?.trim() ?? '',
        reading: '',
        translation: item.definition?.trim() ?? '',
        explanationMarkdown: '',
        grammarNotes: '',
        nuance: '',
        tags: ['mined'],
        sourceName: item.subtitleFileName || item.file?.name || '',
        timestampMs: item.mediaTimestamp ?? item.subtitle.start ?? 0,
        displayTime: item.subtitle.displayTime || humanReadableTime(item.subtitle.start ?? 0),
        createdAt: now,
        updatedAt: now,
    };
}

function escapeTsvCell(value: string): string {
    return value.replace(/\t/gu, ' ').replace(/\r?\n/gu, '<br>');
}

export function exportCardsToAnkiTsv(cards: readonly MinedStudyCard[]): string {
    const header = ['Word', 'Reading', 'Sentence', 'Translation', 'Grammar & Nuance', 'Source', 'Deck', 'Tags'].join('\t');
    const rows = cards.map((card) => {
        const notes = [card.grammarNotes, card.nuance].filter(Boolean).join(' | ');
        return [
            card.word,
            card.reading,
            card.sentence,
            card.translation,
            notes,
            card.displayTime ? `${card.sourceName} (${card.displayTime})` : card.sourceName,
            card.deck,
            card.tags.join(' '),
        ]
            .map(escapeTsvCell)
            .join('\t');
    });
    return `${[header, ...rows].join('\n')}\n`;
}
