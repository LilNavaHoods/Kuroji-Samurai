'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { mountAsciiEngine, type AsciiEngineHandle } from '@/src/main';
import type { RenderMode } from '@/src/graphics/Renderer';
import {
  getGrainradPresetSettings,
  sanitizeGrainradSettings,
  type GrainradPresetId,
  type GrainradSettings,
} from '@/src/graphics/grainradPresets';
import GrainradStudioDrawer from './GrainradStudioDrawer';
import GoogleDriveDrawer from './GoogleDriveDrawer';

const GRAINRAD_STORAGE_KEY = 'kuroji_grainrad_settings_v1';

function readStoredGrainradSettings(): GrainradSettings {
  if (typeof window === 'undefined') {
    return getGrainradPresetSettings('dark_fantasy');
  }
  try {
    const raw = window.localStorage.getItem(GRAINRAD_STORAGE_KEY);
    if (!raw) return getGrainradPresetSettings('dark_fantasy');
    const parsed = JSON.parse(raw) as Partial<GrainradSettings>;
    return sanitizeGrainradSettings(parsed);
  } catch {
    return getGrainradPresetSettings('dark_fantasy');
  }
}

function writeStoredGrainradSettings(settings: GrainradSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GRAINRAD_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

/**
 * Isolated WebGL host component mounting the Three.js + ASCII engine once without
 * React reconciliation overhead inside the render loop, paired with the keyboard-driven
 * Grainrad Studio Drawer ([G]) and Google Drive integration panel ([Shift+G]).
 * Zero technical buttons are rendered on the game viewport ("Menos é Mais").
 */
export default function AsciiEngineHost() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AsciiEngineHandle | null>(null);

  const [grainradSettings, setGrainradSettings] = useState<GrainradSettings>(() =>
    getGrainradPresetSettings('dark_fantasy')
  );
  const [renderMode, setRenderMode] = useState<RenderMode>('SURFACE_ASCII_3D');
  const [studioOpen, setStudioOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const engine = mountAsciiEngine(container);
    engineRef.current = engine;

    const hydrated = readStoredGrainradSettings();
    engine.updateGrainradSettings(hydrated, false);

    const unsubMode = engine.onRenderModeChange((nextMode) => {
      setRenderMode(nextMode);
    });

    queueMicrotask(() => {
      setGrainradSettings(engine.getGrainradSettings());
      setRenderMode(engine.getRenderMode());
    });

    return () => {
      unsubMode();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      if (event.code !== 'KeyG') return;

      event.preventDefault();
      engineRef.current?.playUiClick('toggle');
      if (event.shiftKey) {
        setStudioOpen(false);
        setDriveOpen((prev) => !prev);
      } else {
        setDriveOpen(false);
        setStudioOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const handleSelectRenderMode = useCallback((mode: RenderMode) => {
    engineRef.current?.setRenderMode(mode);
    setRenderMode(mode);
  }, []);

  const handleSelectPreset = useCallback((presetId: GrainradPresetId) => {
    const nextSettings = getGrainradPresetSettings(presetId);
    setGrainradSettings(nextSettings);
    writeStoredGrainradSettings(nextSettings);
    engineRef.current?.updateGrainradSettings(nextSettings, true);
    if (engineRef.current) {
      setRenderMode(engineRef.current.getRenderMode());
    }
  }, []);

  const handleUpdateSettings = useCallback((partial: Partial<GrainradSettings>) => {
    setGrainradSettings((prev) => {
      const next = sanitizeGrainradSettings({ ...prev, ...partial });
      writeStoredGrainradSettings(next);
      engineRef.current?.updateGrainradSettings(next, false);
      return next;
    });
  }, []);

  const handleApplyDrivePreset = useCallback(
    (nextSettings: GrainradSettings, nextRenderMode?: RenderMode) => {
      const sanitized = sanitizeGrainradSettings(nextSettings);
      setGrainradSettings(sanitized);
      writeStoredGrainradSettings(sanitized);
      if (nextRenderMode) {
        engineRef.current?.updateGrainradSettings(sanitized, false);
        engineRef.current?.setRenderMode(nextRenderMode);
        setRenderMode(nextRenderMode);
      } else {
        engineRef.current?.updateGrainradSettings(sanitized, true);
        if (engineRef.current) {
          setRenderMode(engineRef.current.getRenderMode());
        }
      }
    },
    []
  );

  const handleResetDefault = useCallback(() => {
    const defaults = getGrainradPresetSettings('dark_fantasy');
    setGrainradSettings(defaults);
    writeStoredGrainradSettings(defaults);
    engineRef.current?.updateGrainradSettings(defaults, false);
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#050C14]">
      <main
        ref={containerRef}
        className="relative w-full h-full overflow-hidden bg-[#050C14]"
        aria-label="Kuroji 3D ASCII Viewport"
      />

      <GrainradStudioDrawer
        open={studioOpen}
        settings={grainradSettings}
        renderMode={renderMode}
        onSelectRenderMode={handleSelectRenderMode}
        onSelectPreset={handleSelectPreset}
        onUpdateSettings={handleUpdateSettings}
        onResetDefault={handleResetDefault}
        onClose={() => setStudioOpen(false)}
      />

      <GoogleDriveDrawer
        open={driveOpen}
        grainradSettings={grainradSettings}
        renderMode={renderMode}
        onApplyPreset={handleApplyDrivePreset}
        onClose={() => setDriveOpen(false)}
      />
    </div>
  );
}
