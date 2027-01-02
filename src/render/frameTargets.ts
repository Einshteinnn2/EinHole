/** The off-screen targets of a frame and the resolution they are traced at. */
import * as THREE from 'three';
import { createHdrTarget, type GlarePass } from './glarePass.ts';
import type { RenderSettings } from './types.ts';

const RAY_PIXEL_BUDGET = 900_000;
const SCREEN_PIXEL_BUDGET = 3_000_000;

export class FrameTargets {
  drsScale = 1.0;
  width = 1;
  height = 1;
  pixelRatio = 1;
  /** Pass 1: MRT target (attachment 0 = HDR colour RGBA16F, attachment 1 = horizon depth). */
  pass1!: THREE.WebGLRenderTarget;
  /** Pass 2: full-res HDR composite target. */
  hdr!: THREE.WebGLRenderTarget;
  private smoothFrameMs = 16.6;
  private drsCooldown = 0;
  private headroomMs = 0;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly settings: RenderSettings;
  private readonly glare: GlarePass;

  constructor(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, settings: RenderSettings, glare: GlarePass) {
    this.renderer = renderer;
    this.camera = camera;
    this.settings = settings;
    this.glare = glare;
  }

  allocate(cssWidth: number, cssHeight: number): void {
    this.dispose();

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
    this.hdr = createHdrTarget(fullW, fullH, true);

    this.glare.allocate(fullW, fullH);
  }

  private rebuildPass1Target(fullW: number, fullH: number): void {
    if (this.pass1) {
      this.pass1.dispose();
    }
    // Ray marching is the whole GPU cost and grows with pixels, so large
    // screens trace a bounded grid. Particles stay at full resolution.
    const budget = RAY_PIXEL_BUDGET * this.settings.detail ** 2;
    const scale = this.drsScale * Math.min(1, Math.sqrt(budget / (fullW * fullH)));
    const p1W = Math.max(64, Math.floor(fullW * scale));
    const p1H = Math.max(64, Math.floor(fullH * scale));
    this.pass1 = new THREE.WebGLRenderTarget(p1W, p1H, {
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
    this.pass1.textures[1].minFilter = THREE.NearestFilter;
    this.pass1.textures[1].magFilter = THREE.NearestFilter;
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

  dispose(): void {
    this.pass1?.dispose();
    this.hdr?.dispose();
  }
}
