/** Marks of the user's tools drawn over the scene: the trajectory preview and the impulse ring. */
import * as THREE from 'three';

export class ToolOverlays {
  private readonly trajectoryGeometry: THREE.BufferGeometry;
  private readonly trajectoryLine: THREE.Line;
  private readonly impulseRing: THREE.Mesh;

  constructor(scene: THREE.Scene) {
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
    scene.add(this.trajectoryLine);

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
    scene.add(this.impulseRing);
  }

  setTrajectory(points: Float32Array | null): void {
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

  setImpulse(pos: THREE.Vector3 | null, radius: number, colorHex: number): void {
    if (!pos) {
      this.impulseRing.visible = false;
      return;
    }
    this.impulseRing.visible = true;
    this.impulseRing.position.copy(pos);
    this.impulseRing.scale.setScalar(Math.max(0.5, radius));
    (this.impulseRing.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
  }

  dispose(): void {
    this.trajectoryGeometry.dispose();
    (this.trajectoryLine.material as THREE.Material).dispose();
    this.impulseRing.geometry.dispose();
    (this.impulseRing.material as THREE.Material).dispose();
  }
}
