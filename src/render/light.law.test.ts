/**
 * @law Light starts in a source. Along a ray with no emission and no incident light the intensity
 *      stays zero, and gravity only bends the ray. An opaque body lets nothing behind it through.
 * Source: https://doi.org/10.1002/9783527618170 (Rybicki & Lightman 1985, radiative transfer)
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';

type Edit = [from: string, to: string];

/** Every source switched off at its own quantity, not its whole function: light that some other
 *  term adds stays. A merger wave runs over the frame: an event is not a source either. */
const DARK_SKY: Edit = ['return (stars + glow) * gain;', 'return vec3(0.0);'];
const NO_PARCELS: Edit = ['  vec2 d = gl_PointCoord - 0.5;', '  discard;\n  vec2 d = gl_PointCoord - 0.5;'];
const ALL_DARK: Edit[] = [
  DARK_SKY,
  NO_PARCELS,
  ['vec3 color = blackbodyRGB(kelvin);', 'vec3 color = vec3(0.0);'],
  ['* uJet[i] * seen', '* 0.0 * uJet[i] * seen'],
  ['uniform vec4 uRipple;', 'const vec4 uRipple = vec4(0.5, 0.5, 0.5, 1.56);'],
  ['vec3 colour = starColour(', 'vec3 colour = 0.0 * starColour('],
  ['uLightPower[i] * lambert(', '0.0 * lambert('],
];

/** The user's actions in the running app, default scene: add a hole, a planet and a star. */
/** Beside a hole the ray trace draws the bodies; without this line it draws none. */
const NO_BODIES: Edit = ['bool traceStar = uStarPosRadius[0].w > 0.0;', 'bool traceStar = false;'];

async function picture(url: string, edits: Edit[], drawBodies = true) {
  const browser = await chromium.launch({
    executablePath: import.meta.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    // A shader that fails to compile draws black too: any error fails the picture.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    await page.addInitScript((wanted) => {
      // A fixed clock and seed: two pictures differ only by what is asked.
      let seed = 1, now = 0, queue: FrameRequestCallback[] = [];
      Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      performance.now = () => now;
      window.requestAnimationFrame = (callback) => queue.push(callback);
      // Only the last stepped frame is drawn: on a software GPU each drawn frame costs seconds.
      let skip = false, pointDraws = 0;
      for (const name of ['drawArrays', 'drawElements'] as const) {
        const draw = WebGL2RenderingContext.prototype[name] as (...args: number[]) => void;
        WebGL2RenderingContext.prototype[name] = function (this: WebGL2RenderingContext, ...args: number[]) {
          if (skip) return;
          if (args[0] === WebGL2RenderingContext.POINTS) pointDraws++;
          draw.apply(this, args);
        };
      }
      Object.assign(window, { step: (frames: number) => {
        for (let i = 0; i < frames; i++) {
          skip = i < frames - 1;
          pointDraws = 0;
          now += 32;
          const due = queue;
          queue = [];
          for (const callback of due) callback(now);
          skip = false;
        }
        return pointDraws;
      } });
      const done = new Set<string>();
      const source = WebGL2RenderingContext.prototype.shaderSource;
      WebGL2RenderingContext.prototype.shaderSource = function (shader, text) {
        for (const [from, to] of wanted) {
          if (!text.includes(from)) continue;
          text = text.replaceAll(from, to);
          done.add(from);
          document.documentElement.dataset.edits = String(done.size);
        }
        source.call(this, shader, text);
      };
    }, drawBodies ? edits : [...edits, NO_BODIES]);
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-scene="gargantua"]')!.click()); // a load picks its scene by chance
    await page.addStyleTag({ content: '#hud-root{visibility:hidden}' });
    const step = (n: number) => page.evaluate((frames) => (window as unknown as { step(f: number): number }).step(frames), n);
    await step(100);
    for (const [kind, x, y] of [['black_hole', 760, 200], ['planet', 400, 339], ['star', 250, 460]] as const) {
      await page.evaluate((k) => document.querySelector<HTMLElement>(`[data-create="${k}"]`)!.click(), kind);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 2, y, { steps: 2 });
      await page.mouse.up();
      await step(1);
    }
    const pointDraws = await step(1);
    const applied = await page.evaluate(() => Number(document.documentElement.dataset.edits ?? 0));
    const asked = edits.length + (drawBodies ? 0 : 1);
    if (applied !== asked) throw new Error(`the shaders no longer have the lines this test edits: ${applied} of ${asked}`);
    const png = (await page.screenshot({ timeout: 240_000 })).toString('base64');
    const pixels = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      return Array.from(context.getImageData(0, 0, image.width, image.height).data);
    }, png);
    if (errors.length) throw new Error(`the page reported errors: ${errors.join(' | ')}`);
    return { pixels, pointDraws };
  } finally {
    await browser.close();
  }
}

async function withApp(run: (url: string) => Promise<void>) {
  const server = await createServer({ logLevel: 'error', server: { port: 0 } });
  await server.listen();
  try {
    await run(server.resolvedUrls!.local[0]);
  } finally {
    await server.close();
  }
}

const WIDTH = 1000;
const differs = (a: number[], b: number[], i: number) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12;

/** Connected areas of more than 20 pixels. */
function parts(pixels: number[]) {
  const left = new Set(pixels);
  let count = 0;
  for (const first of pixels) {
    if (!left.delete(first)) continue;
    const area = [first];
    for (let n = 0; n < area.length; n++) {
      for (const o of [-4, 4, -4 * WIDTH, 4 * WIDTH]) if (left.delete(area[n] + o)) area.push(area[n] + o);
    }
    if (area.length > 20) count++;
  }
  return count;
}

describe('two holes, an added planet and an added star', () => {
  it('make no light when every source is off', async () => {
    await withApp(async (url) => {
      const { pixels } = await picture(url, ALL_DARK);
      let lit = 0, brightest = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const value = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
        brightest = Math.max(brightest, value);
        if (value > 2) lit++; // dithering of black stays below this
      }
      console.log('pixels lit with no source', lit, 'brightest', brightest);
      expect(lit).toBe(0);
    });
  }, 600_000);

  it('show nothing through a solid body, and draw each parcel once', async () => {
    await withApp(async (url) => {
      // The glare spreads light over a body inside the camera, not through the body.
      const noGlare: Edit = ['(uBloomIntensity * glow)', '0.0'];
      // Every parcel farther than every body: the ray picture must hide it.
      const behind: Edit = ['vCamDist = length(worldPos - uCamPos);', 'vCamDist = 1e5;'];
      const whiteSky: Edit = ['return (stars + glow) * gain;', 'return vec3(4.0);'];
      const full = await picture(url, [noGlare, behind, whiteSky]);
      const exposed = await picture(url, [noGlare, behind, DARK_SKY], false);
      const bare = await picture(url, [noGlare, NO_PARCELS, DARK_SKY], false);
      const white = await picture(url, [noGlare, NO_PARCELS, whiteSky]);
      const black = await picture(url, [noGlare, NO_PARCELS, DARK_SKY]);
      const empty = await picture(url, [noGlare, NO_PARCELS, whiteSky], false);
      // Pixels that the two bodies fill completely: the outline is covered only in part, over one
      // texel of the ray picture, which is some screen pixels wide.
      const solid = (i: number) => i >= 0 && i < white.pixels.length && differs(white.pixels, empty.pixels, i);
      const body: number[] = [];
      for (let i = 0; i < white.pixels.length; i += 4) {
        if ([0, -20, 20, -20 * WIDTH, 20 * WIDTH].every((o) => solid(i + o))) body.push(i);
      }
      // The test means something only if each body is there and parcels lie behind the bodies.
      const covered = body.filter((i) => differs(exposed.pixels, bare.pixels, i)).length;
      const sky = body.filter((i) => differs(white.pixels, black.pixels, i)).length;
      const parcels = body.filter((i) => differs(full.pixels, white.pixels, i)).length;
      console.log('body pixels', body.length, 'showing the sky', sky, 'parcels', parcels, 'parcel draws', full.pointDraws, 'bodies', parts(body), 'parcels behind', covered);
      // The planet, the star and the star of the scene itself.
      expect(parts(body)).toBeGreaterThanOrEqual(3);
      expect(covered).toBeGreaterThan(0);
      expect(sky).toBe(0);
      expect(parcels).toBe(0);
      expect(full.pointDraws).toBe(1);
    });
  }, 600_000);
});
