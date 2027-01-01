/**
 * Pass 2: 3D N-Body Test Particles with Analytical Gravitational Lensing
 * and Event Horizon Depth Occlusion against Pass 1 MRT depth buffer.
 */
import { STAR_LIGHT_GLSL } from './geodesicRaymarch.glsl.ts';
export const PARTICLES_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 aGas; // temperature, mass and age
in float aDonor; // surface temperature of the body the parcel was torn from, 0: none
in vec3 aVelocity;
in float aFlags;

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
flat out float vDonorKelvin;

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
  vDonorKelvin = aDonor; // like the star itself, not scaled by the gas setting
  vHalo = uHalo;
  vStreak = vec2(1.0, 0.0);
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
flat in float vDonorKelvin;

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

${STAR_LIGHT_GLSL}
// B(T) / B(donor) at 550 nm: h c / (lambda k) = 26160 K.
float planckShare(float kelvin, float donor) {
  return (exp(26160.0 / donor) - 1.0) / (exp(26160.0 / max(kelvin, 1000.0)) - 1.0);
}

// What a star in front leaves visible of this sprite.
float open = 1.0;

// The trace has fewer pixels than the screen, so one of its texels covers a block of them.
vec2 traceSize() { return vec2(textureSize(uHorizonDepth, 0)); }
vec4 traceTexel(ivec2 p) { return texelFetch(uHorizonDepth, clamp(p, ivec2(0), ivec2(traceSize()) - 1), 0); }

// .r the depth of what is there, .g the shadow, .a the share of the texel a star fills.
float openBehind(ivec2 p) {
  vec4 s = traceTexel(p);
  if (vCamDist <= s.r) return 1.0;
  // The frame is shown through a steep curve, so hide in display light, not in linear light.
  return s.g > 0.5 ? 0.0 : pow(1.0 - s.a, 3.0);
}

void parcel() {
  if (vAlive < 0.5) discard;

  // Occlusion against Pass 1: blend the answers of the four texels around the pixel, as
  // percentage-closer filtering does for shadow maps. Depths themselves must not be blended.
  vec2 at = gl_FragCoord.xy / uResolution * traceSize() - 0.5;
  ivec2 low = ivec2(floor(at));
  vec2 f = at - vec2(low);
  open = mix(mix(openBehind(low), openBehind(low + ivec2(1, 0)), f.x),
    mix(openBehind(low + ivec2(0, 1)), openBehind(low + ivec2(1, 1)), f.x), f.y);
  if (open <= 0.0) discard;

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
    // Torn gas leaves at its star's surface temperature and cools along the stream until
    // hydrogen recombines, near 5000 K (Kasen & Ramirez-Ruiz 2010, doi
    // 10.1088/0004-637X/714/1/155). It is opaque, so it shines by the law of the star surface,
    // as many times fainter than its star as the black body says, and never brighter.
    float g = pow(vShift, 1.0 / 3.0);
    float start = vDonorKelvin > 0.0 ? vDonorKelvin : min(vTemp / g, 5000.0);
    float kelvin = mix(start, min(start, 5000.0), clamp(vAge / 9.0, 0.0, 1.0)); // 9 s: by eye
    float share = vDonorKelvin > 0.0 ? min(1.0, planckShare(kelvin, vDonorKelvin)) : 1.0;
    vec3 source = starColour(kelvin, g, 1.0, vec3(share));
    outColor = debrisLight(tau, source);
    return;
  }

  if (uBhCount == 0) {
    vec3 gasColor = blackbodyRGB(vTemp); // heated gas turns from red toward blue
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

void main() {
  parcel();
  outColor *= open;
}
`;

/**
 * Pass 2b: Massive Stars & Planets Shader with MRT Event-Horizon Depth Occlusion
 */
export const BODY_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 normal;
in vec2 uv;

uniform mat4 modelMatrix;
uniform vec4 uTide; // xyz = world-space tidal axis, w = radial stretch
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;

out vec3 vNormalWorld;
out vec3 vWorldPos;
out float vCamDist;
out vec2 vUv;
/** The point on the undeformed star, for its gravity darkening. */
out vec3 vMaterial;

void main() {
  vUv = uv;
  vMaterial = position;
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
uniform vec3 uBeta;          // velocity of the star as a share of the speed of light
uniform vec4 uHole;          // the hole of a one-hole scene: xyz and rs (0: none)
uniform float uDopplerStrength;
uniform sampler2D uMap;      // surface albedo of this planet
uniform vec4 uLight[4];      // xyz = light source, w = its black body temperature (0 = off)
uniform vec4 uLightPower;

in vec2 vUv;
in vec3 vNormalWorld;
in vec3 vWorldPos;
in float vCamDist;
in vec3 vMaterial;
uniform vec4 uTide;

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

${STAR_LIGHT_GLSL}
// Lambert's law: a surface element shows this part of what falls on it, from any direction.
float lambert(vec3 n, vec3 toLight) {
  return max(dot(n, toLight), 0.0);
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
    // The law of the traced star, at rest: granules are far below a pixel, so no grain.
    // The shift of the traced star (geodesicRaymarch.glsl.ts), along a straight ray.
    vec3 beta = uBeta / max(1.0, length(uBeta) / 0.95);
    float shift = sqrt(1.0 - dot(beta, beta)) / (1.0 - dot(viewDir, beta));
    float lapse = sqrt(max(0.0, 1.0 - uHole.w / max(length(vWorldPos - uHole.xyz), 1e-4)));
    float cameraLapse = sqrt(max(1e-7, 1.0 - uHole.w / max(length(uCamPos - uHole.xyz), 1e-4)));
    float g = mix(1.0, lapse * shift / cameraLapse, uDopplerStrength);
    float zone = gravityDarkening(dot(uTide.xyz, normalize(vMaterial)), uTide.w, uTempK);
    vec3 col = starColour(uTempK, g, zone, limbDarkening(ndotv));
    // Alpha is the surface's light, for the glare (postprocess.glsl.ts).
    outColor = vec4(col, max(col.r, max(col.g, col.b)));
  } else {
    // A planet only reflects: disk and star light by Lambert's law, so day and night
    // follow the sources. The faint white fill is the light of the star field,
    // raised so that the night side still shows its surface. Brightness is not
    // dimmed with distance: a far planet would be black at this exposure.
    vec3 n = normalize(vNormalWorld);
    vec3 light = vec3(0.07);
    for (int i = 0; i < 4; i++) {
      if (uLight[i].w <= 0.0) continue;
      light += blackbodyRGB(uLight[i].w) * uLightPower[i] * lambert(n, normalize(uLight[i].xyz - vWorldPos));
    }
    // Coverage of the edge pixel smooths the outline of a small disk.
    float edge = sqrt(max(1.0 - ndotv * ndotv, 0.0));
    float alpha = clamp((1.0 - edge) / max(fwidth(edge), 1e-5), 0.0, 1.0);
    outColor = vec4(texture(uMap, vUv).rgb * light * 1.25, alpha);
  }
}
`;
