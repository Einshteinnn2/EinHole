import { FALLEN_INTS, PUSH_COUNTS, PUSH_COUNTS_PER_GAS, SOLID_COUNTS } from './fallen.ts';
import { tgpu } from 'typegpu';
import { captureRadiusWgsl, compressionStepWgsl, coolingRateWgsl, diskEdgeWgsl, dragShareWgsl, gravityWgsl, orbitSpeedWgsl, pairPullWgsl } from '../../physics/laws.ts';
import { DEFAULT_PHYSICS_CONFIG, DISK_ASPECT, MAX_MASSIVE_BODIES, PAIR_DISK_ASPECT, RING_ESCAPE_RADIUS, RING_SUPPLY_RADIUS } from '../../physics/types.ts';
import { FULL } from './seed.ts';
/**
 * Gas as a pressure medium. Parcels carry their own velocity and feel every body
 * directly, by the force law of the CPU engine (Paczyński-Wiita for a hole). A grid measures
 * density and turns it into pressure: -∇(cs² ln ρ), plus a viscosity that acts
 * only where the flow is compressed, so streams shock and shear is left alone.
 */
const GRID = [80, 20, 80] as const;
export const CELLS = GRID[0] * GRID[1] * GRID[2];
/** Fixed-point scale of the atomic grid: 2^31 / SCALE parcel masses per node. */
const SCALE = 8192;
/** Size of the Params uniform: holes and settings, then MAX_MASSIVE_BODIES stars and planets. */
export const PARAMS_BYTES = 240 + 32 * MAX_MASSIVE_BODIES + 48 + 4 * MAX_MASSIVE_BODIES;

/** WGSL of the drag law, made from the function that the engine runs. */
const LAWS = tgpu.resolve([dragShareWgsl, gravityWgsl, captureRadiusWgsl, diskEdgeWgsl, orbitSpeedWgsl]);
const PAIR = tgpu.resolve([pairPullWgsl]);
const HEATING = tgpu.resolve([compressionStepWgsl, coolingRateWgsl]);
/** Fixed-point scale of the heat grid; the factor is 8 at most, so a node holds 37 000 parcels. */
const HEAT_SCALE = 1024;
export const HEAT_EVERY = 3;

const COMMON = /* wgsl */ `
// Sound speed squared of the gas of a lone hole.
const CS2 = 0.0625;
const GRID = vec3i(${GRID[0]}, ${GRID[1]}, ${GRID[2]});
const ORIGIN = vec3f(${-GRID[0] / 2}, ${-GRID[1] / 2}, ${-GRID[2] / 2});
const SCALE = ${SCALE}.0;
struct Params {
  holes: array<vec4f, 4>,     // position, mass
  motion: array<vec4f, 4>,    // velocity, Schwarzschild radius
  dt: f32, substeps: u32, holeCount: u32, parcels: u32,
  ring: f32,                  // 1: this step counts the jet's ring (MOVE)
  newtonian: f32,             // 1: no pseudo-relativistic correction
  norm: f32,                  // density as for 100 000 parcels
  pressure: f32,              // 1: full gas force; checks use 0 for gravity alone
  disks: array<vec4f, 4>,     // spin axis of each hole's disk, its outer edge in Rs
  feed: f32,                  // swallowed gas comes back: 1 at a disk's edge, 2 at the common ring
  step: u32,
  span: f32,                  // separation of the pair when the common ring was made
  soft: f32,                  // softening length squared, as on the CPU
  solids: array<vec4f, ${MAX_MASSIVE_BODIES}>,      // star or planet: position, mass
  solidMotion: array<vec4f, ${MAX_MASSIVE_BODIES}>, // velocity, radius
  solidCount: u32,
  unit: f32,                  // mass of one count of the fallen gas
  G: f32,                     // gravity between the parcels; 0: none
  slots: vec4u,               // where each hole's fallen gas is counted; a hole keeps its place
  alphas: vec4f,              // α of each hole's disk
  solidSlots: array<vec4u, ${MAX_MASSIVE_BODIES / 4}>, // where each star's or planet's gas is counted
}
fn nodeIndex(c: vec3i) -> u32 { return u32((c.x * GRID.y + c.y) * GRID.z + c.z); }
fn inside(c: vec3i) -> bool { return all(c >= vec3i(0)) && all(c < GRID - 1); }
`;

export const CLEAR = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> mass: array<i32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < arrayLength(&mass)) { mass[id.x] = 0; }
}`;

/** Trilinear deposit of mass and momentum. */
export const DEPOSIT = COMMON + /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, pad: f32 }
@group(0) @binding(0) var<storage, read_write> mass: array<atomic<i32>>;
@group(0) @binding(1) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.parcels) { return; }
  let p = parcels[id.x];
  let local = p.pos - ORIGIN;
  let base = vec3i(floor(local));
  if (p.alive == 0.0 || !inside(base)) { return; }
  let f = fract(local);
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let w = select(1.0 - f, f, o == vec3i(1));
    let weight = w.x * w.y * w.z;
    let i = nodeIndex(base + o) * 4u;
    atomicAdd(&mass[i], i32(weight * p.vel.x * SCALE));
    atomicAdd(&mass[i + 1u], i32(weight * p.vel.y * SCALE));
    atomicAdd(&mass[i + 2u], i32(weight * p.vel.z * SCALE));
    atomicAdd(&mass[i + 3u], i32(weight * SCALE));
  }
}`;

/** Node velocity and density. */
export const FIELD = COMMON + /* wgsl */ `
@group(0) @binding(0) var<storage, read> mass: array<i32>;
@group(0) @binding(1) var<storage, read_write> field: array<vec4f>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&field)) { return; }
  let i = id.x * 4u;
  let m = f32(mass[i + 3u]) / SCALE;
  var v = vec3f(0.0);
  if (m > 0.0) { v = vec3f(f32(mass[i]), f32(mass[i + 1u]), f32(mass[i + 2u])) / SCALE / m; }
  field[id.x] = vec4f(v, m * params.norm);
}`;

/** Per node: ln(ρ + ρ0) for the pressure, and the extra pressure where the flow converges. */
export const POTENTIAL = COMMON + /* wgsl */ `
override REST: f32 = 4.0;
override VISCOSITY: f32 = 1.5;
@group(0) @binding(0) var<storage, read> field: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> potential: array<vec2f>;
fn at(c: vec3i, fallback: vec3f) -> vec3f {
  let n = field[nodeIndex(clamp(c, vec3i(0), GRID - 1))];
  return select(fallback, n.xyz, n.w > 2.0);
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&potential)) { return; }
  let i = i32(id.x);
  let c = vec3i(i / (GRID.y * GRID.z), (i / GRID.z) % GRID.y, i % GRID.z);
  let n = field[id.x];
  var div = 0.0;
  if (n.w > 2.0) {
    div = 0.5 * (at(c + vec3i(1, 0, 0), n.xyz).x - at(c - vec3i(1, 0, 0), n.xyz).x
      + at(c + vec3i(0, 1, 0), n.xyz).y - at(c - vec3i(0, 1, 0), n.xyz).y
      + at(c + vec3i(0, 0, 1), n.xyz).z - at(c - vec3i(0, 0, 1), n.xyz).z);
  }
  potential[id.x] = vec2f(log(n.w + REST), -VISCOSITY * min(div, 0.0));
}`;

/**
 * A parcel is one of GRAVITY_PERIOD phases. A step kicks one phase per KICK_DT of its scene time, so two
 * kicks of a parcel are 1.6 s apart at any speed of time; an orbit of the disk takes 15 s or more.
 */
export const GRAVITY_PERIOD = 96, KICK_DT = 1 / 60;
/** Phases that one step kicks at most: a step is 0.2 s at most. */
export const KICKS = 16;

/**
 * The gas that weighs pulls on itself (gasSelfGravity.law.test.ts), as in engine gasGravity: test gas,
 * with a negative mass, stays out. A kicked parcel gets the pull of the time since its last kick. Above SOURCES parcels every stride-th one stands for its neighbours, another set each
 * period. SOFT is the length below which the parcels are not a gas: our choice.
 */
export const GRAVITY = COMMON + PAIR + /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
@group(0) @binding(0) var<storage, read_write> parcels: array<Parcel>;
@group(0) @binding(1) var<uniform> params: Params;
// The phases of this step: the first one counted since the parcels came, and the time since each one's last kick.
struct Kicks { first: u32, count: u32, per: u32, lags: array<vec4f, ${KICKS / 4}> }
@group(0) @binding(2) var<uniform> kicks: Kicks;
const SOURCES = 2048u;
const PERIOD = ${GRAVITY_PERIOD}u;
const SOFT = 0.25;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let batch = id.x / kicks.per;
  if (batch >= kicks.count) { return; }
  let phase = kicks.first + batch;
  let i = (id.x % kicks.per) * PERIOD + phase % PERIOD;
  if (i >= params.parcels || parcels[i].alive == 0.0 || parcels[i].mass <= 0.0) { return; }
  let at = parcels[i].pos;
  let stride = (params.parcels + SOURCES - 1u) / SOURCES;
  var pull = vec3f(0.0);
  // Only position, life and mass of the sources: their speed changes in this same pass.
  for (var j = (phase / PERIOD) % stride; j < params.parcels; j += stride) {
    let mass = parcels[j].mass;
    if (j == i || parcels[j].alive == 0.0 || mass <= 0.0) { continue; }
    let d = parcels[j].pos - at;
    pull += d * (pairPull(params.G, dot(d, d) + params.soft + SOFT * SOFT) * mass);
  }
  parcels[i].vel += pull * (f32(stride) * kicks.lags[batch / 4u][batch % 4u]);
}`;

/**
 * α-viscosity, as on the CPU: torques of the owning hole's disk drain angular momentum, only inside
 * its Hill sphere. One law for the gas (MOVE) and for the hole that takes the reaction (RECOIL).
 */
const VISCOUS = /* wgsl */ `
// xyz: the velocity that the disk takes from the parcel in a time h; w: the hole of that disk.
fn viscousPull(pos: vec3f, vel: vec3f, back: f32, h: f32) -> vec4f {
  if (!any(params.alphas > vec4f(0.0))) { return vec4f(0.0); }
  var owner = 0u;
  var strongest = 0.0;
  for (var j = 0u; j < params.holeCount; j++) {
    let d = params.holes[j].xyz - params.motion[j].xyz * back - pos;
    let strength = params.holes[j].w / max(dot(d, d), 1e-6);
    if (strength > strongest) { strongest = strength; owner = j; }
  }
  let out = pos - (params.holes[owner].xyz - params.motion[owner].xyz * back);
  let r = max(length(out), 1e-3);
  for (var j = 0u; j < params.holeCount; j++) {
    if (j != owner && r > 0.5 * distance(params.holes[j].xyz, params.holes[owner].xyz)) { return vec4f(0.0); }
  }
  let v = vel - params.motion[owner].xyz;
  let tangent = v - out * (dot(v, out) / (r * r));
  // The disks of a pair are thinner than a single disk (check-gas.mjs).
  let aspect = select(${DISK_ASPECT}, ${PAIR_DISK_ASPECT}, params.holeCount > 1u);
  return vec4f(dragShare(params.alphas[owner], aspect, length(tangent), h, r) * tangent, f32(owner));
}
`;

/**
 * The momentum that gas with mass gives each hole, star and planet in a step: the opposite of the
 * pull and drag of MOVE on the gas (Newton's third law). One invocation sums 64 parcels for one body.
 */
export const RECOIL = COMMON + LAWS + VISCOUS + /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
@group(0) @binding(0) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read_write> fallen: array<atomic<i32>, ${FALLEN_INTS}>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let body = id.y;
  if (body >= params.holeCount + params.solidCount) { return; }
  let solid = body - min(body, params.holeCount);
  var sum = vec3f(0.0);
  var drag = vec3f(0.0);
  for (var i = id.x * 64u; i < min(id.x * 64u + 64u, params.parcels); i++) {
    let p = parcels[i];
    if (p.alive == 0.0 || p.mass <= 0.0) { continue; }
    if (body < params.holeCount) {
      let d = params.holes[body].xyz - p.pos;
      let horizon = params.motion[body].w * (1.0 - params.newtonian);
      sum -= p.mass * params.holes[body].w * gravity(1.0, horizon, max(dot(d, d), 1e-6), params.soft) * d;
      let taken = viscousPull(p.pos, p.vel, 0.0, params.dt);
      if (u32(taken.w) == body) { drag += p.mass * taken.xyz; }
    } else {
      let d = params.solids[solid].xyz - p.pos;
      let radius = params.solidMotion[solid].w;
      let inv = inverseSqrt(max(dot(d, d), radius * radius) + params.soft);
      sum -= p.mass * params.solids[solid].w * inv * inv * inv * d;
    }
  }
  var slot = 0u;
  if (body < params.holeCount) { slot = params.slots[body]; }
  else { slot = 4u + params.solidSlots[solid / 4u][solid % 4u]; }
  // The unit is 1/1024 of the mean parcel (GpuGas.load), so this is all the gas.
  let gas = params.unit * 1024.0 * f32(params.parcels);
  // A light body gets less than a count from a group: the offset, spread evenly over [0, 1) through
  // the groups and steps, keeps the sum right where round() would give nothing.
  let offset = fract(f32(id.x) * 0.618034 + f32(params.step % 4096u) * 0.754878);
  let units = vec3i(floor((sum * params.dt + drag) * (${PUSH_COUNTS_PER_GAS}.0 / gas) + offset));
  let at = ${PUSH_COUNTS}u + 3u * slot;
  atomicAdd(&fallen[at], units.x);
  atomicAdd(&fallen[at + 1u], units.y);
  atomicAdd(&fallen[at + 2u], units.z);
}`;

/** Gas force from the grid, then the gravity of all bodies in short substeps. */
export const MOVE = COMMON + LAWS + VISCOUS + /* wgsl */ `
// mass: the parcel's mass, above zero where it weighs on a hole, below zero for supplied test gas.
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
@group(0) @binding(0) var<storage, read> potential: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> parcels: array<Parcel>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read_write> due: atomic<i32>; // parcels the donor returns this step
// Since the last readback, in units (fallen.ts): per hole all mass that fell in, the weighed part and its
// momentum; per star or planet the weighed mass that stayed on it and its momentum.
@group(0) @binding(4) var<storage, read_write> fallen: array<atomic<i32>, ${FALLEN_INTS}>;
// PCG hash (Jarzynski & Olano 2020), in [0, 1).
fn random(n: u32) -> f32 {
  let s = n * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return f32((w >> 22u) ^ w) / 4294967296.0;
}
// A circular orbit at the edge of the hole's disk, as the CPU feed does it.
fn supplied(id: u32, j: u32) -> Parcel {
  let rs = max(params.motion[j].w, 0.5);
  let outer = params.disks[j].w;
  var inner = rs * max(outer * 0.72, 6.0);
  var edge = rs * max(outer * 1.15, 12.0);
  for (var k = 0u; k < params.holeCount; k++) {
    if (k == j) { continue; }
    edge = diskEdge(edge, rs, length(params.holes[k].xyz - params.holes[j].xyz), params.holes[j].w, params.holes[k].w);
    inner = min(inner, 0.75 * edge);
  }
  let seed = (id + params.step * params.parcels) * 3u;
  let r = inner + random(seed) * (edge - inner);
  let angle = 6.2831853 * random(seed + 1u);
  let n = params.disks[j].xyz;
  let side = normalize(cross(select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(n.y) < 0.9), n));
  let radial = cos(angle) * side + sin(angle) * cross(n, side);
  // The true radius here, as in the pull below: rs above only sizes the annulus.
  let speed = sqrt(params.holes[j].w * r) / (r - params.motion[j].w * (1.0 - params.newtonian));
  let pos = params.holes[j].xyz + r * radial + (random(seed + 2u) - 0.5) * rs * 0.55 * n;
  // An edge of 0 means no disk to feed: the parcel stays dead.
  return Parcel(pos, select(0.0, 1.0, edge > 0.0), params.motion[j].xyz + speed * cross(n, radial), 0.0);
}
// The pair's centre of mass, and from the first hole to the second.
fn centre() -> vec3f {
  return (params.holes[0].xyz * params.holes[0].w + params.holes[1].xyz * params.holes[1].w)
    / (params.holes[0].w + params.holes[1].w);
}
// A circle about both holes with the Kepler speed of their mass, as the CPU ring supply does it.
fn ringGas(id: u32) -> Parcel {
  let total = params.holes[0].w + params.holes[1].w;
  let d = params.holes[1].xyz - params.holes[0].xyz;
  let dv = params.motion[1].xyz - params.motion[0].xyz;
  let turn = select(1.0, -1.0, d.x * dv.z - d.z * dv.x < 0.0);
  let r = ${RING_SUPPLY_RADIUS} * min(params.span, length(d.xz));
  let seed = (id + params.step * params.parcels) * 3u;
  let angle = 6.2831853 * random(seed);
  let radial = vec3f(cos(angle), 0.0, sin(angle));
  let pos = centre() + r * radial + vec3f(0.0, (random(seed + 1u) - 0.5) * 0.04 * r, 0.0);
  let drift = (params.motion[0].xyz * params.holes[0].w + params.motion[1].xyz * params.holes[1].w) / total;
  return Parcel(pos, 1.0, drift + turn * sqrt(total / r) * vec3f(-radial.z, 0.0, radial.x), 0.0);
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.parcels) { return; }
  var p = parcels[id.x];
  if (p.alive == 0.0) {
    // Gas that is already gone comes back at the donor's rate, around the heavier hole or in the ring.
    if (params.feed > 0.0 && params.holeCount > 0u && atomicSub(&due, 1) > 0) {
      // Supplied gas keeps the mass of the parcel and gives no weight.
      let mass = -abs(p.mass);
      var heavy = 0u;
      for (var j = 1u; j < params.holeCount; j++) { if (params.holes[j].w > params.holes[heavy].w) { heavy = j; } }
      if (params.feed > 1.5 && params.holeCount == 2u) { parcels[id.x] = ringGas(id.x); }
      else { parcels[id.x] = supplied(id.x, heavy); }
      parcels[id.x].mass = mass;
      if (parcels[id.x].alive != 0.0) { parcels[id.x].alive = 2.0; } // a new parcel: as below
    }
    return;
  }
  // Sound speed squared. The disks of a pair are thin and cold: cs² = (H/r)² Σ M/r,
  // the locally isothermal law; its own gradient pushes too.
  var cs2 = CS2;
  var warmth = vec3f(0.0);
  if (params.holeCount > 1u) {
    cs2 = 0.0;
    for (var j = 0u; j < params.holeCount; j++) {
      let d = p.pos - params.holes[j].xyz;
      let r = max(length(d), 2.0 * params.motion[j].w);
      cs2 += ${PAIR_DISK_ASPECT ** 2} * params.holes[j].w / r;
      warmth += ${PAIR_DISK_ASPECT ** 2} * params.holes[j].w * d / (r * r * r);
    }
  }
  var gas = vec3f(0.0);
  let local = p.pos - ORIGIN;
  let base = vec3i(floor(local));
  if (inside(base)) {
    let f = fract(local);
    for (var k = 0; k < 8; k++) {
      let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
      let w = select(1.0 - f, f, o == vec3i(1));
      let slope = select(vec3f(-1.0), vec3f(1.0), o == vec3i(1));
      gas -= dot(potential[nodeIndex(base + o)], vec2f(cs2, 1.0)) * slope * vec3f(w.y * w.z, w.x * w.z, w.x * w.y);
    }
  }
  gas = (gas + warmth) * params.pressure;
  let h = params.dt / f32(params.substeps);
  var eater = 0u;
  var landed = -1;
  // The hole that took the parcel in this step, and its velocity then.
  var took = -1;
  var fell = vec3f(0.0);
  for (var s = 0u; s < params.substeps; s++) {
    let back = f32(params.substeps - 1u - s) * h;
    var accel = gas;
    for (var j = 0u; j < params.holeCount; j++) {
      let d = params.holes[j].xyz - params.motion[j].xyz * back - p.pos;
      let rs = params.motion[j].w;
      let r = length(d);
      let horizon = rs * (1.0 - params.newtonian);
      // Swallowed at the marginally bound orbit, as on the CPU.
      if (r < captureRadius(rs, ${DEFAULT_PHYSICS_CONFIG.absorptionRadiusMul}.0)) {
        if (p.alive != 0.0) { took = i32(j); fell = p.vel; }
        p.alive = 0.0;
        eater = j;
      }
      accel += params.holes[j].w * gravity(1.0, horizon, max(r * r, 1e-6), params.soft) * d;
    }
    // Stars and planets, as on the CPU: a ball of even density, and gas that reaches it stays.
    for (var j = 0u; j < params.solidCount; j++) {
      let d = params.solids[j].xyz - params.solidMotion[j].xyz * back - p.pos;
      let radius2 = params.solidMotion[j].w * params.solidMotion[j].w;
      let r2 = dot(d, d);
      // A hole that already swallowed the parcel keeps it, as on the CPU.
      if (r2 < radius2 && p.alive != 0.0) { p.alive = 0.0; landed = i32(j); fell = p.vel; }
      let inv = inverseSqrt(max(r2, radius2) + params.soft);
      accel += params.solids[j].w * inv * inv * inv * d;
    }
    p.vel -= viscousPull(p.pos, p.vel, back, h).xyz;
    p.vel += h * accel;
    p.pos += h * p.vel;
  }
  let ring = params.feed > 1.5 && params.holeCount == 2u;
  if (ring && length((p.pos - centre()).xz) > ${RING_ESCAPE_RADIUS}.0 * params.span) {
    p.alive = 0.0;
  }
  if (took >= 0) {
    let units = abs(p.mass) / params.unit;
    let at = params.slots[took] * 5u;
    atomicAdd(&fallen[at], i32(round(units)));
    if (p.mass > 0.0) {
      atomicAdd(&fallen[at + 1], i32(round(units)));
      atomicAdd(&fallen[at + 2], i32(round(units * fell.x)));
      atomicAdd(&fallen[at + 3], i32(round(units * fell.y)));
      atomicAdd(&fallen[at + 4], i32(round(units * fell.z)));
    }
  }
  if (landed >= 0 && p.mass > 0.0) {
    let units = p.mass / params.unit;
    let at = ${SOLID_COUNTS}u + params.solidSlots[landed / 4][landed % 4] * 4u;
    atomicAdd(&fallen[at], i32(round(units)));
    atomicAdd(&fallen[at + 1u], i32(round(units * fell.x)));
    atomicAdd(&fallen[at + 2u], i32(round(units * fell.y)));
    atomicAdd(&fallen[at + 3u], i32(round(units * fell.z)));
  }
  // The jet's ring of a lone hole, 3 rs to 6 rs: mass times orbital speed, on the step read back.
  if (params.ring > 0.0 && params.holeCount == 1u && p.alive != 0.0) {
    let r = length(p.pos - params.holes[0].xyz);
    let inner = 3.0 * params.motion[0].w;
    if (r >= inner && r < 2.0 * inner) {
      let speed = orbitSpeed(params.holes[0].w, params.motion[0].w * (1.0 - params.newtonian), r);
      atomicAdd(&fallen[20], i32(round(abs(p.mass) / params.unit * speed)));
    }
  }
  // Gas on a star or planet comes back at the donor's rate only, as on the CPU.
  if (p.alive == 0.0 && landed < 0 && params.feed > 0.0) {
    let mass = -abs(p.mass);
    if (ring) { p = ringGas(id.x); } else { p = supplied(id.x, eater); }
    p.mass = mass;
    // A new parcel in this place: HEAT forgets what the place was (2, then 1 again).
    if (p.alive != 0.0) { p.alive = 2.0; }
  }
  parcels[id.x] = p;
}`;

/**
 * Compression heat (gasHeat.law.test.ts), the engine's law: each parcel follows the density around
 * it and keeps a temperature factor. thermal: density before, factor - 1, the shown factor - 1.
 * Each parcel adds its factor to the grid, for SMOOTH.
 */
export const HEAT = COMMON + HEATING + /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
@group(0) @binding(0) var<storage, read> field: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> parcels: array<Parcel>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read_write> thermal: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> heat: array<atomic<i32>>;
// G M over the distance cubed; inside a body the pull does not grow without end.
fn tide(at: vec3f, body: vec4f, radius: f32) -> f32 {
  let d = body.xyz - at;
  let d2 = max(dot(d, d), max(radius * radius, 1e-6));
  return body.w / (d2 * sqrt(d2));
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.parcels) { return; }
  let p = parcels[id.x];
  if (p.alive == 0.0) { return; }
  var t = thermal[id.x];
  if (p.alive == 2.0) {
    t = vec4f(0.0);
    parcels[id.x].alive = 1.0;
  }
  let local = p.pos - ORIGIN;
  let base = vec3i(floor(local));
  if (!inside(base)) { thermal[id.x] = vec4f(0.0); return; }
  let f = fract(local);
  var rho = 0.0;
  var own = 0.0;
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let w = select(1.0 - f, f, o == vec3i(1));
    let weight = w.x * w.y * w.z;
    rho += weight * field[nodeIndex(base + o)].w;
    own += weight * weight;
  }
  // The parcel's own share as its mean over all places in a cell, so a lone parcel does not flicker.
  rho += (8.0 / 27.0 - own) * params.norm;
  var pull = 0.0;
  for (var i = 0u; i < params.holeCount; i++) { pull = max(pull, tide(p.pos, params.holes[i], params.motion[i].w)); }
  for (var i = 0u; i < params.solidCount; i++) { pull = max(pull, tide(p.pos, params.solids[i], params.solidMotion[i].w)); }
  var ratio = 1.0;
  if (t.x > 0.0 && rho > 0.0) { ratio = rho / t.x; }
  let factor = compressionStep(1.0 + t.y, ratio, ${HEAT_EVERY}.0 * params.dt * coolingRate(pull));
  thermal[id.x] = vec4f(rho, factor - 1.0, t.z, 0.0);
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let w = select(1.0 - f, f, o == vec3i(1));
    let weight = w.x * w.y * w.z;
    let i = nodeIndex(base + o) * 2u;
    atomicAdd(&heat[i], i32(round(weight * (factor - 1.0) * ${HEAT_SCALE}.0)));
    atomicAdd(&heat[i + 1u], i32(round(weight * ${HEAT_SCALE}.0)));
  }
}`;

/** One parcel's own estimate is noisy, so the shown factor is the mean of the gas around it. */
export const SMOOTH = COMMON + /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
@group(0) @binding(0) var<storage, read> heat: array<i32>;
@group(0) @binding(1) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(2) var<storage, read_write> thermal: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&parcels)) { return; }
  let p = parcels[id.x];
  let local = p.pos - ORIGIN;
  let base = vec3i(floor(local));
  if (p.alive == 0.0 || !inside(base)) { return; }
  let f = fract(local);
  var sum = 0.0;
  var around = 0.0;
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let w = select(1.0 - f, f, o == vec3i(1));
    let weight = w.x * w.y * w.z;
    let i = nodeIndex(base + o) * 2u;
    sum += weight * f32(heat[i]);
    around += weight * f32(heat[i + 1u]);
  }
  if (around > 0.0) { thermal[id.x].z = sum / around; }
}`;

/**
 * Column mass of the disk in the grid of column.ts, by the same rule as columnMass there
 * (gasColumn.law.test.ts). Counted in units of the fallen gas.
 */
export const COLUMN = /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, mass: f32 }
struct Frame {
  origin: vec3f, radius: f32,
  across: vec3f, inner: f32,
  down: vec3f, height: f32,
  normal: vec3f, unit: f32,
  side: u32, parcels: u32,
}
@group(0) @binding(0) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(1) var<uniform> frame: Frame;
@group(0) @binding(2) var<storage, read_write> cells: array<atomic<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= frame.parcels) { return; }
  let p = parcels[id.x];
  if (p.alive == 0.0) { return; }
  let d = p.pos - frame.origin;
  let h = dot(d, frame.normal) / frame.height;
  let a = dot(d, frame.across);
  let b = dot(d, frame.down);
  let r2 = a * a + b * b;
  if (abs(h) >= 1.0 || r2 <= frame.inner * frame.inner || r2 >= frame.radius * frame.radius) { return; }
  let side = f32(frame.side);
  let at = (side - 1.0) / 2.0 + side / (2.0 * frame.radius) * vec2f(a, b);
  if (any(at < vec2f(0.0)) || any(at >= vec2f(side - 1.0))) { return; }
  let cell = vec2u(at);
  let part = fract(at);
  let m = abs(p.mass) * (1.0 - h * h) / frame.unit;
  for (var k = 0u; k < 4u; k++) {
    let o = vec2u(k & 1u, k >> 1u);
    let w = select(1.0 - part, part, o == vec2u(1u));
    atomicAdd(&cells[(cell.y + o.y) * frame.side + cell.x + o.x], u32(round(m * w.x * w.y)));
  }
}`;

/** The user's impulse, by the law of engine.applyImpulse (gasImpulse.law.test.ts). */
export const IMPULSE = /* wgsl */ `
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, pad: f32 }
struct Impulse {
  at: vec4f,                  // centre, radius
  direction: vec4f,           // unit direction, strength
  axis: vec4f,                // unit swirl axis, mode: 0 directional, 1 attract, 2 repel, 3 swirl
}
@group(0) @binding(0) var<storage, read_write> parcels: array<Parcel>;
@group(0) @binding(1) var<uniform> impulse: Impulse;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&parcels) || parcels[id.x].alive == 0.0) { return; }
  let out = parcels[id.x].pos - impulse.at.xyz;
  let d2 = dot(out, out);
  if (d2 >= impulse.at.w * impulse.at.w || d2 < 1e-8) { return; }
  let d = sqrt(d2);
  let falloff = 1.0 - d / max(impulse.at.w, 1e-4);
  var way = impulse.direction.xyz;
  if (impulse.axis.w > 2.5) {
    let turn = cross(impulse.axis.xyz, out);
    way = turn / max(length(turn), 1e-9);
  } else if (impulse.axis.w > 0.5) {
    way = out / d * select(-1.0, 1.0, impulse.axis.w > 1.5);
  }
  parcels[id.x].vel += way * impulse.direction.w * falloff * falloff;
}`;

/** Doppler factor of gas with velocity beta (in c), seen along `sight`, faded in by strength. */
export const SEEN_SHIFT = /* wgsl */ `
fn seenShift(beta: vec3f, sight: vec3f, strength: f32) -> f32 {
  let beta2 = min(dot(beta, beta), 0.45);
  let doppler = mix(1.0, sqrt(1.0 - beta2) / (1.0 - clamp(dot(beta, sight), -0.67, 0.67)), strength);
  return clamp(doppler, 0.6, 1.25);
}`;

/** Parcels as short streaks along their motion, summed in linear light. */
export const DRAW = /* wgsl */ `
const EXPOSURE = 0.18;
struct Parcel { pos: vec3f, alive: f32, vel: vec3f, pad: f32 }
struct View {
  viewProj: mat4x4f,
  camera: vec4f,              // position, hole count
  holes: array<vec4f, 4>,     // position, Schwarzschild radius
  size: vec4f,                // half width in NDC (x, y), brightness, aspect
  extra: vec4f,               // parcels per node, occluder count, disk temperature, Doppler strength
  occluders: array<vec4f, 8>, // shadows, stars, planets: position, radius
  slab: vec4f,                // lone hole: disk normal, outer radius of its ray-traced gas
  sheet: vec4f,               // its half height, how strongly it shows (0..1)
}
@group(0) @binding(0) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(1) var<uniform> view: View;
@group(0) @binding(2) var<storage, read> field: array<vec4f>;
@group(0) @binding(3) var<storage, read> thermal: array<vec4f>; // HEAT
struct Out { @builtin(position) at: vec4f, @location(0) uv: vec2f, @location(1) color: vec3f,
  @location(2) ray: vec3f, @location(3) @interpolate(flat) body: vec4f }

// Where a parcel appears: the null geodesic past each hole (Poutanen 2020, A&A 640 A24,
// eq. for cos alpha). It raises the far side of a disk over the shadow. The formula fails near
// alignment, so the weak-field point lens is a floor: the larger of the two is taken. Only
// the excess over the straight line is applied, so a hole with no mass moves nothing.
fn lensed(world: vec3f) -> vec3f {
  var result = world;
  for (var i = 0u; i < u32(view.camera.w); i++) {
    let toHole = view.holes[i].xyz - view.camera.xyz;
    let dl = length(toHole);
    let axis = toHole / max(dl, 1e-5);
    let rel = result - view.camera.xyz;
    let ds = dot(rel, axis);
    if (ds <= 0.0) { continue; }
    let perp = rel - axis * ds;
    let beta = length(perp);
    let rs = view.holes[i].w;
    let fromHole = result - view.holes[i].xyz;
    let r = max(length(fromHole), 1.5 * rs);
    let u = rs / r;
    // y = 1 - cos(psi), psi between the parcel and the viewer as seen from the hole.
    let y = clamp(1.0 + dot(fromHole, axis) / max(length(fromHole), 1e-5), 0.0, 1.98);
    let x = (1.0 - u) * y * (1.0 + u * u * y * y / 112.0
      - 2.7182818 * u * y / 100.0 * (log(1.0 - 0.5 * y) + 0.5 * y));
    let bent = r * sqrt(max(x * (2.0 - x), 0.0) / (1.0 - u));
    // Only the excess over the straight line bends, seen from the distance of the hole: with
    // no mass nothing moves, also past the clamp of y.
    var image = beta + (bent - r * sqrt(y * (2.0 - y))) * ds / dl;
    let dls = ds - dl;
    if (dls > 0.0) {
      let einstein2 = 2.0 * rs * dls * ds / dl;
      image = max(image, 0.5 * (beta + sqrt(beta * beta + 4.0 * einstein2)));
    }
    let outward = select(vec3f(0.0, 1.0, 0.0), perp / beta, beta > 1e-4);
    result = view.camera.xyz + axis * ds + outward * image;
  }
  return result;
}

// The shadows come first, one for each hole. A star or a planet behind them is seen shifted.
fn occluder(i: u32) -> vec3f {
  if (i < u32(view.camera.w)) { return view.occluders[i].xyz; }
  return lensed(view.occluders[i].xyz);
}

${SEEN_SHIFT}

@vertex fn vs(@builtin(vertex_index) k: u32, @builtin(instance_index) n: u32) -> Out {
  var out: Out;
  out.at = vec4f(2.0, 2.0, 0.5, 1.0);
  let p = parcels[n];
  if (p.alive == 0.0) { return out; }
  // The ray-traced disk already shows this gas: dimmed by the rule of the CPU dots (particles.glsl.ts).
  let fromHole = p.pos - view.holes[0].xyz;
  let height = dot(fromHole, view.slab.xyz);
  let radial = length(fromHole - view.slab.xyz * height);
  let beside = (1.0 - smoothstep(view.sheet.x, 2.0 * view.sheet.x, abs(height))) * step(radial, 1.25 * view.slab.w);
  let asDot = 1.0 - view.sheet.y * beside * (1.0 - 0.3 * smoothstep(0.55 * view.slab.w, view.slab.w, radial));
  if (view.sheet.y > 0.0 && asDot < 0.02) { return out; }
  let world = lensed(p.pos);
  // Hidden behind a horizon's shadow, a star or a planet.
  let ray = world - view.camera.xyz;
  for (var i = 0u; i < u32(view.extra.y); i++) {
    let centre = occluder(i) - view.camera.xyz;
    let t = dot(centre, ray) / max(dot(ray, ray), 1e-6);
    if (t > 0.0 && t < 1.0 && length(centre - ray * t) < view.occluders[i].w) { return out; }
  }
  let clip = view.viewProj * vec4f(world, 1.0);
  if (clip.w < 1.0) { return out; }
  let ahead = view.viewProj * vec4f(world + p.vel * 0.35, 1.0);
  let aspect = vec2f(view.size.w, 1.0);
  let flow = (ahead.xy / max(ahead.w, 1e-3) - clip.xy / clip.w) * aspect;
  let length2 = length(flow);
  let along = select(vec2f(1.0, 0.0), flow / length2, length2 > 1e-5);
  let across = vec2f(-along.y, along.x);
  let base = view.size.y * clamp(40.0 / clip.w, 0.6, 2.5);
  let node = clamp(vec3i(round(p.pos + vec3f(${GRID[0] / 2}, ${GRID[1] / 2}, ${GRID[2] / 2}))), vec3i(0),
    vec3i(${GRID[0] - 1}, ${GRID[1] - 1}, ${GRID[2] - 1}));
  let density = field[(node.x * ${GRID[1]} + node.y) * ${GRID[2]} + node.z].w;
  // SPH splat: support 2h, h = 1.2 (m/rho)^(1/2) (Price 2007), so neighbours overlap.
  // The disk is thinner than a grid cell, so the mass in a cell is its surface density.
  // The field counts mass as ${FULL} parcels would; h follows the parcels really there.
  let number = density * f32(arrayLength(&parcels)) / ${FULL}.0;
  let support = min(2.4 / sqrt(max(number, 1.0)), 1.5);
  let focal = length(vec3f(view.viewProj[0][1], view.viewProj[1][1], view.viewProj[2][1]));
  // Thin gas close to the camera: a point's half width stays under 2 % of the screen height.
  let width = max(base, min(support * focal / clip.w, 0.04));
  let reach = width + min(length2, 6.0 * width);
  // Hotter and brighter where it moves fast, near the holes.
  let shift = seenShift(p.vel / ${DEFAULT_PHYSICS_CONFIG.c}.0, normalize(view.camera.xyz - p.pos), view.extra.w);
  // Squeezed gas is hotter (HEAT). Gas that was not squeezed looks by its speed alone; the
  // offset 0.25 lets cold gas show the heat of a squeeze (set by eye).
  let moving = clamp((length(p.vel) - 0.5) / 2.2 * view.extra.z * shift, 0.0, 1.0);
  // A new parcel (2) has no heat yet: HEAT has not cleared what its place held.
  let squeeze = select(thermal[n].z, 0.0, p.alive == 2.0);
  let heat = clamp((moving + 0.25) * (1.0 + squeeze) - 0.25, 0.0, 1.0);
  let cool = mix(vec3f(0.75, 0.30, 0.12), vec3f(1.0, 0.62, 0.28), clamp(heat * 2.0, 0.0, 1.0));
  let color = mix(cool, vec3f(0.72, 0.82, 1.0), clamp(heat * 2.0 - 1.0, 0.0, 1.0));
  // Spread the parcel's light over its streak.
  // The colours are display (sRGB) values, and light adds in linear values (IEC 61966-2-1).
  // EXPOSURE is set by eye: thin gas shows and the lensed sky stays visible behind it.
  out.color = pow((color + 0.055) / 1.055, vec3f(2.4)) * view.size.z * EXPOSURE * (0.5 + heat) * (width / reach) * shift * shift * shift * select(1.0, asDot, view.sheet.y > 0.0);
  // A wider splat holds the same light.
  out.color *= base * base / (width * width);
  // Hot gas radiates with the square of its density.
  out.color *= clamp(sqrt(density / view.extra.x), 0.15, 2.5);
  // Gravitational redshift dims what is deep in a well.
  for (var i = 0u; i < u32(view.camera.w); i++) {
    let q = distance(p.pos, view.holes[i].xyz) / view.holes[i].w;
    out.color *= smoothstep(1.2, 4.0, q);
  }
  let corner = array<vec2f, 4>(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(1, 1))[k];
  let offset = (along * corner.x * reach + across * corner.y * width) / aspect;
  out.at = vec4f(clip.xy / clip.w + offset, 0.5, 1.0);
  out.uv = corner;
  // The sight line through this corner, at the depth of the parcel.
  let right = vec3f(view.viewProj[0][0], view.viewProj[1][0], view.viewProj[2][0]);
  let up = vec3f(view.viewProj[0][1], view.viewProj[1][1], view.viewProj[2][1]);
  out.ray = ray + (right * offset.x / dot(right, right) + up * offset.y / dot(up, up)) * clip.w;
  // The shadow, star or planet in front that this point reaches over the most.
  var most = 0.0;
  for (var i = 0u; i < u32(view.extra.y); i++) {
    let centre = occluder(i) - view.camera.xyz;
    let t = dot(centre, ray) / max(dot(ray, ray), 1e-6);
    // The point's world radius at the depth of the body, not of the parcel.
    let over = view.occluders[i].w + max(t, 0.0) * reach * clip.w / focal
      - length(centre - ray * max(t, 0.0));
    if (t < 1.0 && over > most) { most = over; out.body = vec4f(centre, view.occluders[i].w); }
  }
  return out;
}

@fragment fn fs(in: Out) -> @location(0) vec4f {
  let soft = max(0.0, 1.0 - dot(in.uv, in.uv));
  // The body is opaque: no light on the sight lines that meet it. Most points have no body.
  if (in.body.w > 0.0) {
    let t = dot(in.body.xyz, in.ray) / max(dot(in.ray, in.ray), 1e-6);
    if (t > 0.0 && t < 1.0 && distance(in.body.xyz, in.ray * t) < in.body.w) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  }
  return vec4f(in.color * soft * soft, 1.0);
}`;

/** Filmic roll-off so dense gas glows instead of clipping to flat white, then display encoding. */
export const TONEMAP = /* wgsl */ `
@group(0) @binding(0) var light: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) k: u32) -> @builtin(position) vec4f {
  return vec4f(array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[k], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = textureLoad(light, vec2i(at.xy), 0).rgb;
  let shown = 1.0 - exp(-2.0 * c);
  // The display decodes the canvas with the sRGB curve (IEC 61966-2-1): encode the light for it.
  let curve = 1.055 * pow(shown, vec3f(1.0 / 2.4)) - 0.055;
  return vec4f(select(curve, 12.92 * shown, shown <= vec3f(0.0031308)), 1.0);
}`;
