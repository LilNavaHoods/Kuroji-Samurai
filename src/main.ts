import * as THREE from 'three';
import { SoundManager } from './audio/SoundManager';
import { UiClickVariant } from './audio/InteractionSfx';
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
import { GrainradSettings } from './graphics/grainradPresets';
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
import { CombatNumbersOverlay } from './ui/CombatNumbersOverlay';
import { SurvivalHUD } from './ui/SurvivalHUD';
import { OPEN_WORLD_CHUNK_SIZE } from './world/TerrainHeightfield';
import { DEFAULT_WORLD_SEED } from './world/WorldSeed';

export interface AsciiEngineHandle {
  loadScene: (sceneId: SceneId) => void;
  getActiveSceneId: () => SceneId | null;
  setRenderMode: (mode: RenderMode) => void;
  getRenderMode: () => RenderMode;
  getGrainradSettings: () => GrainradSettings;
  updateGrainradSettings: (
    next: Partial<GrainradSettings>,
    activateAsciiMode?: boolean
  ) => void;
  onRenderModeChange: (listener: (mode: RenderMode) => void) => () => void;
  toggleMatrixMode: () => void;
  triggerAbility: () => void;
  toggleDebugMode: () => void;
  toggleWireframe: () => void;
  updateHybridCalibration: (partial: Partial<HybridCalibrationState>) => void;
  resetHeroCamera: () => void;
  setWorkbenchOpen: (open: boolean) => void;
  playUiClick: (variant?: UiClickVariant) => void;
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
  const renderer = new Renderer(container, 0x010203);
  const eventBus = new EventBus<KurojiEventMap>();
  const input = new InputManager();
  input.attach(window, renderer.webgl.domElement, document);

  const soundManager = new SoundManager({ autoBindGestureUnlock: true });
  const audioEngine = soundManager.engine;
  const ambientSoundscape = soundManager.ambient;
  const interactionSfx = soundManager.sfx;
  if (typeof document !== 'undefined' && document.body) {
    soundManager.bindUiClickSounds(document.body);
  } else {
    soundManager.bindUiClickSounds(container);
  }

  let currentWorldSeed = resolveWorldSeedFromSearch(window.location.search, DEFAULT_WORLD_SEED);

  const sceneManager = new SceneManager(eventBus);
  sceneManager.register(
    'test',
    () => new TestScene(renderer.webgl, renderer.isSoftwareGl, input, eventBus, interactionSfx)
  );
  sceneManager.register(
    'survival',
    () =>
      new SurvivalForestScene({
        webglRenderer: renderer.webgl,
        isSoftwareGl: renderer.isSoftwareGl,
        input,
        eventBus,
        interactionSfx,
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
  let currentElapsedTime = 0;
  let hybridState: HybridCalibrationState = { ...DEFAULT_HYBRID_CALIBRATION };
  let survivalHud: SurvivalHUD | null = null;
  const combatOverlay = new CombatNumbersOverlay(container, eventBus);
  const renderModeListeners = new Set<(mode: RenderMode) => void>();
  let lastNotifiedRenderMode: RenderMode = renderer.getRenderMode();
  let lastSyncedSceneId: SceneId | null = null;
  let lastSyncedRenderMode: RenderMode | null = null;
  let viewportWidth = Math.max(1, container.clientWidth || window.innerWidth);
  let viewportHeight = Math.max(1, container.clientHeight || window.innerHeight);
  const testSceneWaterRef = { dist: 6, x: 0, z: 2 };
  const ambientSoundscapeScratch: {
    windSpeed: number;
    rainIntensity: number;
    altitudeY: number;
    biome: 'shadow_forest' | 'highland_cliffs';
    nearProperty: boolean;
    nearestWater: { dist: number; x: number; z: number } | null;
  } = {
    windSpeed: 1,
    rainIntensity: 0,
    altitudeY: 1.0,
    biome: 'highland_cliffs',
    nearProperty: false,
    nearestWater: null,
  };

  const notifyRenderModeIfChanged = (): void => {
    const current = renderer.getRenderMode();
    if (current === lastNotifiedRenderMode) return;
    lastNotifiedRenderMode = current;
    renderModeListeners.forEach((listener) => {
      listener(current);
    });
  };

  const onRenderModeChange = (listener: (mode: RenderMode) => void): (() => void) => {
    renderModeListeners.add(listener);
    return () => {
      renderModeListeners.delete(listener);
    };
  };

  const syncDebugState = (): void => {
    notifyRenderModeIfChanged();
    const active = sceneManager.getActiveScene();
    if (!active) return;

    const mode = renderer.getRenderMode();
    if (active.id !== lastSyncedSceneId || mode !== lastSyncedRenderMode) {
      active.setRenderMode?.(mode);
      lastSyncedSceneId = active.id;
      lastSyncedRenderMode = mode;
    }

    const pos = active.getFocusPosition ? active.getFocusPosition(_focusPos) : _focusPos.set(0, 0, 0);
    const activeChunkSize = active.id === 'openworld' ? OPEN_WORLD_CHUNK_SIZE : CHUNK_SIZE;
    const { chunkX, chunkZ } = worldToChunkCoords(pos.x, pos.z, activeChunkSize);

    if (typeof document !== 'undefined' && document.body.dataset.scene !== active.id) {
      document.body.dataset.scene = active.id;
    }

    const audioState = audioEngine.getState();
    const hatVisible = active.isHeroHatVisible ? active.isHeroHatVisible() : true;
    const playerModelMode = active.getPlayerModelMode ? active.getPlayerModelMode() : 'procedural';
    const glbStatus = active.getPlayerGlbStatus ? active.getPlayerGlbStatus() : null;
    const playerGlbLabel = glbStatus
      ? glbStatus.loaded
        ? `GLB: ${glbStatus.sourceLabel} (${glbStatus.clipCount} clips)`
        : glbStatus.errorMessage ?? 'Samurai Procedural ativo'
      : 'Samurai Procedural ativo';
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
      heroHatVisible: hatVisible,
      playerModelMode,
      playerGlbLabel,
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

  const getRenderMode = (): RenderMode => renderer.getRenderMode();

  const getGrainradSettings = (): GrainradSettings => renderer.getGrainradSettings();

  const updateGrainradSettings = (
    next: Partial<GrainradSettings>,
    activateAsciiMode = false
  ): void => {
    renderer.updateGrainradSettings(next);
    if (activateAsciiMode && renderer.getRenderMode() !== 'PURE_ASCII') {
      setRenderMode('PURE_ASCII');
      return;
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
  };

  const spawnEnemyWave = (): void => {
    const active = sceneManager.getActiveScene();
    active?.spawnEnemyWave?.();
  };

  const unsubChromaticPulse = eventBus.on('vfx:chromaticPulse', ({ strength, duration }) => {
    renderer.triggerChromaticPulse(strength, duration);
  });

  const toggleAudioMute = (): void => {
    const muted = audioEngine.toggleMute();
    hybridState = { ...hybridState, audioMuted: muted };
    workbench.setState(hybridState, null);
    syncDebugState();
  };

  const toggleHeroHat = (): void => {
    const active = sceneManager.getActiveScene();
    if (active?.toggleHeroHat) {
      active.toggleHeroHat();
      syncDebugState();
    }
  };

  const toggleDebugMode = (): void => {
    renderer.cycleRenderMode();
    syncDebugState();
  };

  const toggleWireframe = (): void => {
    setRenderMode(renderer.getRenderMode() === 'WIREFRAME' ? 'RAW_3D' : 'WIREFRAME');
  };

  const applyCalibrationToActiveScene = (
    partial: Partial<HybridCalibrationState>,
    isInitialSync = false
  ): void => {
    const active = sceneManager.getActiveScene();
    const preserveDynamicWorld = isInitialSync && active?.id === 'openworld';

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
    if (!preserveDynamicWorld && typeof partial.rainIntensity === 'number') {
      active?.setRainIntensity?.(partial.rainIntensity);
    }
    if (!preserveDynamicWorld && typeof partial.timeScale === 'number') {
      active?.setTimeScale?.(partial.timeScale);
    }
    if (typeof partial.sceneryBrightness === 'number') {
      active?.setSceneryBrightness?.(partial.sceneryBrightness);
    }
    if (typeof partial.coatFoldContrast === 'number') {
      active?.setCoatFoldContrast?.(partial.coatFoldContrast);
    }
    if (typeof partial.crimsonArmorGlow === 'number') {
      active?.setCrimsonArmorGlow?.(partial.crimsonArmorGlow);
    }
    if (typeof partial.indigoArmorGlow === 'number') {
      active?.setIndigoArmorGlow?.(partial.indigoArmorGlow);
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
    if (!preserveDynamicWorld && typeof partial.fogDensity === 'number') {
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
    onToggleHeroHat: toggleHeroHat,
    onSelectPlayerModelMode: (mode) => {
      const active = sceneManager.getActiveScene();
      if (active?.setPlayerModelMode) {
        void active.setPlayerModelMode(mode).then(() => syncDebugState());
      }
    },
    onUploadPlayerGlb: (file) => {
      const active = sceneManager.getActiveScene();
      if (active?.uploadPlayerGlb) {
        void active.uploadPlayerGlb(file).then(() => syncDebugState());
      }
    },
    onSpawnEnemyWave: spawnEnemyWave,
    onCycleWeather: () => {
      sceneManager.getActiveScene()?.cycleWeather?.();
    },
    onAdvanceHour: (deltaHours) => {
      sceneManager.getActiveScene()?.advanceHour?.(deltaHours);
    },
    onDrawerToggle: (open) => {
      survivalHud?.setRightInset(open);
    },
  });
  workbench.setWorldSeed(currentWorldSeed);
  const unsubAudioState = audioEngine.onStateChange(() => syncDebugState());

  // Minimalist white circular dashed cursor reticle (pure CSS DOM, zero custom SVG)
  const reticleEl = document.createElement('div');
  reticleEl.className =
    'pointer-events-none fixed top-0 left-0 z-30 w-6 h-6 rounded-full border-2 border-dashed border-[#F8FAFC]/90 flex items-center justify-center opacity-0 transition-opacity duration-75 shadow-[0_0_4px_rgba(2,6,12,0.95)]';
  reticleEl.setAttribute('aria-hidden', 'true');
  reticleEl.setAttribute('data-testid', 'cursor-aim-reticle');
  const reticleDot = document.createElement('span');
  reticleDot.className = 'block w-[3px] h-[3px] rounded-full bg-[#F8FAFC]';
  reticleEl.appendChild(reticleDot);
  container.appendChild(reticleEl);
  let reticleVisible = false;
  let lastReticleX = -9999;
  let lastReticleY = -9999;

  const loadScene = (sceneId: SceneId): void => {
    if (survivalHud) {
      survivalHud.dispose();
      survivalHud = null;
    }

    const isExplorationScene = sceneId === 'survival' || sceneId === 'openworld';
    combatOverlay.clear();
    combatOverlay.setArenaHudMode(sceneId === 'test');
    input.setEnabled(true);
    input.setMouseLookEnabled(false);
    input.resetAll();

    if (isExplorationScene) {
      survivalHud = new SurvivalHUD(container, eventBus, {
        onSwitchToTestScene: () => switchToScene('test', false),
        onCastSpell: (key) => {
          sceneManager.getActiveScene()?.castSpell?.(key);
        },
      });
      survivalHud.setRightInset(workbench.isDrawerOpen());
    }

    const active = sceneManager.load(sceneId);
    renderer.resetTemporalHistory();
    if (!renderer.isSoftwareGl) {
      renderer.webgl.compile(active.scene, active.camera);
    }

    applyCalibrationToActiveScene(hybridState, true);
    const currentMode = renderer.getRenderMode();
    active.setRenderMode?.(currentMode);
    lastSyncedSceneId = active.id;
    lastSyncedRenderMode = currentMode;
    active.update(0.016, currentElapsedTime);
    renderer.render(active.scene, active.camera, currentElapsedTime);
    syncDebugState();
  };

  const initialSceneId = resolveSceneIdFromSearch(window.location.search);
  loadScene(initialSceneId);

  const gameLoop = new GameLoop(renderer.webgl, renderer.isSoftwareGl, {
    onUpdate: (dt, elapsedTime) => {
      currentElapsedTime = elapsedTime;
      sceneManager.update(dt, elapsedTime);
      const active = sceneManager.getActiveScene();
      const ptr = input.getPointerState();
      const shouldShowReticle = ptr.insideCanvas && !ptr.overUi && !ptr.pointerLocked;
      if (shouldShowReticle !== reticleVisible) {
        reticleVisible = shouldShowReticle;
        reticleEl.classList.toggle('opacity-0', !shouldShowReticle);
        reticleEl.classList.toggle('opacity-100', shouldShowReticle);
      }
      if (shouldShowReticle && (ptr.clientX !== lastReticleX || ptr.clientY !== lastReticleY)) {
        lastReticleX = ptr.clientX;
        lastReticleY = ptr.clientY;
        reticleEl.style.transform = `translate3d(${ptr.clientX - 12}px, ${ptr.clientY - 12}px, 0)`;
      }

      if (active) {
        combatOverlay.update(dt, active.camera, viewportWidth, viewportHeight);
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
            ambientSoundscapeScratch.windSpeed = hybridState.windIntensity;
            ambientSoundscapeScratch.rainIntensity = hybridState.rainIntensity;
            ambientSoundscapeScratch.altitudeY = 1.0;
            ambientSoundscapeScratch.biome =
              active.id === 'survival' ? 'shadow_forest' : 'highland_cliffs';
            ambientSoundscapeScratch.nearProperty = active.id === 'test';
            ambientSoundscapeScratch.nearestWater =
              active.id === 'test' ? testSceneWaterRef : null;
            ambientSoundscape.update(dt, elapsedTime, ambientSoundscapeScratch);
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

  // Keyboard shortcuts: Tab (Studio), H (Toggle Kabuto), Shift+M (Matrix), M (World Map in SurvivalHUD), Home (Reset Camera), I (Telemetry), F1/F2/F3 (Mode/Wireframe)
  // Character movement & combat (WASD/Arrows, Shift, Space, Ctrl/RMB, LMB/J, Q/E/R Spells, Z/C Camera, +/-, F) are handled by InputManager.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') {
      event.preventDefault();
      workbench.toggleDrawer();
      return;
    }

    if (isTextInputTarget(event.target)) return;

    if (event.shiftKey && (event.key === 'm' || event.key === 'M')) {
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
        renderer.getRenderMode() === 'SURFACE_ASCII_3D' ? 'PURE_ASCII' : 'SURFACE_ASCII_3D'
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
      toggleHeroHat();
      return;
    }
    if (event.key === 'i' || event.key === 'I') {
      event.preventDefault();
      workbench.toggleTelemetryPanel();
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      resetHeroCamera();
      return;
    }
    if (event.key === 'v' || event.key === 'V') {
      event.preventDefault();
      toggleAudioMute();
      return;
    }
    if (event.key === 'k' || event.key === 'K') {
      event.preventDefault();
      spawnEnemyWave();
    }
  };

  const handleResize = (): void => {
    viewportWidth = Math.max(1, container.clientWidth || window.innerWidth);
    viewportHeight = Math.max(1, container.clientHeight || window.innerHeight);
    sceneManager.resize(viewportWidth, viewportHeight);
    renderer.resize(viewportWidth, viewportHeight);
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
    unsubChromaticPulse();
    soundManager.dispose();
    input.dispose();
    if (survivalHud) {
      survivalHud.dispose();
      survivalHud = null;
    }
    combatOverlay.dispose();
    if (reticleEl.parentElement) {
      reticleEl.parentElement.removeChild(reticleEl);
    }
    workbench.dispose();
    renderModeListeners.clear();
    sceneManager.dispose();
    eventBus.clear();
    renderer.dispose();
  };

  return {
    loadScene,
    getActiveSceneId: () => sceneManager.getActiveSceneId(),
    setRenderMode,
    getRenderMode,
    getGrainradSettings,
    updateGrainradSettings,
    onRenderModeChange,
    toggleMatrixMode,
    triggerAbility,
    toggleDebugMode,
    toggleWireframe,
    updateHybridCalibration,
    resetHeroCamera,
    setWorkbenchOpen: (open) => workbench.setDrawerOpen(open),
    playUiClick: (variant) => soundManager.playUiClick(variant),
    dispose,
  };
}
