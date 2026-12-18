import {
    getNimiShell,
    isNimiConnectionRequiredResult,
    isNimiSlotReady,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    requireNimiRuntime,
    waitForNimiShell,
} from '@nimiplatform/app-shell';
import type {
    NimiAppScope,
    NimiRequireRuntimeOptions,
    NimiRequireRuntimeResult,
    NimiScopeChangeReason,
    NimiShellElement,
    NimiShellEvents,
} from '@nimiplatform/app-shell';

export {
    isNimiConnectionRequiredResult,
    isNimiSlotReady,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    type NimiScopeChangeReason,
};

export type NimiSlotId = 'tutor' | 'transcribe';

export interface NimiSessionSnapshot {
    readonly shellReady: boolean;
    readonly connected: boolean;
    readonly retained: boolean;
    readonly viewKey: string | null;
    readonly scope: NimiAppScope | null;
    readonly revoked: boolean;
    readonly pcDisplayName: string | null;
    readonly slots: Readonly<Record<NimiSlotId, boolean>>;
}

export type NimiScopeChangeDetail = Partial<NimiShellEvents['nimi:scope-change']['detail']>;
export type NimiDisconnectedDetail = Partial<NimiShellEvents['nimi:disconnected']['detail']>;

export type NimiCancelInFlightReason =
    | 'transient-disconnect'
    | 'manual-disconnect'
    | 'signed-out'
    | 'revoked'
    | 'session-changed'
    | 'disconnected'
    | 'aborted';

export type NimiPrivateCacheClearReason =
    | 'signed-out'
    | 'revoked'
    | 'manual-disconnect'
    | 'session-changed'
    | 'disconnected';

export type RequireRuntimeFn = (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>;

const EXPLICIT_SESSION_END_REASONS: ReadonlySet<string> = new Set([
    'signed-out',
    'revoked',
    'manual-disconnect',
]);

let customRequireRuntime: RequireRuntimeFn | null = null;
let customGetShell: (() => NimiShellElement | null) | null = null;

/** Test seam to inject a mock `requireNimiRuntime` without touching DOM globals. */
export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
    customRequireRuntime = fn;
}

/** Test seam to inject a mock shell getter. */
export function setGetShellOverride(fn: (() => NimiShellElement | null) | null): void {
    customGetShell = fn;
}

export function getActiveNimiShell(): NimiShellElement | null {
    return customGetShell ? customGetShell() : getNimiShell();
}

export async function guardNimiRuntime(options: NimiRequireRuntimeOptions): Promise<NimiRequireRuntimeResult> {
    const fn = customRequireRuntime ?? requireNimiRuntime;
    return fn(options);
}

export function isNimiAppSlotReady(slotId: NimiSlotId, shell: NimiShellElement | null = getActiveNimiShell()): boolean {
    if (!shell || typeof shell.getSlotState !== 'function') return false;
    return isNimiSlotReady(shell.getSlotState(slotId));
}

/**
 * Returns `true` when a null-scope `nimi:scope-change` is transient (or lacks explicit
 * sign-out / revocation / manual-disconnect / `retained: false`) so active playback,
 * local mined cards, and retained Nimi PC view caches are NEVER wiped on transient blips.
 */
export function isTransientScopeLoss(detail: NimiScopeChangeDetail | null | undefined): boolean {
    if (!detail) return true;
    if (detail.reason === 'transient-disconnect') return true;
    if (detail.retained === true) return true;
    if (detail.reason && EXPLICIT_SESSION_END_REASONS.has(detail.reason)) return false;
    if (detail.retained === false) return false;
    return true;
}

export function isTransientDisconnect(detail: NimiDisconnectedDetail | null | undefined): boolean {
    if (!detail) return true;
    if (detail.retained === true) return true;
    if (detail.manual === true) return false;
    if (detail.retained === false) return false;
    return true;
}

export function readPassiveNimiSessionSnapshot(shell: NimiShellElement | null): NimiSessionSnapshot {
    if (!shell) {
        return {
            shellReady: false,
            connected: false,
            retained: false,
            viewKey: null,
            scope: null,
            revoked: false,
            pcDisplayName: null,
            slots: { tutor: false, transcribe: false },
        };
    }

    const scope = shell.scope ?? null;
    const runtime = shell.snapshot?.runtime;
    const pcDisplayName =
        runtime && 'displayName' in runtime && typeof runtime.displayName === 'string' ? runtime.displayName : null;
    const revoked = Boolean(shell.snapshot?.pendingRevocation);
    const activeScope = scope && !scope.signal.aborted ? scope : null;
    const webViewKey = !revoked ? (shell.snapshot?.webView?.viewKey ?? null) : null;

    return {
        shellReady: Boolean(shell.ready),
        connected: activeScope !== null,
        retained: activeScope !== null || webViewKey !== null,
        viewKey: activeScope?.viewKey ?? webViewKey,
        scope: activeScope,
        revoked,
        pcDisplayName,
        slots: {
            tutor: isNimiAppSlotReady('tutor', shell),
            transcribe: isNimiAppSlotReady('transcribe', shell),
        },
    };
}

/**
 * Passively subscribes to `<nimi-shell>` scope & lifecycle events.
 * NEVER triggers `requireNimiRuntime({ silent: false })` or opens Nimi Center on page load.
 */
export function subscribePassiveNimiSession(
    listener: (snapshot: NimiSessionSnapshot) => void,
    options: {
        /** Invoked on any scope loss/abort so in-flight AI streams and jobs cancel cleanly. */
        readonly onCancelInFlight?: (reason: NimiCancelInFlightReason) => void;
        /** Invoked ONLY on explicit sign-out, revocation, manual disconnect, or non-retained session loss. */
        readonly onPrivateCacheClear?: (reason: NimiPrivateCacheClearReason) => void;
    } = {}
): () => void {
    let disposed = false;
    let boundShell: NimiShellElement | null = null;
    let boundScope: NimiAppScope | null = null;
    let revokedFlag = false;
    let retainedViewKey: string | null = null;
    let lastObservedRetained: boolean | null = null;

    const emit = (shell: NimiShellElement | null, scopeOverride?: NimiAppScope | null) => {
        if (disposed) return;
        const base = readPassiveNimiSessionSnapshot(shell);
        const activeScope =
            scopeOverride !== undefined
                ? scopeOverride && !scopeOverride.signal.aborted
                    ? scopeOverride
                    : null
                : base.scope;
        const connected = activeScope !== null;
        const revoked = revokedFlag || base.revoked;

        if (connected && activeScope.viewKey) {
            retainedViewKey = activeScope.viewKey;
            lastObservedRetained = true;
        } else if (revoked) {
            retainedViewKey = null;
            lastObservedRetained = false;
        }

        const effectiveRetained = revoked
            ? false
            : connected
              ? true
              : lastObservedRetained !== null
                ? lastObservedRetained
                : base.retained;
        const effectiveViewKey = revoked
            ? null
            : activeScope?.viewKey ?? base.viewKey ?? (effectiveRetained ? retainedViewKey : null);

        listener({
            ...base,
            connected,
            retained: effectiveRetained,
            viewKey: effectiveViewKey,
            scope: activeScope,
            revoked,
        });
    };

    const unbindScopeAbort = () => {
        if (boundScope) {
            boundScope.signal.removeEventListener('abort', handleScopeAbort);
            boundScope = null;
        }
    };

    const bindScopeAbort = (scope: NimiAppScope | null) => {
        if (boundScope === scope) return;
        unbindScopeAbort();
        if (scope && !scope.signal.aborted) {
            boundScope = scope;
            scope.signal.addEventListener('abort', handleScopeAbort, { once: true });
        }
    };

    const handleScopeAbort = () => {
        unbindScopeAbort();
        // A scope signal aborts on transient disconnects as well as sign-out; only cancel in-flight streams here.
        options.onCancelInFlight?.('aborted');
        emit(boundShell, null);
    };

    const handleScopeChange = (event: Event) => {
        const detail = (event as CustomEvent<NimiScopeChangeDetail>).detail;
        const rawNextScope = detail && 'scope' in detail ? (detail.scope ?? null) : (boundShell?.scope ?? null);
        const nextScope = rawNextScope && !rawNextScope.signal.aborted ? rawNextScope : null;

        if (!nextScope) {
            unbindScopeAbort();
            const transient = isTransientScopeLoss(detail);
            const reason = detail?.reason ?? (transient ? 'transient-disconnect' : 'session-changed');
            options.onCancelInFlight?.(reason === 'connected' ? 'transient-disconnect' : reason);
            if (transient) {
                lastObservedRetained = true;
                if (detail?.viewKey) {
                    retainedViewKey = detail.viewKey;
                }
            } else {
                if (detail?.reason === 'revoked') {
                    revokedFlag = true;
                }
                lastObservedRetained = false;
                retainedViewKey = null;
                const clearReason: NimiPrivateCacheClearReason =
                    detail?.reason === 'signed-out' ||
                    detail?.reason === 'revoked' ||
                    detail?.reason === 'manual-disconnect' ||
                    detail?.reason === 'session-changed'
                        ? detail.reason
                        : 'session-changed';
                options.onPrivateCacheClear?.(clearReason);
            }
            emit(boundShell, null);
        } else {
            revokedFlag = false;
            lastObservedRetained = true;
            retainedViewKey = nextScope.viewKey;
            bindScopeAbort(nextScope);
            emit(boundShell, nextScope);
        }
    };

    const handleRevoked = () => {
        revokedFlag = true;
        lastObservedRetained = false;
        retainedViewKey = null;
        unbindScopeAbort();
        options.onCancelInFlight?.('revoked');
        options.onPrivateCacheClear?.('revoked');
        emit(boundShell, null);
    };

    const handleDisconnected = (event: Event) => {
        const detail = (event as CustomEvent<NimiDisconnectedDetail>).detail;
        unbindScopeAbort();
        const transient = isTransientDisconnect(detail);
        options.onCancelInFlight?.(
            transient ? 'transient-disconnect' : detail?.manual ? 'manual-disconnect' : 'disconnected'
        );
        if (transient) {
            lastObservedRetained = true;
        } else {
            lastObservedRetained = false;
            retainedViewKey = null;
            options.onPrivateCacheClear?.(detail?.manual ? 'manual-disconnect' : 'disconnected');
        }
        emit(boundShell, null);
    };

    const handleStateOrReady = () => {
        const currentScope = boundShell?.scope ?? null;
        if (currentScope && !currentScope.signal.aborted) {
            revokedFlag = false;
            lastObservedRetained = true;
            retainedViewKey = currentScope.viewKey;
            bindScopeAbort(currentScope);
        }
        emit(boundShell);
    };

    const attachShell = (shell: NimiShellElement) => {
        if (disposed || boundShell === shell) return;
        boundShell = shell;
        shell.addEventListener('nimi:scope-change', handleScopeChange);
        shell.addEventListener('nimi:revoked', handleRevoked);
        shell.addEventListener('nimi:disconnected', handleDisconnected);
        shell.addEventListener('nimi:state-change', handleStateOrReady);
        shell.addEventListener('nimi:ready', handleStateOrReady);
        shell.addEventListener('nimi:slot-change', handleStateOrReady);
        bindScopeAbort(shell.scope ?? null);
        emit(shell);
    };

    const detachShell = () => {
        if (boundShell) {
            boundShell.removeEventListener('nimi:scope-change', handleScopeChange);
            boundShell.removeEventListener('nimi:revoked', handleRevoked);
            boundShell.removeEventListener('nimi:disconnected', handleDisconnected);
            boundShell.removeEventListener('nimi:state-change', handleStateOrReady);
            boundShell.removeEventListener('nimi:ready', handleStateOrReady);
            boundShell.removeEventListener('nimi:slot-change', handleStateOrReady);
            boundShell = null;
        }
    };

    const existing = getActiveNimiShell();
    if (existing) {
        attachShell(existing);
        return () => {
            disposed = true;
            unbindScopeAbort();
            detachShell();
        };
    }

    emit(null);
    const controller = new AbortController();
    void waitForNimiShell({ signal: controller.signal, timeoutMs: 15_000 })
        .then((shell) => {
            if (!disposed) attachShell(shell);
        })
        .catch(() => {
            // Standalone / non-Nimi DOM without `<nimi-shell>` stays passively local.
        });

    return () => {
        disposed = true;
        controller.abort();
        unbindScopeAbort();
        detachShell();
    };
}
