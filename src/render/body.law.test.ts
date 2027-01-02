/**
 * @law Light travels in straight lines far from a mass: an opaque body hides what lies behind it.
 * Source: https://doi.org/10.1093/mnras/131.3.463 (Synge 1966)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';

/** The user's action in the running app: add a planet over the disk, then take the picture. */
async function picture(url: string, parcels: 'behind' | 'none', drawBody: boolean) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    await page.addInitScript(([mode, body]) => {
      // A fixed clock and seed: the three pictures differ only by what is asked.
      let seed = 1, now = 0, queue: FrameRequestCallback[] = [];
      Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      performance.now = () => now;
      window.requestAnimationFrame = (callback) => queue.push(callback);
      // Only the last stepped frame is looked at. The frames before it move the scene and draw
      // nothing: on a software GPU each drawn frame costs seconds.
      let skip = false;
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
      const source = WebGL2RenderingContext.prototype.shaderSource;
      WebGL2RenderingContext.prototype.shaderSource = function (shader, text) {
        const edits = [
          // Every parcel farther than the planet, or no parcel at all.
          mode === 'behind'
            ? ['vCamDist = length(worldPos - uCamPos);', 'vCamDist = 1e5;']
            : ['  vec2 d = gl_PointCoord - 0.5;', '  discard;\n  vec2 d = gl_PointCoord - 0.5;'],
          // Bloom spreads light over the body inside the camera, not through the body.
          ['(uBloomIntensity * glow)', '0.0'],
          ...(body ? [] : [['bool traceStar = uStarPosRadius[0].w > 0.0;', 'bool traceStar = false;']]),
        ];
        for (const [from, to] of edits) {
          if (!text.includes(from)) continue;
          text = text.replaceAll(from, to); // a second copy must not stay switched on
          document.documentElement.dataset.edits = String(Number(document.documentElement.dataset.edits ?? 0) + 1);
        }
        source.call(this, shader, text);
      };
    }, [parcels, drawBody] as const);
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-scene="gargantua"]')!.click()); // a load picks its scene by chance
    await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
    const step = (n: number) => page.evaluate((frames) => (window as unknown as { step(f: number): void }).step(frames), n);
    await step(100);
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-create="planet"]')?.click());
    await page.mouse.move(400, 339);
    await page.mouse.down();
    await page.mouse.move(402, 339, { steps: 2 });
    await page.mouse.up();
    await step(1);
    const edits = await page.evaluate(() => Number(document.documentElement.dataset.edits));
    if (edits < (drawBody ? 2 : 3)) throw new Error('the shaders no longer have the lines this test edits');
    const png = (await page.screenshot({ timeout: 240_000 })).toString('base64');
    return await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      return Array.from(context.getImageData(0, 0, image.width, image.height).data);
    }, png);
  } finally {
    await browser.close();
  }
}

describe('a solid body', () => {
  it('lets no parcel behind it show through', async () => {
    const server = await createServer({ logLevel: 'error', server: { port: 0 } });
    await server.listen();
    try {
      const url = server.resolvedUrls!.local[0];
      const [behind, none, empty] = [
        await picture(url, 'behind', true), await picture(url, 'none', true), await picture(url, 'none', false),
      ];
      const differs = (a: number[], b: number[], i: number) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12;
      // The planet's pixels: those the planet changes, without its outline, which is covered only in
      // part over one texel of the ray picture (up to 5 screen pixels).
      const changed = (i: number) => i >= 0 && i < none.length && differs(none, empty, i);
      // The outline is covered only in part, over one texel of the ray picture.
      const isPlanet = (i: number) => [0, -20, 20, -20000, 20000].every((o) => changed(i + o));
      const body = [];
      for (let i = 0; i < none.length; i += 4) {
        if (isPlanet(i)) body.push(i);
      }
      const through = body.filter((i) => differs(behind, none, i)).length;
      console.log('planet pixels', body.length, 'showing parcels behind them', through);
      expect(body.length).toBeGreaterThan(20);
      expect(through).toBe(0);
    } finally {
      await server.close();
    }
  }, 600_000);
});
