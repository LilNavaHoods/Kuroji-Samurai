import * as THREE from 'three';
import { AmbientSoundscape } from './audio/AmbientSoundscape';
import { InteractionSfx } from './audio/InteractionSfx';
import { ProceduralAudioEngine } from './audio/ProceduralAudioEngine';
import { EventBus, KurojiEventMap } from './core/EventBus';
import {
  resolveSceneIdFromSearch,
  resolveWorldSeedFromSearch,
  SceneId,
} from './core/GameConfig';
import { GameLoop } from './core/GameLoop';
import { InputManager, isTextInputTarget } from './engine/InputManager';
import { SceneManager } from './engine/SceneManager';
import { DEFAULT_ASCII_CALIBRATION, worldToChunkCoords } from './graphics/asciiMath';
import {
  DEFAULT_BLOOM_CONFIG,
  DEFAULT_FINAL_GRADE_CONFIG,
  Renderer,
  RenderMode,
} from './graphics/Renderer';
import { CHUNK_SIZE } from './graphics/TestSceneBuilder';
import { OpenWorldScene } from './scenes/OpenWorldScene';
import { SurvivalForestScene } from './scenes/SurvivalForestScene';
import { TestScene } from './scenes/TestScene';
import {
  DEFAULT_HYBRID_CALIBRATION,
  HybridCalibrationState,
  StudioPresetDefinition,
  StudioWorkbench,
} from './ui/DebugOverlay';
import { SurvivalHUD } from './ui/SurvivalHUD';
import { OPEN_WORLD_CHUNK_SIZE } from './world/TerrainHeightfield';
import { DEFAULT_WORLD_SEED } from './world/WorldSeed';

export interface AsciiEngineHandle {
  loadScene: (sceneId: SceneId) => void;
  getActiveSceneId: () => SceneId | null;
  setRenderMode: (mode: RenderMode) => void;
  toggleMatrixMode: () => void;
  triggerAbility: () => void;
  toggleDebugMode: () => void;
  toggleWireframe: () => void;
  updateHybridCalibration: (partial: Partial<HybridCalibrationState>) => void;
  resetHeroCamera: () => void;
  dispose: () => void;
}

const _focusPos = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camUp = new THREE.Vector3();

/**
 * Engine Bootstrap: initializes the 5-pass Micro-HD Pure-ASCII + Layer-2 3D Character Renderer,
 * single GameLoop, SceneManager (`/` -> TestScene, `/?scene=survival` -> SurvivalForestScene,
 * `/?scene=openworld` -> OpenWorldScene), Spatial Procedural Web Audio Engine, InputManager,
 * Grainrad-style StudioWorkbench, and clean SurvivalHUD.
 */
export function mountAsciiEngine(container: HTMLElement): AsciiEngineHandle {
  const renderer = new Renderer(container, 0x030508);
  const eventBus = new EventBus<KurojiEventMap>();
  const input = new InputManager();
  input.attach(window, renderer.webgl.domElement, document);

  const audioEngine = new ProceduralAudioEngine();
  audioEngine.bindUserGestureUnlock(window);
  const ambientSoundscape = new AmbientSoundscape(audioEngine);
  const interactionSfx = new InteractionSfx(audioEngine);

  let currentWorldSeed = resolveWorldSeedFromSearch(window.location.search, DEFAULT_WORLD_SEED);

  const sceneManager = new SceneManager(eventBus);
  sceneManager.register('test', () => new TestScene(renderer.webgl, renderer.isSoftwareGl, input));
  sceneManager.register(
    'survival',
    () =>
      new SurvivalForestScene({
        webglRenderer: renderer.webgl,
        isSoftwareGl: renderer.isSoftwareGl,
        input,
        eventBus,
      })
  );
  sceneManager.register(
    'openworld',
    () =>
      new OpenWorldScene({
        webglRenderer: renderer.webgl,
        isSoftwareGl: renderer.isSoftwareGl,
        input,
        eventBus,
        seed: currentWorldSeed,
        audioEngine,
        ambientSoundscape,
        interactionSfx,
      })
  );

  const initialWidth = Math.max(1, container.clientWidth || window.innerWidth);
  const initialHeight = Math.max(1, container.clientHeight || window.innerHeight);
  sceneManager.resize(initialWidth, initialHeight);
  renderer.resize(initialWidth, initialHeight);

  let latestFps = 60;
  let latestFrameTimeMs = 16.6;
  let hybridState: HybridCalibrationState = { ...DEFAULT_HYBRID_CALIBRATION };
  let survivalHud: SurvivalHUD | null = null;

  const syncDebugState = (): void => {
    const active = sceneManager.getActiveScene();
    if (!active) return;

    const mode = renderer.getRenderMode();
    active.setRenderMode?.(mode);

    const pos = active.getFocusPosition ? active.getFocusPosition(_focusPos) : _focusPos.set(0, 0, 0);
    const activeChunkSize = active.id === 'openworld' ? OPEN_WORLD_CHUNK_SIZE : CHUNK_SIZE;
    const { chunkX, chunkZ } = worldToChunkCoords(pos.x, pos.z, activeChunkSize);

    if (typeof document !== 'undefined') {
      document.body.dataset.scene = active.id;
    }

    const audioState = audioEngine.getState();
    workbench.update({
      ...renderer.getStats(),
      fps: latestFps,
      frameTimeMs: latestFrameTimeMs,
      chunkX,
      chunkZ,
      auraPreset: active.getAuraPreset ? active.getAuraPreset() : hybridState.auraPreset,
      sceneId: active.id,
      audioMuted: audioState.muted,
      audioUnlocked: audioState.unlocked,
    });
  };

  const setRenderMode = (mode: RenderMode): void => {
    renderer.setRenderMode(mode);
    if (mode === 'MATRIX') {
      hybridState = { ...hybridState, colorMode: 'matrix' };
      renderer.updateCalibration({ colorMode: 'matrix' });
      workbench.setState(hybridState, null);
    } else if (hybridState.colorMode === 'matrix') {
      hybridState = { ...hybridState, colorMode: 'true-color' };
      renderer.updateCalibration({ colorMode: 'true-color' });
      workbench.setState(hybridState, null);
    }
    syncDebugState();
  };

  const toggleMatrixMode = (): void => {
    const next = renderer.toggleMatrixMode();
    interactionSfx.playMatrixGlitch();
    hybridState = {
      ...hybridState,
      colorMode: next === 'MATRIX' ? 'matrix' : 'true-color',
    };
    renderer.updateCalibration({ colorMode: hybridState.colorMode });
    workbench.setState(hybridState, next === 'MATRIX' ? 'matrix-vision' : null);
    syncDebugState();
  };

  const triggerAbility = (): void => {
    const active = sceneManager.getActiveScene();
    active?.triggerAbility?.();
    if (active && active.id !== 'openworld') {
      interactionSfx.playAbilityPulse();
    }
  };

  const toggleAudioMute = (): void => {
    const muted = audioEngine.toggleMute();
    hybridState = { ...hybridState, audioMuted: muted };
    workbench.setState(hybridState, null);
    syncDebugState();
  };

  const toggleDebugMode = (): void => {
    renderer.cycleRenderMode();
    syncDebugState();
  };

  const toggleWireframe = (): void => {
    setRenderMode(renderer.getRenderMode() === 'WIREFRAME' ? 'RAW_3D' : 'WIREFRAME');
  };

  const applyCalibrationToActiveScene = (partial: Partial<HybridCalibrationState>): void => {
    const active = sceneManager.getActiveScene();

    if (typeof partial.cellSize === 'number') {
      const cw = Math.max(2.5, Math.min(10.0, partial.cellSize));
      const ch = Math.max(3.6, Math.round(cw * 1.5 * 10) / 10);
      renderer.updateCalibration({ cellWidth: cw, cellHeight: ch });
    }
    if (typeof partial.renderScale === 'number') {
      renderer.setRenderScale(partial.renderScale);
    }
    if (partial.charset) {
      renderer.setCharset(partial.charset);
    }
    if (typeof partial.glyphSharpness === 'number') {
      renderer.updateCalibration({ glyphSharpness: partial.glyphSharpness });
    }
    if (typeof partial.contrast === 'number') {
      active?.setAsciiContrastGamma?.(hybridState.contrast, hybridState.gamma);
      renderer.updateCalibration({ contrast: hybridState.contrast });
    }
    if (typeof partial.brightness === 'number') {
      renderer.updateCalibration({ brightness: partial.brightness });
    }
    if (typeof partial.gamma === 'number') {
      active?.setAsciiContrastGamma?.(hybridState.contrast, hybridState.gamma);
      renderer.updateCalibration({ gamma: hybridState.gamma });
    }
    if (typeof partial.edgeStrength === 'number') {
      renderer.updateCalibration({ edgeStrength: partial.edgeStrength });
    }
    if (typeof partial.edgeThreshold === 'number') {
      renderer.updateCalibration({ edgeThreshold: partial.edgeThreshold });
    }
    if (typeof partial.highlightSoftClip === 'number') {
      renderer.updateCalibration({ highlightSoftClip: partial.highlightSoftClip });
    }
    if (partial.grassGlyphMode) {
      active?.setGrassGlyphMode?.(partial.grassGlyphMode);
    }
    if (typeof partial.grassOverlapDensity === 'number') {
      active?.setGrassOverlapDensity?.(partial.grassOverlapDensity);
    }
    if (typeof partial.windIntensity === 'number') {
      active?.setWindIntensity?.(partial.windIntensity);
    }
    if (typeof partial.foliageOverlapEnabled === 'boolean') {
      active?.setFoliageOverlapEnabled?.(partial.foliageOverlapEnabled);
    }
    if (typeof partial.rainIntensity === 'number') {
      active?.setRainIntensity?.(partial.rainIntensity);
    }
    if (partial.colorMode) {
      renderer.setColorMode(partial.colorMode);
    }
    if (typeof partial.saturation === 'number') {
      renderer.updateCalibration({ saturation: partial.saturation });
    }
    if (typeof partial.bloomStrength === 'number') {
      renderer.updateBloomConfig({ strength: partial.bloomStrength });
    }
    if (typeof partial.scanlineIntensity === 'number') {
      renderer.updateCalibration({ scanlineIntensity: partial.scanlineIntensity });
    }
    if (typeof partial.grainIntensity === 'number') {
      renderer.updateFinalGradeConfig({ grainIntensity: partial.grainIntensity });
    }
    if (typeof partial.glitchIntensity === 'number') {
      renderer.setManualGlitchIntensity(partial.glitchIntensity);
    }
    if (typeof partial.fogDensity === 'number') {
      active?.setFogDensity?.(partial.fogDensity);
    }
    if (partial.auraPreset) {
      active?.setAuraPreset?.(partial.auraPreset);
    }
    if (typeof partial.masterVolume === 'number') {
      audioEngine.setMasterVolume(partial.masterVolume);
    }
    if (typeof partial.ambientVolume === 'number') {
      audioEngine.setAmbientVolume(partial.ambientVolume);
    }
    if (typeof partial.sfxVolume === 'number') {
      audioEngine.setSfxVolume(partial.sfxVolume);
    }
    if (typeof partial.audioMuted === 'boolean') {
      audioEngine.setMuted(partial.audioMuted);
    }
  };

  const updateHybridCalibration = (partial: Partial<HybridCalibrationState>): void => {
    hybridState = { ...hybridState, ...partial };
    applyCalibrationToActiveScene(partial);
    syncDebugState();
  };

  const applyPreset = (preset: StudioPresetDefinition): void => {
    hybridState = { ...hybridState, ...preset.state };
    renderer.setRenderMode(preset.renderMode);
    applyCalibrationToActiveScene(hybridState);
    workbench.setState(hybridState, preset.id);
    syncDebugState();
  };

  const resetCalibration = (): void => {
    hybridState = { ...DEFAULT_HYBRID_CALIBRATION };
    renderer.setRenderMode('PURE_ASCII');
    renderer.updateCalibration(DEFAULT_ASCII_CALIBRATION);
    renderer.updateBloomConfig(DEFAULT_BLOOM_CONFIG);
    renderer.updateFinalGradeConfig(DEFAULT_FINAL_GRADE_CONFIG);
    renderer.setManualGlitchIntensity(0.0);
    applyCalibrationToActiveScene(hybridState);
    workbench.setState(hybridState, 'kuroji-micro-hd');
    syncDebugState();
  };

  const resetHeroCamera = (): void => {
    sceneManager.getActiveScene()?.resetHeroCamera?.();
  };

  const switchToScene = (nextScene: SceneId, forceReload = false): void => {
    if (!forceReload && sceneManager.getActiveSceneId() === nextScene) return;
    const url = new URL(window.location.href);
    if (nextScene === 'survival') {
      url.searchParams.set('scene', 'survival');
      url.searchParams.delete('seed');
    } else if (nextScene === 'openworld') {
      url.searchParams.set('scene', 'openworld');
      url.searchParams.set('seed', currentWorldSeed);
    } else {
      url.searchParams.delete('scene');
      url.searchParams.delete('seed');
    }
    window.history.replaceState({}, '', url.toString());
    loadScene(nextScene);
  };

  const regenerateOpenWorld = (nextSeed: string): void => {
    currentWorldSeed = nextSeed.trim() || DEFAULT_WORLD_SEED;
    workbench.setWorldSeed(currentWorldSeed);
    switchToScene('openworld', true);
  };

  const workbench = new StudioWorkbench(container, {
    onSelectPreset: applyPreset,
    onSelectMode: setRenderMode,
    onHybridCalibrationChange: updateHybridCalibration,
    onResetCalibration: resetCalibration,
    onResetHeroCamera: resetHeroCamera,
    onTriggerAbility: triggerAbility,
    onTriggerGlitchPulse: () => renderer.triggerGlitchPulse(0.35),
    onSelectScene: (sid) => switchToScene(sid, false),
    onRegenerateOpenWorld: regenerateOpenWorld,
    onToggleAudioMute: toggleAudioMute,
    onDrawerToggle: (open) => {
      survivalHud?.setRightInset(open);
    },
  });
  workbench.setWorldSeed(currentWorldSeed);
  const unsubAudioState = audioEngine.onStateChange(() => syncDebugState());

  const loadScene = (sceneId: SceneId): void => {
    if (survivalHud) {
      survivalHud.dispose();
      survivalHud = null;
    }

    const isExplorationScene = sceneId === 'survival' || sceneId === 'openworld';
    input.setEnabled(true);
    input.setMouseLookEnabled(isExplorationScene);
    input.resetAll();

    if (isExplorationScene) {
      survivalHud = new SurvivalHUD(container, eventBus, {
        onSwitchToTestScene: () => switchToScene('test', false),
      });
      survivalHud.setRightInset(workbench.isDrawerOpen());
    }

    const active = sceneManager.load(sceneId);
    if (!renderer.isSoftwareGl) {
      renderer.webgl.compile(active.scene, active.camera);
    }

    applyCalibrationToActiveScene(hybridState);
    active.setRenderMode?.(renderer.getRenderMode());
    active.update(0.016, 0);
    renderer.render(active.scene, active.camera, 0);
    syncDebugState();
  };

  const initialSceneId = resolveSceneIdFromSearch(window.location.search);
  loadScene(initialSceneId);

  const gameLoop = new GameLoop(renderer.webgl, renderer.isSoftwareGl, {
    onUpdate: (dt, elapsedTime) => {
      sceneManager.update(dt, elapsedTime);
      const active = sceneManager.getActiveScene();
      if (active) {
        if (active.getZoomCellScale) {
          renderer.setZoomCellScale(active.getZoomCellScale());
        } else {
          renderer.setZoomCellScale(1.0);
        }

        // Sync 3D AudioListener to active camera every frame (zero allocation)
        if (audioEngine.isReady()) {
          active.camera.getWorldDirection(_camForward);
          _camUp.set(0, 1, 0).applyQuaternion(active.camera.quaternion);
          audioEngine.syncListener(
            active.camera.position.x,
            active.camera.position.y,
            active.camera.position.z,
            _camForward.x,
            _camForward.y,
            _camForward.z,
            _camUp.x,
            _camUp.y,
            _camUp.z
          );
          if (active.id !== 'openworld') {
            ambientSoundscape.update(dt, elapsedTime, {
              windSpeed: hybridState.windIntensity,
              rainIntensity: hybridState.rainIntensity,
              altitudeY: 1.0,
              biome: active.id === 'survival' ? 'bamboo_forest' : 'highland_shrine',
              nearProperty: active.id === 'test',
              nearestWater: active.id === 'test' ? { dist: 6, x: 0, z: 2 } : null,
            });
          }
        }
      }
    },
    onRender: (elapsedTime) => {
      const active = sceneManager.getActiveScene();
      if (!active) return;
      renderer.render(active.scene, active.camera, elapsedTime);
    },
    onMetrics: (fps, frameTimeMs) => {
      latestFps = fps;
      latestFrameTimeMs = frameTimeMs;
      syncDebugState();
    },
  });
  gameLoop.start();

  // Keyboard shortcuts: Tab/H (Studio), M (Matrix), R (Camera), I (Telemetry), F1/F2/F3 (Debug/Wireframe)
  // Character movement & camera (WASD/Arrows, Shift, Space, Q/C, +/-, E, F) are handled by InputManager.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') {
      event.preventDefault();
      workbench.toggleDrawer();
      return;
    }

    if (isTextInputTarget(event.target)) return;

    if (event.key === 'm' || event.key === 'M') {
      event.preventDefault();
      toggleMatrixMode();
      return;
    }
    if (event.key === 'F1') {
      event.preventDefault();
      toggleDebugMode();
      return;
    }
    if (event.key === 'F2') {
      event.preventDefault();
      setRenderMode(
        renderer.getRenderMode() === 'LEGACY_SURFACE' ? 'PURE_ASCII' : 'LEGACY_SURFACE'
      );
      return;
    }
    if (event.key === 'F3') {
      event.preventDefault();
      toggleWireframe();
      return;
    }
    if (event.key === 'h' || event.key === 'H') {
      event.preventDefault();
      workbench.toggleDrawer();
      return;
    }
    if (event.key === 'i' || event.key === 'I') {
      event.preventDefault();
      workbench.toggleTelemetryPanel();
      return;
    }
    if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      resetHeroCamera();
      return;
    }
    if (event.key === 'v' || event.key === 'V') {
      event.preventDefault();
      toggleAudioMute();
    }
  };

  const handleResize = (): void => {
    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    sceneManager.resize(w, h);
    renderer.resize(w, h);
    syncDebugState();
  };

  const resizeObserver = new ResizeObserver(handleResize);
  resizeObserver.observe(container);

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', handleResize);

  const dispose = (): void => {
    gameLoop.stop();
    resizeObserver.disconnect();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', handleResize);
    unsubAudioState();
    ambientSoundscape.dispose();
    audioEngine.dispose();
    input.dispose();
    if (survivalHud) {
      survivalHud.dispose();
      survivalHud = null;
    }
    workbench.dispose();
    sceneManager.dispose();
    eventBus.clear();
    renderer.dispose();
  };

  return {
    loadScene,
    getActiveSceneId: () => sceneManager.getActiveSceneId(),
    setRenderMode,
    toggleMatrixMode,
    triggerAbility,
    toggleDebugMode,
    toggleWireframe,
    updateHybridCalibration,
    resetHeroCamera,
    dispose,
  };
}
