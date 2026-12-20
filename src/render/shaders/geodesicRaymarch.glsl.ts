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
 *  - location 1: Linear distance to event horizon (R32F / RGBA16F; 1e6 if escaped)
 */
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

// Up to 4 black holes simultaneously
uniform int uBhCount;
uniform vec4 uBhPosRs[4];         // xyz = world position, w = Schwarzschild radius R_s
uniform vec4 uBhDiskNormalSpin[4]; // xyz = unit normal, w = visual spin (-1..1)
uniform vec4 uBhDiskParams[4];    // x = rInner, y = rOuter, z = baseTemp(K), w = flareEnergy

uniform float uDiskThickness;
uniform float uDiskTempScale;
uniform float uDiskDensity;
uniform float uDopplerStrength;
uniform float uNebulaBrightness;
uniform float uStarBrightness;
uniform float uAudioCorona;
uniform float uAudioTurbulence;

const float PI = 3.14159265359;
const float ESCAPE_DIST = 50000.0;

// --- Fast deterministic hashes & 3D value noise / fBM ---
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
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

// --- Procedural Deep-Space Starfield & Galactic Dust ---
vec3 sampleStarfield(vec3 dir) {
  vec3 col = vec3(0.0);

  // Galactic plane coordinate (tilted slightly for dramatic lensing arcs)
  vec3 galUp = normalize(vec3(0.24, 0.88, -0.41));
  float galLat = dot(dir, galUp);
  float band = exp(-galLat * galLat * 11.5);

  if (uNebulaBrightness > 0.001) {
    float n1 = fbm3D(dir * 3.8 + vec3(1.2, 2.4, 0.7));
    float n2 = fbm3D(dir * 9.5 - vec3(4.1, 1.3, 2.8));
    float dust = smoothstep(0.38, 0.72, n2);

    vec3 warmCore = vec3(0.16, 0.10, 0.065) * pow(n1, 1.6);
    vec3 coolArm = vec3(0.045, 0.075, 0.145) * pow(n2, 1.3);
    vec3 nebula = (warmCore * 1.15 + coolArm) * band * (1.0 - 0.55 * dust);

    // Subtle deep-space background nebula away from galactic band
    float halo = pow(fbm3D(dir * 2.2 + vec3(5.0)), 2.2);
    nebula += vec3(0.014, 0.018, 0.032) * halo;

    col += nebula * uNebulaBrightness;
  }

  // Multi-scale crisp pinpoint stars on 3D direction grid
  if (uStarBrightness > 0.001) {
    for (int layer = 0; layer < 2; layer++) {
      float scale = (layer == 0) ? 145.0 : 285.0;
      vec3 p = dir * scale;
      vec3 cell = floor(p);
      vec3 local = fract(p) - 0.5;
      vec3 rnd = hash33(cell + float(layer) * 71.3);

      // Sparsity threshold (higher density near galactic plane)
      float thresh = (layer == 0) ? (0.985 - 0.012 * band) : (0.990 - 0.010 * band);
      if (rnd.x > thresh) {
        vec3 starOffset = (rnd - 0.5) * 0.72;
        float d = length(local - starOffset);
        float size = (layer == 0) ? 0.075 : 0.055;
        float core = exp(-(d * d) / (size * size));
        float mag = pow((rnd.x - thresh) / (1.0 - thresh), 2.2);
        // Spectral temperature 2900K (M-dwarf) to 19000K (B-star)
        float starTemp = mix(2900.0, 19000.0, pow(rnd.y, 1.6));
        vec3 starColor = blackbodyRGB(starTemp);
        col += starColor * core * (0.45 + 3.2 * mag) * uStarBrightness;
      }
    }
  }

  return col;
}

// --- Exact Schwarzschild Multi-BH Photon Geodesic Acceleration ---
// a_photon = sum_i [ -1.5 * Rs_i * h_i^2 * r_i / |r_i|^5 ], h_i = |r_i x v_hat|
vec3 photonAcceleration(vec3 pos, vec3 velDir) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    vec3 rVec = pos - uBhPosRs[i].xyz;
    float rs = uBhPosRs[i].w;
    float r2 = dot(rVec, rVec);
    float invR = inversesqrt(max(r2, 1e-6));
    float invR5 = invR * invR * invR * invR * invR;
    vec3 L = cross(rVec, velDir);
    float h2 = dot(L, L);
    acc += (-1.5 * rs * h2 * invR5) * rVec;
  }
  return acc;
}

// --- Evaluate volumetric accretion disk emission & optical depth ---
void sampleAccretionDisk(
  int bhIdx,
  vec3 pos,
  vec3 rayDir,
  float stepLen,
  inout vec3 accumLight,
  inout float transmittance
) {
  vec3 bhPos = uBhPosRs[bhIdx].xyz;
  float rs = uBhPosRs[bhIdx].w;
  vec3 normal = uBhDiskNormalSpin[bhIdx].xyz;
  float spin = uBhDiskNormalSpin[bhIdx].w;
  float rInner = uBhDiskParams[bhIdx].x;
  float rOuter = uBhDiskParams[bhIdx].y;
  float baseTemp = uBhDiskParams[bhIdx].z;
  float flare = uBhDiskParams[bhIdx].w;

  vec3 rel = pos - bhPos;
  float h = dot(rel, normal);
  vec3 planar = rel - normal * h;
  float r = length(planar);

  if (r < rInner * 0.85 || r > rOuter * 1.12) return;

  // Flared thin disk half-height H(r)
  float radialNorm = clamp((r - rInner) / max(rOuter - rInner, 0.001), 0.0, 1.0);
  float halfHeight = rs * (0.14 + 0.42 * radialNorm) * uDiskThickness;
  float absH = abs(h);
  if (absH > halfHeight * 2.6) return;

  // Orthonormal tangent frame in disk equatorial plane
  vec3 refAxis = (abs(normal.y) < 0.9) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(refAxis, normal));
  vec3 t2 = cross(normal, t1);

  float uCoord = dot(planar, t1);
  float vCoord = dot(planar, t2);
  float phi = atan(vCoord, uCoord);

  // Differential Keplerian angular velocity: omega ~ r^(-1.5)
  float spinDir = (spin >= 0.0) ? 1.0 : -1.0;
  float omega = (1.65 * abs(spin) + 0.35) * pow(max(r / rs, 1.5), -1.35) * spinDir;
  float shearedPhi = phi - uTime * omega + 2.6 * log(max(r / rInner, 0.5));

  // Turbulent filaments with radial shear
  float turbBoost = 1.0 + uAudioTurbulence * 0.55;
  vec3 noiseCoord = vec3(
    cos(shearedPhi) * (2.2 + radialNorm * 4.5),
    sin(shearedPhi) * (2.2 + radialNorm * 4.5),
    (r / rs) * 0.85 - uTime * 0.18 * turbBoost
  );
  float n1 = fbm3D(noiseCoord * 0.85);
  float n2 = fbm3D(noiseCoord * 2.1 + vec3(4.3, 1.7, 2.9));
  float filaments = mix(n1, n2, 0.42);

  // Concentric shear rings
  float rings = 0.5 + 0.5 * sin((r / rs) * 5.2 - uTime * 0.65 + n1 * 4.2);
  float densityProfile = smoothstep(rInner * 0.88, rInner * 1.18, r)
                       * (1.0 - smoothstep(rOuter * 0.62, rOuter * 1.05, r));
  float verticalProfile = exp(-(h * h) / max(halfHeight * halfHeight * 0.55, 1e-5));

  float localDensity = densityProfile * verticalProfile * (0.28 + 1.05 * filaments) * (0.65 + 0.35 * rings) * uDiskDensity;
  if (localDensity < 1e-4) return;

  // --- Relativistic Doppler Beaming + Gravitational Redshift ---
  // Tangential orbital velocity direction in world space
  vec3 tangentDir = normalize(cross(normal, planar)) * spinDir;
  // Orbital speed beta = v/c in Paczynski-Wiita / relativistic regime
  float beta = clamp(sqrt(0.5 * rs / max(r - rs, 0.35 * rs)), 0.0, 0.68);
  float gamma = inversesqrt(max(1.0 - beta * beta, 0.05));
  // rayDir travels FROM camera TO disk, so photon travels from disk to camera along (-rayDir)
  float cosAngle = dot(tangentDir, -rayDir);
  float doppler = 1.0 / max(gamma * (1.0 - beta * cosAngle), 0.12);
  float gravRedshift = sqrt(max(0.02, 1.0 - rs / max(r, rs * 1.02)));
  float gFactor = mix(1.0, doppler * gravRedshift, uDopplerStrength);

  // Shakura-Sunyaev-like radial temperature profile T(r) ~ r^(-0.75)
  float tEmit = baseTemp * uDiskTempScale * pow(max(rInner / max(r, rInner * 0.85), 0.05), 0.72);
  tEmit *= (0.85 + 0.35 * filaments + flare * 0.25 + uAudioCorona * 0.15);
  float tObs = tEmit * gFactor;

  vec3 emissionColor = blackbodyRGB(tObs);
  // Relativistic specific intensity I_obs ~ g^3.75 (clamped to prevent extreme fireflies)
  float beaming = clamp(pow(gFactor, 3.65), 0.06, 9.5);

  // Hot inner photon-edge boost
  float innerGlow = 1.0 + 1.4 * exp(-max(r - rInner, 0.0) / (rs * 0.85));
  float opticalStep = localDensity * stepLen * 0.42;
  float alpha = 1.0 - exp(-opticalStep);

  vec3 radiance = emissionColor * beaming * innerGlow * (1.15 + flare * 0.6 + uAudioCorona * 0.45);
  accumLight += transmittance * radiance * alpha;
  transmittance *= (1.0 - alpha * 0.82);
}

void main() {
  // Construct primary world-space ray from camera
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rayDir = normalize(
    uCamBasis[2] +
    uCamBasis[0] * (ndc.x * uAspect * uTanHalfFov) +
    uCamBasis[1] * (ndc.y * uTanHalfFov)
  );

  vec3 pos = uCamPos;
  vec3 vel = rayDir;

  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;
  float traveled = 0.0;
  float horizonDist = ESCAPE_DIST;
  bool hitHorizon = false;

  // Blue-noise-like per-pixel jitter to eliminate radial stepping bands
  float jitter = hash12(gl_FragCoord.xy + fract(uTime * 13.37) * 64.0);

  const int MAX_STEPS = 128;

  for (int stepIdx = 0; stepIdx < MAX_STEPS; stepIdx++) {
    // Find nearest black hole for adaptive step sizing
    float minNormDist = 1e6;
    float minRs = 1.0;

    for (int i = 0; i < 4; i++) {
      if (i >= uBhCount) break;
      vec3 rel = pos - uBhPosRs[i].xyz;
      float rs = uBhPosRs[i].w;
      float d = length(rel);
      if (d <= rs * 1.005) {
        hitHorizon = true;
        horizonDist = traveled;
        break;
      }
      float normD = d / rs;
      if (normD < minNormDist) {
        minNormDist = normD;
        minRs = rs;
      }
    }

    if (hitHorizon || transmittance < 0.015) break;

    // Escape check when ray is far from all BHs and moving outward
    if (minNormDist > 85.0 && traveled > 110.0) {
      break;
    }

    // Adaptive step size: tightest near photon sphere (1.5 Rs), larger far away
    float proximityFactor = clamp(minNormDist - 1.0, 0.04, 45.0);
    float hStep = minRs * clamp(0.045 + 0.14 * proximityFactor + 0.008 * proximityFactor * proximityFactor, 0.05, 8.5);
    if (stepIdx == 0) {
      hStep *= (0.4 + 0.6 * jitter);
    }

    // --- Adaptive RK4 step for null geodesic ---
    vec3 k1p = vel;
    vec3 k1v = photonAcceleration(pos, vel);

    vec3 p2 = pos + 0.5 * hStep * k1p;
    vec3 v2 = normalize(vel + 0.5 * hStep * k1v);
    vec3 k2p = v2;
    vec3 k2v = photonAcceleration(p2, v2);

    vec3 p3 = pos + 0.5 * hStep * k2p;
    vec3 v3 = normalize(vel + 0.5 * hStep * k2v);
    vec3 k3p = v3;
    vec3 k3v = photonAcceleration(p3, v3);

    vec3 p4 = pos + hStep * k3p;
    vec3 v4 = normalize(vel + hStep * k3v);
    vec3 k4p = v4;
    vec3 k4v = photonAcceleration(p4, v4);

    vec3 nextPos = pos + (hStep / 6.0) * (k1p + 2.0 * k2p + 2.0 * k3p + k4p);
    vec3 nextVel = normalize(vel + (hStep / 6.0) * (k1v + 2.0 * k2v + 2.0 * k3v + k4v));
    vec3 midPos = 0.5 * (pos + nextPos);

    // Sample volumetric accretion disks for all active BHs
    for (int i = 0; i < 4; i++) {
      if (i >= uBhCount) break;
      sampleAccretionDisk(i, midPos, vel, hStep, accumLight, transmittance);
    }

    // Subtle photon-sphere gravitational corona glow right outside 1.5 R_s
    if (minNormDist < 2.25) {
      float ringBand = exp(-pow((minNormDist - 1.52) / 0.16, 2.0));
      vec3 ringCol = blackbodyRGB(9500.0 + uAudioCorona * 3500.0);
      accumLight += transmittance * ringCol * ringBand * (0.045 + 0.06 * uAudioCorona) * (hStep / minRs);
    }

    pos = nextPos;
    vel = nextVel;
    traveled += hStep;
  }

  // If ray escaped without hitting an event horizon, sample lensed background starfield
  if (!hitHorizon) {
    accumLight += transmittance * sampleStarfield(vel);
  }

  outColor = vec4(max(accumLight, vec3(0.0)), 1.0);
  outDepth = vec4(horizonDist, hitHorizon ? 1.0 : 0.0, 0.0, 1.0);
}
`;
