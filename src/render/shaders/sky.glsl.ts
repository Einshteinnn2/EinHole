/**
 * The sky: real star data, read for each ray straight from the two maps, so a star is as sharp as
 * the data. A copy into a cube map first blurred it: the cube was coarser than the map.
 * Maps: NASA/Goddard Space Flight Center Scientific Visualization Studio,
 * Deep Star Maps 2020 (svs.gsfc.nasa.gov/4851). Gaia DR2: ESA/Gaia/DPAC.
 */
// Toward the celestial poles a ray pixel spans many texels of longitude but few of
// latitude. Without anisotropic filtering the long side picks the mip level and blurs both.
export const SKY_ANISOTROPY = 16;

export const SKY_GLSL = /* glsl */ `
uniform sampler2D uStars;    // equirectangular, equatorial coordinates
uniform sampler2D uMilkyWay;

// World direction to map coordinates. The galactic centre lies just behind
// the first views of the hole scenes (they look down at them), the galactic plane tilted across it, so the
// lensed band shows how space is curved around each hole.
vec2 skyUv(vec3 dir) {
  const vec3 centre = vec3(-0.1300, -0.3700, -0.9199);   // world direction of Sgr A*
  const vec3 north = vec3(-0.6669, 0.7192, -0.1950);     // world galactic north
  vec3 galactic = vec3(dot(dir, centre), dot(dir, cross(north, centre)), dot(dir, north));
  // Columns: galactic centre, l = 90 and the north pole in equatorial axes.
  vec3 q = mat3(-0.054876, -0.873437, -0.483835,
                 0.494109, -0.444830,  0.746982,
                -0.867666, -0.198076,  0.455984) * galactic;
  float ra = atan(q.y, q.x);
  return vec2(fract(0.5 - ra / 6.28318530718), 0.5 + asin(clamp(q.z, -1.0, 1.0)) / 3.14159265359);
}

// RGB = stars and galaxy, A = unresolved glow of the Milky Way.
vec4 skyTexel(vec3 dir) {
  vec2 uv = skyUv(dir);
  // The map wraps in longitude: a step across the seam is not a step across the whole sky.
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  return vec4(textureGrad(uStars, uv, dx, dy).rgb,
              dot(textureGrad(uMilkyWay, uv, dx, dy).rgb, vec3(0.2126, 0.7152, 0.0722)));
}
`;
