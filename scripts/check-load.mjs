import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { preview } from 'vite';

// Prints the GPU load of the built demo on a fixed clock and seed.
// Usage: node scripts/check-load.mjs [--check]
const check = process.argv.includes('--check');
const shots = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8);
const server = await preview({ logLevel: 'error' });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const profiles = {
  desktop: { viewport: { width: 960, height: 540 } },
  phone: devices['iPhone 15'],
};
const table = {};
const failures = [];
try {
  for (const [name, options] of Object.entries(profiles)) {
    if (check && name === 'desktop') continue; // one profile is enough for leaks
    // Leaks and idle frames do not depend on size: the gate uses a small, fast screen.
    const page = await browser.newPage(check ? { ...options, viewport: { width: 160, height: 260 }, deviceScaleFactor: 1 } : options);
    page.setDefaultTimeout(600_000);
    await page.addInitScript({ path: fileURLToPath(new URL('gpu-counter.js', import.meta.url)) });
    await page.addInitScript(() => {
      let seed = 1;
      Math.random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      let now = 0, queue = [];
      performance.now = () => now;
      window.requestAnimationFrame = (callback) => queue.push(callback);
      window.cancelAnimationFrame = () => {};
      window.step = (frames, ms) => {
        for (let i = 0; i < frames; i++) {
          now += ms;
          const due = queue;
          queue = [];
          for (const callback of due) callback(now);
          document.querySelector('canvas#viewport').getContext('webgl2').finish();
        }
      };
    });
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
    const stats = () => page.evaluate(() => window.gpuStats());
    const step = (frames, ms = 16) => page.evaluate(([n, d]) => window.step(n, d), [frames, ms]);
    const per = async (frames) => {
      const before = await stats();
      await step(frames);
      const after = await stats();
      return Object.fromEntries(['draws', 'pixels', 'uploadBytes'].map((key) =>
        [key, Math.round((after[key] - before[key]) / frames)]));
    };
    const load = (id) => page.evaluate((scene) => document.querySelector(`[data-scene="${scene}"]`).click(), id);
    const scenes = await page.evaluate(() => [...document.querySelectorAll('[data-scene]')].map((b) => b.dataset.scene));

    await load(scenes[0]); // a load picks its scene by chance
    await step(10);
    const running = await per(5);
    const shot = async (label) => {
      if (!shots) return;
      await page.addStyleTag({ content: '#hud-root{display:none}' });
      await page.screenshot({ path: `${shots}/${name}-${label}.png`, timeout: 120_000 });
    };
    await shot('running');
    await page.keyboard.press('Space');
    // End the fly-in with a wheel step of zero and let the eased camera come to rest.
    await page.locator('canvas#viewport').dispatchEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true });
    // About 35 long frames to settle, then the 60 frames that the wheel step keeps drawing.
    await step(120, 50);
    const paused = await per(10);
    await shot('paused');
    await page.locator('canvas#viewport').dispatchEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true });
    if (!(await per(2)).draws) failures.push(`${name}: a paused scene ignores a user action`);
    await page.keyboard.press('Space');
    // Some programs and buffers are built on the first visit of a scene and then kept,
    // so every scene is visited once before the base. A leak still grows on later visits.
    for (const scene of scenes) {
      await load(scene);
      await step(2);
    }
    await load(scenes[0]);
    await step(3);
    const first = await stats();
    for (let i = 1; i <= 10; i++) {
      await load(scenes[i % scenes.length]);
      await step(2);
    }
    await load(scenes[0]);
    await step(3);
    const last = await stats();
    // JavaScript side: ten warm loads as the base, then thirty more must not add to it.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const held = async (loads) => {
      for (let i = 1; i <= loads; i++) {
        await load(scenes[i % scenes.length]);
        // A long session changes settings too, not only scenes.
        await setAll({ '#ctl-pcount': i % 2 ? 50000 : 2000, '#ctl-density': 1 + (i % 3) / 2, '#ctl-detail': i % 2 ? 0.5 : 1 });
        await step(2);
      }
      await setAll({ '#ctl-pcount': 25000, '#ctl-density': 1, '#ctl-detail': 1 });
      await load(scenes[0]);
      await step(3);
      return measure();
    };
    const setAll = (values) => page.evaluate((entries) => {
      for (const [selector, value] of entries) {
        const input = document.querySelector(selector);
        input.value = String(value);
        for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
      }
    }, Object.entries(values));
    const measure = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const heap = await cdp.send('Runtime.getHeapUsage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const metric = (key) => metrics.find((m) => m.name === key).value;
      return {
        heapMB: +((heap.usedSize + heap.backingStorageSize) / 2 ** 20).toFixed(2),
        nodes: metric('Nodes'), listeners: metric('JSEventListeners'),
      };
    };
    const base = await held(10);
    const end = await held(30);
    // One long scene: the fastest time the slider gives, so that stars fall and gas turns over.
    const inOneScene = async (frames) => {
      await step(frames, 50);
      return { ...await measure(), gpu: await stats() };
    };
    await page.evaluate(() => {
      const slider = document.querySelector('#ctl-timescale');
      slider.value = slider.max;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The first window holds what a scene allocates once; growth after it is a leak.
    const young = await inOneScene(400);
    const old = await inOneScene(400);
    // The speed slider still works after the long scene: a slow device takes no range from it.
    const speed = () => page.evaluate(() => {
      const slider = document.querySelector('#ctl-timescale');
      return { value: slider.value, max: slider.max };
    });
    const late = await speed();
    if (late.value !== '10' || late.max !== '10') failures.push(`${name}: after a long scene the speed slider shows ${late.value} of ${late.max}, not 10 of 10`);
    await setAll({ '#ctl-timescale': 1 });
    await setAll({ '#ctl-timescale': 10 });
    const again = await speed();
    if (again.value !== '10') failures.push(`${name}: after a long scene the speed slider stops at ${again.value}, not 10`);
    for (const [key, extra] of Object.entries({ heapMB: 2, nodes: 20, listeners: 0 })) {
      if (old[key] > young[key] + extra) failures.push(`${name}: ${key} grew from ${young[key]} to ${old[key]} in one long scene`);
    }
    if (old.gpu.bytes > young.gpu.bytes) failures.push(`${name}: GPU memory grew by ${old.gpu.bytes - young.gpu.bytes} bytes in one long scene`);
    table[name] = {
      running, paused,
      memoryMB: +(first.bytes / 2 ** 20).toFixed(1),
      memoryAfter10MB: +(last.bytes / 2 ** 20).toFixed(1),
      objects: first.live, objectsAfter10: last.live,
      base, after30: end, young: { ...young, gpu: young.gpu.bytes }, old: { ...old, gpu: old.gpu.bytes },
    };
    // Room for the code the browser compiles late; a kept scene is several MB.
    const room = { heapMB: 2, nodes: 20, listeners: 0 };
    for (const [key, extra] of Object.entries(room)) {
      if (end[key] > base[key] + extra) failures.push(`${name}: ${key} grew from ${base[key]} to ${end[key]} over 30 scenes`);
    }
    if (paused.draws) failures.push(`${name}: a paused scene still draws ${paused.draws} calls a frame`);
    if (last.bytes > first.bytes) failures.push(`${name}: GPU memory grew by ${last.bytes - first.bytes} bytes over 10 scenes`);
    for (const [kind, count] of Object.entries(last.live)) {
      if (count > (first.live[kind] ?? 0)) failures.push(`${name}: ${kind} objects grew from ${first.live[kind] ?? 0} to ${count}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(JSON.stringify(table, null, 1));
if (check && failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
