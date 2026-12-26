/**
 * The sky: real star data baked once into a cube map, so the per-frame cost of
 * the background is a single texture fetch.
 * RGB = stars and galaxy, A = unresolved glow of the Milky Way.
 * Maps: NASA/Goddard Space Flight Center Scientific Visualization Studio,
 * Deep Star Maps 2020 (svs.gsfc.nasa.gov/4851). Gaia DR2: ESA/Gaia/DPAC.
 */
export const SKY_BAKE_FRAG = /* glsl */ `// GLSL ES 3.00 (#version 300 es via THREE.GLSL3)
precision highp float;

uniform int uFace;
uniform float uSize;
uniform sampler2D uStars;    // equirectangular, equatorial coordinates
uniform sampler2D uMilkyWay;
out vec4 outColor;

vec3 faceDirection(vec2 pixel) {
  vec2 c = pixel / uSize * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -c.y, -c.x));
  if (uFace == 1) return normalize(vec3(-1.0, -c.y, c.x));
  if (uFace == 2) return normalize(vec3(c.x, 1.0, c.y));
  if (uFace == 3) return normalize(vec3(c.x, -1.0, -c.y));
  if (uFace == 4) return normalize(vec3(c.x, -c.y, 1.0));
  return normalize(vec3(-c.x, -c.y, -1.0));
}

// World direction to map coordinates. The galactic centre lies just behind
// the first view, the galactic plane tilted across it.
vec2 skyUv(vec3 dir) {
  const vec3 centre = vec3(-0.1203, -0.0301, -0.9923);   // world direction of Sgr A*
  const vec3 north = vec3(-0.6104, 0.7905, 0.0500);     // world galactic north
  vec3 galactic = vec3(dot(dir, centre), dot(dir, cross(north, centre)), dot(dir, north));
  // Columns: galactic centre, l = 90 and the north pole in equatorial axes.
  vec3 q = mat3(-0.054876, -0.873437, -0.483835,
                 0.494109, -0.444830,  0.746982,
                -0.867666, -0.198076,  0.455984) * galactic;
  float ra = atan(q.y, q.x);
  return vec2(fract(0.5 - ra / 6.28318530718), 0.5 + asin(clamp(q.z, -1.0, 1.0)) / 3.14159265359);
}

void main() {
  vec3 stars = vec3(0.0);
  float glow = 0.0;
  // Four taps a pixel, so faint stars do not flicker in and out.
  for (int i = 0; i < 4; i++) {
    vec2 uv = skyUv(faceDirection(gl_FragCoord.xy + vec2(float(i & 1), float(i >> 1)) * 0.5 - 0.25));
    stars += textureLod(uStars, uv, 0.0).rgb;
    glow += dot(textureLod(uMilkyWay, uv, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
  }
  outColor = vec4(stars * 0.25, glow * 0.25);
}
`;
