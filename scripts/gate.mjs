import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const version = readFileSync('.nvmrc', 'utf8').trim();
const npm = process.env.npm_execpath;
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });

// Use the Windows trust store for npm and Chromium downloads.
if (process.platform === 'win32') process.env.NODE_USE_SYSTEM_CA ??= '1';

// Keep the browser with this checkout, even when Windows and WSL share a cache.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';
if (!process.env.CHROMIUM_PATH) {
  run('node_modules/playwright/cli.js', 'install', '--only-shell', 'chromium');
}

if (process.versions.node === version) {
  run(npm, 'run', 'verify');
} else {
  console.log(`Gate uses Node ${version} (host ${process.versions.node}).`);
  const cache = `node_modules/.cache/npm-${process.platform}-${process.arch}`;
  run(npm, 'exec', '--yes', '--prefer-offline', `--cache=${cache}`,
    `--package=node@${version}`, '--', 'node', npm, 'run', 'verify');
}
