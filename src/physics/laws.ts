/**
 * Laws that the engine (CPU) and the WebGPU gas share: each is written here once. The 'use gpu'
 * mark lets unplugin-typegpu turn the same body into WGSL. The plugin also turns its operators into
 * tsover-runtime calls on the CPU.
 */
import { d, tgpu } from 'typegpu';

// The operator helpers live with the vector schemas, and a production build drops them when no
// vector is made (https://github.com/software-mansion/TypeGPU/issues/3602, TypeGPU 0.12.12).
void d.vec3f(1);

/**
 * α-viscosity: the share of its tangential velocity that a parcel at radius r loses in the time h.
 * Source: Pringle 1981 (gas/gasDrag.law.test.ts). The 0.02 cap is our numerical choice.
 */
export function dragShare(alpha: number, aspect: number, speed: number, h: number, r: number): number {
  'use gpu';
  return Math.min(0.02, (0.75 * alpha * (aspect * aspect) * speed * h) / r);
}

/** The same function with its WGSL types: tgpu.resolve gives its shader source. */
/** Paczyński-Wiita pull of a hole per unit of separation vector (arXiv:0904.0913); G here is G M. */
function holePull(G: number, rs: number, r: number): number {
  'use gpu';
  const gap = Math.max(r - rs, 0.05 * rs);
  return G / (r * (gap * gap));
}
export const holePullWgsl = tgpu.fn([d.f32, d.f32, d.f32], d.f32)(holePull);

/**
 * The one law of gravity of the engine: the pull per unit of separation vector and of source mass
 * (G is G here). A source with a horizon radius rs pulls by Paczyński-Wiita (arXiv:0904.0913);
 * rs = 0 is Newton with the softening soft2 added to the squared distance r2.
 */
export function gravity(G: number, rs: number, r2: number, soft2: number): number {
  'use gpu';
  if (rs > 0) return holePull(G, rs, Math.sqrt(r2));
  const inv = 1 / Math.sqrt(r2 + soft2);
  return G * inv * inv * inv;
}

export const gravityWgsl = tgpu.fn([d.f32, d.f32, d.f32, d.f32], d.f32)(gravity);

/** Potential of the Paczyński-Wiita pull, per unit of both masses. */
export function holePotential(G: number, rs: number, r: number): number {
  return -G / Math.max(r - rs, 0.05 * rs);
}

/**
 * Softened pull of one gas mass on another per unit of separation vector and of mass; d2 holds the
 * softening already (arXiv:astro-ph/0202512).
 */
export function pairPull(G: number, d2: number): number {
  'use gpu';
  return G / (d2 * Math.sqrt(d2));
}
export const pairPullWgsl = tgpu.fn([d.f32, d.f32], d.f32)(pairPull);

/**
 * Outer edge of a hole's disk, no farther than `edge`, with a companion at distance a: the tidal
 * truncation radius for a circular pair (Pichardo, Sparke & Aguilar 2005 eq. 6, on the Roche lobe
 * radius of Eggleton 1983). 0 where it leaves no disk: a disk lies outside the innermost stable
 * orbit (3 rs). Our choice: below 4 rs the ring left is too thin to hold gas.
 */
export function diskEdge(edge: number, rs: number, a: number, own: number, other: number): number {
  'use gpu';
  const q = Math.pow(own / other, 1 / 3);
  const lobe = (a * 0.49 * (q * q)) / (0.6 * (q * q) + Math.log(1 + q));
  const cut = Math.min(edge, lobe * 0.733 * Math.pow(Math.min(own, other) / (own + other), 0.07));
  if (cut < 4 * rs) { return 0; }
  return cut;
}
export const diskEdgeWgsl = tgpu.fn([d.f32, d.f32, d.f32, d.f32, d.f32], d.f32)(diskEdge);

/**
 * Speed of a circular orbit at radius r about a hole of G M; rs = 0 is Newton, else the
 * Paczyński-Wiita pull (arXiv:0904.0913).
 */
export function orbitSpeed(G: number, rs: number, r: number): number {
  'use gpu';
  if (rs > 0) { return Math.sqrt(G * r) / Math.max(r - rs, 0.05 * rs); }
  return Math.sqrt(G / Math.max(r, 1e-4));
}
export const orbitSpeedWgsl = tgpu.fn([d.f32, d.f32, d.f32], d.f32)(orbitSpeed);

/**
 * Compression work on gas: its temperature factor after a pass in which the density changed by
 * `ratio`, and x = the pass over the cooling time. A monatomic gas has T ∝ ρ^(2/3) (Tsukamoto
 * et al. 2015, doi 10.1093/mnras/stv1290). The squeeze acts over the whole pass, so the new heat
 * radiates only for part of it. The bounds are our numerical choice.
 */
export function compressionStep(factor: number, ratio: number, x: number): number {
  'use gpu';
  const kept = Math.exp(-x);
  let share = d.f32(1);
  if (x > 0) { share = (1 - kept) / x; }
  const added = factor * (Math.pow(ratio, 2 / 3) - 1) * share;
  return Math.min(8, Math.max(0.25, 1 + (factor - 1) * kept + added));
}
export const compressionStepWgsl = tgpu.fn([d.f32, d.f32, d.f32], d.f32)(compressionStep);

/**
 * Cooling rate of squeezed gas, per second, where G M / d³ is `pull`: a disk cools in β/Ω (Gammie
 * 2001, doi 10.1086/320631), and far from any body in 5 s. β = 0.035 and the 5 s are our choice.
 */
export function coolingRate(pull: number): number {
  'use gpu';
  return Math.max(1 / 5, Math.sqrt(pull) / 0.035);
}
export const coolingRateWgsl = tgpu.fn([d.f32], d.f32)(coolingRate);

/** Gas inside this radius is swallowed; `mul` 2 is the marginally bound orbit (arXiv:0904.0913). */
export function captureRadius(rs: number, mul: number): number {
  'use gpu';
  return rs * mul;
}
export const captureRadiusWgsl = tgpu.fn([d.f32, d.f32], d.f32)(captureRadius);

export const dragShareWgsl = tgpu.fn([d.f32, d.f32, d.f32, d.f32, d.f32], d.f32)(dragShare);

/**
 * The new hole's horizon swings as cos(ωt)·e^(-t/τ): the fundamental
 * quadrupole mode of a Schwarzschild hole, Mω = 0.37367, M/τ = 0.08896
 * (Berti, Cardoso & Starinets 2009), with M = rs/2 and time in M/c.
 */
export function ringdown(rs: number, c: number, t: number): number {
  const perSecond = (2 * c) / rs;
  return Math.cos(0.37367 * perSecond * t) * Math.exp(-0.08896 * perSecond * t);
}
