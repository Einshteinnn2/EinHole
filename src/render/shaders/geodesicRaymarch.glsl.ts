import { SKY_GLSL } from './sky.glsl.ts';
export const FULLSCREEN_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
out vec2 vUv;

void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Pass 1: Multi-BH Adaptive RK4 Geodesic Ray-Marcher (GLSL ES 3.00)
 * Outputs to WebGL2 MRT:
 *  - location 0: Linear HDR Radiance (RGBA16F)
 *  - location 1: Horizon depth, capture flag integrated disk opacity and stellar visibility
 */
/** How a photosphere shines, for the traced star and for a star drawn as a mesh. */
export const STAR_LIGHT_GLSL = /* glsl */ `// The surface has an exposure of its own, as through a camera's dark filter. This much light
// leaves the centre of a star at rest.
const float STAR_CENTRE = 0.85;
// The inverse of the tone curve and exposure of the last pass (postprocess.glsl.ts), so the
// screen shows the surface linearly: limb law and black body colour arrive unchanged.
vec3 beforeDisplayCurve(vec3 y) {
  vec3 p = 0.59 * y - 0.03, q = 2.51 - 2.43 * y;
  return (p + sqrt(p * p + 0.56 * q * y)) / (2.0 * q * 1.08);
}
// A stellar surface is far brighter than all around it, so it sits high on the response of a
// camera exposed for the scene: 1 - exp(-exposure). A star at rest is near white (0.91 on the
// screen before the pixel gamma), a receding one is dimmer but not grey, an approaching one
// brighter, and none clips. One curve for every star and scene. It takes the light before the
// limb darkens it, so the disc keeps its round shape.
vec3 starSurface(vec3 light, vec3 limb) {
  float peak = max(light.r, max(light.g, light.b));
  light *= 0.96 * (1.0 - exp(-3.0 * peak / STAR_CENTRE)) / max(peak, 1e-6);
  return beforeDisplayCurve(light * limb);
}
// A tide weakens gravity at the stretched tips and adds to it at the sides, and a surface is as
// hot as its gravity lets it be (von Zeipel; Lucy below about 7000 K). The tide is read from the
// engine's own stretch, cosTide is the angle from the tidal axis on the undeformed star.
float gravityDarkening(float cosTide, float stretch, float kelvin) {
  float gravity = 1.0 - 2.0 * (1.0 - 1.0 / stretch) * (1.5 * cosTide * cosTide - 0.5);
  // The law fails toward break-up, where it overstates how dark the weak side is (Espinosa Lara &
  // Rieutord 2011, doi 10.1051/0004-6361/201117252, for rotation). Below 0.3 it eases to a floor
  // with no kink: a hard clamp drew a flat dark cap with a rim on the tip.
  if (gravity < 0.3) gravity = 0.1 + 0.2 * exp((gravity - 0.3) / 0.2);
  return pow(gravity, kelvin > 7000.0 ? 0.25 : 0.08);
}

// One law for a star surface, traced or drawn as a mesh. g is the ratio of the frequency seen to
// the frequency sent (motion and gravity), zone the share of the temperature left by a tide.
// The peak of the beaming response is compressed, so a close approach keeps the disc's shape;
// a cooler zone radiates as the fourth power less. 1.3 / 1.4 at rest.
vec3 starColour(float kelvin, float g, float zone, vec3 limb) {
  float beam = g * g * g;
  float light = 1.3 * beam / (1.0 + 0.4 * beam);
  return starSurface(blackbodyRGB(kelvin * zone * g)
                     * (STAR_CENTRE * zone * zone * zone * zone * light * 1.4 / 1.3), limb);
}
// The Sun's limb in red, green and blue: blue darkens faster, so the edge turns orange. The
// quadratic coefficients follow procedural-planets (MIT) and are checked against Neckel & Labs.
vec3 limbDarkening(float mu) {
  float x = 1.0 - mu;
  return 1.0 - vec3(0.36, 0.47, 0.62) * x - vec3(0.24, 0.24, 0.20) * x * x;
}
`;

// Every star and planet is traced along the same bent rays as the sky behind it.
export const BODY_MAX = 16;

// A planet only reflects: disk and star light by Lambert's law, so day and night follow the
// sources and the night side is dark. Brightness is not dimmed with distance: a far planet
// would be black at this exposure. Needs blackbodyRGB.
export const PLANET_LIGHT_GLSL = /* glsl */ `uniform vec4 uLight[4];      // xyz = light source, w = its black body temperature (0 = off)
uniform vec4 uLightPower;
// Lambert's law: a surface element shows this part of what falls on it, from any direction.
float lambert(vec3 n, vec3 toLight) {
  return max(dot(n, toLight), 0.0);
}
vec3 planetColour(vec3 albedo, vec3 n, vec3 worldPos) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (uLight[i].w <= 0.0) continue;
    light += blackbodyRGB(uLight[i].w) * uLightPower[i] * lambert(n, normalize(uLight[i].xyz - worldPos));
  }
  return albedo * light * 1.25;
}
`;

export const GEODESIC_RAYMARCH_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;

uniform vec2 uResolution;
uniform vec3 uCamPos;
uniform mat3 uCamBasis; // columns: right, up, forward
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uLightSpeed;
uniform float uBhGM[4];
uniform highp sampler2D uDiskGas; // simulated column density, single hole only
// The stars and planets, filled from index 0; the first w = 0 ends the list.
uniform vec4 uStarPosRadius[${BODY_MAX}];
uniform vec4 uStarAxisStretch[${BODY_MAX}];
uniform vec4 uStarVelocityTemp[${BODY_MAX}];
uniform float uStarMap[${BODY_MAX}];   // 0 = a star, 1 or 2 = a planet with that surface map
uniform sampler2D uPlanetMap0;
uniform sampler2D uPlanetMap1;

// Up to 4 black holes simultaneously
uniform int uBhCount;
uniform vec4 uRingdown;              // swing of each horizon after a merger
uniform vec4 uBhPosRs[4];         // xyz = world position, w = Schwarzschild radius R_s
uniform vec4 uBhDiskNormalSpin[4]; // xyz = unit normal, w = visual spin (-1..1)
uniform vec4 uBhDiskParams[4];    // x = rInner, y = rOuter, z = baseTemp(K), w = flareEnergy

uniform vec4 uDiskThickness; // one per hole: its gas temperature sets its height
uniform float uDiskTempScale;
uniform float uDiskDensity;
uniform float uDopplerStrength;
uniform float uNebulaBrightness;
uniform float uStarBrightness;
uniform float uAudioTurbulence;
${SKY_GLSL}uniform sampler2D uNoise;  // tiling noise: coarse, medium, fine
uniform vec4 uFlash[3];    // xyz = direction on the wall, w = intensity
uniform float uJet[4];     // jet power of each hole, follows its accretion

const float ESCAPE_DIST = 50000.0;

// --- Fast deterministic hashes & 3D value noise / fBM ---
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);

  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);

  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);

  return mix(nxy0, nxy1, u.z);
}

float fbm3D(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3D(p);
    p = p * 2.04 + vec3(13.7, 7.1, 19.3);
    a *= 0.5;
  }
  return v;
}

// --- Physically based Blackbody temperature (Kelvin) to Linear RGB ---
vec3 blackbodyRGB(float tempK) {
  float t = clamp(tempK, 1000.0, 40000.0) / 100.0;
  float r, g, b;

  if (t <= 66.0) {
    r = 1.0;
    g = clamp((99.4708025861 * log(max(t, 1.0)) - 161.1195681661) / 255.0, 0.0, 1.0);
    if (t <= 19.0) {
      b = 0.0;
    } else {
      b = clamp((138.5177312231 * log(max(t - 10.0, 1.0)) - 305.0447927307) / 255.0, 0.0, 1.0);
    }
  } else {
    r = clamp((329.698727446 * pow(t - 60.0, -0.1332047592)) / 255.0, 0.0, 1.0);
    g = clamp((288.1221695283 * pow(t - 60.0, -0.0755148492)) / 255.0, 0.0, 1.0);
    b = 1.0;
  }
  // Convert approximate sRGB curve to linear HDR working space
  return pow(vec3(r, g, b), vec3(2.2));
}

// --- The sky: stars and galaxy from real data, see sky.glsl.ts ---
vec3 sampleSky(vec3 dir) {
  vec4 sky = skyTexel(dir);
  // With no black hole the gas is the subject: the sky steps back.
  float gain = uBhCount == 0 ? 0.5 : 1.0;
  // Now and then a region of the galaxy brightens, as clouds lit from inside.
  float lit = 1.0;
  for (int i = 0; i < 3; i++) lit += uFlash[i].w * pow(max(dot(dir, uFlash[i].xyz), 0.0), 18.0) * 4.0;
  // Contrast as a camera exposed for the disk would record it.
  vec3 stars = sky.rgb * (0.35 + 2.5 * sky.rgb) * uStarBrightness;
  vec3 glow = vec3(1.0, 0.93, 0.86) * sky.a * sky.a * lit * uNebulaBrightness * 0.25;
  return (stars + glow) * gain;
}

// Quadrupole ringdown: the horizon stretches along one axis, then the other.
float horizon(int i, vec3 rel) {
  // Normalised by the full radius, so the swing fades out toward the poles.
  return uBhPosRs[i].w * (1.0 + uRingdown[i] * (rel.x * rel.x - rel.z * rel.z) / max(dot(rel, rel), 1e-6));
}

// --- Schwarzschild acceleration, superposed approximately for multiple holes ---
// a_photon = sum_i [ -1.5 * Rs_i * h_i^2 * r_i / |r_i|^5 ], h_i = |r_i x v|
vec3 photonAcceleration(vec3 pos, vec3 velDir) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    vec3 rVec = pos - uBhPosRs[i].xyz;
    float rs = horizon(i, rVec);
    float r2 = dot(rVec, rVec);
    float invR = inversesqrt(max(r2, 1e-6));
    float invR5 = invR * invR * invR * invR * invR;
    vec3 L = cross(rVec, velDir);
    float h2 = dot(L, L);
    acc += (-1.5 * rs * h2 * invR5) * rVec;
  }
  return acc;
}

// Orbiting gas. Two short-lived copies overlap so differential rotation
// cannot wind the filaments without limit. omega = sqrt(GM/r^3).
// texels: noise texels one screen pixel covers, per unit of log radius.
float gasPatch(float phi, float R, float cycle, float offset, float spinDir, float texels) {
  float age = 32.0 * fract(cycle + offset);
  float birth = floor(cycle + offset);
  float turn = (phi - spinDir * age * inversesqrt(2.0 * R * R * R)) / 6.2831853;
  float lr = log(R + age * (0.045 / sqrt(R)));
  vec2 seed = vec2(0.37, 0.61) * birth + offset;
  // Few repeats around the orbit and many across it: long thin streaks.
  float coarse = textureLod(uNoise, vec2(turn + lr * 0.55, lr * 0.9) + seed, log2(max(1.0, texels))).r;
  float fine = textureLod(uNoise, vec2(turn * 2.0 - lr * 0.35, lr * 1.9 + coarse * 0.22) + seed, log2(max(1.0, texels * 1.9))).g;
  float thin = textureLod(uNoise, vec2(turn * 5.0 + fine * 0.1, lr * 4.6 + fine * 0.18) + seed, log2(max(1.0, texels * 4.6))).b;
  float hair = textureLod(uNoise, vec2(turn * 7.0 + thin * 0.08, lr * 7.5 + fine * 0.3) + seed, log2(max(1.0, texels * 7.5))).b;
  float turbulent = 1.0 + uAudioTurbulence;
  return 0.5 + (0.40 * (coarse - 0.5) + 0.55 * (fine - 0.5) + 0.70 * (thin - 0.5) + 0.35 * (hair - 0.5)) * turbulent;
}

// Integral from -1 to x of the normalized profile 15/16 (1 - x²)².
float column(float x) {
  float x2 = x * x;
  return 0.5 + x * (0.9375 + x2 * (-0.625 + 0.1875 * x2));
}

// Convert the Euclidean tangent back to the local static observer's sky.
vec3 localDirection(vec3 rayDir, vec3 radial, float lapse) {
  return normalize(rayDir * lapse + radial * dot(rayDir, radial) * (1.0 - lapse));
}

// Integrate the vertical profile across each ray segment. Evaluate color
// and density at the centroid of the sampled column, including grazing rays.
void sampleAccretionDisk(
  int bhIdx,
  vec3 startPos,
  vec3 segment,
  float cameraLapse,
  inout vec3 accumLight,
  inout float transmittance
) {
  float rs = uBhPosRs[bhIdx].w;
  vec3 normal = uBhDiskNormalSpin[bhIdx].xyz;
  vec4 disk = uBhDiskParams[bhIdx];
  vec3 rel = startPos - uBhPosRs[bhIdx].xyz;
  float h0 = dot(rel, normal);
  float dh = dot(segment, normal);
  float nearPlane = abs(h0 + 0.5 * dh) - 0.5 * abs(dh);
  if (nearPlane > rs * 0.85 * uDiskThickness[bhIdx] || disk.y <= disk.x) return;

  float t = abs(dh) > 1e-5 ? clamp(-h0 / dh, 0.0, 1.0) : 0.5;
  float radial = smoothstep(disk.x, disk.y, length(rel + segment * t));
  float H = rs * (0.215 + 0.635 * radial) * uDiskThickness[bhIdx];
  if (nearPlane >= H) return;
  float x0 = clamp(h0 / H, -1.0, 1.0);
  float x1 = clamp((h0 + dh) / H, -1.0, 1.0);
  float mid = 0.5 * (x0 + x1);
  float weight = 1.0 - mid * mid;
  float density = weight * weight;
  t = 0.5;
  if (abs(dh) > 0.025 * H) {
    float mass = column(x1) - column(x0);
    density = (16.0 / 15.0) * mass * H / dh;
    if (density < 1e-5) return;
    float a = 1.0 - x0 * x0;
    float b = 1.0 - x1 * x1;
    float meanHeight = (5.0 / 32.0) * (a * a * a - b * b * b) / mass;
    t = clamp((meanHeight * H - h0) / dh, 0.0, 1.0);
  }
  rel += t * segment;
  vec3 planar = rel - normal * dot(rel, normal);
  float r = length(planar);
  if (r <= disk.x || r >= disk.y || r <= rs) return;

  vec3 refAxis = abs(normal.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  vec3 t1 = normalize(cross(refAxis, normal));
  vec3 t2 = cross(normal, t1);
  float phi = atan(dot(planar, t2), dot(planar, t1));
  float spinDir = uBhDiskNormalSpin[bhIdx].w >= 0.0 ? 1.0 : -1.0;
  float R = r / rs;
  float cycle = uTime * sqrt(2.0 * uBhGM[bhIdx] / (rs * rs * rs)) / 32.0;
  float pixel = length(startPos + t * segment - uCamPos) * 2.0 * uTanHalfFov / uResolution.y;
  float texels = 256.0 * pixel / r / sqrt(max(0.1, abs(dot(normalize(segment), normal))));
  float gas = mix(gasPatch(phi, R, cycle, 0.0, spinDir, texels),
                  gasPatch(phi, R, cycle, 0.5, spinDir, texels),
                  smoothstep(0.0, 0.5, abs(fract(cycle) - 0.5)));
  float taper = smoothstep(disk.x, disk.x + 0.6 * rs, r)
              * (1.0 - smoothstep(0.55 * disk.y, disk.y, r));
  // Sample the simulated column in disk coordinates. The procedural
  // patches only supply unresolved structure in the projected gas.
  float clumping = 0.0;
  if (uBhCount == 1) {
    vec2 uv = 0.5 + vec2(dot(planar, t1), dot(planar, t2)) / (2.0 * disk.y);
    clumping = textureLod(uDiskGas, uv, 0.0).r - 0.5;
  }
  float filament = smoothstep(0.24, 0.78, gas);
  float opticalDepth = density * taper * uDiskDensity * length(segment) / rs
                     * exp2(2.4 * (filament - 0.40) + 2.2 * clumping);
  float alpha = 1.0 - exp(-opticalDepth);
  if (alpha < 1e-5) return;

  vec3 tangent = cross(normal, planar / r) * spinDir;
  float beta = min(0.68, sqrt(0.5 / (R - 1.0)));
  float lapse = sqrt(1.0 - 1.0 / R);
  vec3 direction = localDirection(segment, normalize(rel), lapse);
  float doppler = sqrt(1.0 - beta * beta) / (1.0 + beta * dot(tangent, direction));
  float g = mix(1.0, doppler * lapse / cameraLapse, uDopplerStrength);
  float q = disk.x / r;
  // Flares heat the inner flow, leaving the cooler outskirts dim.
  float flare = disk.w * q * q;
  float heat = pow(q, 0.62) * (0.80 + 0.45 * filament + 0.055 * flare);
  float kelvin = disk.z * uDiskTempScale * heat * g * 0.86;
  vec3 color = blackbodyRGB(kelvin);
  float beam = g * g * g;
  beam /= 1.0 + 0.22 * beam;
  float light = 2.7 * q * sqrt(q) * beam * (0.55 + 1.2 * filament * filament + 0.14 * flare);
  accumLight += transmittance * color * light * alpha;
  transmittance *= 1.0 - alpha;
}

// Map the volume-preserving tidal ellipsoid to a sphere. Applying this
// symmetric inverse twice to a surface offset gives the world normal.
vec3 inverseTide(int k, vec3 v) {
  vec3 axis = uStarAxisStretch[k].xyz;
  float stretch = uStarAxisStretch[k].w;
  float lateral = sqrt(stretch);
  return v * lateral + axis * dot(axis, v) * (1.0 / stretch - lateral);
}

// First intersection as a fraction of this curved ray's short chord.
// Projecting to the closest point avoids subtracting large squared lengths.
// The silhouette nearest to the ray, in view angle, is kept to smooth its edge.
float starMiss;  // closest approach of the bent ray to that body, in its radii
float starGap;   // the same as an angle from the camera
int starBody;    // which body
vec3 starPoint;  // the ray there
vec3 starDir;    // and its direction
vec3 starFront;  // light gathered in front of that point
float starClear; // and what is left to see through there

// Farther from the centre than this, a ray neither hits body k nor passes within two pixels of it.
float bodyReach(int k, vec3 at) {
  float pixel = 2.0 * uTanHalfFov / uResolution.y;
  return uStarPosRadius[k].w * max(uStarAxisStretch[k].w, 1.0) + 2.0 * pixel * length(at - uCamPos);
}

float starIntersection(int k, vec3 pos, vec3 segment) {
  vec3 from = pos - uStarPosRadius[k].xyz;
  float near = bodyReach(k, pos) + 1.5 * length(segment);
  if (dot(from, from) > near * near) return 2.0;
  vec3 p = inverseTide(k, pos - uStarPosRadius[k].xyz);
  vec3 v = inverseTide(k, segment);
  float a = dot(v, v);
  float closest = -dot(p, v) / a;
  vec3 nearest = p + clamp(closest, 0.0, 1.0) * v;
  float radius = uStarPosRadius[k].w;
  float radius2 = radius * radius;
  // Only what lies ahead counts: looking away from the body, the camera is not an approach.
  if (closest > 0.0) {
    vec3 point = pos + clamp(closest, 0.0, 1.0) * segment;
    float miss = length(nearest) / radius;
    float gap = (miss - 1.0) * radius / max(length(point - uCamPos), radius);
    if (k == starBody ? miss < starMiss : gap < starGap) {
      starBody = k;
      starMiss = miss;
      starGap = gap;
      starPoint = point;
      starDir = normalize(segment);
    }
  }
  if (dot(nearest, nearest) > radius2) return 2.0;
  vec3 offset = p + closest * v;
  return max(0.0, closest - sqrt(max(0.0, radius2 - dot(offset, offset)) / a));
}

${STAR_LIGHT_GLSL}
float starPeak;  // brightest channel of the last surface point
float starMark;  // light of the star surface in this pixel, for the glare

${PLANET_LIGHT_GLSL}
// Gravitational time dilation at a point; the potentials of several holes add.
float lapseAt(vec3 p) {
  float sink = 0.0;
  for (int i = 0; i < 4; ++i) {
    if (i >= uBhCount) break;
    sink += uBhPosRs[i].w / max(length(p - uBhPosRs[i].xyz), 1e-4);
  }
  return sqrt(max(1e-7, 1.0 - sink));
}

vec3 photosphere(int k, vec3 pos, vec3 rayDir) {
  vec3 material = inverseTide(k, pos - uStarPosRadius[k].xyz) / uStarPosRadius[k].w;
  vec3 normal = inverseTide(k, material);
  normal /= max(length(normal), 1e-6);
  float lapse = lapseAt(pos);
  // One hole: the ray's derivative is turned into the direction a static observer measures.
  vec3 localDir = uBhCount == 1 ? localDirection(rayDir, normalize(pos - uBhPosRs[0].xyz), lapse)
    : normalize(rayDir);
  float mu = clamp(dot(normal, -localDir), 0.0, 1.0);
  vec3 limb = limbDarkening(mu);
  vec4 velocityTemp = uStarVelocityTemp[k];
  // The simulation supplies a Newtonian velocity. Bound its use as an
  // approximate local velocity near the horizon to keep the shift finite.
  vec3 beta = velocityTemp.xyz / max(uLightSpeed, 1e-5);
  beta /= max(1.0, length(beta) / 0.95);
  float shift = sqrt(1.0 - dot(beta, beta)) / (1.0 + dot(localDir, beta));
  float g = mix(1.0, lapse * shift / lapseAt(uCamPos), uDopplerStrength);
  // Granules are far below a pixel: no grain. The limb law already holds the colour of the
  // shallower, cooler layer seen at the edge.
  float zone = gravityDarkening(dot(uStarAxisStretch[k].xyz, normalize(material)), uStarAxisStretch[k].w,
                                velocityTemp.w);
  // The glare comes from the bloom pass.
  vec3 colour = starColour(velocityTemp.w, g, zone, limb);
  starPeak = max(colour.r, max(colour.g, colour.b));
  return colour;
}

// The light of body k where the ray meets it.
vec3 bodyLight(int k, vec3 pos, vec3 rayDir) {
  if (uStarMap[k] < 0.5) return photosphere(k, pos, rayDir);
  vec3 material = normalize(inverseTide(k, pos - uStarPosRadius[k].xyz));
  // The coordinates of three.js SphereGeometry, and the map level that fits one pixel.
  vec2 uv = vec2(fract(atan(material.z, -material.x) / 6.2831853), 1.0 - acos(clamp(material.y, -1.0, 1.0)) / 3.1415927);
  float texels = 2.0 * uTanHalfFov / uResolution.y * length(pos - uCamPos) / uStarPosRadius[k].w / 6.2831853;
  vec3 albedo = uStarMap[k] < 1.5
    ? textureLod(uPlanetMap0, uv, log2(max(1.0, texels * float(textureSize(uPlanetMap0, 0).x)))).rgb
    : textureLod(uPlanetMap1, uv, log2(max(1.0, texels * float(textureSize(uPlanetMap1, 0).x)))).rgb;
  starPeak = 0.0;
  return planetColour(albedo, normalize(inverseTide(k, material)), pos);
}

// Polar jets. Magnetic fields fling a share of the accreting plasma out at
// 0.9 c. The column is parabolic (width ~ z^0.57, as measured in M87) and
// relativistic beaming brightens the near side.
// Integrated analytically at the closest approach of the view ray to the axis.
vec3 jetLight(vec3 rayDir, float horizonDist, float transmittance) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    vec3 n = uBhDiskNormalSpin[i].xyz;
    float rs = uBhPosRs[i].w;
    vec3 w0 = uCamPos - uBhPosRs[i].xyz;
    float b = dot(rayDir, n);
    float d = dot(rayDir, w0);
    float e = dot(n, w0);
    float denom = max(1.0 - b * b, 0.02);
    float s = (b * e - d) / denom;
    float z = (e - b * d) / denom;
    float az = abs(z) / rs;
    if (s >= horizonDist || az < 1.2 || az > 70.0) continue;
    float side = sign(z);
    float grow = pow(az, 0.57);
    float width = 0.22 * rs * grow;
    // Only the gas in front of the camera shines. A ray that runs along the column has its closest
    // point behind the camera and still crosses a part of it, so the share fades, with no edge.
    float seen = smoothstep(-1.0, 1.0, s * sqrt(denom) / width);
    if (seen <= 0.0) continue;
    float lateral = dot(w0 + s * rayDir - z * n, normalize(cross(n, rayDir) + 1e-6));
    // The twisted field makes the column wander a little.
    float q = (lateral - 0.12 * width * sin(az * 0.55 - uTime * 0.7 + side * 1.7)) / width;
    if (abs(q) > 3.0) continue;
    float delta = 0.436 / (1.0 - 0.9 * dot(n * side, -rayDir));
    float beam = pow(delta, 1.2);
    beam /= 1.0 + 0.3 * beam;
    float column = (0.75 * exp(-3.0 * q * q) + 0.25 * exp(-0.7 * q * q))
                 / ((0.5 * grow + 0.6) * max(sqrt(denom), 0.25));
    float fade = smoothstep(1.2, 5.0, az) * exp(-az / 24.0);
    vec3 color = mix(vec3(0.80, 0.90, 1.0), vec3(0.16, 0.36, 1.0), smoothstep(2.0, 20.0, az));
    vec3 glow = color * column * fade * beam * uJet[i] * seen * 0.3;
    // Gas in the disk plane dims what lies beyond it.
    float plane = abs(b) > 1e-4 ? -e / b : -1.0;
    if (plane > 0.0 && s > plane) glow *= mix(1.0, transmittance, 0.85);
    light += glow;
  }
  return light;
}

void main() {
  // Construct primary world-space ray from camera
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 centreDir = normalize(
    uCamBasis[2] +
    uCamBasis[0] * (ndc.x * uAspect * uTanHalfFov) +
    uCamBasis[1] * (ndc.y * uTanHalfFov)
  );

  // At the critical curve the ray winds round the hole, and the disk images it
  // meets are far smaller than a pixel. There, and only there, trace several
  // rays across the pixel and average their light.
  float pixelAngle = 2.0 * uTanHalfFov / uResolution.y;
  vec3 across = vec3(0.0);
  int samples = 1;
  for (int i = 0; i < 4; ++i) {
    if (i >= uBhCount) break;
    vec3 toHole = uBhPosRs[i].xyz - uCamPos;
    float dist = length(toHole);
    vec3 radial = toHole / dist;
    float rs = uBhPosRs[i].w;
    if (dot(centreDir, radial) <= 0.0 || dist <= 1.5 * rs) continue;
    float critical = 2.598 * rs * sqrt(1.0 - rs / dist) / dist;
    // About a pixel either side. With several holes the marched critical curve is up
    // to 12% larger than the one-hole formula (shadow.law.test.ts), so reach out to it.
    float miss = length(cross(radial, centreDir));
    float reach = 1.2 * pixelAngle * sqrt(max(0.0, 1.0 - critical * critical));
    if (miss > critical - reach && miss < critical * (uBhCount > 1 ? 1.12 : 1.0) + reach) {
      samples = 5;
      across = normalize(centreDir - radial * dot(centreDir, radial));
    }
  }

  vec3 rayDir = centreDir;
  vec3 pos = uCamPos;
  vec3 vel;
  vec3 accumLight;
  float transmittance;
  float horizonDist;
  bool captured;
  bool escaped;
  bool traceStar = uStarPosRadius[0].w > 0.0;
  bool starVisible;
  int struck = 0;
  float cameraLapse = 1.0;

  if (uBhCount == 1 && length(uCamPos - uBhPosRs[0].xyz) <= uBhPosRs[0].w) {
    outColor = vec4(0, 0, 0, 1);
    outDepth = vec4(0, 1, 0, 0);
    return;
  }

  // The centre ray runs last: its end state gives the sky and the depth.
  vec3 lightSum = vec3(0.0);
  for (int sampleIdx = samples - 1; sampleIdx >= 0; --sampleIdx) {
  // Five rays evenly across the pixel, -2/5 .. 2/5; index 0 is the centre one.
  float offset = sampleIdx == 0 ? 0.0 : float(sampleIdx <= 2 ? sampleIdx - 3 : sampleIdx - 2) / 5.0;
  rayDir = samples == 1 ? centreDir : normalize(centreDir + across * offset * pixelAngle);
  pos = uCamPos;
  vel = rayDir;
  accumLight = vec3(0.0);
  transmittance = 1.0;
  horizonDist = ESCAPE_DIST;
  captured = false;
  escaped = uBhCount == 0;
  starVisible = false;
  starMiss = 1e4;
  starGap = 1e9;
  starBody = 0;
  starPoint = vec3(0.0);
  starDir = rayDir;
  starFront = vec3(0.0);
  starClear = 1.0;
  starPeak = 0.0;
  starMark = 0.0;

  // A static observer measures the local direction. Convert it to spatial
  // derivatives with respect to the affine parameter at unit energy.
  if (uBhCount == 1) {
    vec3 rel = uCamPos - uBhPosRs[0].xyz;
    float d = length(rel);
    float rs = uBhPosRs[0].w;
    cameraLapse = sqrt(max(1e-7, 1.0 - rs / d));
    vec3 radial = rel / d;
    float cosine = dot(rayDir, radial);
    vec3 transverse = (rayDir - radial * cosine) / cameraLapse;
    vel = radial * cosine + transverse;
    // The critical impact parameter is 3 sqrt(3) Rs / 2. Inside the
    // photon sphere only the outward escape cone reaches the sky.
    bool inCone = dot(transverse, transverse) * d * d < 6.75 * rs * rs;
    captured = d > 1.5 * rs ? cosine < 0.0 && inCone : cosine <= 0.0 || !inCone;
    // Matter stays visible up to the near side of the horizon, or up to the
    // hole's plane for rays that wrap around it first.
    if (captured) horizonDist = max(d - rs, -d * cosine - sqrt(max(0.0, rs * rs - d * d * (1.0 - cosine * cosine))));
  }

  for (int stepIdx = 0; stepIdx < 192; ++stepIdx) {
    float hStep = 1e6;
    bool atHorizon = false;
    bool outgoing = true;
    for (int i = 0; i < 4; ++i) {
      if (i >= uBhCount) break;
      vec3 rel = pos - uBhPosRs[i].xyz;
      float rs = horizon(i, rel);
      float d = length(rel);
      if (d <= rs) {
        atHorizon = true;
        if (uBhCount > 1) {
          captured = true;
          horizonDist = length(pos - uCamPos);
        }
        break;
      }
      float outer = uBhDiskParams[i].y;
      if (dot(rel, vel) <= 0.0 || d < max(30.0 * rs, 1.2 * outer)) outgoing = false;
      // Resolve lateral structure close to emitting gas. Away from it
      // the integration step grows with distance, including for tiny holes.
      float stepSize = 0.05 * rs + 0.13 * (d - rs);
      if (d < 1.35 * outer) {
        float height = abs(dot(rel, uBhDiskNormalSpin[i].xyz));
        float gap = max(height - 0.85 * rs * uDiskThickness[i], d - outer * 1.1);
        stepSize = min(stepSize, 0.38 * rs + max(gap, 0.0) * 0.7);
      }
      hStep = min(hStep, stepSize);
    }
    if (atHorizon) break;
    if (outgoing && traceStar) {
      // One hole: go on until the ray is past every body. More holes: go on only towards a body
      // that the ray can still reach; they can turn it by less than the sum of 3 rs / distance.
      vec3 dir = normalize(vel);
      float bend = 0.0;
      for (int i = 0; i < 4; ++i) {
        if (i >= uBhCount) break;
        bend += 3.0 * uBhPosRs[i].w / length(pos - uBhPosRs[i].xyz);
      }
      for (int k = 0; k < ${BODY_MAX}; ++k) {
        if (uStarPosRadius[k].w <= 0.0) break;
        vec3 to = uStarPosRadius[k].xyz - pos;
        float ahead = dot(to, dir);
        if (ahead > 0.0 && (uBhCount == 1 || length(to - ahead * dir) < bodyReach(k, uStarPosRadius[k].xyz) + bend * ahead)) outgoing = false;
      }
    }
    if (uBhCount == 1 && !traceStar && transmittance < 0.01) break;
    if (captured && !traceStar && length(pos - uBhPosRs[0].xyz) < uBhDiskParams[0].x) break;
    if (outgoing) {
      escaped = !captured;
      break;
    }

    // Preserve angular momentum in the isolated Schwarzschild problem.
    // Multiple holes use approximate superposition with unit speed reset.
    hStep /= max(1.0, length(vel));
    vec3 k1 = photonAcceleration(pos, vel);
    vec3 v2 = vel + 0.5 * hStep * k1;
    vec3 k2 = photonAcceleration(pos + 0.5 * hStep * vel, v2);
    vec3 v3 = vel + 0.5 * hStep * k2;
    vec3 k3 = photonAcceleration(pos + 0.5 * hStep * v2, v3);
    vec3 v4 = vel + hStep * k3;
    vec3 k4 = photonAcceleration(pos + hStep * v3, v4);
    vec3 segment = (hStep / 6.0) * (vel + 2.0 * v2 + 2.0 * v3 + v4);
    vel += (hStep / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
    if (uBhCount > 1) vel = normalize(vel);

    float gapBefore = starGap;
    float surface = 2.0;
    for (int k = 0; traceStar && k < ${BODY_MAX}; ++k) {
      if (uStarPosRadius[k].w <= 0.0) break;
      float at = starIntersection(k, pos, segment);
      if (at < surface) {
        surface = at;
        struck = k;
      }
    }
    if (starGap != gapBefore) {
      starFront = accumLight;
      starClear = transmittance;
    }
    bool hitStar = surface <= 1.0;
    if (hitStar) segment *= surface;
    if (transmittance > 0.001 && uDiskDensity > 0.0 && surface > 0.0) {
      for (int i = 0; i < 4; ++i) {
        if (i >= uBhCount) break;
        sampleAccretionDisk(i, pos, segment, cameraLapse, accumLight, transmittance);
      }
    }
    pos += segment;
    if (hitStar) {
      if (length(pos - uBhPosRs[0].xyz) > uBhPosRs[0].w && transmittance > 0.001) {
        accumLight += transmittance * bodyLight(struck, pos, v3);
        starMark = transmittance * starPeak;
        horizonDist = length(pos - uCamPos);
        starVisible = true;
      }
      break;
    }
  }
  lightSum += accumLight;
  }
  accumLight = lightSum / float(samples);

  // Integration stops some 30 rs out, but gravity does not: add the bend of the rest of the path,
  // 1.5 rs h^2 / r^5 integrated from here to infinity along the ray. Without it the bend was half
  // beyond that distance, and a round edge showed in the sky.
  vec3 skyDir = normalize(vel);
  for (int i = 0; i < 4; ++i) {
    if (i >= uBhCount) break;
    vec3 rel = pos - uBhPosRs[i].xyz;
    float along = dot(rel, skyDir);
    vec3 perp = rel - skyDir * along;
    float b = length(perp);
    if (b < 1e-4) continue;
    float c = along / length(rel);
    skyDir = normalize(skyDir - perp / b * (1.5 * uBhPosRs[i].w / b * (2.0 / 3.0 - c + c * c * c / 3.0)));
  }

  // No emissive shell. An unresolved ray also receives no background.
  // Sampled outside the branch so the sky maps keep valid mip derivatives.
  vec3 sky = sampleSky(skyDir);
  if (escaped) accumLight += transmittance * sky;
  // The pixel the silhouette crosses is covered in part: blend in the limb. Nothing else is
  // drawn around a star, whose corona is far too faint to be seen beside the photosphere.
  // One pixel there, in the star's own radii: the long sides of a stretched star set the scale.
  // How fast the miss distance grows per pixel there: a stretched star is blunt at the flanks, sharp at the tips.
  vec3 edgeNormal = normalize(inverseTide(starBody, inverseTide(starBody, starPoint - uStarPosRadius[starBody].xyz)));
  float edgeWidth = pixelAngle * length(starPoint - uCamPos) * length(inverseTide(starBody, edgeNormal)) / uStarPosRadius[starBody].w;
  // Share of this pixel that the star fills, half at the silhouette: light drawn later,
  // behind the star, is hidden by that share and not by whole pixels.
  float starCover = traceStar ? clamp(0.5 - (starMiss - 1.0) / edgeWidth, 0.0, 1.0) : 0.0;
  if (starCover > 0.0 && !starVisible) horizonDist = min(horizonDist, length(starPoint - uCamPos));
  if (traceStar && !starVisible && starMiss > 1.0 && starMiss < 1.0 + edgeWidth) {
    float cover = 1.0 - (starMiss - 1.0) / edgeWidth;
    // The covered part looks as a hit does: what lies in front, then the photosphere.
    accumLight = mix(accumLight, starFront + starClear * bodyLight(starBody, starPoint, starDir), cover);
    starMark = cover * starClear * starPeak;
  }
  accumLight += jetLight(rayDir, horizonDist, transmittance);
  // Alpha above 1 is the star surface's light in this pixel, for the glare (postprocess.glsl.ts).
  outColor = vec4(max(accumLight, vec3(0.0)), 1.0);
  outColor.a += starMark;
  // .b names the body in this pixel, for a click: its index plus one.
  float hit = starVisible ? float(struck + 1) : starCover > 0.5 ? float(starBody + 1) : 0.0;
  outDepth = vec4(horizonDist, captured ? 1.0 : 0.0, hit, starCover);
}
`;
