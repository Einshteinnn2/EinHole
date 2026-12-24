/**
 * Pass 2: 3D N-Body Test Particles with Analytical Gravitational Lensing
 * and Event Horizon Depth Occlusion against Pass 1 MRT depth buffer.
 */
export const PARTICLES_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 aGas; // temperature, mass and age
in float aFlags;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;
uniform int uBhCount;
uniform vec4 uBhPosRs[4]; // xyz = pos, w = R_s
uniform float uPointSize;
uniform float uPixelRatio;

out float vTemp;
out float vCamDist;
out float vAlive;
out float vTidal;
out float vEmission;

void main() {
  vAlive = mod(aFlags, 2.0);
  vTidal = step(1.5, aFlags);
  vTemp = aGas.x;
  vEmission = 1.0;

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

  // Analytical gravitational lensing deflection for particles behind black holes
  vec3 lensedOffset = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uBhCount) break;
    vec3 bhPos = uBhPosRs[i].xyz;
    float rs = uBhPosRs[i].w;
    vec3 camToBH = bhPos - uCamPos;
    float proj = dot(camToBH, rayDir);

    // Only deflect particles that lie behind the black hole plane relative to camera
    if (proj > 0.0 && proj < distP) {
      vec3 closestPt = uCamPos + rayDir * proj;
      vec3 perp = closestPt - bhPos;
      float b = length(perp);
      float dLS = distP - proj;
      if (b > rs * 0.45 && b < rs * 18.0) {
        // Einstein deflection angle alpha = 2 * R_s / b
        float alpha = (2.0 * rs) / max(b, rs * 0.95);
        float shift = alpha * dLS * (proj / max(distP, 1e-4));
        shift = min(shift, rs * 3.8);
        lensedOffset += (perp / max(b, 1e-5)) * shift;
      }
    }
  }

  vec3 displacedPos = worldPos + lensedOffset;
  vec4 mvPos = modelViewMatrix * vec4(displacedPos, 1.0);
  vCamDist = length(worldPos - uCamPos);

  gl_Position = projectionMatrix * mvPos;
  float atten = 115.0 / max(-mvPos.z, 1.5);
  float spread = uBhCount == 1 ? 1.8 : 1.0;
  if (vTidal > 0.5) {
    // Older parcels disperse over a larger area and lose surface brightness.
    float expansion = 1.0 + 0.48 * aGas.z;
    spread = 3.1 * expansion;
    float column = aGas.y / (expansion * expansion);
    vEmission = 0.15 * column / (column + 0.0005);
  } else if (uBhCount == 0) {
    // Broad Gaussian footprints reconstruct a cloud from its mass samples.
    spread = 3.8;
    vEmission = min(0.06, 24.0 * aGas.y);
  }
  float maxSize = uBhCount == 0 || vTidal > 0.5 ? 64.0 : 16.0;
  gl_PointSize = clamp(uPointSize * atten * spread * uPixelRatio, 1.25, maxSize);
}
`;

export const PARTICLES_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform sampler2D uHorizonDepth;
uniform vec2 uResolution;
uniform float uOpacity;
uniform highp int uBhCount;

in float vTemp;
in float vCamDist;
in float vAlive;
in float vTidal;
in float vEmission;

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

  if (vTidal > 0.5) {
    // A hot spine and a cooler diffuse envelope overlap between parcels.
    vec3 core = blackbodyRGB(vTemp);
    vec3 edge = blackbodyRGB(vTemp * 0.82);
    float fade = 1.0 - smoothstep(0.14, 0.25, r2);
    vec3 plasma = 0.62 * core * exp(-30.0 * r2) + 0.38 * edge * exp(-10.0 * r2);
    outColor = vec4(plasma * vEmission, fade * uOpacity);
    return;
  }

  if (uBhCount == 0) {
    float hot = smoothstep(2800.0, 11000.0, vTemp);
    vec3 gasColor = mix(vec3(0.25, 0.51, 1.0), vec3(1.0, 0.64, 0.32), hot);
    float weight = exp(-r2 * 18.0) * uOpacity;
    outColor = vec4(gasColor * vEmission, weight);
    return;
  }

  // With a single hole, add soft density variations to the emitting disk.
  // MRT blue holds disk opacity. Retain a faint trace for ejected particles
  // against the sky. Multi-body streams keep full emission.
  if (uBhCount == 1) {
    float gas = horizonSample.b + 0.08 * (1.0 - horizonSample.g);
    float weight = exp(-r2 * 18.0) * uOpacity;
    vec3 dust = blackbodyRGB(vTemp) * vec3(1.0, 0.56, 0.28);
    outColor = vec4(dust * (0.012 * gas), weight);
    return;
  }

  float core = exp(-r2 * 22.0);
  float halo = exp(-r2 * 7.5) * 0.42;
  float intensity = (core + halo) * uOpacity;

  vec3 col = blackbodyRGB(vTemp);
  float hdrGain = 0.32 * (0.7 + 0.9 * clamp((vTemp - 3000.0) / 14000.0, 0.0, 1.0));

  outColor = vec4(col * intensity * hdrGain, intensity);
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
    vec3 col = baseCol * diff * 1.4 + vec3(0.28, 0.52, 0.92) * rim * 0.55;
    outColor = vec4(col, 1.0);
  }
}
`;
