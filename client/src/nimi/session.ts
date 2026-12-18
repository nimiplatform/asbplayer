import {
    getNimiShell,
    isNimiConnectionRequiredResult,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    requireNimiRuntime,
    waitForNimiShell,
    type NimiAppScope,
    type NimiRequireRuntimeOptions,
    type NimiRequireRuntimeResult,
    type NimiShellElement,
} from '@nimiplatform/app-shell';

export { isNimiConnectionRequiredResult, NIMI_CONNECTION_REQUIRED_REASON_CODE };

export type NimiSlotId = 'tutor' | 'transcribe';

export interface NimiSessionSnapshot {
    readonly shellReady: boolean;
    readonly connected: boolean;
    readonly viewKey: string | null;
    readonly scope: NimiAppScope | null;
    readonly revoked: boolean;
    readonly pcDisplayName: string | null;
}

export type RequireRuntimeFn = (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>;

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

export function readPassiveNimiSessionSnapshot(shell: NimiShellElement | null): NimiSessionSnapshot {
    if (!shell) {
        return {
            shellReady: false,
            connected: false,
            viewKey: null,
            scope: null,
            revoked: false,
            pcDisplayName: null,
        };
    }

    const scope = shell.scope ?? null;
    const runtime = shell.snapshot?.runtime;
    const pcDisplayName =
        runtime && 'displayName' in runtime && typeof runtime.displayName === 'string' ? runtime.displayName : null;
    const activeScope = scope && !scope.signal.aborted ? scope : null;

    return {
        shellReady: Boolean(shell.ready),
        connected: activeScope !== null,
        viewKey: activeScope?.viewKey ?? null,
        scope: activeScope,
        revoked: Boolean(shell.snapshot?.pendingRevocation),
        pcDisplayName,
    };
}

/**
 * Passively subscribes to `<nimi-shell>` scope & lifecycle events.
 * NEVER triggers `requireNimiRuntime({ silent: false })` or opens Nimi Center on page load.
 */
export function subscribePassiveNimiSession(
    listener: (snapshot: NimiSessionSnapshot) => void,
    options: {
        readonly onScopeCleared?: (reason: 'scope-change' | 'revoked' | 'disconnected' | 'aborted') => void;
    } = {}
): () => void {
    let disposed = false;
    let boundShell: NimiShellElement | null = null;
    let boundScope: NimiAppScope | null = null;
    let revokedFlag = false;

    const emit = (shell: NimiShellElement | null) => {
        if (disposed) return;
        const next = readPassiveNimiSessionSnapshot(shell);
        listener({
            ...next,
            revoked: revokedFlag || next.revoked,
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
        options.onScopeCleared?.('aborted');
        emit(boundShell);
    };

    const handleScopeChange = (event: Event) => {
        const detail = (event as CustomEvent<{ scope: NimiAppScope | null; viewKey: string | null }>).detail;
        const nextScope = detail?.scope ?? boundShell?.scope ?? null;
        if (!nextScope) {
            unbindScopeAbort();
            options.onScopeCleared?.('scope-change');
        } else {
            revokedFlag = false;
            bindScopeAbort(nextScope);
        }
        emit(boundShell);
    };

    const handleRevoked = () => {
        revokedFlag = true;
        unbindScopeAbort();
        options.onScopeCleared?.('revoked');
        emit(boundShell);
    };

    const handleDisconnected = () => {
        unbindScopeAbort();
        options.onScopeCleared?.('disconnected');
        emit(boundShell);
    };

    const handleStateOrReady = () => {
        const currentScope = boundShell?.scope ?? null;
        if (currentScope && !currentScope.signal.aborted) {
            revokedFlag = false;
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
        bindScopeAbort(shell.scope ?? null);
        emit(shell);
    };

    const existing = getActiveNimiShell();
    if (existing) {
        attachShell(existing);
    } else {
        emit(null);
        const controller = new AbortController();
        void waitForNimiShell({ signal: controller.signal, timeoutMs: 15_000 })
            .then((shell) => {
                if (!disposed) attachShell(shell);
            })
            .catch(() => {
                // Non-Nimi / standalone test DOM without `<nimi-shell>` stays cleanly in guest-preview mode.
            });

        return () => {
            disposed = true;
            controller.abort();
            unbindScopeAbort();
            if (boundShell) {
                boundShell.removeEventListener('nimi:scope-change', handleScopeChange);
                boundShell.removeEventListener('nimi:revoked', handleRevoked);
                boundShell.removeEventListener('nimi:disconnected', handleDisconnected);
                boundShell.removeEventListener('nimi:state-change', handleStateOrReady);
                boundShell.removeEventListener('nimi:ready', handleStateOrReady);
                boundShell = null;
            }
        };
    }

    return () => {
        disposed = true;
        unbindScopeAbort();
        if (boundShell) {
            boundShell.removeEventListener('nimi:scope-change', handleScopeChange);
            boundShell.removeEventListener('nimi:revoked', handleRevoked);
            boundShell.removeEventListener('nimi:disconnected', handleDisconnected);
            boundShell.removeEventListener('nimi:state-change', handleStateOrReady);
            boundShell.removeEventListener('nimi:ready', handleStateOrReady);
            boundShell = null;
        }
    };
}
