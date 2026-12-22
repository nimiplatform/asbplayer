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
    'session-changed',
]);

const REVOCATION_ISSUE_REASON_CODES: ReadonlySet<string> = new Set([
    'RUNTIME_CLIENT_SOURCE_PAUSED',
    'RUNTIME_CLIENT_NOT_ADMITTED',
    'SOURCE_NOT_ALLOWED',
    'RUNTIME_CLIENT_CONTEXT_INVALID',
    'PRIMARY_RUNTIME_BINDING_CHANGED',
    'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

function isSnapshotRevoked(snapshot: NimiShellElement['snapshot'] | null | undefined): boolean {
    return Boolean(snapshot?.pendingRevocation) || REVOCATION_ISSUE_REASON_CODES.has(snapshot?.issue?.reasonCode ?? '');
}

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
 * Resolves the stable account/view identifier across both Hosted Web and Desktop carriers.
 * On Hosted Web, `snapshot.webView.viewKey` (and `nimi:scope-change`'s `detail.viewKey`) is the
 * stable view key (`web-1-1`), whereas `scope.viewKey` changes per connection (`connection-1` -> `connection-2`).
 */
export function resolveStableNimiViewKey(
    shell: NimiShellElement | null,
    scope: NimiAppScope | null = null,
    explicitViewKey?: string | null
): string | null {
    const explicit = explicitViewKey?.trim() || null;
    if (explicit) return explicit;
    const webView = shell?.snapshot?.webView ?? null;
    const webViewKey = webView?.viewKey?.trim() || null;
    if (webViewKey && (!scope || webView?.scope === scope)) {
        return webViewKey;
    }
    return scope?.viewKey?.trim() || null;
}

/**
 * Returns `true` when a null-scope `nimi:scope-change` is transient (or lacks explicit
 * sign-out / revocation / manual-disconnect / `retained: false`) so active playback,
 * local mined cards, and retained Nimi PC view caches are NEVER wiped on transient blips.
 */
export function isTransientScopeLoss(detail: NimiScopeChangeDetail | null | undefined): boolean {
    if (!detail) return true;
    if (detail.reason && EXPLICIT_SESSION_END_REASONS.has(detail.reason)) return false;
    if (detail.reason === 'transient-disconnect' || detail.retained === true) return true;
    if (detail.retained === false) return false;
    return true;
}

export function isTransientDisconnect(detail: NimiDisconnectedDetail | null | undefined): boolean {
    if (!detail) return true;
    if (detail.manual === true) return false;
    if (detail.retained === true) return true;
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
    const pendingRevocation = Boolean(shell.snapshot?.pendingRevocation);
    const snapshotRevoked = isSnapshotRevoked(shell.snapshot);
    const explicitSignedOut =
        !snapshotRevoked &&
        shell.snapshot?.identity?.status === 'signed-out' &&
        runtime?.status === 'disconnected' &&
        runtime.reason === 'signed-out';
    const revoked = snapshotRevoked || pendingRevocation;
    const activeScope = !revoked && !explicitSignedOut && scope && !scope.signal.aborted ? scope : null;
    const webViewKey = !revoked && !explicitSignedOut ? shell.snapshot?.webView?.viewKey?.trim() || null : null;
    const stableViewKey = !revoked && !explicitSignedOut ? resolveStableNimiViewKey(shell, activeScope) : null;

    return {
        shellReady: Boolean(shell.ready),
        connected: activeScope !== null,
        retained: activeScope !== null || webViewKey !== null,
        viewKey: stableViewKey,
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

    const emit = (
        shell: NimiShellElement | null,
        scopeOverride?: NimiAppScope | null,
        revokedOverride?: boolean,
        viewKeyOverride?: string | null
    ) => {
        if (disposed) return;
        const base = readPassiveNimiSessionSnapshot(shell);
        const revoked = revokedOverride !== undefined ? revokedOverride : revokedFlag || base.revoked;
        const rawScope =
            scopeOverride !== undefined
                ? scopeOverride && !scopeOverride.signal.aborted
                    ? scopeOverride
                    : null
                : base.scope;
        const activeScope = revoked ? null : rawScope;
        const connected = activeScope !== null;
        const matchingWebViewKey =
            connected && shell?.snapshot?.webView?.scope === activeScope
                ? shell?.snapshot?.webView?.viewKey?.trim() || null
                : null;
        const connectedViewKey = connected
            ? viewKeyOverride?.trim() ||
              matchingWebViewKey ||
              (boundScope === activeScope ? retainedViewKey : null) ||
              activeScope.viewKey?.trim() ||
              null
            : null;

        if (connected && connectedViewKey) {
            retainedViewKey = connectedViewKey;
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
            : connected
              ? (connectedViewKey ?? retainedViewKey)
              : effectiveRetained
                ? viewKeyOverride?.trim() || base.viewKey || retainedViewKey || null
                : null;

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
            const snapshotRevoked = isSnapshotRevoked(boundShell?.snapshot);
            const incomingViewKey = detail?.viewKey?.trim() || null;
            const viewKeyChanged =
                Boolean(incomingViewKey) && retainedViewKey !== null && incomingViewKey !== retainedViewKey;
            const transient = !snapshotRevoked && !viewKeyChanged && isTransientScopeLoss(detail);
            const reason: NimiCancelInFlightReason = snapshotRevoked
                ? 'revoked'
                : viewKeyChanged
                  ? 'session-changed'
                  : detail?.reason === 'connected'
                    ? 'transient-disconnect'
                    : (detail?.reason ?? (transient ? 'transient-disconnect' : 'session-changed'));
            options.onCancelInFlight?.(reason);
            if (transient) {
                lastObservedRetained = true;
                if (incomingViewKey) {
                    retainedViewKey = incomingViewKey;
                }
                emit(boundShell, null, undefined, incomingViewKey ?? retainedViewKey);
            } else {
                const isExplicitSignOut = !snapshotRevoked && detail?.reason === 'signed-out';
                if (detail?.reason === 'revoked' || snapshotRevoked) {
                    revokedFlag = true;
                } else if (isExplicitSignOut) {
                    // Explicit sign-out (with no pending revocation) clears prior revocation lock in app-shell 0.27+.
                    revokedFlag = false;
                }
                lastObservedRetained = false;
                retainedViewKey = null;
                const clearReason: NimiPrivateCacheClearReason = snapshotRevoked
                    ? 'revoked'
                    : viewKeyChanged
                      ? 'session-changed'
                      : detail?.reason === 'signed-out' ||
                          detail?.reason === 'revoked' ||
                          detail?.reason === 'manual-disconnect' ||
                          detail?.reason === 'session-changed'
                        ? detail.reason
                        : 'session-changed';
                options.onPrivateCacheClear?.(clearReason);
                emit(boundShell, null, snapshotRevoked ? true : isExplicitSignOut ? false : undefined, null);
            }
        } else {
            const nextViewKey = resolveStableNimiViewKey(boundShell, nextScope, detail?.viewKey);
            const switchedViewKey = retainedViewKey !== null && nextViewKey !== null && retainedViewKey !== nextViewKey;
            const replacedWithoutRetention = detail?.retained === false && retainedViewKey !== null;
            if (switchedViewKey || replacedWithoutRetention) {
                unbindScopeAbort();
                options.onCancelInFlight?.('session-changed');
                options.onPrivateCacheClear?.('session-changed');
            }
            revokedFlag = false;
            lastObservedRetained = true;
            retainedViewKey = nextViewKey;
            bindScopeAbort(nextScope);
            emit(boundShell, nextScope, false, nextViewKey);
        }
    };

    const handleRevoked = () => {
        revokedFlag = true;
        lastObservedRetained = false;
        retainedViewKey = null;
        unbindScopeAbort();
        options.onCancelInFlight?.('revoked');
        options.onPrivateCacheClear?.('revoked');
        emit(boundShell, null, true, null);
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
            emit(boundShell, null, undefined, retainedViewKey);
        } else {
            lastObservedRetained = false;
            retainedViewKey = null;
            options.onPrivateCacheClear?.(detail?.manual ? 'manual-disconnect' : 'disconnected');
            emit(boundShell, null, undefined, null);
        }
    };

    const handleStateOrReady = () => {
        const snapshot = boundShell?.snapshot;
        const snapshotRevoked = isSnapshotRevoked(snapshot);
        if (snapshotRevoked) {
            const needsClear =
                !revokedFlag || lastObservedRetained === true || retainedViewKey !== null || boundScope !== null;
            revokedFlag = true;
            lastObservedRetained = false;
            retainedViewKey = null;
            unbindScopeAbort();
            if (needsClear) {
                options.onCancelInFlight?.('revoked');
                options.onPrivateCacheClear?.('revoked');
            }
            emit(boundShell, null, true, null);
            return;
        }
        const explicitSignedOut =
            snapshot?.identity?.status === 'signed-out' &&
            snapshot?.runtime?.status === 'disconnected' &&
            snapshot.runtime.reason === 'signed-out';
        if (explicitSignedOut) {
            const hadSession =
                revokedFlag || lastObservedRetained === true || retainedViewKey !== null || boundScope !== null;
            revokedFlag = false;
            lastObservedRetained = false;
            retainedViewKey = null;
            unbindScopeAbort();
            if (hadSession) {
                options.onCancelInFlight?.('signed-out');
                options.onPrivateCacheClear?.('signed-out');
            }
            emit(boundShell, null, false, null);
            return;
        }
        const explicitManualDisconnect =
            snapshot?.runtime?.status === 'disconnected' && snapshot.runtime.reason === 'manual-disconnect';
        if (explicitManualDisconnect) {
            const hadSession = lastObservedRetained === true || retainedViewKey !== null || boundScope !== null;
            lastObservedRetained = false;
            retainedViewKey = null;
            unbindScopeAbort();
            if (hadSession) {
                options.onCancelInFlight?.('manual-disconnect');
                options.onPrivateCacheClear?.('manual-disconnect');
            }
            emit(boundShell, null, undefined, null);
            return;
        }
        const currentScope = boundShell?.scope ?? null;
        if (currentScope && !currentScope.signal.aborted) {
            const matchingWebViewKey =
                boundShell?.snapshot?.webView?.scope === currentScope
                    ? boundShell?.snapshot?.webView?.viewKey?.trim() || null
                    : null;
            const nextViewKey =
                matchingWebViewKey ||
                (currentScope === boundScope ? retainedViewKey : null) ||
                resolveStableNimiViewKey(boundShell, currentScope);
            if (retainedViewKey !== null && nextViewKey !== null && retainedViewKey !== nextViewKey) {
                unbindScopeAbort();
                options.onCancelInFlight?.('session-changed');
                options.onPrivateCacheClear?.('session-changed');
            }
            revokedFlag = false;
            lastObservedRetained = true;
            retainedViewKey = nextViewKey;
            bindScopeAbort(currentScope);
            emit(boundShell, currentScope, false, nextViewKey);
            return;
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
