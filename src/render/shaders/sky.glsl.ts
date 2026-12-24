/**
 * The cocoon wall: deep-space nebulae baked once into a cube map, so the
 * per-frame cost of the background is a single texture fetch.
 * RGB = emission, A = phase of the slow "breathing" light of that region.
 */
export const SKY_BAKE_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform int uFace;
uniform float uSize;
out vec4 outColor;

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x),
        mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x),
        mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y),
    u.z);
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    v += a * noise3D(p);
    p = p * 2.03 + vec3(13.7, 7.1, 19.3);
    a *= 0.52;
  }
  return v;
}

// Sharp glowing filaments of ionized gas.
float ridged(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    float n = 1.0 - abs(2.0 * noise3D(p) - 1.0);
    v += a * n * n * n;
    p = p * 2.11 + vec3(5.2, 11.3, 2.9);
    a *= 0.55;
  }
  return v;
}

vec3 faceDirection() {
  vec2 c = gl_FragCoord.xy / uSize * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -c.y, -c.x));
  if (uFace == 1) return normalize(vec3(-1.0, -c.y, c.x));
  if (uFace == 2) return normalize(vec3(c.x, 1.0, c.y));
  if (uFace == 3) return normalize(vec3(c.x, -1.0, -c.y));
  if (uFace == 4) return normalize(vec3(c.x, -c.y, 1.0));
  return normalize(vec3(-c.x, -c.y, -1.0));
}

void main() {
  vec3 dir = faceDirection();

  // Domain warping folds the noise into billows and streams.
  vec3 q = vec3(fbm(dir * 2.1), fbm(dir * 2.1 + 7.3), fbm(dir * 2.1 + 15.1)) - 0.5;
  vec3 w = dir * 2.4 + q * 2.6;
  float clouds = fbm(w);
  float threads = ridged(w * 1.7 + q * 1.5);
  float dust = smoothstep(0.42, 0.66, fbm(dir * 4.6 + q * 3.0 + 21.0));

  // Large color provinces around the cocoon.
  float a = fbm(dir * 1.25 + 3.1);
  float b = fbm(dir * 1.25 + 11.7);
  vec3 tint = vec3(0.04, 0.10, 0.24);
  tint = mix(tint, vec3(0.02, 0.34, 0.36), smoothstep(0.44, 0.60, a));
  tint = mix(tint, vec3(0.42, 0.07, 0.30), smoothstep(0.46, 0.62, b));
  tint = mix(tint, vec3(0.55, 0.22, 0.05), smoothstep(0.56, 0.70, fbm(dir * 1.7 + 29.0)));

  float body = pow(smoothstep(0.43, 0.80, clouds), 2.4);
  float veins = pow(threads, 2.6) * body;
  vec3 col = tint * body * 0.42 + (tint * 1.6 + vec3(0.10)) * veins * 1.8;

  // Galactic band with a warm core.
  vec3 galUp = normalize(vec3(0.24, 0.88, -0.41));
  float lat = dot(dir, galUp) + q.x * 0.22;
  float band = exp(-lat * lat * 16.0);
  float grain = pow(fbm(dir * 14.0 + q * 4.0), 3.0);
  col += band * (vec3(0.11, 0.07, 0.05) * pow(clouds, 2.0) + vec3(0.34, 0.28, 0.23) * grain);

  col *= 1.0 - 0.82 * dust * (0.35 + 0.65 * band);
  col += vec3(0.0025, 0.004, 0.010);

  outColor = vec4(col, fbm(dir * 3.0 + 41.0));
}
`;
