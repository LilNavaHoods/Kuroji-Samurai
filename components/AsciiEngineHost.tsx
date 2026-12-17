'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { mountAsciiEngine, type AsciiEngineHandle } from '@/src/main';
import type { RenderMode } from '@/src/graphics/Renderer';
import {
  getGrainradPresetSettings,
  sanitizeGrainradSettings,
  type GrainradPresetId,
  type GrainradSettings,
} from '@/src/graphics/grainradPresets';
import GrainradStudioDrawer from './GrainradStudioDrawer';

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
 * React reconciliation overhead inside the render loop, paired with the live
 * Grainrad Studio Drawer toggled via [G] or the top-right action button.
 */
export default function AsciiEngineHost() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AsciiEngineHandle | null>(null);

  const [grainradSettings, setGrainradSettings] = useState<GrainradSettings>(() =>
    getGrainradPresetSettings('dark_fantasy')
  );
  const [renderMode, setRenderMode] = useState<RenderMode>('SURFACE_ASCII_3D');
  const [studioOpen, setStudioOpen] = useState(false);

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
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      if (event.code !== 'KeyG') return;

      event.preventDefault();
      setStudioOpen((prev) => !prev);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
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

      {!studioOpen ? (
        <button
          type="button"
          data-studio-ui="true"
          data-testid="grainrad-studio-toggle"
          onClick={() => setStudioOpen(true)}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
          className="fixed top-3 right-[122px] z-40 px-2.5 py-1 bg-[rgba(9,11,14,0.92)] border border-[#e7e2d7]/20 hover:border-[#e7e2d7]/55 text-[11px] leading-none tracking-wider text-[#e7e2d7] transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5"
        >
          <Sparkles className="w-3 h-3 text-[#e7e2d7]/80" />
          <span>Estúdio Grainrad [G]</span>
        </button>
      ) : null}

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
    </div>
  );
}
