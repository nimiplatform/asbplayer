import '@fontsource/roboto/300.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import { createRoot } from 'react-dom/client';
import { HttpFetcher } from '@project/common';
import WebsiteApp from './components/WebsiteApp';

// The main window owns Nimi Center while the Web player is popped out.
if (
    import.meta.env.VITE_NIMI_CARRIER === 'web' &&
    new URLSearchParams(window.location.search).get('popout') === 'true'
) {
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
