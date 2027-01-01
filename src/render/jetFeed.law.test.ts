/**
 * @law A jet is fed by the gas that falls into the hole (Blandford-Znajek): no inflow, no jet.
 * Source: https://doi.org/10.1093/mnras/179.3.433 (Blandford & Znajek 1977)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';

/** Opens the site and reads the jet brightness that reaches the graphics card. */
async function jetOnScreen(url: string) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
    await page.addInitScript(() => {
      // A fixed clock and seed. Only the last stepped frame is drawn: on a software GPU each
      // drawn frame costs seconds.
      let seed = 1, now = 0, queue: FrameRequestCallback[] = [], skip = false;
      Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      performance.now = () => now;
      window.requestAnimationFrame = (callback) => queue.push(callback);
      for (const name of ['drawArrays', 'drawElements'] as const) {
        const draw = WebGL2RenderingContext.prototype[name] as (...args: number[]) => void;
        WebGL2RenderingContext.prototype[name] = function (this: WebGL2RenderingContext, ...args: number[]) {
          if (!skip) draw.apply(this, args);
        };
      }
      Object.assign(window, { step: (frames: number) => {
        for (let i = 0; i < frames; i++) {
          skip = i < frames - 1;
          now += 32;
          const due = queue;
          queue = [];
          for (const callback of due) callback(now);
          skip = false;
        }
      } });
    });
    await page.addInitScript(() => {
      const jets = new WeakSet<WebGLUniformLocation>();
      const find = WebGL2RenderingContext.prototype.getUniformLocation;
      WebGL2RenderingContext.prototype.getUniformLocation = function (this: WebGL2RenderingContext, program, name) {
        const location = find.call(this, program, name);
        if (location && name.startsWith('uJet')) jets.add(location);
        return location;
      };
      const set = WebGL2RenderingContext.prototype.uniform1fv;
      WebGL2RenderingContext.prototype.uniform1fv = function (this: WebGL2RenderingContext, ...args: Parameters<typeof set>) {
        if (args[0] && jets.has(args[0])) Object.assign(window, { jet: Number(Array.from(args[1] as Iterable<number>)[0]) });
        set.apply(this, args);
      };
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    const step = (n: number) => page.evaluate((frames) => (window as unknown as { step(f: number): void }).step(frames), n);
    const jet = () => page.evaluate(() => (window as unknown as { jet?: number }).jet);
    await step(2);
    const full = await jet();
    // The disk mass slider at its lowest: a fifth of the gas, so a fifth of the inflow.
    await page.evaluate(() => {
      const slider = document.querySelector<HTMLInputElement>('#ctl-density')!;
      slider.value = '0.2';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The engine measures the inflow of a disk again after 30 steps.
    await step(40);
    const thin = await jet();
    // No viscosity: the gas circles and nothing falls in.
    await page.evaluate(() => {
      const slider = document.querySelector<HTMLInputElement>('#ctl-visc')!;
      slider.value = '0';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await step(40);
    const still = await jet();
    // The gas collapse scene has no black hole: nothing takes gas in.
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-scene="cloud"]')!.click());
    await step(2);
    const none = await jet();
    return { full, thin, still, none };
  } finally {
    await browser.close();
  }
}

describe('the jets on the screen', () => {
  it('follow the inflow: a thinner disk gives dimmer jets, no inflow or no hole gives none', async () => {
    const server = await createServer({ logLevel: 'error', server: { port: 0 } });
    await server.listen();
    try {
      const { full, thin, still, none } = await jetOnScreen(server.resolvedUrls!.local[0]);
      expect(full).toBeGreaterThan(0.1);
      expect(thin).toBeLessThan(0.4 * full!);
      expect(still).toBe(0);
      expect(none).toBe(0);
    } finally {
      await server.close();
    }
  }, 600_000);
});
