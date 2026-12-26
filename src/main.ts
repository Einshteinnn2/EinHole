import './ui/styles.css';
import { PhysicsEngine } from './physics/engine.ts';
import { DEBRIS_LIFE, DEFAULT_PARTICLE_COUNT, DEFAULT_PHYSICS_CONFIG, type MassiveBody } from './physics/types.ts';
import { addDiskAround, loadScenePreset, spawnInfallingStar, SCENE_PRESETS, type ScenePresetId } from './scenes/presets.ts';
import { RelativisticRenderer } from './render/pipeline.ts';
import { DEFAULT_RENDER_SETTINGS, ZERO_AUDIO_MODULATION, type AudioModulation } from './render/types.ts';
import { CameraController } from './controls/cameraController.ts';
import { InteractionController } from './controls/interactionController.ts';
import {
  DEFAULT_AUDIO_CONFIG,
  FileAudioSource,
  MicrophoneAudioSource,
  type AudioSignalSource,
} from './audio/audioSource.ts';
import { HudController } from './ui/hud.ts';

const DEFAULT_TIME_SCALE = 0.35;
/** Time speed set when the user throws a body into the scene. */
const SPAWN_TIME_SCALE = 3;
const PAIR_TIME_SCALE = 3;
const MIN_FRAME_MS = 12;
/** Seconds of quiet in the lab scene before gravity gets the next star. */
const NEXT_STAR_DELAY = 14;
/** Parcels of debris allowed above the chosen count before feeding pauses. */
const DEBRIS_HEADROOM = 3000;

class EinHoleApp {
  /** Parcels that thrown holes brought on top of the chosen count. */
  private thrownGas = 0;
  private speedUpFrom: { from: number; to: number } | null = null;
  private readonly engine = new PhysicsEngine();
  private readonly renderer: RelativisticRenderer;
  private readonly cameraCtrl: CameraController;
  private readonly interactCtrl: InteractionController;
  private readonly hud: HudController;
  private touchStart: { id: number; x: number; y: number; inspect: boolean } | null = null;
  private priorTouchTap = 0;
  private touchTapCount = 0;
  private priorTouchX = 0;
  private priorTouchY = 0;
  private readonly activeTouchIds = new Set<number>();
  private touchMultiGesture = false;
  private readonly touchEventAbort = new AbortController();

  private readonly audioConfig = { ...DEFAULT_AUDIO_CONFIG };
  private readonly fileAudio = new FileAudioSource();
  private readonly micAudio = new MicrophoneAudioSource();
  /** Once the music runs or the user picks a source, gestures no longer start it. */
  private soundChosen = false;
  private activeAudio: AudioSignalSource | null = null;
  private readonly audioMod: AudioModulation = { ...ZERO_AUDIO_MODULATION };

  private currentSceneId: ScenePresetId = 'gargantua';
  private particleCount = DEFAULT_PARTICLE_COUNT;
  private focusedBody: MassiveBody | null = null;
  private paused = false;
  private starSeenAt = 0;
  private nextIsPlanet = true;
  private regimeScene: ScenePresetId | null = null;

  private rafId = 0;
  private lastTimestamp = 0;
  private fpsEma = 60;
  private telemetryTimer = 0;

  private readonly onResizeBound: () => void;
  private readonly onVisibilityBound: () => void;
  private readonly onBeforeUnloadBound: () => void;

  constructor() {
    const canvas = document.getElementById('viewport') as HTMLCanvasElement | null;
    const hudRoot = document.getElementById('hud-root') as HTMLElement | null;
    if (!canvas || !hudRoot) {
      throw new Error('EinHole DOM mount points (#viewport, #hud-root) not found.');
    }

    // Billions of kilometres apart: by default time runs slowly enough to feel it.
    this.engine.config.timeScale = DEFAULT_TIME_SCALE;
    this.renderer = new RelativisticRenderer(canvas);
    this.cameraCtrl = new CameraController(this.renderer.camera, canvas);

    this.interactCtrl = new InteractionController(
      canvas,
      this.engine,
      this.renderer,
      this.cameraCtrl,
      (body) => {
        this.focusedBody = body;
        this.hud.setSelectedBody(body);
      },
      (spawned) => {
        if (spawned.kind === 'black_hole') {
          this.thrownGas += addDiskAround(this.engine, spawned, Math.random, this.renderer.settings.diskDensity);
          this.engine.recentre();
          this.renderer.invalidateDiskGas();
        }
        // Across these distances gravity takes minutes at 0.35x. Speed time up,
        // on the visible slider, so that the fall can be watched.
        this.speedUp(SPAWN_TIME_SCALE);
        this.focusedBody = spawned;
        // Selected for the settings, without its panel over the scene.
        this.hud.setSelectedBody(spawned, false);
      }
    );

    this.hud = new HudController(
      hudRoot,
      this.engine,
      this.renderer,
      this.cameraCtrl,
      this.interactCtrl,
      this.audioConfig,
      this.fileAudio,
      this.micAudio,
      {
        onSelectScene: (id) => this.loadScene(id),
        onResetScene: () => this.loadScene(this.currentSceneId),
        onTogglePause: () => {
          this.setScenePaused(!this.paused);
          return this.paused;
        },
        onStepForward: () => {
          this.setScenePaused(true);
          this.hud.setPaused(true);
          this.engine.step(this.engine.config.fixedDt);
        },
        onParticleCountChange: (count) => {
          this.particleCount = count;
          this.thrownGas = 0;
          this.engine.resizeGas(count);
          this.renderer.invalidateDiskGas();
        },
        onFocusBarycenter: () => {
          this.focusedBody = null;
        },
        onFocusBlackHole: () => {
          const hole = this.engine.bodies.find((b) => b.active && b.kind === 'black_hole') ?? null;
          this.focusedBody = hole;
          const info = SCENE_PRESETS.find((scene) => scene.id === this.currentSceneId)!;
          this.cameraCtrl.setMode('orbit');
          this.cameraCtrl.glideTo(info.defaultCameraPos, hole ? [hole.posX, hole.posY, hole.posZ] : [0, 0, 0]);
        },
        onResetSettings: () => this.resetSettings(),
        onSoundPaused: () => { this.soundChosen = true; },
        onAudioSourceChange: async (source) => {
          if (source !== 'file') this.soundChosen = true;
          this.fileAudio.stop();
          this.micAudio.stop();
          this.activeAudio = null;
          if (source === 'file') {
            await this.fileAudio.start();
            this.activeAudio = this.fileAudio;
          } else if (source === 'mic') {
            await this.micAudio.start();
            if (!this.micAudio.lastError) {
              this.activeAudio = this.micAudio;
            }
          }
        },
      }
    );
    const touchListenerOptions = { signal: this.touchEventAbort.signal };
    // Browsers allow sound only after a gesture: the first one starts the music.
    // A gesture on the sound controls themselves is left to those controls.
    const startMusic = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-audio], [data-music]')) return;
      if (this.soundChosen || this.paused) return;
      // A key that is no user gesture leaves play() rejected: try again next time.
      void this.hud.startMusic().then((playing) => { if (playing) this.soundChosen = true; });
    };
    window.addEventListener('pointerup', startMusic, { capture: true, signal: this.touchEventAbort.signal });
    window.addEventListener('keydown', startMusic, { capture: true, signal: this.touchEventAbort.signal });
    canvas.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      this.activeTouchIds.add(event.pointerId);
      if (this.activeTouchIds.size > 1) { this.touchMultiGesture = true; this.touchStart = null; this.touchTapCount = 0; this.priorTouchTap = 0; return; }
      if (this.touchMultiGesture) return;
      this.touchStart = { id: event.pointerId, x: event.clientX, y: event.clientY, inspect: this.interactCtrl.tool === 'inspect' };
    }, touchListenerOptions);
    window.addEventListener('pointerup', (event) => {
      if (event.pointerType === 'touch') this.activeTouchIds.delete(event.pointerId);
      if (this.touchMultiGesture) { if (!this.activeTouchIds.size) this.touchMultiGesture = false; this.touchStart = null; return; }
      const start = this.touchStart;
      if (!start || event.pointerType !== 'touch' || event.pointerId !== start.id) return;
      this.touchStart = null;
      if (!start.inspect) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8) { this.touchTapCount = 0; this.priorTouchTap = 0; return; }
      const now = performance.now();
      if (this.touchTapCount === 1 && this.priorTouchTap > 0 && now - this.priorTouchTap < 320 && Math.hypot(event.clientX - this.priorTouchX, event.clientY - this.priorTouchY) <= 32) {
        this.hud.toggleHud();
        this.touchTapCount = 0;
        this.priorTouchTap = 0;
      } else {
        this.touchTapCount = 1;
        this.hud.pulseReveal();
        this.priorTouchTap = now;
      }
      this.priorTouchX = event.clientX;
      this.priorTouchY = event.clientY;
    }, touchListenerOptions);
    window.addEventListener('pointercancel', (event) => { if (event.pointerType === 'touch') this.activeTouchIds.delete(event.pointerId); this.touchStart = null; this.touchTapCount = 0; this.priorTouchTap = 0; this.touchMultiGesture = this.activeTouchIds.size > 0; }, touchListenerOptions);

    this.loadScene('gargantua');

    this.onResizeBound = () => {
      this.renderer.resize(window.innerWidth, window.innerHeight);
    };
    this.onVisibilityBound = () => {
      if (!document.hidden) {
        this.lastTimestamp = performance.now();
      }
    };
    this.onBeforeUnloadBound = () => this.dispose();

    window.addEventListener('resize', this.onResizeBound);
    document.addEventListener('visibilitychange', this.onVisibilityBound);
    window.addEventListener('beforeunload', this.onBeforeUnloadBound);

    this.lastTimestamp = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  /** The music belongs to the scene: it stops and resumes with it. */
  private setScenePaused(paused: boolean): void {
    this.paused = paused;
    this.fileAudio.hold(paused);
  }

  private loadScene(id: ScenePresetId): void {
    this.currentSceneId = id;
    this.focusedBody = null;
    const { config } = this.engine;
    const sameScene = this.regimeScene === id;
    const gravitationalWaves = config.enableGravitationalWaves;
    // A speed-up belongs to its scene, unless the user moved the slider since.
    const ownSpeed = sameScene && config.timeScale !== this.speedUpFrom?.to;
    if (this.speedUpFrom && config.timeScale === this.speedUpFrom.to) config.timeScale = this.speedUpFrom.from;
    this.speedUpFrom = null;
    this.thrownGas = 0;
    const info = loadScenePreset(this.engine, id, this.particleCount);
    if (sameScene) {
      config.enableGravitationalWaves = gravitationalWaves;
    } else {
      this.applyRegime(id);
    }
    if (id !== 'cloud') this.engine.scaleGasMass(this.renderer.settings.diskDensity);
    this.engine.initializeState();
    this.renderer.invalidateDiskGas();
    this.starSeenAt = 0;
    this.nextIsPlanet = true;
    if (!ownSpeed && (id === 'binary' || id === 'tidal_collision')) this.speedUp(PAIR_TIME_SCALE);
    this.hud.syncPhysicsControls();
    this.hud.setSelectedBody(null);
    this.cameraCtrl.setView(info.defaultCameraPos, info.defaultCameraTarget);
  }

  /** Orbits of a pair take minutes at 0.35x. Speed up on the visible slider. */
  private speedUp(to: number): void {
    const { config } = this.engine;
    if (config.timeScale >= to) return;
    const from = this.speedUpFrom?.to === config.timeScale ? this.speedUpFrom.from : config.timeScale;
    this.speedUpFrom = { from, to };
    config.timeScale = to;
    this.hud.syncPhysicsControls();
  }

  /** Every setting back to its default, on the running scene. */
  private resetSettings(): void {
    const { config } = this.engine;
    this.engine.scaleGasMass(1 / this.renderer.settings.diskDensity);
    Object.assign(this.renderer.settings, DEFAULT_RENDER_SETTINGS);
    this.renderer.setDetail(DEFAULT_RENDER_SETTINGS.detail);
    Object.assign(config, DEFAULT_PHYSICS_CONFIG, { timeScale: DEFAULT_TIME_SCALE, enableGravitationalWaves: true });
    this.speedUpFrom = null;
    this.thrownGas = 0;
    this.applyRegime(this.currentSceneId);
    this.particleCount = DEFAULT_PARTICLE_COUNT;
    this.engine.syncBlackHoleRadii();
    this.engine.resizeGas(this.particleCount);
    this.engine.initializeState();
    this.renderer.invalidateDiskGas();
    if (this.currentSceneId === 'binary' || this.currentSceneId === 'tidal_collision') this.speedUp(PAIR_TIME_SCALE);
  }

  /**
   * Accretion: the lab disk drains through viscosity and is replenished from
   * outside, so gas really piles up toward the horizon.
   */
  private applyRegime(id: ScenePresetId): void {
    this.engine.config.viscosityAlpha = id === 'gargantua' ? 0.25 : id === 'cloud' ? 0 : 0.08;
    this.engine.config.enableAccretionFeed = id === 'gargantua';
    this.regimeScene = id;
  }

  private feedBlackHole(): void {
    this.engine.retireDebris(DEBRIS_LIFE);
    if (this.currentSceneId !== 'gargantua') return;
    const { bodies, particles, simTime } = this.engine;
    if (bodies.some((b) => b.active && b.kind !== 'black_hole')) this.starSeenAt = simTime;
    else if (simTime - this.starSeenAt > NEXT_STAR_DELAY && particles.aliveCount < this.particleCount + this.thrownGas + DEBRIS_HEADROOM) {
      // Stars and rocky planets take turns.
      spawnInfallingStar(this.engine, Math.random, this.nextIsPlanet ? 'planet' : 'star');
      this.nextIsPlanet = !this.nextIsPlanet;
      this.starSeenAt = simTime;
    }
  }

  private readonly loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);

    // Pause simulation and rendering completely when tab is hidden
    if (document.hidden || this.renderer.contextLost) {
      this.lastTimestamp = now;
      return;
    }

    if (now <= this.lastTimestamp) return;
    const frameMs = now - this.lastTimestamp;
    // 120-240 Hz monitors would otherwise double the load for no visible gain.
    if (frameMs < MIN_FRAME_MS) return;
    this.lastTimestamp = now;
    const frameDt = Math.min(frameMs * 0.001, this.engine.config.maxFrameDt);

    this.fpsEma = this.fpsEma * 0.9 + (1000 / frameMs) * 0.1;
    this.renderer.updateDrs(frameMs);

    // Sample isolated audio contract (0 modulation when reactivity == 0 or inactive)
    const react = this.audioConfig.reactivity;
    if (this.activeAudio && react > 0.001) {
      const sig = this.activeAudio.sample(frameDt);
      if (sig.active) {
        this.audioMod.coronaBoost = (sig.bass * 0.7 + sig.beatPulse * 0.6) * react * this.audioConfig.coronaWeight;
        this.audioMod.diskTurbulence = (sig.mid * 0.8 + sig.high * 0.4) * react * this.audioConfig.turbulenceWeight;
        this.audioMod.bloomBoost = (sig.energy * 0.35 + sig.beatPulse * 0.25) * react * this.audioConfig.bloomWeight;
        this.audioMod.fieldPulse = sig.beatPulse * react * this.audioConfig.fieldPulseWeight;
      } else {
        this.audioMod.coronaBoost = 0;
        this.audioMod.diskTurbulence = 0;
        this.audioMod.bloomBoost = 0;
        this.audioMod.fieldPulse = 0;
      }
    } else {
      this.audioMod.coronaBoost = 0;
      this.audioMod.diskTurbulence = 0;
      this.audioMod.bloomBoost = 0;
      this.audioMod.fieldPulse = 0;
    }

    // Step physics engine (independent fixedDt accumulator)
    if (!this.paused) {
      this.engine.update(frameDt);
      this.feedBlackHole();
    }

    // Track focused body or system barycenter smoothly
    if (this.focusedBody && !this.focusedBody.active) {
      this.focusedBody = null;
      this.hud.setSelectedBody(null);
    }
    if (this.focusedBody) {
      this.cameraCtrl.setTarget(
        this.focusedBody.posX,
        this.focusedBody.posY,
        this.focusedBody.posZ
      );
    } else {
      const [bx, by, bz] = this.engine.getBarycenter();
      this.cameraCtrl.setTarget(bx, by, bz);
    }

    this.cameraCtrl.update(frameDt);
    this.renderer.render(this.engine, this.engine.simTime + this.engine.frameLag, this.audioMod);

    this.telemetryTimer += frameMs;
    if (this.telemetryTimer >= 200) {
      this.telemetryTimer = 0;
      this.hud.updateTelemetry(this.fpsEma);
    }
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResizeBound);
    document.removeEventListener('visibilitychange', this.onVisibilityBound);
    window.removeEventListener('beforeunload', this.onBeforeUnloadBound);
    this.touchEventAbort.abort();
    this.fileAudio.dispose();
    this.micAudio.dispose();
    this.interactCtrl.dispose();
    this.cameraCtrl.dispose();
    this.hud.dispose();
    this.renderer.dispose();
  }
}

new EinHoleApp();
