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
import {
  BODY_FRAG,
  BODY_VERT,
} from './shaders/particles.glsl.ts';
import { BLIT_COPY_FRAG } from './shaders/postprocess.glsl.ts';
import { createHdrTarget, GlarePass } from './glarePass.ts';
import starsUrl from './sky/stars.webp';
import milkyWayUrl from './sky/milkyway.webp';
import marsUrl from './planets/mars.webp';
import jupiterUrl from './planets/jupiter.webp';
import { createNoiseTexture } from './noiseTexture.ts';
import { DiskColumnTexture } from './diskColumnTexture.ts';
import { ParticleLayer } from './particleLayer.ts';
import { GAS_READY } from './gas/gasLayer.ts';
import type { DiskGas } from './gas/pass.ts';
import { SKY_ANISOTROPY } from './shaders/sky.glsl.ts';

const MAX_RENDER_BHS = 4;
const MAX_STARS_PLANETS = BODY_MAX;
/** A click this close to the image of a body picks it. */
const PICK_CSS_PX = 8;
const RAY_PIXEL_BUDGET = 900_000;
const SCREEN_PIXEL_BUDGET = 3_000_000;
const RIPPLE_SECONDS = 3.5;

/** Screen brightness per unit of the engine's jet power: a linear gain, a display choice. */
const JET_GLOW = 200;

export class RelativisticRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly settings: RenderSettings;

  drsScale = 1.0;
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

  private readonly particles: ParticleLayer;
  private readonly bodyMeshes: THREE.Mesh[] = [];
  private readonly bodyMaterials: THREE.RawShaderMaterial[] = [];

  // Interactive 3D overlays (trajectory preview & impulse ring)
  private readonly trajectoryGeometry: THREE.BufferGeometry;
  private readonly trajectoryLine: THREE.Line;
  private readonly impulseRing: THREE.Mesh;

  private readonly glare: GlarePass;

  private readonly skyMaps = [starsUrl, milkyWayUrl].map((url) => this.loadSkyMap(url));
  private readonly noiseTexture = createNoiseTexture();
  private readonly flashes = [0, 1, 2].map(() => ({ uniform: new THREE.Vector4(0, 1, 0, 0), born: 0, life: 0 }));

  private readonly diskColumn = new DiskColumnTexture();
  // Pre-allocated uniform arrays (zero per-frame allocations)
  /** What lights the planets: position and temperature of up to four disks and stars. */
  private readonly lights = Array.from({ length: 4 }, () => new THREE.Vector4());
  private readonly lightPower = new THREE.Vector4();
  /** The hole of a one-hole scene, for the gravitational shift of mesh stars. */
  /** The star or planet behind each body mesh of this frame. */
  private readonly meshBodies: PhysicsView['bodies'][number][] = [];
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

    this.particles = new ParticleLayer(this.settings, this.bhPosRs);
    this.overlayScene.add(this.particles.points);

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

    this.glare = new GlarePass(this.renderer, this.quadScene, this.quadCamera, this.quadMesh);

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
    this.hdrSceneTarget = createHdrTarget(fullW, fullH, true);

    this.glare.allocate(fullW, fullH);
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

    const massSum = this.particles.fill(engine);
    this.particles.light(engine, {
      camera: this.camera, settings: this.settings, bhCount,
      hole: this.bhPosRs[0], axis: this.bhDiskNormalSpin[0], disk: this.bhDiskParams[0],
      diskMassFactor: this.diskColumn.massFactor, pixelRatio: this.pixelRatio,
      horizonDepth: this.pass1Mrt.textures[1], fullW, fullH,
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
        occluders: [
          ...drawn.map((h) => ({ x: h.x, y: h.y, z: h.z, r: 2.6 * h.rs })),
          // Stars and planets at the size they are drawn.
          ...this.bodyMeshes.slice(0, bodyMeshIdx)
            .map((m) => ({ x: m.position.x, y: m.position.y, z: m.position.z, r: m.scale.x })),
        ],
      }, drawn);
    this.particles.setDisk(hideDisk, massSum / Math.max(1, engine.particles.aliveCount));

    this.renderer.render(this.overlayScene, this.camera);

    // === PASS 3: Dual-Kawase Linear HDR Bloom + ACES Filmic Tone Mapping ===
    this.glare.render(this.hdrSceneTarget.texture, this.pass1Mrt.textures[1],
      this.settings.glareShare + audio.bloomBoost, this.settings.exposure);
  }

  private disposeTargets(): void {
    this.pass1Mrt?.dispose();
    this.hdrSceneTarget?.dispose();
  }

  dispose(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);

    this.disposeTargets();
    this.quadMesh.geometry.dispose();
    this.pass1Material.dispose();
    this.diskColumn.dispose();
    this.skyMaps.forEach((map) => map.dispose());
    this.noiseTexture.dispose();
    this.planetMaps.forEach((map) => map.dispose());
    this.blitMaterial.dispose();
    this.particles.dispose();
    this.trajectoryGeometry.dispose();
    (this.trajectoryLine.material as THREE.Material).dispose();
    this.impulseRing.geometry.dispose();
    (this.impulseRing.material as THREE.Material).dispose();
    for (const m of this.bodyMaterials) m.dispose();
    if (this.bodyMeshes.length > 0) this.bodyMeshes[0].geometry.dispose();
    this.glare.dispose();
    this.renderer.dispose();
  }
}
