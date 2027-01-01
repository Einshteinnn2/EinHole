/**
 * Pass 2: 3D N-Body Test Particles with Analytical Gravitational Lensing
 * and Event Horizon Depth Occlusion against Pass 1 MRT depth buffer.
 */
import { NOISE3D } from './noise.glsl.ts';

export const PARTICLES_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 aGas; // temperature, mass and age
in vec3 aVelocity;
in float aFlags;
in vec3 aSurface; // place on the star it left, in star radii
in vec2 aHeat;    // that radius, and temperature left after expansion (1 = still the surface)

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;
uniform int uBhCount;
uniform vec4 uBhPosRs[4]; // xyz = pos, w = R_s
uniform float uPointSize;
uniform float uPixelRatio;
uniform float uAspect;
uniform float uDebrisLife;
uniform float uTempScale;
uniform int uLodStride; // far parcels are summed: one sprite stands for this many
uniform float uLightSpeed;
uniform float uDopplerStrength;
uniform float uMeanMass;
uniform vec2 uResolution;
uniform float uHalo; // 1: soft glow pass for disk gas
uniform float uHideDisk; // 1: the graphics-card gas draws the disks, keep only debris
uniform vec4 uDiskSlab;  // single hole: disk normal and outer radius of its ray-traced gas
uniform vec2 uDiskSheet; // its half-height, and how strongly it shows (0..1)

flat out int vKind; // 0 gas, 1 dust, 2 H II knot, 3 young star, 4 rock
out float vWeight;
out float vTemp;
out float vCamDist;
out float vAlive;
out float vTidal;
out float vEmission;
out vec2 vStreak; // on-screen flow direction, length = elongation
out float vAge;
out float vShift; // observed brightness after gravitational redshift and Doppler
flat out float vHalo;
flat out float vDepth; // peak optical depth of one debris parcel
flat out vec3 vSurface; // aSurface in view axes
flat out vec3 vGrain;   // sprite width in star radii, heat left, photosphere's g

// kappa: optical depth times area per unit mass. Stellar gas is very opaque (electron
// scattering alone, 0.34 cm2/g, gives a star's debris stream tau >> 1), so the stream has
// to stay bright when it is stretched thin. At 3 it vanished against the disk; the value
// 40 itself is chosen by eye on screenshots.
const float DEBRIS_OPACITY = 40.0;
// kappa * m of optical depth, spread over the parcel's clipped Gaussian footprint
// of 0.205 * size^2 / stretch pixels. Total light then follows mass, not sprite count.
float parcelDepth(float mass, float pxPerUnit, float size, float stretch) {
  return DEBRIS_OPACITY * mass * pxPerUnit * pxPerUnit * stretch / (0.205 * size * size);
}

void main() {
  vShift = 1.0;
  vDepth = 0.0;
  vHalo = uHalo;
  vStreak = vec2(1.0, 0.0);
  vSurface = vec3(0.0);
  vGrain = vec3(0.0);
  vAge = aGas.z;
  vAlive = mod(aFlags, 2.0);
  vTidal = step(1.5, aFlags);
  vTemp = aGas.x * uTempScale;
  vEmission = 1.0;
  vKind = 0;
  vWeight = 1.0;

  if (vAlive < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vCamDist = 1e6;
    return;
  }

  vec3 worldPos = position;
  vec3 camToP = worldPos - uCamPos;
  float distP = length(camToP);
  vec3 rayDir = camToP / max(distP, 1e-5);

  // Light bends around each hole: a parcel behind it appears pushed outward
  // (point-lens image, theta = (beta + sqrt(beta^2 + 4 theta_E^2)) / 2), so
  // matter behind the hole arches over and under the shadow.
  vec3 lensedPos = worldPos;
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    vec3 camToBH = uBhPosRs[i].xyz - uCamPos;
    float dl = length(camToBH);
    vec3 axis = camToBH / max(dl, 1e-5);
    vec3 rel = lensedPos - uCamPos;
    float ds = dot(rel, axis);
    float dls = ds - dl;
    if (dls <= 0.0) continue;
    vec3 perp = rel - axis * ds;
    float beta = length(perp);
    float einstein2 = 2.0 * uBhPosRs[i].w * dls * ds / dl;
    float image = 0.5 * (beta + sqrt(beta * beta + 4.0 * einstein2));
    vec3 outward = beta > 1e-4 ? perp / beta : vec3(0.0, 1.0, 0.0);
    lensedPos = uCamPos + axis * ds + outward * image;
  }

  // Parcels inside the ray-traced disk already shape its column density;
  // drawn again as dots they read as sand.
  vec3 fromHole = position - uBhPosRs[0].xyz;
  float height = dot(fromHole, uDiskSlab.xyz);
  float radial = length(fromHole - uDiskSlab.xyz * height);
  // The ray-traced gas fades out from 0.55 of its radius: the dots come back there, faintly.
  float beside = (1.0 - smoothstep(uDiskSheet.x, 2.0 * uDiskSheet.x, abs(height))) * step(radial, 1.25 * uDiskSlab.w);
  float asDot = 1.0 - uDiskSheet.y * beside * (1.0 - 0.3 * smoothstep(0.55 * uDiskSlab.w, uDiskSlab.w, radial));
  if (vTidal < 0.5 && (uHideDisk > 0.5 || asDot < 0.02)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vCamDist = 1e6;
    return;
  }
  // Distance to the nearest hole in Schwarzschild radii.
  float near = 1e6;
  vec3 toHole = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    float q = distance(worldPos, uBhPosRs[i].xyz) / uBhPosRs[i].w;
    if (q < near) { near = q; toHole = uBhPosRs[i].xyz - worldPos; }
  }
  // Level of detail: full detail at the horizon and in debris streams.
  if (uLodStride > 1 && vTidal < 0.5 && near > 8.0) {
    if (gl_VertexID % uLodStride != 0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vCamDist = 1e6;
      return;
    }
    vWeight = float(uLodStride);
  }
  // Composition. Solids survive only where they stay below sublimation.
  if (vTidal < 0.5 && uBhCount > 0 && near > 6.0) {
    float h = float((uint(gl_VertexID) * 2654435761u) >> 16) / 65535.0;
    // Dust sublimates close to a hot disk: only the cool outskirts keep it.
    if (near > 13.0 && h < 0.24) vKind = 1;
    else if (near > 13.0 && h > 0.993) vKind = 2;
    else if (near > 13.0 && h > 0.988) vKind = 3;
    else if (near > 13.0 && h > 0.40 && h < 0.45) vKind = 4;
  }

  // Gravitational redshift and relativistic beaming set what is seen. Near the
  // horizon light loses energy and the matter fades out, it does not pile up
  // as a white crust.
  if (uBhCount > 0) {
    float redshift = sqrt(max(0.0, 1.0 - 1.0 / max(near, 1.0001)));
    vec3 vel = aVelocity / uLightSpeed;
    float beta2 = min(dot(vel, vel), 0.45);
    float toward = dot(vel, normalize(uCamPos - worldPos));
    float doppler = mix(1.0, sqrt(1.0 - beta2) / (1.0 - clamp(toward, -0.67, 0.67)), uDopplerStrength);
    float shift = redshift * clamp(doppler, 0.6, 1.25);
    vShift = shift * shift * shift;
    vTemp *= shift;
    // Inside a few radii parcels are no longer separate grains: they merge into
    // the continuous plasma of the disk, which is traced with full lensing.
    if (vTidal < 0.5) vShift *= smoothstep(2.0, 6.5, near);
  }

  vec3 displacedPos = lensedPos;
  vec4 mvPos = modelViewMatrix * vec4(displacedPos, 1.0);
  vCamDist = length(worldPos - uCamPos);

  gl_Position = projectionMatrix * mvPos;
  float atten = 115.0 / max(-mvPos.z, 1.5);
  float spread = 1.0;
  if (vTidal > 0.5) {
    // Stripped stellar plasma: stretched along its motion, spreading with age.
    float expansion = 1.0 + 0.12 * min(aGas.z, 6.0);
    spread = 4.0 * expansion;
    vec4 ahead = projectionMatrix * modelViewMatrix * vec4(displacedPos + aVelocity * 0.16, 1.0);
    vec2 flow = (ahead.xy / ahead.w - gl_Position.xy / gl_Position.w) * vec2(uAspect, 1.0);
    float speed = length(flow);
    if (speed > 1e-4) vStreak = flow / speed * (1.0 + min(speed * 40.0, 4.5));
    spread *= length(vStreak);
  } else if (uBhCount == 0) {
    // Broad Gaussian footprints reconstruct a cloud from its mass samples.
    spread = 3.8;
    vEmission = min(0.06, 24.0 * aGas.y);
  }
  if (uBhCount > 0 && vTidal < 0.5) {
    // Disk gas is stretched along its orbit, so spirals and tails read as flow.
    vec4 ahead = projectionMatrix * modelViewMatrix * vec4(displacedPos + aVelocity * 0.12, 1.0);
    vec2 flow = (ahead.xy / ahead.w - gl_Position.xy / gl_Position.w) * vec2(uAspect, 1.0);
    float speed = length(flow);
    // Differential rotation winds matter into arcs, longer closer in.
    float shear = min(1.0, 16.0 / max(near * near, 1.0));
    if (speed > 1e-4) vStreak = flow / speed * (1.0 + min(speed * 30.0, 2.0 + 3.0 * shear));
    spread = (uBhCount > 1 ? 1.6 : 1.15) * length(vStreak);
    spread *= vKind == 1 ? 3.6 : vKind == 2 ? 2.6 : vKind == 3 ? 1.5 : 1.0;
  }
  // Heavy clumps look bigger than light ones.
  float heft = clamp(pow(aGas.y / uMeanMass, 0.25), 0.8, 1.8);
  if (vTidal < 0.5 && uBhCount > 0 && (vKind == 0 || vKind == 4)) spread *= heft;
  float maxSize = uBhCount == 0 || vTidal > 0.5 ? 64.0 : 20.0;
  gl_PointSize = clamp(uPointSize * atten * spread * uPixelRatio, 1.25, maxSize);
  if (vTidal > 0.5) {
    float pxPerUnit = 0.5 * uResolution.y * projectionMatrix[1][1] / max(-mvPos.z, 1.5);
    vDepth = parcelDepth(aGas.y, pxPerUnit, gl_PointSize, length(vStreak));
    vSurface = mat3(modelViewMatrix) * aSurface;
    // The same redshift and Doppler factor the photosphere uses, so the gas
    // leaves the star at the star's own colour and brightness.
    float g = 1.0;
    if (uBhCount > 0) {
      vec3 beta = aVelocity / uLightSpeed;
      beta /= max(1.0, length(beta) / 0.95);
      float lapse = sqrt(max(0.0, 1.0 - uBhPosRs[0].w / length(worldPos - uBhPosRs[0].xyz)));
      float cameraLapse = sqrt(max(0.05, 1.0 - uBhPosRs[0].w / length(uCamPos - uBhPosRs[0].xyz)));
      float moving = sqrt(1.0 - dot(beta, beta)) / (1.0 - dot(beta, normalize(uCamPos - worldPos)));
      g = mix(1.0, lapse * moving / cameraLapse, uDopplerStrength);
    }
    vGrain = vec3(gl_PointSize / (pxPerUnit * max(aHeat.x, 1e-4)), aHeat.y, g);
  }
  if (uHalo > 0.5) {
    if (vTidal > 0.5 || uBhCount == 0 || vKind != 0 || (gl_VertexID / int(vWeight)) % 5 != 0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    vStreak = vec2(1.0, 0.0);
    gl_PointSize = clamp(uPointSize * atten * (uBhCount > 1 ? 10.0 : 7.0) * uPixelRatio, 4.0, 30.0 * uPixelRatio);
  }
  if (vTidal < 0.5) vWeight *= asDot;
}
`;

export const PARTICLES_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform sampler2D uHorizonDepth;
uniform vec2 uResolution;
uniform float uOpacity;
uniform highp int uBhCount;
uniform float uDebrisLife;

flat in int vKind;
in float vWeight;
in float vTemp;
in float vCamDist;
in float vAlive;
in float vTidal;
in float vEmission;
in vec2 vStreak;
in float vAge;
in float vShift;
flat in float vHalo;
flat in float vDepth;
flat in vec3 vSurface;
flat in vec3 vGrain;

uniform mat4 modelViewMatrix;
uniform float uGrainTime; // the star's surface clock when it last stood whole
uniform float uStarTemp;  // and its surface temperature

${NOISE3D}

const float DEBRIS_SOURCE = 6.0; // source function, above display white so dense gas blooms
// Gas that emits also absorbs: blended premultiplied, stacked parcels give
// I = S (1 - exp(-sum tau)), so light cannot pile up beyond the source.
vec4 debrisLight(float tau, vec3 source) {
  float alpha = 1.0 - exp(-tau);
  return vec4(source * alpha, alpha);
}

out vec4 outColor;

vec3 blackbodyRGB(float tempK) {
  float t = clamp(tempK, 1200.0, 35000.0) / 100.0;
  float r, g, b;
  if (t <= 66.0) {
    r = 1.0;
    g = clamp((99.4708025861 * log(max(t, 1.0)) - 161.1195681661) / 255.0, 0.0, 1.0);
    b = (t <= 19.0) ? 0.0 : clamp((138.5177312231 * log(max(t - 10.0, 1.0)) - 305.0447927307) / 255.0, 0.0, 1.0);
  } else {
    r = clamp((329.698727446 * pow(t - 60.0, -0.1332047592)) / 255.0, 0.0, 1.0);
    g = clamp((288.1221695283 * pow(t - 60.0, -0.0755148492)) / 255.0, 0.0, 1.0);
    b = 1.0;
  }
  return pow(vec3(r, g, b), vec3(2.2));
}

void main() {
  if (vAlive < 0.5) discard;

  // Occlusion check against Pass 1 MRT event-horizon depth buffer
  vec2 screenUv = gl_FragCoord.xy / uResolution;
  vec4 horizonSample = texture(uHorizonDepth, screenUv);
  if (max(horizonSample.g, horizonSample.a) > 0.5 && vCamDist > horizonSample.r) {
    discard;
  }

  // Soft radial HDR plasma sprite (no hard squares or cartoonish sparks)
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;

  if (vHalo > 0.5) {
    float soft = exp(-r2 * 14.0) * 0.022 * vShift * vWeight * uOpacity;
    outColor = vec4(blackbodyRGB(vTemp) * soft * (uBhCount > 1 ? 3.0 : 1.0), 0.0);
    return;
  }

  if (vTidal > 0.5) {
    // gl_PointCoord has y down, clip space has y up.
    float stretch = length(vStreak);
    vec2 along = vStreak / stretch;
    vec2 q = vec2(d.x, -d.y);
    float u = dot(q, along);
    float v = dot(q, vec2(-along.y, along.x)) * stretch;
    float e2 = u * u + v * v;
    float fade = 1.0 - smoothstep(0.12, 0.25, max(e2, r2));
    float tau = vDepth * exp(-13.0 * e2) * fade * uOpacity * (1.0 - smoothstep(0.7, 1.0, vAge / uDebrisLife));
    // Gas that has just left the star still shows its surface: the same
    // granulation and limb darkening as the photosphere, found at this pixel's
    // place on the released sphere, so neighbouring parcels agree and the pattern
    // stretches with them. Expansion cools the gas (adiabatic), and with the
    // surface temperature the pattern goes and the hot inside takes over.
    float heat = vGrain.y;
    vec3 source = blackbodyRGB(mix(vTemp, 3000.0, clamp(vAge / 9.0, 0.0, 1.0))) * DEBRIS_SOURCE * vShift;
    if (heat > 0.0) {
      vec2 spot = vSurface.xy + vec2(d.x, -d.y) * vGrain.x;
      float mu = sqrt(max(0.0, 1.0 - dot(spot, spot)));
      // Row vector times matrix: from view axes back to the star's own.
      vec3 material = vec3(spot / max(1.0, length(spot)), mu) * mat3(modelViewMatrix);
      float granules = fbm3D(material * 8.0 + vec3(uGrainTime * 0.18)) - 0.47;
      float g = vGrain.z;
      float beam = g * g * g;
      float light = 1.3 * beam / (1.0 + 0.4 * beam);
      vec3 surface = blackbodyRGB(uStarTemp * g * (0.79 + 0.21 * mu + 0.19 * granules))
        * (1.25 * light * (0.08 + 0.92 * mu) * exp2(2.6 * granules));
      // The corona light that lies in front of the disc (the photosphere pass
      // adds the same), which this opaque gas would otherwise cover.
      surface += blackbodyRGB(uStarTemp * 1.25) * 0.10 / (1.0 + 0.3 * dot(spot, spot));
      source = mix(source, surface, heat);
    }
    outColor = debrisLight(tau, source);
    return;
  }

  if (uBhCount == 0) {
    float hot = smoothstep(2800.0, 11000.0, vTemp);
    vec3 gasColor = mix(vec3(0.25, 0.51, 1.0), vec3(1.0, 0.64, 0.32), hot);
    float weight = exp(-r2 * 18.0) * uOpacity;
    outColor = vec4(gasColor * vEmission * weight * vWeight, 0.0);
    return;
  }

  // Every parcel here is simulated: what you see is what gravity moved.
  if (vKind == 1) {
    // Cold dust: it blocks the light behind it and forms dark lanes.
    float a = 1.0 - pow(1.0 - exp(-r2 * 11.0) * 0.38 * uOpacity, vWeight);
    outColor = vec4(vec3(0.030, 0.016, 0.011) * a, a);
    return;
  }
  if (vKind == 4) {
    // Asteroid and planet fragments: solid grains lit by the disk.
    float a = 1.0 - pow(1.0 - exp(-r2 * 40.0) * 0.8 * uOpacity, vWeight);
    outColor = vec4(vec3(0.22, 0.17, 0.13) * a, a);
    return;
  }
  if (vKind == 2) {
    // Ionised hydrogen glows at 656 nm.
    outColor = vec4(vec3(0.75, 0.12, 0.24) * exp(-r2 * 16.0) * 0.22 * vWeight * uOpacity, 0.0);
    return;
  }
  if (vKind == 3) {
    outColor = vec4(vec3(0.55, 0.70, 1.0) * exp(-r2 * 70.0) * 2.2 * vWeight * uOpacity, 0.0);
    return;
  }
  float stretch = length(vStreak);
  vec2 along = vStreak / stretch;
  vec2 q = vec2(d.x, -d.y);
  float u = dot(q, along);
  float v = dot(q, vec2(-along.y, along.x)) * stretch;
  float e2 = u * u + v * v;
  if (e2 > 0.25) discard;
  float intensity = (exp(-e2 * 26.0) + 0.35 * exp(-e2 * 9.0)) * uOpacity;
  vec3 col = blackbodyRGB(vTemp);
  // Hot gas near a hole glows, cold outskirts stay faint but readable.
  float hdrGain = 0.22 + 0.6 * clamp((vTemp - 3000.0) / 14000.0, 0.0, 1.0);
  // The single-hole lab already has a glowing disk underneath.
  hdrGain *= uBhCount == 1 ? 0.7 : 0.75;
  outColor = vec4(col * hdrGain * intensity * vWeight * vShift, 0.0);
}
`;

/**
 * Pass 2b: Massive Stars & Planets Shader with MRT Event-Horizon Depth Occlusion
 */
export const BODY_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 normal;

uniform mat4 modelMatrix;
uniform vec4 uTide; // xyz = world-space tidal axis, w = radial stretch
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;

out vec3 vNormalWorld;
out vec3 vWorldPos;
out float vCamDist;

void main() {
  // These unrotated spheres have uniform scale. Stretch along the tidal
  // field and conserve volume by compressing both transverse directions.
  vec3 axis = uTide.xyz;
  float stretch = uTide.w;
  float squeeze = inversesqrt(stretch);
  vec3 local = position * squeeze + axis * dot(position, axis) * (stretch - squeeze);
  // Normals transform by the inverse transpose of the same deformation.
  vec3 n = normal / squeeze + axis * dot(normal, axis) * (1.0 / stretch - 1.0 / squeeze);
  vWorldPos = (modelMatrix * vec4(local, 1.0)).xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * n);
  vCamDist = length(vWorldPos - uCamPos);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(local, 1.0);
}
`;

export const BODY_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform sampler2D uHorizonDepth;
uniform vec2 uResolution;
uniform vec3 uCamPos;
uniform float uTempK;
uniform float uIsStar;
uniform float uTime;

in vec3 vNormalWorld;
in vec3 vWorldPos;
in float vCamDist;

out vec4 outColor;

vec3 blackbodyRGB(float tempK) {
  float t = clamp(tempK, 1500.0, 35000.0) / 100.0;
  float r, g, b;
  if (t <= 66.0) {
    r = 1.0;
    g = clamp((99.4708025861 * log(max(t, 1.0)) - 161.1195681661) / 255.0, 0.0, 1.0);
    b = (t <= 19.0) ? 0.0 : clamp((138.5177312231 * log(max(t - 10.0, 1.0)) - 305.0447927307) / 255.0, 0.0, 1.0);
  } else {
    r = clamp((329.698727446 * pow(t - 60.0, -0.1332047592)) / 255.0, 0.0, 1.0);
    g = clamp((288.1221695283 * pow(t - 60.0, -0.0755148492)) / 255.0, 0.0, 1.0);
    b = 1.0;
  }
  return pow(vec3(r, g, b), vec3(2.2));
}

void main() {
  vec2 screenUv = gl_FragCoord.xy / uResolution;
  vec4 horizonSample = texture(uHorizonDepth, screenUv);
  if (max(horizonSample.g, horizonSample.a) > 0.5 && vCamDist > horizonSample.r) {
    discard;
  }

  vec3 viewDir = normalize(uCamPos - vWorldPos);
  float ndotv = clamp(dot(normalize(vNormalWorld), viewDir), 0.0, 1.0);

  if (uIsStar > 0.5) {
    // Limb darkening + subtle animated photosphere granulation
    float gran = 0.92 + 0.08 * sin(vNormalWorld.x * 14.0 + uTime * 1.4) * cos(vNormalWorld.y * 14.0 - uTime * 1.1);
    float limb = mix(0.45, 1.0, pow(ndotv, 0.55));
    vec3 col = blackbodyRGB(uTempK) * limb * gran * 2.8;
    outColor = vec4(col, 1.0);
  } else {
    // Planet lit by central accretion disk + Fresnel atmospheric rim
    vec3 lightDir = normalize(-vWorldPos + vec3(0.001));
    float diff = max(dot(normalize(vNormalWorld), lightDir), 0.06);
    float rim = pow(1.0 - ndotv, 3.0);
    vec3 baseCol = mix(vec3(0.14, 0.24, 0.36), vec3(0.45, 0.34, 0.22), clamp((uTempK - 2500.0) / 3000.0, 0.0, 1.0));
    vec3 col = baseCol * diff * 1.4 + vec3(0.20, 0.30, 0.45) * rim * 0.3;
    outColor = vec4(col, 1.0);
  }
}
`;
