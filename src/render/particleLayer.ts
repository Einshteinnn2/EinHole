/** The parcels drawn as points: the buffers that carry them to the card and the uniforms that light them. */
import * as THREE from 'three';
import type { PhysicsView } from '../physics/view.ts';
import { PARTICLE_FLAG_TIDAL } from '../physics/particlePool.ts';
import { MAX_PARTICLES } from '../physics/types.ts';
import { PARTICLES_FRAG, PARTICLES_VERT } from './shaders/particles.glsl.ts';
import { TornColumn } from './debrisColumn.ts';
import type { RenderSettings } from './types.ts';

/** What the frame already knows and the points need. */
export interface ParticleFrame {
  camera: THREE.PerspectiveCamera;
  settings: RenderSettings;
  bhCount: number;
  /** The first hole: position and drawn horizon, disk normal, disk radii. */
  hole: THREE.Vector4;
  axis: THREE.Vector4;
  disk: THREE.Vector4;
  diskMassFactor: number;
  pixelRatio: number;
  horizonDepth: THREE.Texture;
  fullW: number;
  fullH: number;
}

export class ParticleLayer {
  readonly points: THREE.Points;
  private readonly particleGeometry: THREE.BufferGeometry;
  private readonly particlePositions: Float32Array;
  private readonly particleGas: Float32Array;
  private readonly particleVelocity = new Float32Array(MAX_PARTICLES * 3);
  private readonly particleVelAttr = new THREE.BufferAttribute(this.particleVelocity, 3);
  private readonly particleFlags: Float32Array;
  private readonly particleSqueezeAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
  private readonly particlePosAttr: THREE.BufferAttribute;
  private readonly particleGasAttr: THREE.BufferAttribute;
  private readonly particleDonorAttr: THREE.BufferAttribute;
  /** Surface temperature of bodies seen so far: gas torn from one keeps it after the body is gone. */
  private readonly donorKelvin = new Map<number, number>();
  private readonly tornColumn = new TornColumn(MAX_PARTICLES);
  private readonly particleFlagAttr: THREE.BufferAttribute;
  private readonly particleMaterial: THREE.RawShaderMaterial;

  constructor(settings: RenderSettings, bhPosRs: THREE.Vector4[]) {
    this.particlePositions = new Float32Array(MAX_PARTICLES * 3);
    this.particleGas = new Float32Array(MAX_PARTICLES * 3);
    this.particleFlags = new Float32Array(MAX_PARTICLES);

    this.particleGeometry = new THREE.BufferGeometry();
    this.particlePosAttr = new THREE.BufferAttribute(this.particlePositions, 3);
    this.particlePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.particleGasAttr = new THREE.BufferAttribute(this.particleGas, 3);
    this.particleGasAttr.setUsage(THREE.DynamicDrawUsage);
    this.particleFlagAttr = new THREE.BufferAttribute(this.particleFlags, 1);
    this.particleFlagAttr.setUsage(THREE.DynamicDrawUsage);

    this.particleGeometry.setAttribute('position', this.particlePosAttr);
    this.particleVelAttr.setUsage(THREE.DynamicDrawUsage);
    this.particleGeometry.setAttribute('aVelocity', this.particleVelAttr);
    this.particleGeometry.setAttribute('aGas', this.particleGasAttr);
    this.particleDonorAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
    this.particleDonorAttr.setUsage(THREE.DynamicDrawUsage);
    this.particleGeometry.setAttribute('aDonor', this.particleDonorAttr);
    this.particleGeometry.setAttribute('aFlags', this.particleFlagAttr);
    this.particleSqueezeAttr.setUsage(THREE.DynamicDrawUsage);
    this.particleGeometry.setAttribute('aSqueeze', this.particleSqueezeAttr);

    this.particleMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: PARTICLES_VERT,
      fragmentShader: PARTICLES_FRAG,
      transparent: true,
      // Bodies are the only depth in the frame: parcels behind one are hidden.
      depthTest: true,
      depthWrite: false,
      // Premultiplied: glowing gas outputs alpha 0 and adds, torn gas also absorbs.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        uTempScale: { value: 1 },
        uLodStride: { value: 1 },
        uCamPos: { value: new THREE.Vector3() },
        uBhCount: { value: 0 },
        uBhPosRs: { value: bhPosRs },
        uPointSize: { value: settings.particleSize },
        uPixelRatio: { value: 1 },
        uAspect: { value: 1 },
        uHorizonDepth: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uOpacity: { value: settings.particleOpacity },
        uLightSpeed: { value: 5 },
        uDopplerStrength: { value: settings.dopplerStrength },
        uMeanMass: { value: 1e-4 },
        uHideDisk: { value: 0 },
        uDiskSlab: { value: new THREE.Vector4() },
        uDiskSheet: { value: new THREE.Vector2(1, 0) },
      },
    });
    this.points = new THREE.Points(this.particleGeometry, this.particleMaterial);
    this.points.frustumCulled = false;
      }

  /** Copies the parcels to the buffers. Returns the summed mass of the live ones. */
  fill(engine: PhysicsView): number {
    // Pack SoA particle buffers into GPU BufferAttributes (zero allocation)
    const p = engine.particles;
    const count = p.count;
    const posDst = this.particlePositions;
    const gasDst = this.particleGas;
    const flagDst = this.particleFlags;
    const px = p.posX;
    const py = p.posY;
    const pz = p.posZ;
    const pTemp = p.temp;
    const pFlags = p.flags;

    // Draw every parcel where it is at this frame, not at its last physics sample.
    const lag = engine.frameLag;
    const gasLag = engine.gasLag;
    // A new scene reuses ids, so a body that is no star takes its id's old mark away.
    for (const b of engine.bodies) {
      if (b.kind === 'star') this.donorKelvin.set(b.id, b.colorTemp);
      else this.donorKelvin.delete(b.id);
    }
    const donorDst = this.particleDonorAttr.array;
    let massSum = 0;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const t = pFlags[i] & PARTICLE_FLAG_TIDAL ? lag : gasLag;
      posDst[i3] = px[i] + t * p.velX[i];
      posDst[i3 + 1] = py[i] + t * p.velY[i];
      posDst[i3 + 2] = pz[i] + t * p.velZ[i];
      gasDst[i3] = pTemp[i];
      gasDst[i3 + 1] = this.tornColumn.mass(p, i, engine.donorDensity); // only torn gas changes
      if (pFlags[i]) massSum += p.mass[i];
      gasDst[i3 + 2] = p.age[i];
      flagDst[i] = pFlags[i];
      this.particleSqueezeAttr.array[i] = p.squeeze[i];
      // Below zero: no donor star, and the mark of merger ejecta.
      donorDst[i] = this.donorKelvin.get(p.donor[i]) ?? Math.min(0, p.donor[i]);
      this.particleVelocity[i3] = p.velX[i];
      this.particleVelocity[i3 + 1] = p.velY[i];
      this.particleVelocity[i3 + 2] = p.velZ[i];
    }
    this.particleGeometry.setDrawRange(0, count);
    // Upload the parcels in use, not the whole pool.
    for (const attr of [this.particlePosAttr, this.particleVelAttr, this.particleGasAttr, this.particleDonorAttr, this.particleFlagAttr, this.particleSqueezeAttr]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, count * attr.itemSize);
      attr.needsUpdate = true;
    }
    return massSum;
  }

  /** What `light` gave the dots about the ray-traced disk: the card gas follows the same rule. */
  get disk() {
    const u = this.particleMaterial.uniforms;
    return { slab: u.uDiskSlab.value as THREE.Vector4, sheet: u.uDiskSheet.value as THREE.Vector2 };
  }

  light(engine: PhysicsView, frame: ParticleFrame): void {
    const { camera, settings, bhCount, hole, axis, disk, diskMassFactor, pixelRatio, horizonDepth, fullW, fullH } = frame;
    const p = engine.particles;
    const p2u = this.particleMaterial.uniforms;
    p2u.uCamPos.value.copy(camera.position);
    p2u.uBhCount.value = bhCount;
    p2u.uDiskSlab.value.set(axis.x, axis.y, axis.z, disk.y);
    p2u.uDiskSheet.value.set(Math.max(1e-3, hole.w * settings.diskThickness),
      bhCount === 1 ? Math.min(1, settings.diskDensity * diskMassFactor) : 0);
    p2u.uTempScale.value = settings.diskTemperature;
    // Once several parcels share a pixel, draw one of them with their summed light.
    const pixelsPerUnit = fullH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))
      * Math.max(1, camera.position.length()));
    const pixelsPerParcel = (Math.PI * (25 * pixelsPerUnit) ** 2) / Math.max(1, p.aliveCount);
    p2u.uLodStride.value = Math.min(8, Math.max(1, Math.ceil(2 / (settings.detail * pixelsPerParcel))));
    p2u.uPointSize.value = settings.particleSize;
    p2u.uPixelRatio.value = pixelRatio;
    p2u.uAspect.value = camera.aspect;
    p2u.uHorizonDepth.value = horizonDepth;
    p2u.uResolution.value.set(fullW, fullH);
    p2u.uOpacity.value = settings.particleOpacity;
    p2u.uLightSpeed.value = engine.config.c;
    p2u.uDopplerStrength.value = settings.dopplerStrength;
  }

  /** `hideDisk`: the card draws the disk itself. */
  setDisk(hideDisk: boolean, meanMass: number): void {
    this.particleMaterial.uniforms.uHideDisk.value = hideDisk ? 1 : 0;
    this.particleMaterial.uniforms.uMeanMass.value = meanMass;
  }

  dispose(): void {
    this.particleGeometry.dispose();
    this.particleMaterial.dispose();
  }
}
