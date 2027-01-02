import * as THREE from 'three';
import { FULLSCREEN_VERT } from './shaders/geodesicRaymarch.glsl.ts';
import {
  ACES_COMPOSITE_FRAG,
  BRIGHT_PASS_FRAG,
  KAWASE_DOWN_FRAG,
  KAWASE_UP_FRAG,
} from './shaders/postprocess.glsl.ts';

const BLOOM_MIP_LEVELS = 5;

export function createHdrTarget(w: number, h: number, withDepth = false): THREE.WebGLRenderTarget {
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

/** Pass 3: the glare of the optics (dual-Kawase mip chain) and the ACES composite to the screen. */
export class GlarePass {
  private bloomBrightTarget!: THREE.WebGLRenderTarget;
  private bloomDownTargets: THREE.WebGLRenderTarget[] = [];
  private bloomUpTargets: THREE.WebGLRenderTarget[] = [];
  private readonly brightPassMaterial: THREE.RawShaderMaterial;
  private readonly kawaseDownMaterial: THREE.RawShaderMaterial;
  private readonly kawaseUpMaterial: THREE.RawShaderMaterial;
  private readonly acesMaterial: THREE.RawShaderMaterial;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly quadScene: THREE.Scene,
    private readonly quadCamera: THREE.OrthographicCamera,
    private readonly quadMesh: THREE.Mesh,
  ) {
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
        uBloomIntensity: { value: 0 },
        uExposure: { value: 1 },
        uRipple: { value: new THREE.Vector4() },
      },
    });
  }

  /** Gravitational wave ripple of the composite. */
  get ripple(): THREE.Vector4 {
    return this.acesMaterial.uniforms.uRipple.value as THREE.Vector4;
  }

  allocate(fullW: number, fullH: number): void {
    this.disposeTargets();
    const bw = Math.max(2, fullW >> 1);
    const bh = Math.max(2, fullH >> 1);
    this.bloomBrightTarget = createHdrTarget(bw, bh, false);

    this.bloomDownTargets = [];
    this.bloomUpTargets = [];
    let mw = bw;
    let mh = bh;
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
      this.bloomDownTargets.push(createHdrTarget(mw, mh, false));
      this.bloomUpTargets.push(createHdrTarget(mw, mh, false));
    }
  }

  render(scene: THREE.Texture, horizonDepth: THREE.Texture, intensity: number, exposure: number): void {
    // 3a. Copy of the scene, without fireflies
    this.brightPassMaterial.uniforms.uSource.value = scene;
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
    this.acesMaterial.uniforms.uSceneHdr.value = scene;
    this.acesMaterial.uniforms.uBloomHdr.value = prevTex;
    this.acesMaterial.uniforms.uHorizonDepth.value = horizonDepth;
    this.acesMaterial.uniforms.uBloomIntensity.value = intensity;
    this.acesMaterial.uniforms.uExposure.value = exposure;

    this.quadMesh.material = this.acesMaterial;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  private disposeTargets(): void {
    this.bloomBrightTarget?.dispose();
    for (const t of this.bloomDownTargets) t.dispose();
    for (const t of this.bloomUpTargets) t.dispose();
    this.bloomDownTargets = [];
    this.bloomUpTargets = [];
  }

  dispose(): void {
    this.disposeTargets();
    this.brightPassMaterial.dispose();
    this.kawaseDownMaterial.dispose();
    this.kawaseUpMaterial.dispose();
    this.acesMaterial.dispose();
  }
}
