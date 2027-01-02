// A new scene takes nothing from the one before it, also with long frames.
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, test, onTestFinished } from 'vitest';
import type { Page } from 'playwright';

let server: Awaited<ReturnType<typeof createServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let page: Page;

const click = (selector: string) => page.evaluate((s) => document.querySelector<HTMLElement>(s)!.click(), selector);
const shown = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('canvas#gas')].some((c) => c.style.display === 'block' && c.style.visibility !== 'hidden'));
const gasMass = () => page.evaluate(() => {
  const p = (window as unknown as { engine: { particles: { count: number; flags: Uint8Array; mass: Float32Array } } }).engine.particles;
  let total = 0;
  for (let i = 0; i < p.count; i++) if (p.flags[i] & 1) total += p.mass[i];
  return total;
});

beforeAll(async () => {
  server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    // The same flags as the gas pass of check-pixels.mjs: WebGL and WebGPU on one software adapter.
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu',
      '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  page = await browser.newPage({ viewport: { width: 320, height: 200 } });
  await page.goto(server.resolvedUrls!.local[0]);
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-scene="gargantua"]')!.click()); // a load picks its scene by chance
  // A string: Vitest rewrites import() in a function, and the page cannot run that.
  await page.evaluate(`import('/src/physics/engine.ts').then(({ PhysicsEngine }) => {
    const update = PhysicsEngine.prototype.update;
    PhysicsEngine.prototype.update = function (dt) { window.engine = this; return update.call(this, dt); };
  })`);
  // Few parcels: the software adapter spends the start of the gas on drawing them.
  await page.evaluate(`import('/src/render/gas/gpuGas.ts').then(({ GpuGas }) => {
    const load = GpuGas.prototype.load;
    GpuGas.prototype.load = function (data) { return load.call(this, data.subarray(0, 8 * 500)); };
  })`);
  await page.waitForFunction(() => 'engine' in window);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

test('the gas of two holes does not stay over the paused cloud', async () => {
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-pcount')!;
    slider.value = '2000';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('#btn-pause');
  await click('[data-scene="binary"]');
  await expect.poll(shown, { timeout: 60_000 }).toBe(true);
  // Long frames from here on: the switch is under test, not the time the gas takes to start.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await click('[data-scene="cloud"]');
  await expect.poll(shown, { timeout: 15_000 }).toBe(false);
}, 120_000);

test('default settings do not change the gas mass of the cloud', async () => {
  await click('[data-scene="cloud"]');
  const fresh = await gasMass();
  await click('[data-scene="gargantua"]');
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-density')!;
    slider.value = '2';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('[data-scene="cloud"]');
  await click('#btn-defaults');
  expect(await gasMass()).toBeCloseTo(fresh, 3);
}, 120_000);

test('default settings take back the density moved in the cloud', async () => {
  await click('[data-scene="cloud"]');
  const fresh = await gasMass();
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#ctl-density')!;
    slider.value = '2';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('#btn-defaults');
  expect(await gasMass()).toBeCloseTo(fresh, 3);
}, 120_000);

const speedNow = () => page.evaluate(() => (window as unknown as { engine: { config: { timeScale: number; G: number } } }).engine.config);
const move = (id: string, value: string) => page.evaluate(([i, v]) => {
  const slider = document.querySelector<HTMLInputElement>(i)!;
  slider.value = v;
  slider.dispatchEvent(new Event('input', { bubbles: true }));
}, [id, value] as const);

/** The user picks a preset file; `then` is clicked, or moved, before the page has read it. */
const importPreset = (physics: object, then?: string) => page.evaluate(([own, next]) => {
  const config = (window as unknown as { engine: { config: object } }).engine.config;
  const file = JSON.stringify({ sceneId: 'binary', particleCount: 2000, physics: { ...config, ...own }, render: {} });
  const files = new DataTransfer();
  files.items.add(new File([file], 'preset.json'));
  const input = document.querySelector<HTMLInputElement>('#ctl-preset-import')!;
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const other = next ? document.querySelector<HTMLElement>(next)! : undefined;
  if (other instanceof HTMLInputElement) other.dispatchEvent(new Event('input', { bubbles: true }));
  else other?.click();
}, [physics, then] as const);
const scene = () => page.evaluate(() => document.querySelector<HTMLElement>('[data-scene][aria-pressed="true"]')!.dataset.scene);

test('an imported file applies, also when a panel is closed meanwhile', async () => {
  await click('[data-scene="gargantua"]');
  await importPreset({ G: 2 }, '[data-open="telemetry"]');
  await expect.poll(scene, { timeout: 30_000 }).toBe('binary');
  expect((await speedNow()).G).toBe(2);
  // The camera speed is not in a preset, so moving it does not drop the file.
  await importPreset({ G: 3 }, '#ctl-camspeed');
  await expect.poll(async () => (await speedNow()).G, { timeout: 30_000 }).toBe(3);
  await click('#btn-defaults');
}, 120_000);

test('a scene chosen after an import wins over the file that is still being read', async () => {
  await click('[data-scene="gargantua"]');
  await importPreset({ G: 2 }, '[data-scene="cloud"]');
  await page.waitForTimeout(1000);
  expect(await scene()).toBe('cloud');
  expect((await speedNow()).G).toBe(1);
}, 120_000);

/** The user throws the chosen body. Straight to the scene: on this small page the panels cover it. */
const throwBody = () => page.evaluate(() => {
  const at = { clientX: 100, clientY: 130, button: 0, bubbles: true };
  const canvas = document.querySelector('#viewport')!;
  canvas.dispatchEvent(new PointerEvent('pointerdown', at));
  canvas.dispatchEvent(new PointerEvent('pointerup', at));
});

/** The user picks a speed, and the slow device ends the slider below it. */
const holdBelow = async (speed: string) => {
  await move('#ctl-timescale', speed);
  await expect.poll(async () => (await speedNow()).timeScale, { timeout: 90_000, interval: 500 }).toBeLessThan(Number(speed));
};

test('a speed the slow device could not reach is still the chosen one in the next scene', async () => {
  await click('[data-scene="gargantua"]');
  if (await page.evaluate(() => document.querySelector('#btn-pause')!.getAttribute('aria-label') === 'Продовжити')) await click('#btn-pause');
  const cdp = await page.context().newCDPSession(page);
  onTestFinished(async () => { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  await move('#ctl-timescale', '10');
  await expect.poll(async () => (await speedNow()).timeScale, { timeout: 90_000, interval: 500 }).toBeLessThan(10);
  await click('[data-scene="cloud"]');
  expect((await speedNow()).timeScale).toBe(10);
  // The slider moved while the speed is held down is the new choice.
  await holdBelow('10');
  await move('#ctl-timescale', '0.5');
  await click('[data-scene="cloud"]');
  expect((await speedNow()).timeScale).toBe(0.5);
  // A thrown body does not lower a held choice that is faster than its own.
  await holdBelow('10');
  await click('[data-create="star"]');
  await throwBody();
  await click('[data-scene="cloud"]');
  expect((await speedNow()).timeScale).toBe(10);
  // A preset saved while the speed is held down keeps the chosen speed.
  await holdBelow('3');
  await click('#btn-preset-save');
  await move('#ctl-timescale', '1');
  await click('#btn-preset-load');
  expect((await speedNow()).timeScale).toBe(3);
  // Default settings end the held choice: it does not come back in the next scene.
  await holdBelow('10');
  await click('#btn-defaults');
  const usual = (await speedNow()).timeScale;
  expect(usual).toBeLessThan(10);
  await click('[data-scene="cloud"]');
  expect((await speedNow()).timeScale).toBe(usual);
  // A preset loaded while the speed is held down brings its own speed, and keeps it.
  await holdBelow('2');
  await importPreset({ timeScale: 3 });
  await expect.poll(scene, { timeout: 30_000 }).toBe('binary');
  await click('[data-scene="cloud"]');
  expect((await speedNow()).timeScale).toBe(3);
  // A thrown body speeds a held scene up: a restarted pair runs at its own speed again, not at the held one.
  await click('[data-scene="binary"]');
  await holdBelow('2');
  await click('[data-create="star"]');
  await throwBody();
  await expect.poll(async () => (await speedNow()).timeScale, { timeout: 30_000 }).toBe(3);
  await click('#btn-reset');
  expect((await speedNow()).timeScale).toBe(3);
  await click('[data-scene="gargantua"]');
  expect((await speedNow()).timeScale).toBe(2);
  // The pointer on the scene started the music: stop it, so the next test reads a still panel.
  if (await page.evaluate(() => document.querySelector('#btn-music')!.getAttribute('aria-pressed') === 'true')) await click('#btn-music');
  // The presets carried their own parcel count.
  await click('#btn-defaults');
}, 400_000);

// Last, because it slows the page far down.
test('a slow device changes no setting', async () => {
  await page.evaluate(`import('/src/render/pipeline.ts').then(({ RelativisticRenderer }) => {
    const render = RelativisticRenderer.prototype.render;
    RelativisticRenderer.prototype.render = function (...args) {
      window.renderer = this;
      window.frames_ = (window.frames_ ?? 0) + 1;
      return render.apply(this, args);
    };
  })`);
  await click('[data-scene="gargantua"]');
  if (await page.evaluate(() => document.querySelector('#btn-pause')!.getAttribute('aria-pressed') === 'true')) await click('#btn-pause');
  // The user's values are set and read in one turn of the page, so no frame comes between.
  const settings = (choose: boolean) => page.evaluate((set) => {
    const { engine, renderer } = window as unknown as {
      engine: { config: object; targetParticleCount: number }; renderer: { settings: object };
    };
    if (set) {
      for (const [id, value] of [['ctl-detail', '1.2'], ['ctl-density', '1.5'], ['ctl-visc', '0.3']]) {
        const slider = document.querySelector<HTMLInputElement>(`#${id}`)!;
        slider.value = value;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    return {
      physics: { ...engine.config }, picture: { ...renderer.settings }, parcels: engine.targetParticleCount,
      controls: [...document.querySelectorAll<HTMLInputElement>('input, select')].map((c) => `${c.id}=${c.value} ${c.checked}`),
    };
  }, choose);
  const frames = () => page.evaluate(() => (window as unknown as { frames_?: number }).frames_ ?? 0);
  await expect.poll(frames, { timeout: 60_000 }).toBeGreaterThan(0);
  const before = await settings(true);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  const from = await frames();
  await expect.poll(frames, { timeout: 90_000, interval: 500 }).toBeGreaterThan(from + 20);
  expect(await settings(false)).toEqual(before);
}, 180_000);

test('a deleted saved set is gone, and the same button brings it back', async () => {
  const names = () => page.evaluate(() => [...document.querySelectorAll('#preset-select option')].map((o) => (o as HTMLOptionElement).value).filter(Boolean));
  const stored = () => page.evaluate(() => localStorage.getItem('einhole_user_presets_v1'));
  const label = () => page.evaluate(() => document.querySelector('#btn-preset-delete')!.textContent);
  await page.evaluate(() => localStorage.clear());
  await click('#btn-preset-save');
  const [name] = await names();
  const kept = await stored();
  await click('#btn-preset-delete');
  expect(await names()).toEqual([]);
  expect(await stored()).toBe('{}');
  expect(await label()).toBe('Повернути');
  await click('#btn-preset-delete');
  expect(await names()).toEqual([name]);
  expect(await stored()).toBe(kept);
  expect(await page.evaluate(() => (document.querySelector('#preset-select') as HTMLSelectElement).value)).toBe(name);
  expect(await label()).toBe('Видалити');
  // A new save ends the offer to bring the deleted one back.
  await click('#btn-preset-delete');
  await click('#btn-preset-save');
  expect(await label()).toBe('Видалити');
  // So does a choice in the list.
  await click('#btn-preset-delete');
  await page.evaluate(() => document.querySelector('#preset-select')!.dispatchEvent(new Event('change')));
  expect(await label()).toBe('Видалити');
  await page.evaluate(() => localStorage.clear());
}, 120_000);
