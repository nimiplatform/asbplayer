import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { packHostedWeb } from '@nimiplatform/app-tools/web/release';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDir = path.join(repoRoot, 'client');
const outDir = path.join(clientDir, 'dist-web');

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || '';
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : '';

const requireFromClient = createRequire(path.join(clientDir, 'package.json'));

function resolveViteBin() {
    const pkgJsonPath = requireFromClient.resolve('vite/package.json');
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const rel = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.vite;
    if (!rel) {
        throw new Error('Unable to resolve "vite" CLI entry from vite/package.json.');
    }
    return path.resolve(path.dirname(pkgJsonPath), rel);
}

const viteEntry = resolveViteBin();

// Defer archive packing until after Vite static copies and SPA hygiene checks complete.
const buildEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NIMI_APP_CARRIER: 'web',
};
delete buildEnv.NIMI_WEB_ARCHIVE;

const buildResult = spawnSync(process.execPath, [viteEntry, 'build', clientDir, '--mode', 'web-release'], {
    cwd: repoRoot,
    env: buildEnv,
    stdio: 'inherit',
});

if (buildResult.error) {
    throw buildResult.error;
}
if (buildResult.status !== 0) {
    process.exit(buildResult.status ?? 1);
}

// Defense-in-depth cleanup for files incompatible with Hosted Web SPA hosting.
for (const excludedPath of ['404.html', 'service-worker.js', 'sw.js', '__nimi']) {
    const fullPath = path.join(outDir, excludedPath);
    if (existsSync(fullPath)) {
        rmSync(fullPath, { recursive: true, force: true });
    }
}

const indexHtmlPath = path.join(outDir, 'index.html');
const manifestPath = path.join(outDir, 'nimi-web-bundle.json');
if (!existsSync(indexHtmlPath)) {
    throw new Error(`Hosted Web release build missing index.html in ${outDir}`);
}
if (!existsSync(manifestPath)) {
    throw new Error(`Hosted Web release build missing nimi-web-bundle.json in ${outDir}`);
}

const bundleManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const bundleVersion = bundleManifest.version;
if (typeof bundleVersion !== 'string' || !bundleVersion.trim()) {
    throw new Error('nimi-web-bundle.json is missing a valid version.');
}

const releaseAssetsDir = `_releases/${bundleVersion}/assets`;
const requiredPaths = [
    releaseAssetsDir,
    `_releases/${bundleVersion}/app-icon.png`,
    'ffmpeg/runtime.tgz',
    'locales/en.json',
    'assets/test-card.jpeg',
    'assets/test-card.mp3',
    'extension.json',
    'background-colored.png',
    'favicon.ico',
];

for (const rel of requiredPaths) {
    if (!existsSync(path.join(outDir, rel))) {
        throw new Error(`Hosted Web release build missing required runtime asset "${rel}" in ${outDir}`);
    }
}

const releaseAssetEntries = readdirSync(path.join(outDir, releaseAssetsDir));
for (const workerPrefix of ['mp3-encoder-worker-', 'pgs-parser-worker-']) {
    if (!releaseAssetEntries.some((entry) => entry.startsWith(workerPrefix) && entry.endsWith('.js'))) {
        throw new Error(`Hosted Web release build missing "${workerPrefix}*.js" worker bundle in ${releaseAssetsDir}`);
    }
}

if (archivePath) {
    mkdirSync(path.dirname(archivePath), { recursive: true });
    await packHostedWeb(outDir, archivePath, { root: repoRoot });
}
