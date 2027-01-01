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
    await step(1);
    const atStart = await jet();
    // The first gas of the default scene reaches the hole after tens of seconds.
    let fed = atStart;
    for (let i = 0; i < 40 && !(fed! > 0); i++) {
      await step(100);
      fed = await jet();
    }
    return { atStart, fed };
  } finally {
    await browser.close();
  }
}

describe('the jets on the screen', () => {
  it('are dark until gas falls into the hole, and light up when it does', async () => {
    const server = await createServer({ logLevel: 'error', server: { port: 0 } });
    await server.listen();
    try {
      const { atStart, fed } = await jetOnScreen(server.resolvedUrls!.local[0]);
      expect(atStart).toBe(0);
      expect(fed).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  }, 600_000);
});
