interface Params {
    onNeedRefresh: () => void;
    onOfflineReady: () => void;
}

// Nimi carriers (managed-web & web) disallow Service Workers so Runtime/Shell scripts stay authoritative.
export const useServiceWorker = (_params: Params) => {
    return { doUpdate: () => {} };
};
