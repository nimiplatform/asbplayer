import '@fontsource/roboto/300.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import { createRoot } from 'react-dom/client';
import { HttpFetcher } from '@project/common';
import WebsiteApp from './components/WebsiteApp';

// Local video playback mounts this entry in an inner iframe with `?video=...`.
// Hide the embedded iframe's shell handle so only the top-level App window displays `<nimi-shell>`.
if (new URLSearchParams(window.location.search).has('video')) {
    const shell = document.querySelector('nimi-shell');
    if (shell instanceof HTMLElement) {
        shell.setAttribute('hide-handle', '');
        shell.style.display = 'none';
    }
}

const fetcher = new HttpFetcher();
const appBase = new URL(import.meta.env.BASE_URL.replace(/\/?$/, '/'), window.location.href);

createRoot(document.querySelector('#root')!).render(
    <WebsiteApp
        origin={location.pathname}
        logoUrl={new URL('background-colored.png', appBase).href}
        fetcher={fetcher}
    />
);
