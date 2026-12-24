/**
 * Pass 3: Linear HDR Dual-Kawase Bloom (soft-knee threshold) + ACES Filmic Tone Mapping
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
uniform float uThreshold;
uniform float uKnee;
out vec4 outColor;

void main() {
  vec3 c = texture(uSource, vUv).rgb;
  // Clamp extreme fireflies before bloom
  c = min(c, vec3(24.0));
  float br = max(c.r, max(c.g, c.b));
  float soft = br - uThreshold + uKnee;
  soft = clamp(soft, 0.0, 2.0 * uKnee);
  soft = (soft * soft) / max(4.0 * uKnee + 1e-5, 1e-5);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  outColor = vec4(c * max(contrib, 0.0), 1.0);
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
  outColor = vec4(sum / 12.0, 1.0);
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
  vec3 hdr = texture(uSceneHdr, vUv).rgb;
  vec3 bloom = texture(uBloomHdr, vUv).rgb;

  // Preserve foreground plasma and bodies, but don't light empty captured rays.
  float captured = texture(uHorizonDepth, vUv).g;
  float localLight = max(hdr.r, max(hdr.g, hdr.b));
  float glow = mix(1.0, smoothstep(0.0, 0.08, localLight), captured);
  vec3 col = (hdr + bloom * (uBloomIntensity * glow)) * uExposure;
  col = acesFilm(col);

  // Subtle physical lens vignette
  vec2 q = vUv - 0.5;
  col *= 1.0 - dot(q, q) * 0.22;

  // Linear -> sRGB gamma encoding
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  outColor = vec4(col, 1.0);
}
`;
