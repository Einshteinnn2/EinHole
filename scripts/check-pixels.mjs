import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { build, preview } from 'vite';

// Proves that this tree draws the same pixels as a base commit, on a fixed clock and seed.
// Usage: node scripts/check-pixels.mjs <base-ref>
const profiles = {
  desktop: { viewport: { width: 320, height: 200 } },
  phone: { ...devices['iPhone 15'], viewport: { width: 160, height: 260 }, deviceScaleFactor: 1 },
};
// The last step of the picture, dimmed by 2%: the smallest change of look that must be caught.
const canary = { file: 'src/render/shaders/postprocess.glsl.ts', from: 'outColor = vec4(col, 1.0);', to: 'outColor = vec4(col * 0.98, 1.0);' };

async function shoot(browser, root, work, only) {
  const outDir = join(work, `dist-${Math.random().toString(36).slice(2)}`);
  await build({ root, logLevel: 'error', build: { outDir, emptyOutDir: true } });
  const server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { port: 0 } });
  const shots = new Map();
  try {
    for (const [profile, options] of Object.entries(profiles)) {
      const page = await browser.newPage(options);
      page.setDefaultTimeout(600_000);
      await page.addInitScript(() => {
        let seed = 1;
        Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
        let now = 0, queue = [];
        performance.now = () => now;
        window.requestAnimationFrame = (callback) => queue.push(callback);
        window.cancelAnimationFrame = () => {};
        window.step = (frames) => {
          for (let i = 0; i < frames; i++) {
            now += 32;
            const due = queue;
            queue = [];
            for (const callback of due) callback(now);
            document.querySelector('canvas#viewport').getContext('webgl2').finish();
          }
        };
      });
      await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
      const step = (frames) => page.evaluate((n) => window.step(n), frames);
      const shot = async (label) => shots.set(`${profile} ${label}`, await page.locator('canvas#viewport').screenshot());
      const wheel = () => page.locator('canvas#viewport').dispatchEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true });
      const scenes = await page.evaluate(() => [...document.querySelectorAll('[data-scene]')].map((b) => b.dataset.scene));
      for (const scene of only ? scenes.slice(0, 1) : scenes) {
        await page.evaluate((id) => document.querySelector(`[data-scene="${id}"]`).click(), scene);
        await step(20);
        await shot(`${scene} early`);
        if (only) continue;
        await step(60);
        await shot(`${scene} later`);
      }
      if (!only) {
        await page.keyboard.press('Space');
        await wheel();
        await step(160);
        await shot('paused');
        // A lost graphics context makes the app upload everything again.
        await page.evaluate(async () => {
          const lose = document.querySelector('canvas#viewport').getContext('webgl2').getExtension('WEBGL_lose_context');
          lose.loseContext();
          await new Promise((done) => setTimeout(done, 100));
          lose.restoreContext();
          await new Promise((done) => setTimeout(done, 100));
        });
        await wheel();
        await step(5);
        await shot('restored');
      }
      await page.close();
    }
  } finally {
    await server.close();
  }
  return shots;
}

const differing = (a, b) => [...b.keys()].filter((key) => !a.get(key)?.equals(b.get(key)));

export async function samePixels(base) {
  const work = mkdtempSync(join(tmpdir(), 'einhole-pixels-'));
  const before = join(work, 'base');
  const mutated = join(work, 'canary');
  execFileSync('git', ['worktree', 'add', '--quiet', '--detach', before, base]);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    symlinkSync(resolve('node_modules'), join(before, 'node_modules'), 'junction');
    const expected = await shoot(browser, before, work);
    const actual = await shoot(browser, process.cwd(), work);
    const changed = differing(expected, actual);
    if (changed.length) {
      console.error(`Pixels differ from ${base.slice(0, 7)}: ${changed.join(', ')}`);
      return false;
    }
    // The comparison must see a small change of look, or its "same" means nothing.
    for (const path of ['src', 'index.html', 'package.json', 'tsconfig.json', 'vite.config.ts']) {
      cpSync(path, join(mutated, path), { recursive: true });
    }
    symlinkSync(resolve('node_modules'), join(mutated, 'node_modules'), 'junction');
    const target = join(mutated, canary.file);
    const source = readFileSync(target, 'utf8');
    if (!source.includes(canary.from)) throw new Error(`check-pixels canary is stale: ${canary.file}`);
    writeFileSync(target, source.replace(canary.from, canary.to));
    const dimmed = await shoot(browser, mutated, work, true);
    if (differing(expected, dimmed).length !== dimmed.size) throw new Error('check-pixels missed a 2% change of look');
    console.log(`Pixels: ${actual.size} images identical to ${base.slice(0, 7)}; a 2% dimming is caught.`);
    return true;
  } finally {
    await browser.close();
    execFileSync('git', ['worktree', 'remove', '--force', before]);
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await samePixels(process.argv[2] ?? 'origin/main') ? 0 : 1);
}
