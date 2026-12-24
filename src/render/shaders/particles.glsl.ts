/**
 * Pass 2: 3D N-Body Test Particles with Analytical Gravitational Lensing
 * and Event Horizon Depth Occlusion against Pass 1 MRT depth buffer.
 */
export const PARTICLES_VERT = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec3 position;
in vec3 aGas; // temperature, mass and age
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

flat out int vKind; // 0 gas, 1 dust, 2 H II knot, 3 young star, 4 rock
out float vWeight;
out float vTemp;
out float vCamDist;
out float vAlive;
out float vTidal;
out float vEmission;
out vec2 vStreak; // on-screen flow direction, length = elongation
out float vAge;

void main() {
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
    if (near > 9.0 && h < 0.24) vKind = 1;
    else if (near > 9.0 && h > 0.993) vKind = 2;
    else if (near > 9.0 && h > 0.988) vKind = 3;
    else if (h > 0.40 && h < 0.45) vKind = 4;
  }

  vec3 displacedPos = worldPos + lensedOffset;
  vec4 mvPos = modelViewMatrix * vec4(displacedPos, 1.0);
  vCamDist = length(worldPos - uCamPos);

  gl_Position = projectionMatrix * mvPos;
  float atten = 115.0 / max(-mvPos.z, 1.5);
  float spread = 1.0;
  if (vTidal > 0.5) {
    // Stripped stellar plasma: stretched along its motion, spreading with age.
    float expansion = 1.0 + 0.12 * min(aGas.z, 6.0);
    spread = 2.4 * expansion;
    vEmission = (0.09 / (expansion * expansion) + 0.02) * (1.0 - smoothstep(0.7, 1.0, aGas.z / uDebrisLife));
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
    if (speed > 1e-4) vStreak = flow / speed * (1.0 + min(speed * 30.0, 2.0));
    // Spaghettification: the tide grows as 1/r^3 and draws matter toward the hole.
    if (near < 8.0) {
      vec4 inward = projectionMatrix * modelViewMatrix * vec4(displacedPos + toHole * 0.1, 1.0);
      vec2 radial = (inward.xy / inward.w - gl_Position.xy / gl_Position.w) * vec2(uAspect, 1.0);
      float tide = min(1.0, pow(3.0 / max(near, 1.2), 3.0));
      if (length(radial) > 1e-5) {
        vec2 dir = normalize(radial);
        vec2 along = normalize(vStreak);
        if (dot(dir, along) < 0.0) dir = -dir;
        vStreak = normalize(mix(along, dir, tide)) * (length(vStreak) + 2.5 * tide);
      }
    }
    spread = (uBhCount > 1 ? 1.6 : 1.15) * length(vStreak);
    spread *= vKind == 1 ? 3.6 : vKind == 2 ? 2.6 : vKind == 3 ? 1.5 : 1.0;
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

flat in int vKind;
in float vWeight;
in float vTemp;
in float vCamDist;
in float vAlive;
in float vTidal;
in float vEmission;
in vec2 vStreak;
in float vAge;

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
    // gl_PointCoord has y down, clip space has y up.
    float stretch = length(vStreak);
    vec2 along = vStreak / stretch;
    vec2 q = vec2(d.x, -d.y);
    float u = dot(q, along);
    float v = dot(q, vec2(-along.y, along.x)) * stretch;
    float e2 = u * u + v * v;
    float fade = 1.0 - smoothstep(0.12, 0.25, max(e2, r2));
    // Fresh plasma is blue-white, it cools through yellow to ember orange.
    float cool = clamp(vAge / 7.0, 0.0, 1.0);
    vec3 glow = mix(vec3(0.48, 0.66, 1.0), vec3(1.0, 0.74, 0.46), smoothstep(0.0, 0.5, cool));
    glow = mix(glow, vec3(1.0, 0.36, 0.05), smoothstep(0.45, 1.0, cool));
    vec3 plasma = vec3(1.0, 0.95, 0.9) * exp(-60.0 * e2) * (1.0 - 0.6 * cool) + glow * exp(-13.0 * e2);
    outColor = vec4(plasma * vEmission * fade * uOpacity, 0.0);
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
  outColor = vec4(col * hdrGain * intensity * vWeight, 0.0);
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
