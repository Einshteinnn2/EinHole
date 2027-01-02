// Each selected object has its own settings: change one hole, the other keeps its values.
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright';

let server: Awaited<ReturnType<typeof createServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let page: Page;

interface Hole { name: string; mass: number; diskTemperature?: number; viscosity?: number }
const click = (selector: string) => page.evaluate((s) => document.querySelector<HTMLElement>(s)!.click(), selector);
const holes = () => page.evaluate(() => (window as unknown as { engine: { bodies: (Hole & { kind: string; active: boolean })[] } })
  .engine.bodies.filter((b) => b.active && b.kind === 'black_hole')
  .map(({ name, mass, diskTemperature, viscosity }) => ({ name, mass, diskTemperature, viscosity })));
const panel = () => page.evaluate(() => {
  const value = (id: string) => Number(document.querySelector<HTMLInputElement>(id)!.value);
  return { title: document.querySelector('#object-title')!.textContent, mass: value('#ctl-mass'), temp: value('#ctl-temp'), visc: value('#ctl-visc') };
});
/** Height of each hole's traced disk. Law: a thin disk has H / r = c_s / v_K with c_s ∝ √T, so H ∝ √T.
 *  Source: https://doi.org/10.1146/annurev.aa.19.090181.001033 (Pringle 1981, accretion discs). */
const heights = () => page.evaluate(() => (window as unknown as { thickness: { x: number; y: number } }).thickness)
  .then(({ x, y }) => [x, y]);
const slide = (id: string, value: number) => page.evaluate(([s, v]) => {
  const slider = document.querySelector<HTMLInputElement>(s)!;
  slider.value = v;
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  slider.dispatchEvent(new Event('change', { bubbles: true }));
}, [id, String(value)]);
/** A tap on the drawn hole, as the user selects it. */
const tap = async (index: number) => {
  const at = await page.evaluate((i) => {
    const w = window as unknown as {
      engine: { bodies: { kind: string; active: boolean; posX: number; posY: number; posZ: number }[] };
      camera: { matrixWorldInverse: { elements: number[] }; projectionMatrix: { elements: number[] } };
    };
    const b = w.engine.bodies.filter((o) => o.active && o.kind === 'black_hole')[i];
    const mul = (m: number[], v: number[]) => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[r + 4] * v[1] + m[r + 8] * v[2] + m[r + 12] * v[3]);
    const [x, y, , s] = mul(w.camera.projectionMatrix.elements, mul(w.camera.matrixWorldInverse.elements, [b.posX, b.posY, b.posZ, 1]));
    const canvas = document.querySelector('#viewport')!.getBoundingClientRect();
    return { x: canvas.left + (x / s + 1) / 2 * canvas.width, y: canvas.top + (1 - y / s) / 2 * canvas.height };
  }, index);
  await page.mouse.click(at.x, at.y);
};

beforeAll(async () => {
  server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(server.resolvedUrls!.local[0]);
  // A string: Vitest rewrites import() in a function, and the page cannot run that.
  await page.evaluate(`Promise.all([import('/src/physics/engine.ts'), import('/src/render/pipeline.ts')]).then(([{ PhysicsEngine }, { RelativisticRenderer }]) => {
    const update = PhysicsEngine.prototype.update;
    PhysicsEngine.prototype.update = function (dt) { window.engine = this; return update.call(this, dt); };
    const render = RelativisticRenderer.prototype.render;
    RelativisticRenderer.prototype.render = function (...args) { window.camera = this.camera; window.thickness = this.pass1Material.uniforms.uDiskThickness.value;
      const out = render.apply(this, args);
      // At rest within 0.001: the damped camera needs hundreds of frames to stop to the last bit.
      const view = this.camera.matrixWorldInverse.elements;
      window.still = window.view && view.every((v, i) => Math.abs(v - window.view[i]) < 0.001) ? window.still + 1 : 0;
      window.view = view.slice();
      return out;
    };
  })`);
  await page.waitForFunction(() => 'engine' in window && 'camera' in window, undefined, { timeout: 90_000 });
}, 150_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

test('a change to one hole leaves the other hole as it was', async () => {
  await click('[data-scene="binary"]');
  await click('#btn-pause');
  // A tap aims by the drawn camera: wait until the new scene is drawn from a camera that rests.
  await page.evaluate(() => { (window as unknown as { still: number }).still = 0; });
  await page.waitForFunction(() => (window as unknown as { still: number }).still >= 5, undefined, { timeout: 90_000 });
  const [first, second] = await holes();
  await tap(1);
  const before = await panel();
  expect(before.title).toContain(second.name);
  await slide('#ctl-mass', 33);
  await slide('#ctl-temp', 1.6);
  await slide('#ctl-visc', 0.9);
  expect((await holes())[1]).toMatchObject({ mass: 33, diskTemperature: 1.6, viscosity: 0.9 });
  expect((await holes())[0]).toEqual(first);

  await expect.poll(async () => { const [a, b] = await heights(); return b / a; }, { timeout: 90_000 }).toBeCloseTo(Math.sqrt(1.6), 6);

  await tap(0);
  expect(await panel()).toMatchObject({ title: expect.stringContaining(first.name), temp: 1, visc: 0.1 }); // the scene's 0.08 at the slider's step
  await tap(1);
  expect(await panel()).toMatchObject({ mass: 33, temp: 1.6, visc: 0.9 });

  await click('#btn-defaults');
  expect((await holes())[1]).toEqual(second);
}, 240_000);
