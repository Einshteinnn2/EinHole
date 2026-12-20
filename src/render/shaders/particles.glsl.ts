/**
 * Pass 2: 3D N-Body Test Particles with Analytical Gravitational Lensing
 * and Event Horizon Depth Occlusion against Pass 1 MRT depth buffer.
 */
export const PARTICLES_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in float aTemp;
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

void main() {
  vAlive = mod(aFlags, 2.0);
  vTidal = step(1.5, aFlags);
  vTemp = aTemp;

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
  float tidalBoost = mix(1.0, 1.45, vTidal);
  gl_PointSize = clamp(uPointSize * atten * tidalBoost * uPixelRatio, 1.25, 16.0);
}
`;

export const PARTICLES_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform sampler2D uHorizonDepth;
uniform vec2 uResolution;
uniform float uOpacity;

in float vTemp;
in float vCamDist;
in float vAlive;
in float vTidal;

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
  vec2 horizonSample = texture(uHorizonDepth, screenUv).rg;
  if (horizonSample.g > 0.5 && vCamDist > horizonSample.r) {
    discard;
  }

  // Soft radial HDR plasma sprite (no hard squares or cartoonish sparks)
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;

  float core = exp(-r2 * 22.0);
  float halo = exp(-r2 * 7.5) * 0.42;
  float intensity = (core + halo) * uOpacity;

  vec3 col = blackbodyRGB(vTemp);
  float hdrGain = mix(0.32, 0.72, vTidal) * (0.7 + 0.9 * clamp((vTemp - 3000.0) / 14000.0, 0.0, 1.0));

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
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;

out vec3 vNormalWorld;
out vec3 vWorldPos;
out float vCamDist;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  vCamDist = length(wp.xyz - uCamPos);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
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
  vec2 horizonSample = texture(uHorizonDepth, screenUv).rg;
  if (horizonSample.g > 0.5 && vCamDist > horizonSample.r) {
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
