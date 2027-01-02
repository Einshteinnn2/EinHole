import * as THREE from 'three';
import type { PhysicsView } from '../physics/view.ts';
import { ringdown } from '../physics/laws.ts';
import { SCENE_RADIUS } from '../physics/types.ts';
import {
  AudioModulation,
  DEFAULT_RENDER_SETTINGS,
  RenderSettings,
  ZERO_AUDIO_MODULATION,
} from './types.ts';
import {
  FULLSCREEN_VERT,
  BODY_MAX,
  GEODESIC_RAYMARCH_FRAG,
} from './shaders/geodesicRaymarch.glsl.ts';
import { BLIT_COPY_FRAG } from './shaders/postprocess.glsl.ts';
import { GlarePass } from './glarePass.ts';
import { FrameTargets } from './frameTargets.ts';
import { ToolOverlays } from './toolOverlays.ts';
import { BodyMeshes } from './bodyMeshes.ts';
import { createNoiseTexture } from './noiseTexture.ts';
import { DiskColumnTexture } from './diskColumnTexture.ts';
import { ParticleLayer } from './particleLayer.ts';
import type { DiskGas } from './gas/pass.ts';
import { SkyWall } from './skyWall.ts';

const MAX_RENDER_BHS = 4;
/** A click this close to the image of a body picks it. */
const PICK_CSS_PX = 8;
const RIPPLE_SECONDS = 3.5;

/** Screen brightness per unit of the engine's jet power: a linear gain, a display choice. */
const JET_GLOW = 200;

export class RelativisticRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly settings: RenderSettings;

  private readonly gasViewProjection = new THREE.Matrix4();
  contextLost = false;

  // Fullscreen quad scene for Pass 1 and Pass 3
  private readonly quadScene: THREE.Scene;
  private readonly quadCamera: THREE.OrthographicCamera;
  private readonly quadMesh: THREE.Mesh;

  private readonly targets: FrameTargets;

  private readonly pass1Material: THREE.RawShaderMaterial;

  private readonly blitMaterial: THREE.RawShaderMaterial;
  private readonly overlayScene: THREE.Scene;

  private readonly particles: ParticleLayer;
  private readonly bodies: BodyMeshes;

  private readonly overlays: ToolOverlays;
  private readonly glare: GlarePass;

  private readonly sky = new SkyWall();
  private readonly noiseTexture = createNoiseTexture();
  private readonly diskColumn = new DiskColumnTexture();
  /** What lights the planets: position and temperature of up to four disks and stars. */
  private readonly lights = Array.from({ length: 4 }, () => new THREE.Vector4());
  private readonly lightPower = new THREE.Vector4();
  private lightCount = 0;
  private diskLight = -1;
  private readonly bhGM = new Float32Array(MAX_RENDER_BHS);
  private readonly jetPower = [0, 0, 0, 0];
  private readonly ringdown = new THREE.Vector4();
  private readonly bhPosRs: THREE.Vector4[] = Array.from(
    { length: MAX_RENDER_BHS },
    () => new THREE.Vector4()
  );
  private readonly bhDiskNormalSpin: THREE.Vector4[] = Array.from(
    { length: MAX_RENDER_BHS },
    () => new THREE.Vector4(0, 1, 0, 0.8)
  );
  private readonly bhDiskParams: THREE.Vector4[] = Array.from(
    { length: MAX_RENDER_BHS },
    () => new THREE.Vector4(2.6, 12.0, 6500, 0)
  );

  private readonly camBasisMat = new THREE.Matrix3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();

  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;

  constructor(canvas: HTMLCanvasElement, settings?: Partial<RenderSettings>) {
    this.settings = { ...DEFAULT_RENDER_SETTINGS, ...settings };

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('EinHole requires WebGL2 support.');
    }

    // Enable floating-point color buffer extension if supported
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_color_buffer_half_float');

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context: gl,
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(this.settings.fov, 1, 0.1, 2.1 * SCENE_RADIUS);
    this.camera.position.set(0, 8.5, 34);

    // Fullscreen quad setup
    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)
    );

    this.pass1Material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: GEODESIC_RAYMARCH_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uResolution: { value: new THREE.Vector2(1, 1) },
        uCamPos: { value: new THREE.Vector3() },
        uCamBasis: { value: this.camBasisMat },
        uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(this.settings.fov * 0.5)) },
        uAspect: { value: 1 },
        uTime: { value: 0 },
        uLightSpeed: { value: 0 },
        uBhGM: { value: this.bhGM },
        uDiskGas: { value: this.diskColumn.texture },
        uStarPosRadius: { value: Array.from({ length: BODY_MAX }, () => new THREE.Vector4()) },
        uStarAxisStretch: { value: Array.from({ length: BODY_MAX }, () => new THREE.Vector4()) },
        uStarVelocityTemp: { value: Array.from({ length: BODY_MAX }, () => new THREE.Vector4()) },
        uStarMap: { value: new Float32Array(BODY_MAX) },
        uPlanetMap0: { value: null },
        uPlanetMap1: { value: null },
        uLight: { value: this.lights },
        uLightPower: { value: this.lightPower },
        uBhCount: { value: 0 },
        uBhPosRs: { value: this.bhPosRs },
        uRingdown: { value: this.ringdown },
        uBhDiskNormalSpin: { value: this.bhDiskNormalSpin },
        uBhDiskParams: { value: this.bhDiskParams },
        uDiskThickness: { value: new THREE.Vector4() },
        uDiskTempScale: { value: this.settings.diskTemperature },
        uDiskDensity: { value: this.settings.diskDensity },
        uDopplerStrength: { value: this.settings.dopplerStrength },
        uNebulaBrightness: { value: this.settings.nebulaBrightness },
        uStarBrightness: { value: this.settings.starBrightness },
        uAudioTurbulence: { value: 0 },
        uStars: { value: this.sky.maps[0] },
        uMilkyWay: { value: this.sky.maps[1] },
        uNoise: { value: this.noiseTexture },
        uFlash: { value: this.sky.flashes.map((f) => f.uniform) },
        uJet: { value: this.jetPower },
      },
    });

    this.quadMesh = new THREE.Mesh(quadGeo, this.pass1Material);
    this.quadMesh.frustumCulled = false;
    this.quadScene.add(this.quadMesh);

    this.blitMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLIT_COPY_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSource: { value: null },
      },
    });

    // Pass 2: Overlay 3D Scene (Particles + Stars/Planets + Trajectory/Impulse)
    this.overlayScene = new THREE.Scene();

    this.particles = new ParticleLayer(this.settings, this.bhPosRs);
    this.overlayScene.add(this.particles.points);

    this.bodies = new BodyMeshes(this.overlayScene, this.lights, this.lightPower);

    this.overlays = new ToolOverlays(this.overlayScene);

    this.glare = new GlarePass(this.renderer, this.quadScene, this.quadCamera, this.quadMesh);

    this.targets = new FrameTargets(this.renderer, this.camera, this.settings, this.glare);
    this.targets.allocate(window.innerWidth || 1280, window.innerHeight || 720);

    // WebGL context loss/recovery listeners
    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
      this.targets.allocate(this.targets.width, this.targets.height);
    };
    canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
  }

  /** Resolution budget: ray grid, sharpness and how early far gas is summed. */
  setDetail(detail: number): void {
    this.settings.detail = detail;
    this.settings.drsMaxScale = detail;
    this.settings.drsMinScale = Math.min(0.5, detail);
    this.targets.drsScale = this.settings.drsMaxScale;
    this.targets.allocate(this.targets.width, this.targets.height);
  }

  /** The share of the ray grid that is traced now. */
  get drsScale(): number {
    return this.targets.drsScale;
  }

  resize(cssWidth: number, cssHeight: number): void {
    if (cssWidth <= 0 || cssHeight <= 0) return;
    this.targets.allocate(cssWidth, cssHeight);
  }

  updateDrs(frameMs: number): void {
    this.targets.updateDrs(frameMs);
  }

  /** Screen-space gravitational wave ripple after a merger. */
  private updateRipple(engine: PhysicsView): void {
    const ripple = this.glare.ripple;
    const merger = engine.lastMerger;
    const age = merger ? engine.simTime - merger.time : Infinity;
    if (!merger || age > RIPPLE_SECONDS) {
      ripple.z = 0;
      return;
    }
    const centre = this.tmpRight.set(merger.x, merger.y, merger.z).project(this.camera);
    ripple.set(centre.x * 0.5 + 0.5, centre.y * 0.5 + 0.5, 1 - age / RIPPLE_SECONDS, this.camera.aspect);
  }

  /** The body that the last `tracedStarDistance` call hit. */
  tracedStarId: number | null = null;

  // Only inspect clicks need readback. The renderer's pinned Three.js
  // version cannot select an MRT attachment in readRenderTargetPixels.
  // null = mesh mode, Infinity = no visible stellar surface at this pixel.
  tracedStarDistance(ndc: THREE.Vector2): number | null {
    if (this.contextLost || this.pass1Material.uniforms.uStarPosRadius.value[0].w <= 0) return null;
    const target = this.targets.pass1;
    const x = Math.floor((ndc.x + 1) * 0.5 * target.width);
    const y = Math.floor((ndc.y + 1) * 0.5 * target.height);
    if (x < 0 || y < 0 || x >= target.width || y >= target.height) return Infinity;
    // A finger is wider than a far body: the body seen nearest to the pointer counts.
    const reach = Math.ceil(PICK_CSS_PX * target.width / Math.max(1, this.renderer.domElement.clientWidth));
    const left = Math.max(0, x - reach), low = Math.max(0, y - reach);
    const width = Math.min(target.width, x + reach + 1) - left;
    const height = Math.min(target.height, y + reach + 1) - low;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const previous = this.renderer.getRenderTarget();
    const pixels = new Float32Array(4 * width * height);
    this.renderer.setRenderTarget(target);
    try {
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      gl.readPixels(left, low, width, height, gl.RGBA, gl.FLOAT, pixels);
    } finally {
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      this.renderer.setRenderTarget(previous);
    }
    let nearest = reach * reach + 1, distance = Infinity;
    this.tracedStarId = null;
    for (let i = 0; i < width * height; i++) {
      const id = this.bodies.tracedIds[Math.round(pixels[4 * i + 2]) - 1];
      const off = (left + i % width - x) ** 2 + (low + Math.floor(i / width) - y) ** 2;
      if (id === undefined || off >= nearest) continue;
      nearest = off;
      distance = pixels[4 * i];
      this.tracedStarId = id;
    }
    return distance;
  }

  setTrajectoryPreview(points: Float32Array | null): void {
    this.overlays.setTrajectory(points);
  }

  setImpulseIndicator(pos: THREE.Vector3 | null, radius: number, colorHex: number): void {
    this.overlays.setImpulse(pos, radius, colorHex);
  }

  invalidateDiskGas(): void {
    this.diskColumn.invalidate();
  }

  private addLight(b: { posX: number; posY: number; posZ: number }, kelvin: number, power: number): void {
    const i = this.lightCount;
    if (i >= this.lights.length || power <= 0) return;
    this.lights[i].set(b.posX, b.posY, b.posZ, kelvin);
    this.lightPower.setComponent(i, power);
    this.lightCount++;
  }

  render(engine: PhysicsView, gas: DiskGas, elapsedSec: number, audio: AudioModulation = ZERO_AUDIO_MODULATION): void {
    if (this.contextLost) return;

    const fullW = this.targets.hdr.width;
    const fullH = this.targets.hdr.height;

    // Sync camera FOV if changed
    if (Math.abs(this.camera.fov - this.settings.fov) > 0.05) {
      this.camera.fov = this.settings.fov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.updateMatrixWorld();
    this.updateRipple(engine);

    // Extract camera orthonormal basis (right, up, forward)
    this.camera.matrixWorld.extractBasis(this.tmpRight, this.tmpUp, this.tmpForward);
    this.tmpForward.negate(); // Three.js camera looks down -Z
    this.camBasisMat.set(
      this.tmpRight.x, this.tmpUp.x, this.tmpForward.x,
      this.tmpRight.y, this.tmpUp.y, this.tmpForward.y,
      this.tmpRight.z, this.tmpUp.z, this.tmpForward.z
    );

    // Pack up to 4 active black holes for Pass 1 & Pass 2 lensing
    let bhCount = 0;
    this.bodies.count = 0;
    this.lightCount = 0;
    this.diskLight = -1;
    for (const light of this.lights) light.w = 0;
    const p1u = this.pass1Material.uniforms;
    let holes = 0;
    for (const b of engine.bodies) if (b.active && b.kind === 'black_hole') holes++;

    const frame = {
      camera: this.camera, height: this.targets.height, horizonDepth: this.targets.pass1.textures[1],
      fullW, fullH, dopplerStrength: this.settings.dopplerStrength,
    };

    for (let i = 0; i < engine.bodies.length; i++) {
      const b = engine.bodies[i];
      if (!b.active) continue;

      if (b.kind === 'black_hole') {
        if (bhCount < MAX_RENDER_BHS) {
          const visualRs = Math.max(0.15, b.radius * this.settings.horizonScale);
          this.bhGM[bhCount] = engine.config.G * b.mass;
          const ahead = engine.frameLag;
          this.bhPosRs[bhCount].set(b.posX + ahead * b.velX, b.posY + ahead * b.velY, b.posZ + ahead * b.velZ, visualRs);
          this.bhDiskNormalSpin[bhCount].set(
            b.diskNormalX,
            b.diskNormalY,
            b.diskNormalZ,
            b.spin
          );
          // A companion tears off everything outside the tidal (Hill) radius.
          // The traced disk shrinks with it; the rest is drawn from parcels.
          let outer = visualRs * b.diskOuterMul;
          if (holes > 1) {
            for (const o of engine.bodies) {
              if (o === b || !o.active || o.kind !== 'black_hole') continue;
              const d = Math.hypot(o.posX - b.posX, o.posY - b.posY, o.posZ - b.posZ);
              outer = Math.min(outer, 0.3 * d * Math.cbrt(b.mass / (3 * o.mass)));
            }
          }
          const heat = b.diskTemperature ?? this.settings.diskTemperature;
          this.pass1Material.uniforms.uDiskThickness.value.setComponent(bhCount, this.settings.diskThickness * Math.sqrt(heat)); // H / r = c_s / v_K
          this.bhDiskParams[bhCount].set(
            visualRs * b.diskInnerMul,
            Math.max(visualRs * b.diskInnerMul * 1.15, outer),
            b.colorTemp * (heat / this.settings.diskTemperature), // the shader applies the scene's scale
            b.flareEnergy
          );
          // The mid disk is about half as hot as its inner-edge setting.
          this.diskLight = this.lightCount;
          this.addLight(b, b.colorTemp * heat * 0.5,
            Math.min(1, this.settings.diskDensity));
          // A freshly merged hole swings until it settles.
          const merger = engine.lastMerger;
          this.ringdown.setComponent(bhCount, merger && merger.hole === b.id
            ? 0.3 * ringdown(b.radius, engine.config.c, engine.simTime - merger.time) : 0);
          this.jetPower[bhCount] = JET_GLOW * engine.jetPower(b.id);
          bhCount++;
        }
      } else if (this.bodies.place(engine, b, frame)) {
        if (b.kind === 'star') {
          this.addLight(b, b.colorTemp, 0.6);
        }
      }
    }

    this.bodies.hideRest();

    // === PASS 1: Multi-BH RK4 Geodesic Ray-Marcher -> MRT (Color RGBA16F + Depth) ===
    // Beside a hole every star and planet is traced along the bent rays, not drawn as a mesh.
    this.bodies.trace(p1u, bhCount > 0);
    p1u.uResolution.value.set(this.targets.pass1.width, this.targets.pass1.height);
    p1u.uCamPos.value.copy(this.camera.position);
    p1u.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    p1u.uAspect.value = this.camera.aspect;
    p1u.uTime.value = elapsedSec;
    p1u.uLightSpeed.value = engine.config.c;
    p1u.uBhCount.value = bhCount;
    if (bhCount === 1) this.diskColumn.update(engine, gas, this.settings, this.bhPosRs[0], this.bhDiskNormalSpin[0], this.bhDiskParams[0]);
    else this.invalidateDiskGas();
    // A lone hole lights a planet only as much as it has gas, known only now.
    if (bhCount === 1 && this.diskLight >= 0) {
      this.lightPower.setComponent(this.diskLight, Math.min(1, this.settings.diskDensity * this.diskColumn.massFactor));
    }
    for (let i = bhCount; i < MAX_RENDER_BHS; i++) this.jetPower[i] = 0;
    p1u.uDiskTempScale.value = this.settings.diskTemperature;
    p1u.uDiskDensity.value = this.settings.diskDensity * (bhCount === 1 ? this.diskColumn.massFactor : 1);
    p1u.uDopplerStrength.value = this.settings.dopplerStrength;
    p1u.uNebulaBrightness.value = this.settings.nebulaBrightness;
    p1u.uStarBrightness.value = this.settings.starBrightness;
    p1u.uAudioTurbulence.value = audio.diskTurbulence;
    this.sky.update(performance.now() * 0.001);

    this.quadMesh.material = this.pass1Material;
    this.renderer.setRenderTarget(this.targets.pass1);
    this.renderer.render(this.quadScene, this.quadCamera);

    // === PASS 2: Blit Pass 1 HDR to Full-Res + Render 3D N-Body Particles & Stars ===
    this.blitMaterial.uniforms.uSource.value = this.targets.pass1.textures[0];
    this.quadMesh.material = this.blitMaterial;
    this.renderer.setRenderTarget(this.targets.hdr);
    this.renderer.clearDepth();
    this.renderer.render(this.quadScene, this.quadCamera);

    const massSum = this.particles.fill(engine);
    this.particles.light(engine, {
      camera: this.camera, settings: this.settings, bhCount,
      hole: this.bhPosRs[0], axis: this.bhDiskNormalSpin[0], disk: this.bhDiskParams[0],
      diskMassFactor: this.diskColumn.massFactor, pixelRatio: this.targets.pixelRatio,
      horizonDepth: this.targets.pass1.textures[1], fullW, fullH,
    });
    this.gasViewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const drawn = this.bhPosRs.slice(0, bhCount).map((h) =>
      ({ x: h.x, y: h.y, z: h.z, vx: 0, vy: 0, vz: 0, mass: 0, rs: h.w }));
    const hideDisk = gas.draw(
      {
        viewProjection: this.gasViewProjection.elements,
        camera: this.camera.position,
        size: this.settings.particleSize / DEFAULT_RENDER_SETTINGS.particleSize,
        brightness: this.settings.particleOpacity / DEFAULT_RENDER_SETTINGS.particleOpacity * this.settings.diskDensity,
        temperature: this.settings.diskTemperature,
        doppler: this.settings.dopplerStrength,
        disk: this.particles.disk,
        occluders: [
          ...drawn.map((h) => ({ x: h.x, y: h.y, z: h.z, r: 2.6 * h.rs })),
          // Stars and planets at the size they are drawn.
          ...this.bodies.occluders(),
        ],
      }, drawn);
    this.particles.setDisk(hideDisk, massSum / Math.max(1, engine.particles.aliveCount));

    this.renderer.render(this.overlayScene, this.camera);

    // === PASS 3: Dual-Kawase Linear HDR Bloom + ACES Filmic Tone Mapping ===
    this.glare.render(this.targets.hdr.texture, this.targets.pass1.textures[1],
      this.settings.glareShare + audio.bloomBoost, this.settings.exposure);
  }

  dispose(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);

    this.targets.dispose();
    this.quadMesh.geometry.dispose();
    this.pass1Material.dispose();
    this.diskColumn.dispose();
    this.sky.dispose();
    this.noiseTexture.dispose();
    this.blitMaterial.dispose();
    this.particles.dispose();
    this.overlays.dispose();
    this.bodies.dispose();
    this.glare.dispose();
    this.renderer.dispose();
  }
}
