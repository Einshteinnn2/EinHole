// Laws of motion for the GPU gas, checked on a software WebGPU adapter.
// Usage: CHROMIUM_PATH=... node scripts/check-gas.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 4199 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
    '--use-webgpu-adapter=swiftshader'],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(new URL('/scripts/gas-check.html', server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => typeof window.run === 'function', null, { timeout: 30_000 });
  const out = await page.evaluate(() => window.run());
  console.log(JSON.stringify(out, null, 1), errors.join('\n'));
  assert(!out.error, out.error);
  assert(!out.gpuError, out.gpuError);
  for (const key of ['orbit', 'dense', 'rest', 'hit']) assert.equal(out[key].bad, 0, `${key}: not finite`);
  // A circular orbit keeps its radius and angular momentum.
  assert.equal(out.orbit.n, out.orbitStart.n, 'orbit: parcels were lost');
  assert(Math.abs(out.orbit.r / out.orbitStart.r - 1) < 0.03, 'orbit: radius drifted');
  assert(Math.abs(out.orbit.L / out.orbitStart.L - 1) < 0.03, 'orbit: angular momentum drifted');
  assert(Math.abs(out.dense.L / out.denseStart.L - 1) < 0.01, 'disk: gas forces changed angular momentum');
  assert(out.dense.n > 0.99 * out.denseStart.n, 'disk: pressure throws gas into the hole');
  assert(Math.abs(out.newton.r / out.newtonStart.r - 1) < 0.03, 'newton: radius drifted');
  assert(Math.abs(out.viscous.L) < 0.99 * Math.abs(out.orbit.L), 'viscosity: no angular momentum removed');
  // Pressure spreads a dense ball at rest and gives it no net momentum.
  assert(out.rest.rms > 1.2 * out.restStart.rms, 'rest: pressure does not push');
  assert(out.rest.p < 0.02, 'rest: momentum appeared');
  // Colliding streams shock and do not pass through each other.
  assert(out.hit.p < 0.02, 'hit: momentum appeared');
  assert(out.right.x - out.left.x > 0, 'hit: streams passed through each other');
  assert(out.left.vx < 0.3 && out.right.vx > -0.3, 'hit: the shock does not stop the streams');
  // Against references computed outside the engine. The orbit tolerance is the error of the
  // 1/60 s substep (under 0.06); Newtonian gravity would miss by 1.7 or more.
  for (const miss of out.ellipse) assert(miss < 0.1, `ellipse: ${miss} from the reference orbit`);
  assert(out.slope.worst < 0.01, `pressure: ${out.slope.worst} off the Euler force`);
  assert(out.slope.across < 0.01, 'pressure: a force across the density gradient');
  // The disk feed switch acts on this gas too. Edge of a disk with outer 8: 7.4 to 15.4.
  // Same law as the CPU supply (src/physics/ringSupply.law.test.ts).
  assert.equal(out.supply.near, 400, 'ring supply: gas is not back 1.5 separations out on a circle');
  assert.equal(out.unfed.n, 0, 'feed off: swallowed gas stayed');
  assert.equal(out.insideMb.n, 0, 'capture: gas inside 2 r_s stayed');
  assert.equal(out.outsideMb.n, 400, 'capture: gas outside 2 r_s was swallowed');
  assert.equal(out.fed.n, 400, 'feed on: swallowed gas did not come back');
  assert(out.fed.r > 7.4 && out.fed.r < 15.4, 'feed on: gas is not at the disk edge');
  // 0.5 % of 400 parcels per second for 10 s (src/physics/ringSupply.law.test.ts).
  assert(out.donor.n >= 18 && out.donor.n <= 21, `feed on again: ${out.donor.n} parcels returned, not about 20`);
  assert(Math.abs(out.fedLater.r / out.fed.r - 1) < 0.03, 'feed on: supplied gas is not on circular orbits');
  for (const a of out.between) assert(Math.abs(a / -0.119102 - 1) < 0.01, `hole from hole: ${a}, reference -0.119102`);
  for (const ratio of out.drift) assert(Math.abs(ratio - 1) < 0.05, `viscosity: drift ${ratio} of the α-disk rate`);
  assert.equal(out.made, 0, 'memory: the running gas made new GPU resources');
  // The disk sliders reach the picture of this gas (arXiv:1502.03808 for the Doppler factor).
  const total = ([r, g, b]) => r + g + b;
  const { coming, leaving, comingOff, leavingOff, cold, hot } = out.light;
  assert(total(coming) > 1.3 * total(leaving), 'Doppler: approaching gas is not brighter');
  assert.deepEqual(comingOff, leavingOff, 'Doppler at zero still changes the light');
  assert(hot[2] / hot[0] > 2 * (cold[2] / cold[0]), 'temperature: hotter gas is not bluer');
  console.log('Gas laws passed');
} finally {
  await browser.close();
  await server.close();
}
