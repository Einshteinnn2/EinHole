/**
 * Pass 3: Linear HDR Dual-Kawase Bloom (veiling glare, no threshold) + ACES Filmic Tone Mapping
 */

export const BLIT_COPY_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;
uniform sampler2D uSource;
out vec4 outColor;

void main() {
  outColor = texture(uSource, vUv);
}
`;

export const BRIGHT_PASS_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;
uniform sampler2D uSource;
out vec4 outColor;

void main() {
  // A lens scatters a part of all light, so no threshold. Only extreme fireflies are cut.
  // Alpha above 1 is the light of a star surface in this pixel. That surface is shown through a
  // dark filter (optical density 2): its glare comes from its full brightness, a hundred times what it
  // shows. Only that much of the pixel is multiplied, not the gas or disk light in front of it
  // (exact while both have the same hue: one alpha value holds no colour).
  vec3 light = texture(uSource, vUv).rgb;
  float peak = max(light.r, max(light.g, light.b));
  float surface = clamp(texture(uSource, vUv).a - 1.0, 0.0, peak);
  outColor = vec4(min(light * (1.0 + 99.0 * surface / max(peak, 1e-4)), vec3(240.0)), 1.0);
}
`;

export const KAWASE_DOWN_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uHalfPixel;
out vec4 outColor;

void main() {
  vec3 sum = texture(uSource, vUv).rgb * 4.0;
  sum += texture(uSource, vUv - uHalfPixel.xy).rgb;
  sum += texture(uSource, vUv + uHalfPixel.xy).rgb;
  sum += texture(uSource, vUv + vec2(uHalfPixel.x, -uHalfPixel.y)).rgb;
  sum += texture(uSource, vUv - vec2(uHalfPixel.x, -uHalfPixel.y)).rgb;
  outColor = vec4(sum * 0.125, 1.0);
}
`;

export const KAWASE_UP_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uHalfPixel;
uniform sampler2D uAdd; // the blur of this width, on the way down
uniform float uBelow; // weight of the wider blurs that arrive from below
uniform float uWeight; // weight of this width
out vec4 outColor;

void main() {
  vec3 sum = texture(uSource, vUv + vec2(-uHalfPixel.x * 2.0, 0.0)).rgb;
  sum += texture(uSource, vUv + vec2(-uHalfPixel.x, uHalfPixel.y)).rgb * 2.0;
  sum += texture(uSource, vUv + vec2(0.0, uHalfPixel.y * 2.0)).rgb;
  sum += texture(uSource, vUv + vec2(uHalfPixel.x, uHalfPixel.y)).rgb * 2.0;
  sum += texture(uSource, vUv + vec2(uHalfPixel.x * 2.0, 0.0)).rgb;
  sum += texture(uSource, vUv + vec2(uHalfPixel.x, -uHalfPixel.y)).rgb * 2.0;
  sum += texture(uSource, vUv + vec2(0.0, -uHalfPixel.y * 2.0)).rgb;
  sum += texture(uSource, vUv + vec2(-uHalfPixel.x, -uHalfPixel.y)).rgb * 2.0;
  outColor = vec4(uBelow * sum / 12.0 + uWeight * texture(uAdd, vUv).rgb, 1.0);
}
`;

export const ACES_COMPOSITE_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

in vec2 vUv;
uniform sampler2D uSceneHdr;
uniform sampler2D uBloomHdr;
uniform sampler2D uHorizonDepth;
uniform float uBloomIntensity;
uniform float uExposure;
uniform vec4 uRipple; // xy = merger on screen, z = remaining strength, w = aspect

out vec4 outColor;

// ACES Filmic Tone Mapping Curve (Narkowicz 2015 fit)
vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 uv = vUv;
  float wave = 0.0;
  if (uRipple.z > 0.0) {
    vec2 away = (vUv - uRipple.xy) * vec2(uRipple.w, 1.0);
    float dist = length(away);
    float age = 1.0 - uRipple.z;
    float front = (dist - age * 1.3) * 22.0;
    wave = exp(-front * front * 0.6) * uRipple.z;
    // Space itself stretches and squeezes as the front passes.
    uv += away / max(dist, 1e-3) * sin(front) * wave * 0.035 / vec2(uRipple.w, 1.0);
  }
  vec3 hdr = texture(uSceneHdr, uv).rgb;
  vec3 bloom = texture(uBloomHdr, uv).rgb;

  // Preserve foreground plasma and bodies, but don't light empty captured rays.
  float captured = texture(uHorizonDepth, vUv).g;
  float localLight = max(hdr.r, max(hdr.g, hdr.b));
  float glow = mix(1.0, smoothstep(0.0, 0.08, localLight), captured);
  // The veil takes its light from the sharp image: nothing is added.
  // A star surface stays behind its filter: its own glare does not wash it out.
  float filtered = clamp((texture(uSceneHdr, uv).a - 1.0) / max(max(hdr.r, max(hdr.g, hdr.b)), 1e-4), 0.0, 1.0);
  float share = min((uBloomIntensity * glow), 1.0);
  float veil = share * (1.0 - filtered);
  // No pixel is darker than the veil alone: a barely covered edge pixel would draw a dark ring.
  vec3 col = max(mix(hdr, bloom, veil), bloom * share) * uExposure;
  col += vec3(0.55, 0.75, 1.0) * (wave * 0.07 + pow(uRipple.z, 24.0) * 0.25 * step(0.001, uRipple.z));
  col = acesFilm(col);

  // Subtle physical lens vignette
  vec2 q = vUv - 0.5;
  col *= 1.0 - dot(q, q) * 0.22;

  // Linear -> sRGB gamma encoding
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  outColor = vec4(col, 1.0);
}
`;
