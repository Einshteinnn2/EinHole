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
uniform vec4 uStarPosRadius;     // w = 0 when rendering ordinary body meshes
uniform vec4 uStarAxisStretch;
uniform vec4 uStarVelocityTemp;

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

const float ESCAPE_DIST = 50000.0;

// --- Fast deterministic hashes & 3D value noise / fBM ---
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

    col += nebula * (0.21 * uNebulaBrightness);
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
      float thresh = (layer == 0) ? (0.945 - 0.022 * band) : (0.970 - 0.018 * band);
      if (rnd.x > thresh) {
        vec3 starOffset = (rnd - 0.5) * 0.72;
        float d = length(local - starOffset);
        float size = (layer == 0) ? 0.115 : 0.095;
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

// --- Schwarzschild acceleration, superposed approximately for multiple holes ---
// a_photon = sum_i [ -1.5 * Rs_i * h_i^2 * r_i / |r_i|^5 ], h_i = |r_i x v|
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

// Orbiting gas. Overlap short-lived patches so radial shear cannot wind
// the same texture around the hole indefinitely. R in visual Rs. The clock below enforces omega = sqrt(GM/r³).
float gasPatch(float phi, float R, float cycle, float offset, float spinDir) {
  float age = 32.0 * fract(cycle + offset);
  float birth = floor(cycle + offset) - offset;
  float angle = phi - spinDir * age * inversesqrt(2.0 * R * R * R);
  float sourceR = R + age * (0.045 / sqrt(R));
  vec3 seed = hash33(vec3(birth, 6.13, 1.7)) * 32.0;
  vec3 p = vec3(vec2(cos(angle), sin(angle)) * (1.9 + sourceR * 0.34), sourceR);
  p += seed;
  float eddy = noise3D(p);
  p.z += (eddy - 0.5) * (0.68 + uAudioTurbulence * 0.25);
  float clumps = noise3D(p * 2.35);
  float wisps = noise3D(p * 5.5 + clumps * 0.85);
  return 0.5 * eddy + 0.32 * clumps + 0.18 * wisps;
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
  if (nearPlane > rs * 0.85 * uDiskThickness || disk.y <= disk.x) return;

  float t = abs(dh) > 1e-5 ? clamp(-h0 / dh, 0.0, 1.0) : 0.5;
  float radial = smoothstep(disk.x, disk.y, length(rel + segment * t));
  float H = rs * (0.215 + 0.635 * radial) * uDiskThickness;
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
  float gas = mix(gasPatch(phi, R, cycle, 0.0, spinDir),
                  gasPatch(phi, R, cycle, 0.5, spinDir),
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
  float opticalDepth = density * taper * uDiskDensity * length(segment) / rs
                     * exp2(3.5 * (gas - 0.5) + 3.0 * clumping);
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
  float heat = pow(q, 0.75) * (0.75 + 0.4 * gas + 0.055 * flare + 0.1 * uAudioCorona);
  vec3 color = blackbodyRGB(disk.z * uDiskTempScale * heat * g);
  float light = 2.4 * q * q * g * g * g * (0.4 + gas + 0.14 * flare + 0.3 * uAudioCorona);
  accumLight += transmittance * color * light * alpha;
  transmittance *= 1.0 - alpha;
}

// Map the volume-preserving tidal ellipsoid to a sphere. Applying this
// symmetric inverse twice to a surface offset gives the world normal.
vec3 inverseTide(vec3 v) {
  vec3 axis = uStarAxisStretch.xyz;
  float stretch = uStarAxisStretch.w;
  float lateral = sqrt(stretch);
  return v * lateral + axis * dot(axis, v) * (1.0 / stretch - lateral);
}

// First intersection as a fraction of this curved ray's short chord.
// Projecting to the closest point avoids subtracting large squared lengths.
float starIntersection(vec3 pos, vec3 segment) {
  vec3 p = inverseTide(pos - uStarPosRadius.xyz);
  vec3 v = inverseTide(segment);
  float a = dot(v, v);
  float closest = -dot(p, v) / a;
  vec3 nearest = p + clamp(closest, 0.0, 1.0) * v;
  float radius2 = uStarPosRadius.w * uStarPosRadius.w;
  if (dot(nearest, nearest) > radius2) return 2.0;
  vec3 offset = p + closest * v;
  return max(0.0, closest - sqrt(max(0.0, radius2 - dot(offset, offset)) / a));
}

vec3 photosphere(vec3 pos, vec3 rayDir, float cameraLapse) {
  vec3 material = inverseTide(pos - uStarPosRadius.xyz) / uStarPosRadius.w;
  vec3 normal = inverseTide(material);
  normal /= max(length(normal), 1e-6);
  vec3 rel = pos - uBhPosRs[0].xyz;
  float lapse = sqrt(max(0.0, 1.0 - uBhPosRs[0].w / length(rel)));
  vec3 radial = normalize(rel);
  vec3 localDir = localDirection(rayDir, radial, lapse);
  float mu = clamp(dot(normal, -localDir), 0.0, 1.0);
  float limb = 0.08 + 0.92 * mu;
  // The simulation supplies a Newtonian velocity. Bound its use as an
  // approximate local velocity near the horizon to keep the shift finite.
  vec3 beta = uStarVelocityTemp.xyz / max(uLightSpeed, 1e-5);
  beta /= max(1.0, length(beta) / 0.95);
  float shift = sqrt(1.0 - dot(beta, beta)) / (1.0 + dot(localDir, beta));
  float g = mix(1.0, lapse * shift / cameraLapse, uDopplerStrength);
  // Anchor granules to the undeformed stellar surface so the pattern
  // stretches with the gas. A shallower, cooler layer is seen at the limb.
  float granules = fbm3D(material * 8.0 + vec3(uTime * 0.18)) - 0.47;
  float temperature = uStarVelocityTemp.w * g * (0.79 + 0.21 * mu + 0.19 * granules);
  // Compress the peak of the beaming response before the shared ACES
  // pass to retain the photosphere's structure during a close approach.
  float beam = g * g * g;
  float light = 1.3 * beam / (1.0 + 0.4 * beam);
  return blackbodyRGB(temperature) * (light * limb * exp2(3.6 * granules));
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
  float horizonDist = ESCAPE_DIST;
  bool captured = false;
  bool escaped = uBhCount == 0;
  bool traceStar = uBhCount == 1 && uStarPosRadius.w > 0.0;
  bool starVisible = false;
  float cameraLapse = 1.0;

  // A static observer measures the local direction. Convert it to spatial
  // derivatives with respect to the affine parameter at unit energy.
  if (uBhCount == 1) {
    vec3 rel = uCamPos - uBhPosRs[0].xyz;
    float d = length(rel);
    float rs = uBhPosRs[0].w;
    if (d <= rs) {
      outColor = vec4(0, 0, 0, 1);
      outDepth = vec4(0, 1, 0, 0);
      return;
    }
    cameraLapse = sqrt(max(1e-7, 1.0 - rs / d));
    vec3 radial = rel / d;
    float cosine = dot(rayDir, radial);
    vec3 transverse = (rayDir - radial * cosine) / cameraLapse;
    vel = radial * cosine + transverse;
    // The critical impact parameter is 3 sqrt(3) Rs / 2. Inside the
    // photon sphere only the outward escape cone reaches the sky.
    bool inCone = dot(transverse, transverse) * d * d < 6.75 * rs * rs;
    captured = d > 1.5 * rs ? cosine < 0.0 && inCone : cosine <= 0.0 || !inCone;
    if (captured) horizonDist = d - rs;
  }

  for (int stepIdx = 0; stepIdx < 192; ++stepIdx) {
    float hStep = 1e6;
    bool atHorizon = false;
    bool outgoing = !traceStar || dot(pos - uStarPosRadius.xyz, vel) > 0.0;
    for (int i = 0; i < 4; ++i) {
      if (i >= uBhCount) break;
      vec3 rel = pos - uBhPosRs[i].xyz;
      float rs = uBhPosRs[i].w;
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
        float gap = max(height - 0.85 * rs * uDiskThickness, d - outer * 1.1);
        stepSize = min(stepSize, 0.38 * rs + max(gap, 0.0) * 0.7);
      }
      hStep = min(hStep, stepSize);
    }
    if (atHorizon) break;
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

    float surface = traceStar ? starIntersection(pos, segment) : 2.0;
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
        accumLight += transmittance * photosphere(pos, v3, cameraLapse);
        horizonDist = length(pos - uCamPos);
        starVisible = true;
      }
      break;
    }
  }

  // No emissive shell. An unresolved ray also receives no background.
  if (escaped) accumLight += transmittance * sampleStarfield(normalize(vel));
  outColor = vec4(max(accumLight, vec3(0.0)), 1.0);
  outDepth = vec4(horizonDist, captured ? 1.0 : 0.0, 1.0 - transmittance, starVisible ? 1.0 : 0.0);
}
`;
