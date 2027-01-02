import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { partViews } from './law-gate.mjs';

// Proves that this tree draws the same pixels as a base commit, on a fixed clock and seed.
// Usage: node scripts/check-pixels.mjs <base-ref> [--part=k/3] (one view: desktop, portrait, gas)
const profiles = {
  desktop: { viewport: { width: 320, height: 200 } },
  // A plain portrait screen. Phone emulation gave other pixels on each run of a CI runner.
  // The renderer still gets its touch-screen branch: the query is answered in the page.
  portrait: { viewport: { width: 160, height: 260 }, coarse: true },
};
// The last step of the picture, dimmed by 2%: the smallest change of look that must be caught.
const canary = { file: 'src/render/shaders/postprocess.glsl.ts', from: 'outColor = vec4(col, 1.0);', to: 'outColor = vec4(col * 0.98, 1.0);' };

// A fixed clock and seed: the same code draws the same picture.
function fixClockAndSeed() {
  let seed = 1;
  Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  let now = 0, queue = [];
  performance.now = () => now;
  window.requestAnimationFrame = (callback) => queue.push(callback);
  window.cancelAnimationFrame = () => {};
  // The gas builds its pipelines in real time: note when the last one is ready.
  if (window.GPUDevice) {
    const create = GPUDevice.prototype.createRenderPipelineAsync;
    let built = 0;
    GPUDevice.prototype.createRenderPipelineAsync = async function (descriptor) {
      const pipeline = await create.call(this, descriptor);
      if (++built === 2) setTimeout(() => { window.gasReady = true; }, 0);
      return pipeline;
    };
  }
  window.step = async (frames) => {
    for (let i = 0; i < frames; i++) {
      now += 32;
      const due = queue;
      queue = [];
      for (const callback of due) callback(now);
      document.querySelector('canvas#viewport').getContext('webgl2').finish();
      // Let the WebGPU gas, which draws on its own canvas, take its turn.
      await new Promise((done) => setTimeout(done, 0));
    }
  };
}

async function open(browser, url, options, prefix, shots) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(600_000);
  await page.addInitScript(fixClockAndSeed);
  if (options.coarse) {
    await page.addInitScript(() => {
      const query = window.matchMedia.bind(window);
      window.matchMedia = (text) => (text === '(pointer: coarse)' ? query('all') : query(text));
    });
  }
  await page.goto(url, { waitUntil: 'networkidle' });
  // A load picks its scene by chance: every run starts from the lab.
  await page.evaluate(() => document.querySelector('[data-scene="gargantua"]').click());
  await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
  return {
    page,
    step: (frames) => page.evaluate((n) => window.step(n), frames),
    // The whole page, not one canvas: the gas has a canvas of its own.
    shot: async (label) => shots.set(`${prefix} ${label}`, await page.screenshot()),
    click: (selector) => page.evaluate((s) => document.querySelector(s).click(), selector),
    // Without a value the control goes to the other end of its range.
    set: (selector, value) => page.evaluate(([s, v]) => {
      const input = document.querySelector(s);
      input.value = v ?? (Number(input.value) === Number(input.max) ? input.min : input.max);
      for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
    }, [selector, value]),
    wheel: () => page.locator('canvas#viewport').dispatchEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true }),
  };
}

async function scenes({ page, step, shot, click }, early) {
  const ids = await page.evaluate(() => [...document.querySelectorAll('[data-scene]')].map((b) => b.dataset.scene));
  for (const id of early ? ids.slice(0, 1) : ids) {
    await click(`[data-scene="${id}"]`);
    await step(20);
    await shot(`${id} early`);
    if (early) continue;
    await step(60);
    await shot(`${id} later`);
  }
  return ids;
}

async function actions({ page, step, shot, click, set, wheel }, first) {
  await click(`[data-scene="${first}"]`);
  // Bodies are drawn as meshes only when someone adds them.
  for (const kind of ['planet', 'star']) {
    await click(`[data-create="${kind}"]`);
    const box = await page.locator('canvas#viewport').boundingBox();
    await page.mouse.move(box.width * 0.35, box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.width * 0.35, box.height * 0.25, { steps: 3 });
    await step(2);
    await shot(`aim ${kind}`);
    await page.mouse.up();
    await step(5);
    await shot(`thrown ${kind}`);
  }
  // The impulse tool draws a ring of its own under the pointer.
  await click('[data-tool="impulse"]');
  const { width, height } = await page.locator('canvas#viewport').boundingBox();
  await page.mouse.move(width * 0.6, height * 0.4);
  await page.mouse.down();
  await step(2);
  await shot('impulse');
  await page.mouse.up();
  await click('#btn-cancel-placement');
  for (const count of ['50000', '2000']) {
    await set('#ctl-pcount', count);
    await step(5);
    await shot(`parcels ${count}`);
  }
  // Every setting of the look away from its default at once.
  for (const id of ['density', 'temp', 'doppler', 'bloom', 'nebula', 'stars', 'fov', 'detail']) await set(`#ctl-${id}`);
  await step(5);
  await shot('settings');
  await page.keyboard.press('Space');
  await wheel();
  await step(160);
  await shot('paused');
  // A lost graphics context makes the app upload everything again.
  await page.evaluate(async () => {
    const canvas = document.querySelector('canvas#viewport');
    const lose = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    const once = (type) => new Promise((done) => canvas.addEventListener(type, done, { once: true }));
    const lost = once('webglcontextlost');
    lose.loseContext();
    await lost;
    await new Promise((done) => setTimeout(done, 0));
    const restored = once('webglcontextrestored');
    lose.restoreContext();
    await restored;
  });
  await wheel();
  await step(5);
  await shot('restored');
}

// Two holes move their disk gas to WebGPU. Few parcels keep the software adapter quick.
async function gas({ page, step, shot, click, set }) {
  await page.waitForFunction(() => window.gasReady, null, { polling: 100, timeout: 60_000 });
  await set('#ctl-pcount', '2000');
  // The layer times the card while the gas is hidden; the software adapter gets no work for that.
  await page.evaluate(() => {
    addEventListener('einhole-gas-ready', () => { window.gasTimed = true; });
    for (const [encoder, name] of [[GPUComputePassEncoder, 'dispatchWorkgroups'], [GPURenderPassEncoder, 'draw']]) {
      const run = encoder.prototype[name];
      encoder.prototype[name] = function (...args) {
        if (document.querySelector('canvas#gas')?.style.visibility !== 'hidden') run.apply(this, args);
      };
    }
  });
  await click('[data-scene="binary"]');
  await step(12);
  // The layer times its first gas unseen, then seeds again.
  // A build without that measurement never hides the canvas.
  await page.waitForFunction(() => window.gasTimed || !document.querySelector('canvas#gas')?.style.visibility, null, { polling: 100, timeout: 60_000 });
  await step(12);
  if (!await page.evaluate(() => document.querySelector('canvas#gas')?.style.display === 'block')) {
    throw new Error('check-pixels did not draw the WebGPU gas');
  }
  await shot('gas');
}

async function shoot(browsers, root, work, views, canaryOnly) {
  const outDir = join(work, `dist-${Math.random().toString(36).slice(2)}`);
  await build({ root, logLevel: 'error', build: { outDir, emptyOutDir: true } });
  const server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { port: 0 } });
  const url = server.resolvedUrls.local[0];
  const shots = new Map();
  try {
    for (const [profile, options] of Object.entries(profiles)) {
      if (!views.includes(profile)) continue;
      const view = await open(browsers.webgl, url, options, profile, shots);
      const ids = await scenes(view, canaryOnly);
      if (!canaryOnly) await actions(view, ids[0]);
      await view.page.close();
    }
    if (!canaryOnly && views.includes('gas')) {
      const view = await open(browsers.webgpu, url, profiles.desktop, 'desktop', shots);
      await gas(view);
      await view.page.close();
    }
  } finally {
    await server.close();
  }
  return shots;
}

const differing = (a, b) => [...b.keys()].filter((key) => !a.get(key)?.equals(b.get(key)));

export async function samePixels(base) {
  const views = partViews(process.argv);
  const work = mkdtempSync(join(tmpdir(), 'einhole-pixels-'));
  const before = join(work, 'base');
  const mutated = join(work, 'canary');
  const launch = (...args) => chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...args],
  });
  const browsers = {
    webgl: await launch(),
    webgpu: await launch('--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
      '--use-webgpu-adapter=swiftshader'),
  };
  execFileSync('git', ['worktree', 'add', '--quiet', '--detach', before, base]);
  try {
    symlinkSync(resolve('node_modules'), join(before, 'node_modules'), 'junction');
    const expected = await shoot(browsers, before, work, views);
    const actual = await shoot(browsers, process.cwd(), work, views);
    const changed = differing(expected, actual);
    if (changed.length) {
      console.error(`Pixels differ from ${base.slice(0, 7)}: ${changed.join(', ')}`);
      // CI keeps shots/, so a difference can be looked at and not only read about.
      mkdirSync('shots/pixels', { recursive: true });
      for (const key of changed) {
        const name = `shots/pixels/${key.replaceAll(' ', '-')}`;
        if (expected.has(key)) writeFileSync(`${name}-base.png`, expected.get(key));
        writeFileSync(`${name}-head.png`, actual.get(key));
      }
      return false;
    }
    const proven = `Pixels: ${actual.size} images of ${views.join(', ')} identical to ${base.slice(0, 7)}`;
    // The gas view has no canary.
    if (!views.some((view) => view in profiles)) {
      console.log(`${proven}.`);
      return true;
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
    const dimmed = await shoot(browsers, mutated, work, views, true);
    if (differing(expected, dimmed).length !== dimmed.size) throw new Error('check-pixels missed a 2% change of look');
    console.log(`${proven}; a 2% dimming is caught.`);
    return true;
  } finally {
    await Promise.all([browsers.webgl.close(), browsers.webgpu.close()]);
    execFileSync('git', ['worktree', 'remove', '--force', before]);
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await samePixels(process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? 'origin/main') ? 0 : 1);
}
