import * as THREE from 'three';
import { SCENE_RADIUS } from '../physics/types.ts';

export type CameraMode = 'orbit' | 'free' | 'static' | 'cinematic';

const INTRO_SECONDS = 4.5;
const SPIN_DAMPING = 2.6;

export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'orbit';
  moveSpeed = 18.0;

  readonly target = new THREE.Vector3(0, 0, 0);
  private readonly desiredTarget = new THREE.Vector3(0, 0, 0);

  // Spherical orbit coordinates
  private radius = 35;
  private desiredRadius = 35;
  private theta = 0.0;
  private desiredTheta = 0.0;
  private phi = 1.32;
  private desiredPhi = 1.32;

  // Cinematic feel: fly-in on scene load, fling inertia, idle drift.
  private introTime = INTRO_SECONDS;
  private introRadius = 0;
  private introTheta = 0;
  private introPhi = 0;
  private spinTheta = 0;
  private spinPhi = 0;
  private idleTime = 0;
  private lastDragAt = 0;

  // Free-flight state
  private yaw = 0;
  private pitch = -0.22;
  private readonly velocity = new THREE.Vector3();
  private readonly cinematicPosition = new THREE.Vector3();
  private readonly clearKeys = () => this.keys.clear();
  private readonly keys = new Set<string>();

  // Cinematic autopilot state
  private cinematicTime = 0;
  private cinematicBaseRadius = 34;

  // Pointer drag state
  private isDragging = false;
  private dragButton = 0;
  private lastX = 0;
  private lastY = 0;
  private readonly domElement: HTMLElement;

  /** The user set the distance by wheel or pinch: no automatic framing then. */
  private zoomedByHand = false;
  private readonly seen = new THREE.Vector3();

  // External lock (e.g. when spawning a body or applying impulse)
  pointerLockedByTool = false;

  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;
  private readonly activeTouches = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;
  /** Finger distance when the second finger landed. */
  private pinchStart = 0;
  private pinchAngle = 0;
  /** Turn of the whole view, set by a two-finger twist or Shift-drag. */
  private twist = 0;
  /** Horizon tilt: a portrait screen shows the disk along its diagonal. */
  private get roll(): number {
    return (this.camera.aspect < 1 ? -0.52 : -0.09) + this.twist;
  }

  private readonly onCancelBound = () => { this.isDragging = false; this.activeTouches.clear(); this.pinchDistance = 0; };

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;

    this.onPointerDownBound = this.onPointerDown.bind(this);
    this.onPointerMoveBound = this.onPointerMove.bind(this);
    this.onPointerUpBound = this.onPointerUp.bind(this);
    this.onWheelBound = this.onWheel.bind(this);
    this.onKeyDownBound = this.onKeyDown.bind(this);
    this.onKeyUpBound = this.onKeyUp.bind(this);
    this.onContextMenuBound = (e: MouseEvent) => e.preventDefault();

    domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('pointercancel', this.onCancelBound);
    window.addEventListener('blur', this.onCancelBound);
    domElement.addEventListener('wheel', this.onWheelBound, { passive: false });
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.clearKeys);
    domElement.addEventListener('contextmenu', this.onContextMenuBound);
  }

  setView(pos: [number, number, number], target: [number, number, number]): void {
    this.target.set(target[0], target[1], target[2]);
    this.desiredTarget.copy(this.target);
    const portraitFit = Math.max(1, 0.98 / Math.max(this.camera.aspect, 0.01));
    this.camera.position.set(pos[0], pos[1], pos[2]);
    if (portraitFit > 1) {
      this.camera.position.sub(this.target).multiplyScalar(portraitFit).add(this.target);
    }
    this.camera.position.clampLength(0, SCENE_RADIUS);

    const offset = this.camera.position.clone().sub(this.target);
    this.radius = Math.max(4, offset.length());
    this.desiredRadius = this.radius;
    this.cinematicBaseRadius = this.radius;
    this.theta = Math.atan2(offset.x, offset.z);
    this.desiredTheta = this.theta;
    this.phi = Math.acos(THREE.MathUtils.clamp(offset.y / this.radius, -0.99, 0.99));
    this.desiredPhi = this.phi;

    this.camera.lookAt(this.target);
    this.syncYawPitchFromCamera();
    this.velocity.set(0, 0, 0);

    // Arrive from far out: accelerate, then brake into the framing above.
    this.introTime = 0;
    this.introRadius = this.radius;
    this.introTheta = this.theta;
    this.introPhi = this.phi;
    this.spinTheta = this.spinPhi = this.idleTime = this.twist = 0;
    this.zoomedByHand = false;
  }

  /** Glide back to a framing around `target`, without the fly-in. */
  glideTo(offset: [number, number, number], target: [number, number, number]): void {
    this.takeControl();
    const fit = Math.max(1, 0.98 / Math.max(this.camera.aspect, 0.01));
    const radius = Math.hypot(...offset) * fit;
    this.desiredTarget.set(...target);
    this.desiredRadius = radius;
    this.cinematicBaseRadius = radius;
    const theta = Math.atan2(offset[0], offset[2]);
    // The short way round.
    this.desiredTheta = this.theta + Math.atan2(Math.sin(theta - this.theta), Math.cos(theta - this.theta));
    this.desiredPhi = Math.acos(THREE.MathUtils.clamp(offset[1] / Math.hypot(...offset), -0.99, 0.99));
    this.twist = 0;
  }

  /** A new pair to keep on screen: automatic framing starts again. */
  startFraming(): void {
    this.takeControl();
    this.zoomedByHand = false;
  }

  /**
   * Backs away while a point is outside the part of the screen that no control
   * covers. Never closes in, and leaves a distance the user chose. True when all
   * points are inside.
   */
  keepInView(points: readonly (readonly [number, number, number])[], dt: number): boolean {
    this.camera.updateMatrixWorld();
    const inside = points.every(([x, y, z]) => {
      this.seen.set(x, y, z).project(this.camera);
      return this.seen.z < 1 && Math.abs(this.seen.x) < 0.85 && this.seen.y > -0.6 && this.seen.y < 0.8;
    });
    const orbit = this.mode === 'orbit' || this.mode === 'cinematic';
    if (!inside && orbit && !this.zoomedByHand) {
      this.desiredRadius = Math.min(this.desiredRadius * Math.exp(1.2 * Math.min(dt, 0.05)), SCENE_RADIUS + this.target.length());
      this.cinematicBaseRadius = this.desiredRadius;
    }
    return inside;
  }

  setTarget(x: number, y: number, z: number): void {
    this.desiredTarget.set(x, y, z).clampLength(0, SCENE_RADIUS);
  }

  setMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.takeControl();
    this.mode = mode;
    this.velocity.set(0, 0, 0);
    if (mode === 'free') {
      this.syncYawPitchFromCamera();
    } else if (mode === 'orbit') {
      const offset = this.camera.position.clone().sub(this.target);
      this.radius = Math.max(4, offset.length());
      this.desiredRadius = this.radius;
      this.theta = Math.atan2(offset.x, offset.z);
      this.desiredTheta = this.theta;
      this.phi = Math.acos(THREE.MathUtils.clamp(offset.y / this.radius, -0.99, 0.99));
      this.desiredPhi = this.phi;
    } else if (mode === 'cinematic') {
      this.cinematicBaseRadius = Math.max(18, this.camera.position.distanceTo(this.target));
      this.desiredRadius = this.cinematicBaseRadius;
    }
  }

  private syncYawPitchFromCamera(): void {
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -0.98, 0.98));
  }

  private takeControl(): void {
    // End the fly-in where it is now, then glide on to the framing.
    if (this.introTime < INTRO_SECONDS) {
      const { radius, theta, phi } = this.introPose();
      this.radius = radius;
      this.theta = theta;
      this.phi = phi;
      this.introTime = INTRO_SECONDS;
    }
    this.spinTheta = this.spinPhi = this.idleTime = 0;
  }

  private introPose(): { radius: number; theta: number; phi: number } {
    const t = Math.min(1, this.introTime / INTRO_SECONDS);
    const left = 1 - t * t * t * (t * (t * 6 - 15) + 10);
    return {
      radius: this.introRadius * (1 + 2.4 * left),
      theta: this.introTheta - 1.3 * left,
      phi: this.introPhi - 0.55 * left,
    };
  }

  private drag(dx: number, dy: number): void {
    // Undo the screen tilt so the view follows the finger.
    const cos = Math.cos(this.roll), sin = Math.sin(this.roll);
    const dTheta = -(dx * cos + dy * sin) * 0.0055;
    const dPhi = -(dy * cos - dx * sin) * 0.0055;
    this.desiredTheta += dTheta;
    this.desiredPhi = THREE.MathUtils.clamp(this.desiredPhi + dPhi, 0.08, Math.PI - 0.08);
    // Remembered as angular velocity so the orbit coasts after release.
    this.spinTheta = dTheta * 30;
    this.spinPhi = dPhi * 30;
    this.idleTime = 0;
    this.lastDragAt = performance.now();
  }

  private onPointerDown(e: PointerEvent): void {
    this.takeControl();
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activeTouches.size === 2) {
        const points = [...this.activeTouches.values()];
        this.pinchDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        this.pinchStart = this.pinchDistance;
        this.pinchAngle = Math.atan2(points[1].y - points[0].y, points[1].x - points[0].x);
        this.isDragging = false;
      }
      if (this.activeTouches.size > 1) return;
    }
    if (this.pointerLockedByTool && e.button === 0) return;
    this.isDragging = true;
    this.dragButton = e.button;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  }

  private onPointerMove(e: PointerEvent): void {
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      const point = this.activeTouches.get(e.pointerId)!;
      const dx = e.clientX - point.x;
      const dy = e.clientY - point.y;
      point.x = e.clientX; point.y = e.clientY;
      if (this.activeTouches.size === 2) {
        const points = [...this.activeTouches.values()];
        const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        if (this.pinchDistance > 0 && (this.mode === 'orbit' || this.mode === 'cinematic')) {
          this.desiredRadius = THREE.MathUtils.clamp(this.desiredRadius * this.pinchDistance / Math.max(distance, 1), 4.5, SCENE_RADIUS + this.target.length());
          // A twist or a tilt moves the fingers too, but barely apart.
          if (Math.abs(distance / this.pinchStart - 1) > 0.1) this.zoomedByHand = true;
        }
        this.pinchDistance = distance;
        // Twist turns the picture, moving both fingers tilts the orbit.
        const angle = Math.atan2(points[1].y - points[0].y, points[1].x - points[0].x);
        const turn = angle - this.pinchAngle;
        this.twist += Math.atan2(Math.sin(turn), Math.cos(turn));
        this.pinchAngle = angle;
        if (this.mode === 'orbit') {
          this.drag(dx / 2, dy / 2);
          this.spinTheta = this.spinPhi = 0;
        }
        return;
      }
      if (this.mode === 'orbit' && !this.pointerLockedByTool) {
        this.drag(dx, dy);
      } else if (this.mode === 'free' && !this.pointerLockedByTool) {
        this.yaw -= dx * 0.0038;
        this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0038, -1.5, 1.5);
      }
      return;
    }
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.mode === 'orbit') {
      if (this.dragButton === 0 && e.shiftKey) {
        this.twist += dx * 0.0055;
      } else if (this.dragButton === 0) {
        this.drag(dx, dy);
      } else if (this.dragButton === 2) {
        // Right-drag pan
        const panScale = this.radius * 0.0014;
        const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
        this.desiredTarget.addScaledVector(right, -dx * panScale);
        this.desiredTarget.addScaledVector(up, dy * panScale);
      }
    } else if (this.mode === 'free') {
      this.yaw -= dx * 0.0038;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0038, -1.5, 1.5);
    }
  }

  private onPointerUp(e: PointerEvent): void {
    // A finger that rested before lifting does not fling.
    if (performance.now() - this.lastDragAt > 80) this.spinTheta = this.spinPhi = 0;
    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      this.pinchDistance = 0;
    }
    this.isDragging = false;
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.takeControl();
    if (this.mode === 'orbit' || this.mode === 'cinematic') {
      const factor = Math.exp(e.deltaY * 0.0011);
      this.desiredRadius = THREE.MathUtils.clamp(this.desiredRadius * factor, 4.5, SCENE_RADIUS + this.target.length());
      this.cinematicBaseRadius = this.desiredRadius;
      this.zoomedByHand = true;
    } else if (this.mode === 'free') {
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.camera.position.addScaledVector(forward, -e.deltaY * 0.02).clampLength(0, SCENE_RADIUS);
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    this.keys.add(e.code);
  }

  private onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  /** `drift`: the slow turn of an idle view. A paused scene stands still. */
  update(dt: number, drift = true): void {
    const safeDt = Math.min(dt, 0.05);
    const damp = 1 - Math.exp(-8.5 * safeDt);
    // Follow fast bodies and focus changes at a bounded speed.
    const distance = this.target.distanceTo(this.desiredTarget);
    this.target.lerp(this.desiredTarget, Math.min(damp, 160 * safeDt / Math.max(distance, 1e-6)));

    if (this.mode === 'orbit') {
      if (!this.isDragging && this.activeTouches.size === 0 && !this.pointerLockedByTool) {
        this.desiredTheta += this.spinTheta * safeDt;
        this.desiredPhi = THREE.MathUtils.clamp(this.desiredPhi + this.spinPhi * safeDt, 0.08, Math.PI - 0.08);
        const decay = Math.exp(-SPIN_DAMPING * safeDt);
        this.spinTheta *= decay;
        this.spinPhi *= decay;
        this.idleTime += safeDt;
        if (drift && this.idleTime > 6) this.desiredTheta += 0.004 * safeDt;
      }
      this.radius += (this.desiredRadius - this.radius) * damp;
      this.theta += (this.desiredTheta - this.theta) * damp;
      this.phi += (this.desiredPhi - this.phi) * damp;

      let { radius, theta, phi } = this;
      if (this.introTime < INTRO_SECONDS) {
        this.introTime += safeDt;
        ({ radius, theta, phi } = this.introPose());
      }
      const sinPhi = Math.sin(phi);
      this.camera.position.set(
        this.target.x + radius * sinPhi * Math.sin(theta),
        this.target.y + radius * Math.cos(phi),
        this.target.z + radius * sinPhi * Math.cos(theta)
      ).clampLength(0, SCENE_RADIUS);
      this.camera.lookAt(this.target);
      this.camera.rotateZ(this.roll);
    } else if (this.mode === 'free') {
      const euler = new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(euler);

      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const up = new THREE.Vector3(0, 1, 0);

      const accel = new THREE.Vector3();
      if (this.keys.has('KeyW')) accel.add(forward);
      if (this.keys.has('KeyS')) accel.sub(forward);
      if (this.keys.has('KeyD')) accel.add(right);
      if (this.keys.has('KeyA')) accel.sub(right);
      if (this.keys.has('KeyE')) accel.add(up);
      if (this.keys.has('KeyQ')) accel.sub(up);

      const speedMul = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 4.0 : 1.0;
      if (accel.lengthSq() > 0) {
        accel.normalize().multiplyScalar(this.moveSpeed * speedMul);
      }

      this.velocity.lerp(accel, 1 - Math.exp(-6.0 * safeDt));
      const pos = this.camera.position.addScaledVector(this.velocity, safeDt);
      if (pos.lengthSq() > SCENE_RADIUS * SCENE_RADIUS) {
        pos.setLength(SCENE_RADIUS);
        // Retain tangential flight and remove outward momentum without bounce.
        this.velocity.addScaledVector(pos, -Math.max(0, pos.dot(this.velocity)) / pos.lengthSq());
      }
    } else if (this.mode === 'static') {
      this.camera.lookAt(this.target);
      this.camera.rotateZ(this.roll);
    } else if (this.mode === 'cinematic') {
      this.cinematicTime += safeDt;
      const angle = this.cinematicTime * 0.16;
      // Sweep gracefully across the equatorial plane (+22 deg to -18 deg) to showcase Einstein lensing
      const elev = 0.08 + 0.32 * Math.sin(this.cinematicTime * 0.24);
      const r = this.cinematicBaseRadius * (0.9 + 0.14 * Math.cos(this.cinematicTime * 0.19));

      const cosE = Math.cos(elev);
      this.cinematicPosition.set(
        this.target.x + r * cosE * Math.sin(angle),
        this.target.y + r * Math.sin(elev),
        this.target.z + r * cosE * Math.cos(angle)
      ).clampLength(0, SCENE_RADIUS);
      this.camera.position.lerp(this.cinematicPosition, 1 - Math.exp(-3.0 * safeDt));
      this.camera.lookAt(this.target);
      this.camera.rotateZ(this.roll);
    }
  }

  dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('pointercancel', this.onCancelBound);
    window.removeEventListener('blur', this.onCancelBound);
    this.domElement.removeEventListener('wheel', this.onWheelBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.clearKeys);
    this.domElement.removeEventListener('contextmenu', this.onContextMenuBound);
  }
}
