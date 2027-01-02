import * as THREE from 'three';
import { SCENE_RADIUS } from '../physics/types.ts';
import { mainSequenceTemperature } from '../physics/mainSequence.ts';
import type { PhysicsEngine } from '../physics/engine.ts';
import type { BodyKind, ImpulseMode, MassiveBody } from '../physics/types.ts';
import type { RelativisticRenderer } from '../render/pipeline.ts';
import { CameraController } from './cameraController.ts';

export type InteractionTool = 'inspect' | 'spawn' | 'impulse';

export interface SpawnConfig {
  kind: BodyKind;
  mass: number;
}

export interface ImpulseConfig {
  mode: ImpulseMode;
  radius: number;
  strength: number;
}

export class InteractionController {
  // A click is one push and must be seen: gas 3 units away gets about its orbital speed. A drag repeats small ones.
  static readonly CLICK_PUSH = 2.7;
  tool: InteractionTool = 'inspect';
  spawnConfig: SpawnConfig = { kind: 'star', mass: 1.5 };
  impulseConfig: ImpulseConfig = { mode: 'swirl', radius: 10.0, strength: 1.8 };

  private readonly canvas: HTMLCanvasElement;
  private readonly engine: PhysicsEngine;
  private readonly renderer: RelativisticRenderer;
  private readonly cameraController: CameraController;
  private readonly onBodySelected: (body: MassiveBody | null) => void;
  private readonly onBodySpawned: (body: MassiveBody) => void;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private isSpawning = false;
  private readonly spawnOrigin = new THREE.Vector3();
  private readonly spawnCurrent = new THREE.Vector3();

  private isImpulsing = false;
  private readonly impulsePoint = new THREE.Vector3();

  private pointerDownX = 0;
  private pointerDownY = 0;
  private readonly touchPointers = new Set<number>();
  private touchGestureCancelled = false;

  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onPointerCancelBound: (e: PointerEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    engine: PhysicsEngine,
    renderer: RelativisticRenderer,
    cameraController: CameraController,
    onBodySelected: (body: MassiveBody | null) => void,
    onBodySpawned: (body: MassiveBody) => void
  ) {
    this.canvas = canvas;
    this.engine = engine;
    this.renderer = renderer;
    this.cameraController = cameraController;
    this.onBodySelected = onBodySelected;
    this.onBodySpawned = onBodySpawned;

    this.onPointerDownBound = this.onPointerDown.bind(this);
    this.onPointerMoveBound = this.onPointerMove.bind(this);
    this.onPointerUpBound = this.onPointerUp.bind(this);
    this.onPointerCancelBound = this.onPointerCancel.bind(this);
    this.onBlurBound = () => {
      this.touchPointers.clear();
      this.touchGestureCancelled = false;
      this.cancelGesture();
    };

    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('pointercancel', this.onPointerCancelBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  setTool(tool: InteractionTool): void {
    this.tool = tool;
    this.cameraController.pointerLockedByTool = tool !== 'inspect';
    if (tool !== 'spawn') {
      this.isSpawning = false;
      this.renderer.setTrajectoryPreview(null);
    }
    if (tool !== 'impulse') {
      this.isImpulsing = false;
      this.renderer.setImpulseIndicator(null, 1, 0xf59e0b);
    }
  }

  private getPlaneHit(e: PointerEvent, out: THREE.Vector3): boolean {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.renderer.camera);
    this.dragPlane.setFromNormalAndCoplanarPoint(
      new THREE.Vector3(0, 1, 0),
      this.cameraController.target
    );
    return this.raycaster.ray.intersectPlane(this.dragPlane, out) !== null;
  }

  private pickBody(e: PointerEvent): MassiveBody | null {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.renderer.camera);

    const starDistance = this.renderer.tracedStarDistance(this.ndc);
    let best: MassiveBody | null = null;
    let bestDist = Infinity;
    const center = new THREE.Vector3();

    for (const b of this.engine.bodies) {
      if (!b.active) continue;
      if (starDistance !== null) {
        // Light is traced to every star and planet: only an image under the pointer picks one.
        if (b.kind !== 'black_hole') {
          if (b.id === this.renderer.tracedStarId && starDistance < bestDist) {
            best = b;
            bestDist = starDistance;
          }
          continue;
        }
        if (Number.isFinite(starDistance)) continue;
      }
      center.set(b.posX, b.posY, b.posZ);
      const hitRadius = Math.max(b.radius * (b.kind === 'black_hole' ? 2.2 : b.kind === 'planet' ? 2.5 : 1.8), 1.3);
      const distToRay = this.raycaster.ray.distanceToPoint(center);
      if (distToRay <= hitRadius) {
        const camDist = this.renderer.camera.position.distanceTo(center);
        if (camDist < bestDist) {
          bestDist = camDist;
          best = b;
        }
      }
    }
    return best;
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      this.touchPointers.add(e.pointerId);
      if (this.touchPointers.size > 1) {
        this.touchGestureCancelled = true;
        this.cancelGesture();
        return;
      }
      this.touchGestureCancelled = false;
    }
    if (e.button !== 0) return;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;

    if (this.tool === 'spawn') {
      if (this.getPlaneHit(e, this.spawnOrigin) && this.spawnOrigin.length() <= SCENE_RADIUS) {
        this.isSpawning = true;
        this.spawnCurrent.copy(this.spawnOrigin);
        this.updateTrajectoryPreview();
      }
    } else if (this.tool === 'impulse') {
      if (this.getPlaneHit(e, this.impulsePoint)) {
        this.isImpulsing = true;
        this.fireImpulse(InteractionController.CLICK_PUSH);
      }
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.touchGestureCancelled) return;
    if (this.tool === 'spawn' && this.isSpawning) {
      if (this.getPlaneHit(e, this.spawnCurrent)) {
        this.updateTrajectoryPreview();
      }
    } else if (this.tool === 'impulse') {
      if (this.getPlaneHit(e, this.impulsePoint)) {
        const color =
          this.impulseConfig.mode === 'attract'
            ? 0x38bdf8
            : this.impulseConfig.mode === 'repel'
              ? 0xf43f5e
              : 0xf59e0b;
        this.renderer.setImpulseIndicator(this.impulsePoint, this.impulseConfig.radius, color);
        if (this.isImpulsing) {
          this.fireImpulse(0.25);
        }
      }
    }
  }

  private onPointerUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') this.touchPointers.delete(e.pointerId);
    if (this.touchGestureCancelled) {
      if (this.touchPointers.size === 0) this.touchGestureCancelled = false;
      return;
    }
    if (e.button !== 0) return;

    if (this.tool === 'inspect') {
      const moved = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
      if (moved < 6) {
        const picked = this.pickBody(e);
        this.onBodySelected(picked);
      }
    } else if (this.tool === 'spawn' && this.isSpawning) {
      this.isSpawning = false;
      this.renderer.setTrajectoryPreview(null);
      const [vx, vy, vz] = this.launchVelocity();

      const kind = this.spawnConfig.kind;
      const mass = this.spawnConfig.mass;
      const namePrefix =
        kind === 'black_hole' ? 'Singularity' : kind === 'star' ? 'Star' : 'Exoplanet';
      const body = this.engine.addBody({
        name: `${namePrefix}-${this.engine.bodies.length + 1}`,
        kind,
        mass,
        // Thrown stars are giants: their loose envelopes are torn off from
        // afar (the Roche radius grows with the size), so the tails are visible.
        radius: kind === 'star' ? Math.cbrt(mass) * 1.6 : 0.6,
        posX: this.spawnOrigin.x,
        posY: this.spawnOrigin.y,
        posZ: this.spawnOrigin.z,
        velX: vx,
        velY: vy,
        velZ: vz,
        colorTemp: kind === 'black_hole' ? 6800 : kind === 'star' ? mainSequenceTemperature(mass) : 3500,
        diskNormalX: 0,
        diskNormalY: 1,
        diskNormalZ: 0,
        diskInnerMul: 2.6,
        diskOuterMul: 9.5,
        spin: 0.8,
      });
      if (body) {
        this.setTool('inspect');
        this.onBodySpawned(body);
      }
    } else if (this.tool === 'impulse') {
      this.isImpulsing = false;
    }
  }

  private cancelGesture(): void {
    this.isSpawning = false;
    this.isImpulsing = false;
    this.renderer.setTrajectoryPreview(null);
    this.renderer.setImpulseIndicator(null, 1, 0xf59e0b);
  }

  /**
   * The drag sets speed in units of the local circular orbit: a drag half as
   * long as the distance to the hole gives an orbit, twice that escapes.
   */
  private launchVelocity(): [number, number, number] {
    const d = this.spawnCurrent.clone().sub(this.spawnOrigin);
    return this.engine.launchVelocity(this.spawnOrigin.x, this.spawnOrigin.y, this.spawnOrigin.z, d.x, d.y, d.z,
      this.spawnConfig.kind === 'black_hole' ? this.spawnConfig.mass : 0, this.spawnConfig.mass);
  }

  private updateTrajectoryPreview(): void {
    const [vx, vy, vz] = this.launchVelocity();
    const pts = this.engine.predictTrajectory(
      {
        posX: this.spawnOrigin.x,
        posY: this.spawnOrigin.y,
        posZ: this.spawnOrigin.z,
        velX: vx,
        velY: vy,
        velZ: vz,
        mass: this.spawnConfig.mass,
        kind: this.spawnConfig.kind,
      },
      600,
      0.1
    );
    this.renderer.setTrajectoryPreview(pts);
  }

  private fireImpulse(scale: number): void {
    this.engine.applyImpulse({
      x: this.impulsePoint.x,
      y: this.impulsePoint.y,
      z: this.impulsePoint.z,
      radius: this.impulseConfig.radius,
      strength: this.impulseConfig.strength * scale,
      mode: this.impulseConfig.mode,
    });
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('pointercancel', this.onPointerCancelBound);
    window.removeEventListener('blur', this.onBlurBound);
  }

  private onPointerCancel(e: PointerEvent): void {
    if (e.pointerType === 'touch') this.touchPointers.delete(e.pointerId);
    this.touchGestureCancelled = this.touchGestureCancelled || e.pointerType === 'touch';
    this.cancelGesture();
  }
}
