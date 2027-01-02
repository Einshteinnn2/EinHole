import * as THREE from 'three';
import { PhysicsEngine, ringdown } from '../physics/engine.ts';
import type { MassiveBody } from '../physics/types.ts';
import { PARTICLE_FLAG_TIDAL } from '../physics/particlePool.ts';
import { MAX_PARTICLES, SCENE_RADIUS } from '../physics/types.ts';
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
import {
  BODY_FRAG,
  BODY_VERT,
  PARTICLES_FRAG,
  PARTICLES_VERT,
} from './shaders/particles.glsl.ts';
import {
  ACES_COMPOSITE_FRAG,
  BLIT_COPY_FRAG,
  BRIGHT_PASS_FRAG,
  KAWASE_DOWN_FRAG,
  KAWASE_UP_FRAG,
} from './shaders/postprocess.glsl.ts';
import starsUrl from './sky/stars.webp';
import milkyWayUrl from './sky/milkyway.webp';
import marsUrl from './planets/mars.webp';
import jupiterUrl from './planets/jupiter.webp';
import { createNoiseTexture } from './noiseTexture.ts';
import { TornColumn } from './debrisColumn.ts';
import { columnMass, type ColumnFrame } from './gas/column.ts';
import { GAS_READY, GasLayer } from './gas/gasLayer.ts';
import { SKY_ANISOTROPY } from './shaders/sky.glsl.ts';

const BLOOM_MIP_LEVELS = 5;
const MAX_RENDER_BHS = 4;
const MAX_STARS_PLANETS = BODY_MAX;
/** A click this close to the image of a body picks it. */
const PICK_CSS_PX = 8;
const GAS_SIZE = 96;
// Reference mass of the original disk (25,000 parcels at 1e-4 each).
const FULL_DISK_MASS = 2.5;
const RAY_PIXEL_BUDGET = 900_000;
const SCREEN_PIXEL_BUDGET = 3_000_000;
const RIPPLE_SECONDS = 3.5;

/** Screen brightness per unit of the engine's jet power: one linear gain, zero stays zero.
 *  A display choice. */
const JET_GLOW = 20;

export class RelativisticRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly settings: RenderSettings;

  drsScale = 1.0;
  private gasLayer: GasLayer | null = null;
  private readonly gasViewProjection = new THREE.Matrix4();
  contextLost = false;

  private width = 1;
  private height = 1;
  private pixelRatio = 1;

  // Fullscreen quad scene for Pass 1 and Pass 3
  private readonly quadScene: THREE.Scene;
  private readonly quadCamera: THREE.OrthographicCamera;
  private readonly quadMesh: THREE.Mesh;

  // Pass 1: MRT RenderTarget (Attachment 0 = HDR Color RGBA16F, Attachment 1 = Horizon Depth)
  private pass1Mrt!: THREE.WebGLRenderTarget;
  private readonly pass1Material: THREE.RawShaderMaterial;

  // Pass 2: Full-res HDR composite target + N-Body particles + Stars/Planets + Interactive Overlays
  private hdrSceneTarget!: THREE.WebGLRenderTarget;
  private readonly blitMaterial: THREE.RawShaderMaterial;
  private readonly overlayScene: THREE.Scene;

  private readonly particleGeometry: THREE.BufferGeometry;
  private readonly particlePositions: Float32Array;
  private readonly particleGas: Float32Array;
  private readonly particleVelocity = new Float32Array(MAX_PARTICLES * 3);
  private readonly particleVelAttr = new THREE.BufferAttribute(this.particleVelocity, 3);
  private readonly particleFlags: Float32Array;
  private readonly particlePosAttr: THREE.BufferAttribute;
  private readonly particleGasAttr: THREE.BufferAttribute;
  private readonly particleDonorAttr: THREE.BufferAttribute;
  /** Surface temperature of bodies seen so far: gas torn from one keeps it after the body is gone. */
  private readonly donorKelvin = new Map<number, number>();
  private readonly tornColumn = new TornColumn(MAX_PARTICLES);
  private readonly particleFlagAttr: THREE.BufferAttribute;
  private readonly particleMaterial: THREE.RawShaderMaterial;
  private readonly particlePoints: THREE.Points;
  private readonly bodyMeshes: THREE.Mesh[] = [];
  private readonly bodyMaterials: THREE.RawShaderMaterial[] = [];

  // Interactive 3D overlays (trajectory preview & impulse ring)
  private readonly trajectoryGeometry: THREE.BufferGeometry;
  private readonly trajectoryLine: THREE.Line;
  private readonly impulseRing: THREE.Mesh;

  // Pass 3: Dual-Kawase HDR Bloom mip chain + ACES Filmic composite
  private bloomBrightTarget!: THREE.WebGLRenderTarget;
  private bloomDownTargets: THREE.WebGLRenderTarget[] = [];
  private bloomUpTargets: THREE.WebGLRenderTarget[] = [];
  private readonly brightPassMaterial: THREE.RawShaderMaterial;
  private readonly kawaseDownMaterial: THREE.RawShaderMaterial;
  private readonly kawaseUpMaterial: THREE.RawShaderMaterial;
  private readonly acesMaterial: THREE.RawShaderMaterial;

  private readonly skyMaps = [starsUrl, milkyWayUrl].map((url) => this.loadSkyMap(url));
  private readonly noiseTexture = createNoiseTexture();
  private readonly flashes = [0, 1, 2].map(() => ({ uniform: new THREE.Vector4(0, 1, 0, 0), born: 0, life: 0 }));

  // Pre-allocated uniform arrays (zero per-frame allocations)
  private readonly gasMass = new Float32Array(GAS_SIZE * GAS_SIZE);
  private readonly gasPixels = new Uint8Array(GAS_SIZE * GAS_SIZE).fill(128);
  private readonly diskGas = new THREE.DataTexture(this.gasPixels, GAS_SIZE, GAS_SIZE, THREE.RedFormat);
  private gasTime = -Infinity;
  private gasRadius = 0;
  /** The card's disk grid in the texture now; null: the CPU parcels alone. */
  private gasColumn: Float32Array | null = null;
  private gasThickness = 0;
  private gasDensity = 0;
  private diskMassFactor = 0;
  /** What lights the planets: position and temperature of up to four disks and stars. */
  private readonly lights = Array.from({ length: 4 }, () => new THREE.Vector4());
  private readonly lightPower = new THREE.Vector4();
  /** The hole of a one-hole scene, for the gravitational shift of mesh stars. */
  /** The star or planet behind each body mesh of this frame. */
  private readonly meshBodies: MassiveBody[] = [];
  private planetMaps: THREE.Texture[] = [];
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

  // Dynamic Resolution Scaling EMA state
  private smoothFrameMs = 16.6;
  private drsCooldown = 0;
  private headroomMs = 0;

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

    this.diskGas.minFilter = this.diskGas.magFilter = THREE.LinearFilter;
    this.diskGas.needsUpdate = true;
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
        uDiskGas: { value: this.diskGas },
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
        uStars: { value: this.skyMaps[0] },
        uMilkyWay: { value: this.skyMaps[1] },
        uNoise: { value: this.noiseTexture },
        uFlash: { value: this.flashes.map((f) => f.uniform) },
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
        uBhPosRs: { value: this.bhPosRs },
        uPointSize: { value: this.settings.particleSize },
        uPixelRatio: { value: 1 },
        uAspect: { value: 1 },
        uHorizonDepth: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uOpacity: { value: this.settings.particleOpacity },
        uLightSpeed: { value: 5 },
        uDopplerStrength: { value: this.settings.dopplerStrength },
        uMeanMass: { value: 1e-4 },
        uHideDisk: { value: 0 },
        uDiskSlab: { value: new THREE.Vector4() },
        uDiskSheet: { value: new THREE.Vector2(1, 0) },
      },
    });
    this.particlePoints = new THREE.Points(this.particleGeometry, this.particleMaterial);
    this.particlePoints.frustumCulled = false;
    this.overlayScene.add(this.particlePoints);

    // Pre-allocated pool of spheres for stars and planets (black holes are NEVER meshes!)
    const sphereGeo = new THREE.SphereGeometry(1, 32, 24);
    // A rocky and a gas surface.
    this.planetMaps = [marsUrl, jupiterUrl].map((url) => {
      const map = new THREE.TextureLoader().load(url, undefined, undefined,
        () => console.error(`Planet map failed to load: ${url}`));
      map.colorSpace = THREE.SRGBColorSpace;
      return map;
    });
    for (let i = 0; i < MAX_STARS_PLANETS; i++) {
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: BODY_VERT,
        fragmentShader: BODY_FRAG,
        depthTest: true,
        depthWrite: true,
        // Blend factors follow the kind of the body, see below.
        blending: THREE.CustomBlending,
        uniforms: {
          uMap: { value: this.planetMaps[0] },
          uLight: { value: this.lights },
          uLightPower: { value: this.lightPower },
          uHorizonDepth: { value: null },
          uResolution: { value: new THREE.Vector2(1, 1) },
          uCamPos: { value: new THREE.Vector3() },
          uTempK: { value: 6500 },
          uBeta: { value: new THREE.Vector3() },
          uDopplerStrength: { value: 1 },
          uIsStar: { value: 1.0 },
          uTide: { value: new THREE.Vector4(0, 0, 0, 1) },
        },
      });
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.visible = false;
      this.bodyMaterials.push(mat);
      this.bodyMeshes.push(mesh);
      this.overlayScene.add(mesh);
    }

    // Live 3D trajectory preview line (for body spawning tool)
    this.trajectoryGeometry = new THREE.BufferGeometry();
    const trajMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    this.trajectoryLine = new THREE.Line(this.trajectoryGeometry, trajMat);
    this.trajectoryLine.visible = false;
    this.trajectoryLine.frustumCulled = false;
    this.overlayScene.add(this.trajectoryLine);

    // Impulse indicator ring
    const ringGeo = new THREE.RingGeometry(0.92, 1.0, 48);
    ringGeo.rotateX(-Math.PI * 0.5);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.impulseRing = new THREE.Mesh(ringGeo, ringMat);
    this.impulseRing.visible = false;
    this.overlayScene.add(this.impulseRing);

    // Pass 3: Bloom & ACES Materials
    this.brightPassMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BRIGHT_PASS_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSource: { value: null },
      },
    });

    this.kawaseDownMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: KAWASE_DOWN_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSource: { value: null },
        uHalfPixel: { value: new THREE.Vector2(0.001, 0.001) },
      },
    });

    this.kawaseUpMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: KAWASE_UP_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSource: { value: null },
        uAdd: { value: null },
        uBelow: { value: 1 },
        uWeight: { value: 0 },
        uHalfPixel: { value: new THREE.Vector2(0.001, 0.001) },
      },
    });

    this.acesMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: ACES_COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSceneHdr: { value: null },
        uBloomHdr: { value: null },
        uHorizonDepth: { value: null },
        uBloomIntensity: { value: this.settings.glareShare },
        uExposure: { value: this.settings.exposure },
        uRipple: { value: new THREE.Vector4() },
      },
    });

    this.allocateRenderTargets(window.innerWidth || 1280, window.innerHeight || 720);

    // WebGL context loss/recovery listeners
    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
      this.allocateRenderTargets(this.width, this.height);
    };
    this.gasLayer = new GasLayer(canvas);
    canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
  }

  /** Resolution budget: ray grid, sharpness and how early far gas is summed. */
  setDetail(detail: number): void {
    this.settings.detail = detail;
    this.settings.drsMaxScale = detail;
    this.settings.drsMinScale = Math.min(0.5, detail);
    this.drsScale = this.settings.drsMaxScale;
    this.allocateRenderTargets(this.width, this.height);
  }

  /** Screen-space gravitational wave ripple after a merger. */
  private updateRipple(engine: PhysicsEngine): void {
    const ripple = this.acesMaterial.uniforms.uRipple.value as THREE.Vector4;
    const merger = engine.lastMerger;
    const age = merger ? engine.simTime - merger.time : Infinity;
    if (!merger || age > RIPPLE_SECONDS) {
      ripple.z = 0;
      return;
    }
    const centre = this.tmpRight.set(merger.x, merger.y, merger.z).project(this.camera);
    ripple.set(centre.x * 0.5 + 0.5, centre.y * 0.5 + 0.5, 1 - age / RIPPLE_SECONDS, this.camera.aspect);
  }

  /** A star map; the sky stays black until it arrives, then a paused scene draws again. */
  private loadSkyMap(url: string): THREE.Texture {
    const map = new THREE.TextureLoader().load(url, () => window.dispatchEvent(new Event(GAS_READY)),
      undefined, () => console.error(`Sky map failed to load: ${url}`));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.anisotropy = SKY_ANISOTROPY; // three.js lowers it to the limit of the card
    return map;
  }

  /** Lights that ignite, swell and die at random places on the wall. */
  private updateFlashes(seconds: number): void {
    for (const flash of this.flashes) {
      const age = seconds - flash.born;
      if (age >= flash.life) {
        const z = Math.random() * 1.4 - 0.7;
        const angle = Math.random() * Math.PI * 2;
        const ring = Math.sqrt(1 - z * z);
        flash.uniform.set(ring * Math.cos(angle), z, ring * Math.sin(angle), 0);
        flash.born = seconds;
        flash.life = 60 + Math.random() * 90;
        continue;
      }
      // Fast ignition, long afterglow.
      const t = age / flash.life;
      flash.uniform.w = Math.min(1, t * 3) * (1 - t) ** 2 * 0.6;
    }
  }

  private createHdrTarget(w: number, h: number, withDepth = false): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: withDepth,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  private allocateRenderTargets(cssWidth: number, cssHeight: number): void {
    this.disposeTargets();

    this.width = Math.max(1, Math.floor(cssWidth));
    this.height = Math.max(1, Math.floor(cssHeight));
    // Keep mobile render targets bounded on high-DPR phones; desktop retains 2x.
    const cap = window.matchMedia('(pointer: coarse)').matches ? 1.5 : 2;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, cap * Math.min(1.25, Math.max(0.6, this.settings.detail)),
      Math.max(1, Math.sqrt(SCREEN_PIXEL_BUDGET / (this.width * this.height))));

    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);

    const fullW = Math.max(1, Math.floor(this.width * this.pixelRatio));
    const fullH = Math.max(1, Math.floor(this.height * this.pixelRatio));

    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();

    // Pass 1 MRT target at DRS scale
    this.rebuildPass1Target(fullW, fullH);

    // Pass 2 Full-res HDR composite target (with depth buffer for solid stars/planets)
    this.hdrSceneTarget = this.createHdrTarget(fullW, fullH, true);

    // Pass 3 Dual-Kawase Bloom targets
    const bw = Math.max(2, fullW >> 1);
    const bh = Math.max(2, fullH >> 1);
    this.bloomBrightTarget = this.createHdrTarget(bw, bh, false);

    this.bloomDownTargets = [];
    this.bloomUpTargets = [];
    let mw = bw;
    let mh = bh;
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
      this.bloomDownTargets.push(this.createHdrTarget(mw, mh, false));
      this.bloomUpTargets.push(this.createHdrTarget(mw, mh, false));
    }
  }

  private rebuildPass1Target(fullW: number, fullH: number): void {
    if (this.pass1Mrt) {
      this.pass1Mrt.dispose();
    }
    // Ray marching is the whole GPU cost and grows with pixels, so large
    // screens trace a bounded grid. Particles stay at full resolution.
    const budget = RAY_PIXEL_BUDGET * this.settings.detail ** 2;
    const scale = this.drsScale * Math.min(1, Math.sqrt(budget / (fullW * fullH)));
    const p1W = Math.max(64, Math.floor(fullW * scale));
    const p1H = Math.max(64, Math.floor(fullH * scale));
    this.pass1Mrt = new THREE.WebGLRenderTarget(p1W, p1H, {
      count: 2,
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    // Attachment 1 (horizon depth) uses nearest filtering to prevent horizon-edge depth bleeding
    this.pass1Mrt.textures[1].minFilter = THREE.NearestFilter;
    this.pass1Mrt.textures[1].magFilter = THREE.NearestFilter;
  }

  resize(cssWidth: number, cssHeight: number): void {
    if (cssWidth <= 0 || cssHeight <= 0) return;
    this.allocateRenderTargets(cssWidth, cssHeight);
  }

  updateDrs(frameMs: number): void {
    if (!this.settings.drsEnabled) {
      if (Math.abs(this.drsScale - this.settings.drsMaxScale) > 0.01) {
        this.drsScale = this.settings.drsMaxScale;
        const fullW = Math.max(1, Math.floor(this.width * this.pixelRatio));
        const fullH = Math.max(1, Math.floor(this.height * this.pixelRatio));
        this.rebuildPass1Target(fullW, fullH);
      }
      return;
    }

    this.smoothFrameMs = this.smoothFrameMs * 0.92 + frameMs * 0.08;
    this.drsCooldown -= frameMs;
    // Raise only after seconds of steady frames, or the scale would oscillate.
    this.headroomMs = this.smoothFrameMs < 17.2 ? this.headroomMs + frameMs : 0;
    if (this.drsCooldown > 0) return;

    let nextScale = this.drsScale;
    if (this.smoothFrameMs > 18.8) {
      // Below ~53 FPS: cost follows the pixel count, so jump toward 60 FPS.
      const fit = Math.max(0.7, Math.sqrt(16.7 / this.smoothFrameMs));
      nextScale = Math.max(this.settings.drsMinScale, Math.min(this.drsScale - 0.05, this.drsScale * fit));
    } else if (this.headroomMs > 3000) {
      // Holding 60 FPS (the refresh cap on most phones) -> raise Pass 1 scale
      nextScale = Math.min(this.settings.drsMaxScale, this.drsScale + 0.03);
    }

    if (Math.abs(nextScale - this.drsScale) >= 0.025) {
      this.drsScale = Math.round(nextScale * 20) / 20;
      const fullW = Math.max(1, Math.floor(this.width * this.pixelRatio));
      const fullH = Math.max(1, Math.floor(this.height * this.pixelRatio));
      this.rebuildPass1Target(fullW, fullH);
      this.drsCooldown = 350;
      this.headroomMs = 0;
    }
  }

  private readonly tracedIds: number[] = [];
  /** The body that the last `tracedStarDistance` call hit. */
  tracedStarId: number | null = null;

  // Only inspect clicks need readback. The renderer's pinned Three.js
  // version cannot select an MRT attachment in readRenderTargetPixels.
  // null = mesh mode, Infinity = no visible stellar surface at this pixel.
  tracedStarDistance(ndc: THREE.Vector2): number | null {
    if (this.contextLost || this.pass1Material.uniforms.uStarPosRadius.value[0].w <= 0) return null;
    const target = this.pass1Mrt;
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
      const id = this.tracedIds[Math.round(pixels[4 * i + 2]) - 1];
      const off = (left + i % width - x) ** 2 + (low + Math.floor(i / width) - y) ** 2;
      if (id === undefined || off >= nearest) continue;
      nearest = off;
      distance = pixels[4 * i];
      this.tracedStarId = id;
    }
    return distance;
  }

  setTrajectoryPreview(points: Float32Array | null): void {
    if (!points || points.length < 6) {
      this.trajectoryLine.visible = false;
      return;
    }
    this.trajectoryGeometry.dispose();
    this.trajectoryGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(points, 3)
    );
    this.trajectoryGeometry.computeBoundingSphere();
    this.trajectoryLine.visible = true;
  }

  setImpulseIndicator(pos: THREE.Vector3 | null, radius: number, colorHex: number): void {
    if (!pos) {
      this.impulseRing.visible = false;
      return;
    }
    this.impulseRing.visible = true;
    this.impulseRing.position.copy(pos);
    this.impulseRing.scale.setScalar(Math.max(0.5, radius));
    (this.impulseRing.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
  }

  invalidateDiskGas(): void {
    this.gasTime = -Infinity;
    this.gasColumn = null;
    this.diskMassFactor = 0;
  }

  // Map the simulated gas to the same disk coordinates as sampleAccretionDisk.
  // Accumulate mass rather than counts so particle resolution can change.
  private addLight(b: { posX: number; posY: number; posZ: number }, kelvin: number, power: number): void {
    const i = this.lightCount;
    if (i >= this.lights.length || power <= 0) return;
    this.lights[i].set(b.posX, b.posY, b.posZ, kelvin);
    this.lightPower.setComponent(i, power);
    this.lightCount++;
  }

  private updateDiskGas(engine: PhysicsEngine): void {
    const time = engine.simTime;
    const radius = this.bhDiskParams[0].y;
    const inner = this.bhDiskParams[0].x;
    if (radius <= inner || !engine.particles.aliveCount) {
      this.invalidateDiskGas();
      return;
    }
    // Throttle only continuous simulation updates, never paused control edits.
    const due = !(time >= this.gasTime && time - this.gasTime < 1 / 15 &&
        this.gasThickness === this.settings.diskThickness && this.gasDensity === this.settings.diskDensity &&
        (time === this.gasTime ? radius === this.gasRadius : Math.abs(radius - this.gasRadius) < 0.01 * radius));
    const center = this.bhPosRs[0];
    const { x, y, z } = this.bhDiskNormalSpin[0];
    const normal = this.tmpForward.set(x, y, z).normalize();
    const t1 = this.tmpRight;
    if (Math.abs(normal.y) < 0.9) t1.set(0, 1, 0);
    else t1.set(1, 0, 0);
    t1.cross(normal).normalize();
    const t2 = this.tmpUp.crossVectors(normal, t1);
    const side = GAS_SIZE;
    const frame: ColumnFrame = {
      origin: [center.x, center.y, center.z], across: t1.toArray(), down: t2.toArray(), normal: normal.toArray(),
      inner, radius, height: center.w * this.settings.diskThickness, side,
    };
    // Where the gas of the card runs, its grid is the disk; the CPU adds the torn gas it still holds.
    const card = this.gasLayer?.column(engine, frame, due) ?? null;
    if (!due && card === this.gasColumn) return;
    this.gasColumn = card;
    this.gasTime = time;
    this.gasThickness = this.settings.diskThickness;
    this.gasDensity = this.settings.diskDensity;
    this.gasRadius = radius;
    const mass = this.gasMass;
    mass.fill(0);
    columnMass(engine.particles, frame, mass, card ? PARTICLE_FLAG_TIDAL : 0);
    const offset = (side - 1) / 2;
    let total = 0;
    for (let i = 0; i < mass.length; i++) {
      if (card) mass[i] += card[i];
      total += mass[i];
    }
    // Local contrast is normalized to the mean, but optical depth must fall
    // with the absolute mass remaining in the emitting annulus.
    this.diskMassFactor = THREE.MathUtils.smoothstep(total / this.settings.diskDensity, 0, FULL_DISK_MASS);
    const mean = total / (Math.PI * offset * offset);
    // A compact binomial kernel suppresses noise from individual parcels.
    this.gasPixels.fill(0);
    for (let y = 1; y < side - 1; y++) {
      for (let i = y * side + 1; i < (y + 1) * side - 1; i++) {
        const sum = 4 * mass[i] + 2 * (mass[i-1] + mass[i+1] + mass[i-side] + mass[i+side])
          + mass[i-side-1] + mass[i-side+1] + mass[i+side-1] + mass[i+side+1];
        this.gasPixels[i] = Math.round(255 * sum / (sum + 16 * mean + 1e-12));
      }
    }
    this.diskGas.needsUpdate = true;
  }

  render(engine: PhysicsEngine, elapsedSec: number, audio: AudioModulation = ZERO_AUDIO_MODULATION): void {
    if (this.contextLost) return;

    const fullW = this.hdrSceneTarget.width;
    const fullH = this.hdrSceneTarget.height;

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
    let bodyMeshIdx = 0;
    this.lightCount = 0;
    this.diskLight = -1;
    for (const light of this.lights) light.w = 0;
    const p1u = this.pass1Material.uniforms;
    let holes = 0;
    for (const b of engine.bodies) if (b.active && b.kind === 'black_hole') holes++;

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
          this.bhDiskParams[bhCount].set(
            visualRs * b.diskInnerMul,
            Math.max(visualRs * b.diskInnerMul * 1.15, outer),
            // A hole's own disk temperature, as a share of the scene's scale that the shader applies.
            b.colorTemp * ((b.diskTemperature ?? this.settings.diskTemperature) / this.settings.diskTemperature),
            b.flareEnergy
          );
          (this.pass1Material.uniforms.uDiskThickness.value as THREE.Vector4).setComponent(bhCount,
            this.settings.diskThickness * Math.sqrt(b.diskTemperature ?? this.settings.diskTemperature));
          // The mid disk is about half as hot as its inner-edge setting.
          this.diskLight = this.lightCount;
          this.addLight(b, b.colorTemp * (b.diskTemperature ?? this.settings.diskTemperature) * 0.5,
            Math.min(1, this.settings.diskDensity));
          // A freshly merged hole swings until it settles.
          const merger = engine.lastMerger;
          this.ringdown.setComponent(bhCount, merger && merger.hole === b.id
            ? 0.3 * ringdown(b.radius, engine.config.c, engine.simTime - merger.time) : 0);
          this.jetPower[bhCount] = JET_GLOW * engine.jetPower(b.id);
          bhCount++;
        }
      } else if (bodyMeshIdx < MAX_STARS_PLANETS) {
        const mesh = this.bodyMeshes[bodyMeshIdx];
        const mat = this.bodyMaterials[bodyMeshIdx];
        mesh.visible = true;
        mesh.position.set(b.posX + engine.frameLag * b.velX, b.posY + engine.frameLag * b.velY, b.posZ + engine.frameLag * b.velZ);
        // A planet a few pixels wide reads as a star. Draw it at least 9 CSS pixels in
        // radius, and never more than 2.5 times its size.
        const size = Math.max(0.15, b.radius);
        const readable = b.kind === 'planet' ? this.camera.position.distanceTo(mesh.position)
          * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 18 / this.height : 0;
        mesh.scale.setScalar(Math.max(size, Math.min(readable, 2.5 * size)));
        const tide = engine.tidalField(b);
        // Shader-stretched stars can overlap the viewport beyond the original sphere.
        mesh.frustumCulled = !tide;
        mat.uniforms.uTide.value.set(tide?.x ?? 0, tide?.y ?? 0, tide?.z ?? 0, tide?.stretch ?? 1);
        mat.uniforms.uHorizonDepth.value = this.pass1Mrt.textures[1];
        mat.uniforms.uResolution.value.set(fullW, fullH);
        mat.uniforms.uCamPos.value.copy(this.camera.position);
        mat.uniforms.uTempK.value = b.colorTemp;
        mat.uniforms.uBeta.value.set(b.velX, b.velY, b.velZ).divideScalar(Math.max(engine.config.c, 1e-5));
        mat.uniforms.uDopplerStrength.value = this.settings.dopplerStrength;
        // Cool planets are rocky, warmer ones are gas.
        mat.uniforms.uMap.value = this.planetMaps[b.colorTemp < 3050 ? 0 : 1];
        mat.uniforms.uIsStar.value = b.kind === 'star' ? 1.0 : 0.0;
        // A planet blends its edge by coverage and takes the star mark off what it covers. A
        // star replaces the colour and adds its surface light to the target's alpha.
        const star = b.kind === 'star';
        mat.blendSrc = star ? THREE.OneFactor : THREE.SrcAlphaFactor;
        mat.blendDst = star ? THREE.ZeroFactor : THREE.OneMinusSrcAlphaFactor;
        mat.blendSrcAlpha = THREE.OneFactor;
        mat.blendDstAlpha = star ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
        if (star) {
          this.addLight(b, b.colorTemp, 0.6);
        }
        this.meshBodies[bodyMeshIdx] = b;
        bodyMeshIdx++;
      }
    }

    for (let i = bodyMeshIdx; i < MAX_STARS_PLANETS; i++) {
      this.bodyMeshes[i].visible = false;
    }

    // === PASS 1: Multi-BH RK4 Geodesic Ray-Marcher -> MRT (Color RGBA16F + Depth) ===
    // Beside a hole every star and planet is traced along the bent rays, not drawn as a mesh.
    this.tracedIds.length = 0;
    const lensed = bhCount ? bodyMeshIdx : 0;
    for (let i = 0; i < BODY_MAX; i++) {
      if (i >= lensed) { p1u.uStarPosRadius.value[i].w = 0; continue; }
      const mesh = this.bodyMeshes[i], body = this.meshBodies[i], mat = this.bodyMaterials[i];
      mesh.visible = false;
      p1u.uStarPosRadius.value[i].set(mesh.position.x, mesh.position.y, mesh.position.z, mesh.scale.x);
      p1u.uStarAxisStretch.value[i].copy(mat.uniforms.uTide.value);
      p1u.uStarVelocityTemp.value[i].set(body.velX, body.velY, body.velZ, body.colorTemp);
      p1u.uStarMap.value[i] = body.kind === 'star' ? 0 : body.colorTemp < 3050 ? 1 : 2;
      this.tracedIds.push(body.id);
    }
    p1u.uPlanetMap0.value = this.planetMaps[0];
    p1u.uPlanetMap1.value = this.planetMaps[1];
    p1u.uResolution.value.set(this.pass1Mrt.width, this.pass1Mrt.height);
    p1u.uCamPos.value.copy(this.camera.position);
    p1u.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    p1u.uAspect.value = this.camera.aspect;
    p1u.uTime.value = elapsedSec;
    p1u.uLightSpeed.value = engine.config.c;
    p1u.uBhCount.value = bhCount;
    if (bhCount === 1) this.updateDiskGas(engine);
    else this.invalidateDiskGas();
    // Pressure holds a disk up: H / r = c_s / v_K, and c_s grows as sqrt(T).
    // A lone hole lights a planet only as much as it has gas, known only now.
    if (bhCount === 1 && this.diskLight >= 0) {
      this.lightPower.setComponent(this.diskLight, Math.min(1, this.settings.diskDensity * this.diskMassFactor));
    }
    for (let i = bhCount; i < MAX_RENDER_BHS; i++) this.jetPower[i] = 0;
    p1u.uDiskTempScale.value = this.settings.diskTemperature;
    p1u.uDiskDensity.value = this.settings.diskDensity * (bhCount === 1 ? this.diskMassFactor : 1);
    p1u.uDopplerStrength.value = this.settings.dopplerStrength;
    p1u.uNebulaBrightness.value = this.settings.nebulaBrightness;
    p1u.uStarBrightness.value = this.settings.starBrightness;
    p1u.uAudioTurbulence.value = audio.diskTurbulence;
    this.updateFlashes(performance.now() * 0.001);

    this.quadMesh.material = this.pass1Material;
    this.renderer.setRenderTarget(this.pass1Mrt);
    this.renderer.render(this.quadScene, this.quadCamera);

    // === PASS 2: Blit Pass 1 HDR to Full-Res + Render 3D N-Body Particles & Stars ===
    this.blitMaterial.uniforms.uSource.value = this.pass1Mrt.textures[0];
    this.quadMesh.material = this.blitMaterial;
    this.renderer.setRenderTarget(this.hdrSceneTarget);
    this.renderer.clearDepth();
    this.renderer.render(this.quadScene, this.quadCamera);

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
      donorDst[i] = this.donorKelvin.get(p.donor[i]) ?? 0;
      this.particleVelocity[i3] = p.velX[i];
      this.particleVelocity[i3 + 1] = p.velY[i];
      this.particleVelocity[i3 + 2] = p.velZ[i];
    }
    this.particleGeometry.setDrawRange(0, count);
    // Upload the parcels in use, not the whole pool.
    for (const attr of [this.particlePosAttr, this.particleVelAttr, this.particleGasAttr, this.particleDonorAttr, this.particleFlagAttr]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, count * attr.itemSize);
      attr.needsUpdate = true;
    }

    const p2u = this.particleMaterial.uniforms;
    p2u.uCamPos.value.copy(this.camera.position);
    p2u.uBhCount.value = bhCount;
    const slab = this.bhDiskNormalSpin[0];
    p2u.uDiskSlab.value.set(slab.x, slab.y, slab.z, this.bhDiskParams[0].y);
    p2u.uDiskSheet.value.set(Math.max(1e-3, this.bhPosRs[0].w * this.settings.diskThickness),
      bhCount === 1 ? Math.min(1, this.settings.diskDensity * this.diskMassFactor) : 0);
    p2u.uTempScale.value = this.settings.diskTemperature;
    // Once several parcels share a pixel, draw one of them with their summed light.
    const pixelsPerUnit = fullH / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5))
      * Math.max(1, this.camera.position.length()));
    const pixelsPerParcel = (Math.PI * (25 * pixelsPerUnit) ** 2) / Math.max(1, p.aliveCount);
    p2u.uLodStride.value = Math.min(8, Math.max(1, Math.ceil(2 / (this.settings.detail * pixelsPerParcel))));
    p2u.uPointSize.value = this.settings.particleSize;
    p2u.uPixelRatio.value = this.pixelRatio;
    p2u.uAspect.value = this.camera.aspect;
    p2u.uHorizonDepth.value = this.pass1Mrt.textures[1];
    p2u.uResolution.value.set(fullW, fullH);
    p2u.uOpacity.value = this.settings.particleOpacity;
    p2u.uLightSpeed.value = engine.config.c;
    p2u.uDopplerStrength.value = this.settings.dopplerStrength;
    this.gasViewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const drawn = this.bhPosRs.slice(0, bhCount).map((h) =>
      ({ x: h.x, y: h.y, z: h.z, vx: 0, vy: 0, vz: 0, mass: 0, rs: h.w }));
    p2u.uHideDisk.value = this.gasLayer?.frame(engine,
      {
        viewProjection: this.gasViewProjection.elements,
        camera: this.camera.position,
        size: this.settings.particleSize / DEFAULT_RENDER_SETTINGS.particleSize,
        brightness: this.settings.particleOpacity / DEFAULT_RENDER_SETTINGS.particleOpacity * this.settings.diskDensity,
        temperature: this.settings.diskTemperature,
        doppler: this.settings.dopplerStrength,
        occluders: [
          ...drawn.map((h) => ({ x: h.x, y: h.y, z: h.z, r: 2.6 * h.rs })),
          // Stars and planets at the size they are drawn.
          ...this.bodyMeshes.slice(0, bodyMeshIdx)
            .map((m) => ({ x: m.position.x, y: m.position.y, z: m.position.z, r: m.scale.x })),
        ],
      }, drawn) ? 1 : 0;
    p2u.uMeanMass.value = massSum / Math.max(1, p.aliveCount);

    this.renderer.render(this.overlayScene, this.camera);

    // === PASS 3: Dual-Kawase Linear HDR Bloom + ACES Filmic Tone Mapping ===
    // 3a. Copy of the scene, without fireflies
    this.brightPassMaterial.uniforms.uSource.value = this.hdrSceneTarget.texture;
    this.quadMesh.material = this.brightPassMaterial;
    this.renderer.setRenderTarget(this.bloomBrightTarget);
    this.renderer.render(this.quadScene, this.quadCamera);

    // 3b. Downsample mip chain
    let prevTex = this.bloomBrightTarget.texture;
    let prevW = this.bloomBrightTarget.width;
    let prevH = this.bloomBrightTarget.height;
    this.quadMesh.material = this.kawaseDownMaterial;

    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      const dst = this.bloomDownTargets[i];
      this.kawaseDownMaterial.uniforms.uSource.value = prevTex;
      this.kawaseDownMaterial.uniforms.uHalfPixel.value.set(0.5 / prevW, 0.5 / prevH);
      this.renderer.setRenderTarget(dst);
      this.renderer.render(this.quadScene, this.quadCamera);
      prevTex = dst.texture;
      prevW = dst.width;
      prevH = dst.height;
    }

    // 3c. Upsample mip chain. Every width of blur gets the same weight: each octave of angle
    // holds the same share of the scattered light (Stiles-Holladay, veil ~ 1 / angle^2).
    this.quadMesh.material = this.kawaseUpMaterial;
    const up = this.kawaseUpMaterial.uniforms;
    for (let i = BLOOM_MIP_LEVELS - 1; i >= 0; i--) {
      const dst = i === 0 ? this.bloomBrightTarget : this.bloomUpTargets[i - 1];
      up.uSource.value = prevTex;
      up.uHalfPixel.value.set(0.5 / prevW, 0.5 / prevH);
      // The widest blur arrives alone, the last step only enlarges the sum.
      up.uBelow.value = i === BLOOM_MIP_LEVELS - 1 ? 1 / BLOOM_MIP_LEVELS : 1;
      up.uWeight.value = i === 0 ? 0 : 1 / BLOOM_MIP_LEVELS;
      up.uAdd.value = i === 0 ? prevTex : this.bloomDownTargets[i - 1].texture;
      this.renderer.setRenderTarget(dst);
      this.renderer.render(this.quadScene, this.quadCamera);
      prevTex = dst.texture;
      prevW = dst.width;
      prevH = dst.height;
    }

    // 3d. Final ACES Filmic Composite to screen
    this.acesMaterial.uniforms.uSceneHdr.value = this.hdrSceneTarget.texture;
    this.acesMaterial.uniforms.uBloomHdr.value = prevTex;
    this.acesMaterial.uniforms.uHorizonDepth.value = this.pass1Mrt.textures[1];
    this.acesMaterial.uniforms.uBloomIntensity.value =
      this.settings.glareShare + audio.bloomBoost;
    this.acesMaterial.uniforms.uExposure.value = this.settings.exposure;

    this.quadMesh.material = this.acesMaterial;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  private disposeTargets(): void {
    this.pass1Mrt?.dispose();
    this.hdrSceneTarget?.dispose();
    this.bloomBrightTarget?.dispose();
    for (const t of this.bloomDownTargets) t.dispose();
    for (const t of this.bloomUpTargets) t.dispose();
    this.bloomDownTargets = [];
    this.bloomUpTargets = [];
  }

  dispose(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);

    this.gasLayer?.dispose();
    this.disposeTargets();
    this.quadMesh.geometry.dispose();
    this.pass1Material.dispose();
    this.diskGas.dispose();
    this.skyMaps.forEach((map) => map.dispose());
    this.noiseTexture.dispose();
    this.planetMaps.forEach((map) => map.dispose());
    this.blitMaterial.dispose();
    this.particleGeometry.dispose();
    this.particleMaterial.dispose();
    this.trajectoryGeometry.dispose();
    (this.trajectoryLine.material as THREE.Material).dispose();
    this.impulseRing.geometry.dispose();
    (this.impulseRing.material as THREE.Material).dispose();
    for (const m of this.bodyMaterials) m.dispose();
    if (this.bodyMeshes.length > 0) this.bodyMeshes[0].geometry.dispose();
    this.brightPassMaterial.dispose();
    this.kawaseDownMaterial.dispose();
    this.kawaseUpMaterial.dispose();
    this.acesMaterial.dispose();
    this.renderer.dispose();
  }
}
