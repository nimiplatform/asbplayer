import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { createHtmlPlugin } from 'vite-plugin-html';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import project from '../project.json' with { type: 'json' };
import { createFfmpegBuildConfig } from '@project/client/ffmpeg-build';

const clientDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(clientDir, '..');
const toPosix = (filePath: string) => filePath.replace(/\\/g, '/');

export default defineConfig(async ({ mode, isPreview }) => {
    const env = loadEnv(mode, clientDir);
    const isWebCarrier = mode === 'web' || mode === 'web-release' || process.env.NIMI_APP_CARRIER === 'web';
    const appUrl = new URL(project.urls.app);
    if (env.VITE_APP_DOMAIN) appUrl.host = env.VITE_APP_DOMAIN;
    const base = env.VITE_APP_BASE_PATH || './';
    const candidate = ['1', 'true'].includes(env.VITE_FFMPEG_CANDIDATE?.toLowerCase());
    const ffmpeg = await createFfmpegBuildConfig({ candidate, base, prepare: !isPreview });
    const outDir = path.resolve(repoRoot, isWebCarrier ? 'client/dist-web' : 'client/dist');

    return {
        root: clientDir,
        base,
        define: {
            ...ffmpeg.define,
            'import.meta.env.VITE_NIMI_MODE': JSON.stringify('1'),
        },
        resolve: {
            tsconfigPaths: true,
        },
        build: {
            outDir,
            emptyOutDir: true,
            sourcemap: false,
        },
        plugins: [
            nimiAppVitePlugin({
                root: repoRoot,
                ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {}),
            }),
            react(),
            createHtmlPlugin({
                inject: {
                    data: {
                        projectName: project.names.short,
                        defaultLanguage: project.defaultLanguage,
                        plausible: '',
                        url: appUrl.href,
                    },
                },
            }),
            viteStaticCopy({
                targets: [
                    {
                        src: toPosix(path.resolve(repoRoot, 'common/locales')),
                        dest: '',
                    },
                    {
                        src: toPosix(path.resolve(repoRoot, 'common/assets')),
                        dest: '',
                    },
                    {
                        src: toPosix(path.resolve(repoRoot, 'common/extension.json')),
                        dest: '',
                    },
                    ...ffmpeg.copyTargets,
                ],
            }),
        ],
        server: {
            open: false,
            host: '127.0.0.1',
            port: 4419,
            strictPort: true,
        },
    };
});
