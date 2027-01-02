/** Stars and planets: a pool of spheres, or, beside a hole, the uniforms that trace them on bent rays. */
import * as THREE from 'three';
import type { PhysicsView } from '../physics/view.ts';
import { BODY_MAX } from './shaders/geodesicRaymarch.glsl.ts';
import { BODY_FRAG, BODY_VERT } from './shaders/particles.glsl.ts';
import marsUrl from './planets/mars.webp';
import jupiterUrl from './planets/jupiter.webp';

/** What the frame already knows and a sphere needs. */
export interface BodyFrame {
  camera: THREE.PerspectiveCamera;
  /** CSS height of the picture. */
  height: number;
  horizonDepth: THREE.Texture;
  fullW: number;
  fullH: number;
  dopplerStrength: number;
}

export class BodyMeshes {
  /** The bodies placed in this frame. */
  count = 0;
  /** The body behind each traced sphere, for picking. */
  readonly tracedIds: number[] = [];
  readonly planetMaps: THREE.Texture[];
  private readonly bodyMeshes: THREE.Mesh[] = [];
  private readonly bodyMaterials: THREE.RawShaderMaterial[] = [];
  /** The star or planet behind each body mesh of this frame. */
  private readonly meshBodies: PhysicsView['bodies'][number][] = [];

  constructor(scene: THREE.Scene, lights: THREE.Vector4[], lightPower: THREE.Vector4) {
    // Pre-allocated pool of spheres for stars and planets (black holes are NEVER meshes!)
    const sphereGeo = new THREE.SphereGeometry(1, 32, 24);
    // A rocky and a gas surface.
    this.planetMaps = [marsUrl, jupiterUrl].map((url) => {
      const map = new THREE.TextureLoader().load(url, undefined, undefined,
        () => console.error(`Planet map failed to load: ${url}`));
      map.colorSpace = THREE.SRGBColorSpace;
      return map;
    });
    for (let i = 0; i < BODY_MAX; i++) {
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
          uLight: { value: lights },
          uLightPower: { value: lightPower },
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
      scene.add(mesh);
    }
  }

  /** Places the next sphere of the frame on the body; bodies past the pool are not drawn. */
  place(engine: PhysicsView, b: PhysicsView['bodies'][number], frame: BodyFrame): boolean {
    if (this.count >= BODY_MAX) return false;
    const { camera, height, horizonDepth, fullW, fullH, dopplerStrength } = frame;
    const bodyMeshIdx = this.count++;
    const mesh = this.bodyMeshes[bodyMeshIdx];
    const mat = this.bodyMaterials[bodyMeshIdx];
    mesh.visible = true;
    mesh.position.set(b.posX + engine.frameLag * b.velX, b.posY + engine.frameLag * b.velY, b.posZ + engine.frameLag * b.velZ);
    // A planet a few pixels wide reads as a star. Draw it at least 9 CSS pixels in
    // radius, and never more than 2.5 times its size.
    const size = Math.max(0.15, b.radius);
    const readable = b.kind === 'planet' ? camera.position.distanceTo(mesh.position)
      * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 18 / height : 0;
    mesh.scale.setScalar(Math.max(size, Math.min(readable, 2.5 * size)));
    const tide = engine.tidalField(b);
    // Shader-stretched stars can overlap the viewport beyond the original sphere.
    mesh.frustumCulled = !tide;
    mat.uniforms.uTide.value.set(tide?.x ?? 0, tide?.y ?? 0, tide?.z ?? 0, tide?.stretch ?? 1);
    mat.uniforms.uHorizonDepth.value = horizonDepth;
    mat.uniforms.uResolution.value.set(fullW, fullH);
    mat.uniforms.uCamPos.value.copy(camera.position);
    mat.uniforms.uTempK.value = b.colorTemp;
    mat.uniforms.uBeta.value.set(b.velX, b.velY, b.velZ).divideScalar(Math.max(engine.config.c, 1e-5));
    mat.uniforms.uDopplerStrength.value = dopplerStrength;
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
    this.meshBodies[bodyMeshIdx] = b;
    return true;
  }

  /** Hides the spheres that no body took. */
  hideRest(): void {
    for (let i = this.count; i < BODY_MAX; i++) {
      this.bodyMeshes[i].visible = false;
    }
  }

  /** Beside a hole every star and planet is traced along the bent rays, not drawn as a mesh. */
  trace(p1u: Record<string, THREE.IUniform>, lensed: boolean): void {
    this.tracedIds.length = 0;
    const count = lensed ? this.count : 0;
    for (let i = 0; i < BODY_MAX; i++) {
      if (i >= count) { p1u.uStarPosRadius.value[i].w = 0; continue; }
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
  }

  /** Where the drawn spheres are: gas behind one is hidden. */
  occluders(): { x: number; y: number; z: number; r: number }[] {
    return this.bodyMeshes.slice(0, this.count)
      .map((m) => ({ x: m.position.x, y: m.position.y, z: m.position.z, r: m.scale.x }));
  }

  dispose(): void {
    this.planetMaps.forEach((map) => map.dispose());
    for (const m of this.bodyMaterials) m.dispose();
    if (this.bodyMeshes.length > 0) this.bodyMeshes[0].geometry.dispose();
  }
}
