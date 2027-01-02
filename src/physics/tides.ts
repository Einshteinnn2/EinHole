import { norm } from './types.ts';
import type { MassiveBody, PhysicsConfig, TidalField } from './types.ts';

/** Length/width of an n = 3/2 star at Roche contact (Antonetti & Goodman 2022, Table 1, q = 1e-4). */
const CONTACT_STRETCH = (10.686 / 6.902) ** (2 / 3);

/** Roche lobe radius of a star with q = its mass / companion mass, per separation. */
export function rocheLobe(q: number): number {
  const k = Math.cbrt(q);
  return 0.49 * k * k / (0.6 * k * k + Math.log(1 + k));
}

/**
 * Stretch along the strongest radial tide. Compare 2GM/r³ to the star's
 * restoring frequency squared Gm/R³. This is a bounded equilibrium model,
 * not a fluid solver. The renderer compresses both short axes by 1/√stretch.
 */
export function tidalField(bodies: readonly MassiveBody[], config: PhysicsConfig, star: MassiveBody): TidalField | null {
  if (!config.enableTidalDisruption || !star.active || star.kind === 'black_hole' ||
      star.mass <= 0 || star.radius <= 0) return null;
  const G = config.G;
  if (G <= 0) return null;
  let field: TidalField | null = null;
  for (const bh of bodies) {
    if (!bh.active || bh === star || bh.mass <= 0) continue;
    const dx = bh.posX - star.posX;
    const dy = bh.posY - star.posY;
    const dz = bh.posZ - star.posZ;
    const distance = norm(dx, dy, dz);
    if (distance <= bh.radius || distance === 0) continue;
    const gradient = 2 * G * bh.mass / distance ** 3;
    // A hole strips at the fluid Roche limit, a star at the donor's Roche lobe (Eggleton 1983).
    const roche = bh.kind === 'black_hole'
      ? 2.44 * star.radius * Math.cbrt(bh.mass / star.mass)
      : star.radius / rocheLobe(star.mass / bh.mass);
    if (bh.kind !== 'black_hole') {
      // A lobe exists only for a bound pair, and another star takes the gas only when the
      // donor fills that lobe and no hole is already stripping it.
      const v2 = (bh.velX - star.velX) ** 2 + (bh.velY - star.velY) ** 2 + (bh.velZ - star.velZ) ** 2;
      if (distance >= roche || v2 / 2 >= G * (star.mass + bh.mass) / distance) continue;
      if (field && (field.source.kind !== 'black_hole' ? roche / distance <= field.roche / field.distance
        : field.distance < field.roche)) continue;
    } else if (field) {
      if (field.source.kind !== 'black_hole' && distance >= roche) continue;
      if (field.source.kind === 'black_hole' && gradient <= field.gradient) continue;
    }
    const restoring = G * star.mass / star.radius ** 3;
    field = {
      source: bh,
      x: dx / distance, y: dy / distance, z: dz / distance,
      // A whole star is at most as long as at Roche contact; past that it sheds and breaks up.
      stretch: Math.min(CONTACT_STRETCH, 1 / Math.max(0.4, 1 - gradient / restoring)),
      distance,
      roche,
      gradient,
    };
  }
  return field;
}
