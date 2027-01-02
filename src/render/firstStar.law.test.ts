/**
 * @law A star looks as its own motion and the hole's spacetime make it look (redshift, beaming,
 *      bent light). Adding another star far from it changes none of these.
 * Source: https://doi.org/10.1086/152223 (Cunningham & Bardeen 1973)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';

// A window around the place where the default scene shows its star, in a 1000 x 640 page.
const AT = { x: 606, y: 258 };
const HALF = 50;

/** The user's action: open the site, choose Star, click to the right of the hole. */
async function firstStarBeforeAndAfter(url: string) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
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
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-scene="gargantua"]')!.click()); // a load picks its scene by chance
    await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
    const step = (n: number) => page.evaluate((frames) => (window as unknown as { step(f: number): void }).step(frames), n);
    const crop = async () => {
      const png = (await page.screenshot({
        clip: { x: AT.x - HALF, y: AT.y - HALF, width: 2 * HALF, height: 2 * HALF }, timeout: 240_000,
      })).toString('base64');
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        return Array.from(context.getImageData(0, 0, image.width, image.height).data);
      }, png);
    };
    await step(100);
    const before = await crop();
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-create="star"]')!.click());
    await page.mouse.move(700, 400);
    await page.mouse.down();
    await page.mouse.move(702, 400, { steps: 2 });
    await page.mouse.up();
    await step(1);
    return { before, after: await crop() };
  } finally {
    await browser.close();
  }
}

/** Mean light of the star and of the ring around it. The star is found, not assumed: it moves. */
function look(data: number[]) {
  const at = (i: number) => ({ x: (i / 4) % (2 * HALF), y: Math.floor(i / 8 / HALF) });
  // The star's own pale light: no part of the outer disk is this bright.
  const lit: { x: number; y: number }[] = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 220 && data[i + 1] > 170 && data[i + 2] > 130) lit.push(at(i));
  }
  expect(lit.length).toBeGreaterThan(50);
  const x = lit.reduce((sum, p) => sum + p.x, 0) / lit.length, y = lit.reduce((sum, p) => sum + p.y, 0) / lit.length;
  const radius = Math.sqrt(lit.length / Math.PI);
  const mean = (from: number, to: number) => {
    let sum = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const p = at(i), r = Math.hypot(p.x - x, p.y - y) / radius;
      if (r < from || r >= to) continue;
      sum += data[i] + data[i + 1] + data[i + 2];
      count += 3;
    }
    return sum / count;
  };
  return { star: mean(0, 0.7), glare: mean(1.3, 2) };
}

describe('the first star, when the user adds another', () => {
  it('keeps its brightness and its glare', async () => {
    const server = await createServer({ logLevel: 'error', server: { port: 0 } });
    await server.listen();
    try {
      const { before, after } = await firstStarBeforeAndAfter(server.resolvedUrls!.local[0]);
      const first = look(before), second = look(after);
      console.log('after / before: star', (second.star / first.star).toFixed(3), 'glare', (second.glare / first.glare).toFixed(3));
      expect(Math.abs(second.star / first.star - 1)).toBeLessThan(0.04);
      // The glare lies over the disk, which flows on between the two frames.
      expect(Math.abs(second.glare / first.glare - 1)).toBeLessThan(0.1);
    } finally {
      await server.close();
    }
  }, 600_000);
});
