'use client';

import { useState, type MouseEvent, type PointerEvent, type WheelEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Grid3X3,
  Layers,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { RenderMode } from '@/src/graphics/Renderer';
import {
  GRAINRAD_CHARACTER_SETS,
  type GrainradCharsetId,
  type GrainradColorMode,
  type GrainradDitherAlgorithm,
  type GrainradMonochromeTint,
  type GrainradPresetId,
  type GrainradRenderMode,
  type GrainradSettings,
} from '@/src/graphics/grainradPresets';

type DrawerTab = 'presets' | 'grid_color' | 'light_filter';

export interface GrainradStudioDrawerProps {
  open: boolean;
  settings: GrainradSettings;
  renderMode: RenderMode;
  onSelectRenderMode: (mode: RenderMode) => void;
  onSelectPreset: (presetId: GrainradPresetId) => void;
  onUpdateSettings: (partial: Partial<GrainradSettings>) => void;
  onResetDefault: () => void;
  onClose: () => void;
}

interface PresetDisplayItem {
  id: GrainradPresetId;
  name: string;
  subtitle: string;
}

const PRESET_ITEMS: readonly PresetDisplayItem[] = [
  {
    id: 'dark_fantasy',
    name: 'Dark Fantasy',
    subtitle: 'Runas calibradas, tons frios e emissivos preservados',
  },
  {
    id: 'grainrad_classic',
    name: 'Grainrad Classic',
    subtitle: 'Dither Bayer 4×4 clássico e contornos equilibrados',
  },
  {
    id: 'high_density',
    name: 'High Density ASCII',
    subtitle: 'Malha fina 400 col com rampa Dense 70',
  },
  {
    id: 'cinematic',
    name: 'Cinematic ASCII',
    subtitle: 'Alto contraste, bloom amplo e estabilidade elevada',
  },
  {
    id: 'monochrome_dither',
    name: 'Monochrome Dither',
    subtitle: 'Gravura monocromática em tinta osso com Bayer 4×4',
  },
  {
    id: 'high_contrast',
    name: 'High Contrast',
    subtitle: 'Tons de cinza incisivos e arestas reforçadas',
  },
  {
    id: 'color_ascii',
    name: 'Color ASCII',
    subtitle: 'RGB saturado com fundo celular luminoso',
  },
];

const PIPELINE_OPTIONS: ReadonlyArray<{
  mode: RenderMode;
  label: string;
  tag: string;
}> = [
  { mode: 'PURE_ASCII', label: 'Grainrad ASCII 3D', tag: 'PURE_ASCII' },
  { mode: 'SURFACE_ASCII_3D', label: 'Surface 3D', tag: 'SURFACE' },
  { mode: 'RAW_3D', label: 'Raw 3D', tag: 'RAW' },
];

const MODULAR_RENDER_MODES: ReadonlyArray<{
  id: GrainradRenderMode;
  label: string;
}> = [
  { id: 'ascii', label: 'ASCII' },
  { id: 'halftone', label: 'Halftone' },
  { id: 'crosshatch', label: 'Crosshatch' },
  { id: 'contour', label: 'Contour' },
  { id: 'noise_field', label: 'Noise Field' },
  { id: 'threshold', label: 'Threshold' },
];

const CHARSET_ORDER: readonly GrainradCharsetId[] = [
  'runic',
  'grainrad',
  'dense',
  'classic',
  'blocks',
];

const COLOR_MODE_OPTIONS: ReadonlyArray<{
  id: GrainradColorMode;
  label: string;
}> = [
  { id: 'dark_fantasy', label: 'Dark Fantasy' },
  { id: 'rgb', label: 'RGB Original' },
  { id: 'monochrome', label: 'Monocromático' },
  { id: 'grayscale', label: 'Tons de Cinza' },
  { id: 'limited', label: 'Paleta Limitada' },
];

const MONO_TINT_OPTIONS: ReadonlyArray<{
  id: GrainradMonochromeTint;
  label: string;
  swatchClass: string;
}> = [
  { id: 'bone', label: 'Osso', swatchClass: 'bg-[#e8e3d6]' },
  { id: 'jade', label: 'Jade', swatchClass: 'bg-[#94ebb8]' },
  { id: 'amber', label: 'Âmbar', swatchClass: 'bg-[#fabd6b]' },
  { id: 'crimson', label: 'Carmesim', swatchClass: 'bg-[#f56b7a]' },
];

const DITHER_ALGO_OPTIONS: ReadonlyArray<{
  id: GrainradDitherAlgorithm;
  label: string;
}> = [
  { id: 'hybrid', label: 'Híbrido' },
  { id: 'bayer', label: 'Bayer 4×4' },
  { id: 'noise', label: 'Ruído' },
];

interface SliderRowProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  onChange: (value: number) => void;
}

function SliderRow({
  id,
  label,
  value,
  min,
  max,
  step,
  displayValue,
  onChange,
}: SliderRowProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <label htmlFor={id} className="text-[#e7e2d7]/85 tracking-wide">
          {label}
        </label>
        <span className="font-mono text-[11px] tabular-nums text-[#e7e2d7]/70">
          {displayValue}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(parseFloat(event.target.value))}
        className="w-full h-1.5 appearance-none rounded-none bg-[#e7e2d7]/12 accent-[#e7e2d7] cursor-pointer focus:outline-none focus:ring-1 focus:ring-[#e7e2d7]/40"
      />
    </div>
  );
}

const stopMousePropagation = (event: MouseEvent<HTMLElement>): void => {
  event.stopPropagation();
};

const stopPointerPropagation = (event: PointerEvent<HTMLElement>): void => {
  event.stopPropagation();
};

const stopWheelPropagation = (event: WheelEvent<HTMLElement>): void => {
  event.stopPropagation();
};

export default function GrainradStudioDrawer({
  open,
  settings,
  renderMode,
  onSelectRenderMode,
  onSelectPreset,
  onUpdateSettings,
  onResetDefault,
  onClose,
}: GrainradStudioDrawerProps) {
  const [activeTab, setActiveTab] = useState<DrawerTab>('presets');
  const activeCharset = GRAINRAD_CHARACTER_SETS[settings.characterSetId];
  const isGrainradPipelineActive = renderMode === 'PURE_ASCII' || renderMode === 'MATRIX';

  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key="grainrad-studio-drawer"
          initial={{ x: 360, opacity: 0.9 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 360, opacity: 0.9 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          data-studio-ui="true"
          data-testid="grainrad-studio-drawer"
          aria-label="Estúdio Grainrad"
          onMouseDown={stopMousePropagation}
          onPointerDown={stopPointerPropagation}
          onWheel={stopWheelPropagation}
          className="fixed top-0 right-0 bottom-0 z-50 w-[348px] max-w-[calc(100vw-12px)] bg-[rgba(9,11,14,0.96)] border-l border-[#e7e2d7]/15 text-[#e7e2d7] backdrop-blur-md shadow-[-12px_0_36px_rgba(0,0,0,0.65)] flex flex-col select-none"
        >
          {/* Header */}
          <header className="px-4 py-3 border-b border-[#e7e2d7]/15 flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-[#e7e2d7]/80 shrink-0" />
                <h2 className="text-[12px] font-semibold tracking-[0.14em] uppercase text-[#e7e2d7] truncate">
                  Estúdio Grainrad
                </h2>
              </div>
              <p className="text-[10px] font-mono text-[#e7e2d7]/50 mt-0.5 tracking-wider">
                {renderMode} · {settings.renderMode.toUpperCase()} · [G]
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar Estúdio Grainrad"
              data-testid="grainrad-close-btn"
              className="p-1.5 border border-[#e7e2d7]/15 bg-[#e7e2d7]/5 hover:bg-[#e7e2d7]/12 hover:border-[#e7e2d7]/35 text-[#e7e2d7]/80 hover:text-[#e7e2d7] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </header>

          {/* 3-Tab Navigation */}
          <nav
            aria-label="Abas do Estúdio Grainrad"
            className="grid grid-cols-3 border-b border-[#e7e2d7]/15 bg-[#06080b]/70 shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'presets'}
              data-testid="grainrad-tab-presets"
              onClick={() => setActiveTab('presets')}
              className={`py-2.5 px-1.5 text-[10.5px] font-medium tracking-wide whitespace-nowrap flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'presets'
                  ? 'border-[#e7e2d7] text-[#e7e2d7] bg-[#e7e2d7]/8'
                  : 'border-transparent text-[#e7e2d7]/55 hover:text-[#e7e2d7]/85 hover:bg-[#e7e2d7]/4'
              }`}
            >
              <Layers className="w-3 h-3 shrink-0" />
              <span>Presets</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'grid_color'}
              data-testid="grainrad-tab-grid-color"
              onClick={() => setActiveTab('grid_color')}
              className={`py-2.5 px-1.5 text-[10.5px] font-medium tracking-wide whitespace-nowrap flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'grid_color'
                  ? 'border-[#e7e2d7] text-[#e7e2d7] bg-[#e7e2d7]/8'
                  : 'border-transparent text-[#e7e2d7]/55 hover:text-[#e7e2d7]/85 hover:bg-[#e7e2d7]/4'
              }`}
            >
              <Grid3X3 className="w-3 h-3 shrink-0" />
              <span>Grade &amp; Cor</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'light_filter'}
              data-testid="grainrad-tab-light-filter"
              onClick={() => setActiveTab('light_filter')}
              className={`py-2.5 px-1.5 text-[10.5px] font-medium tracking-wide whitespace-nowrap flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'light_filter'
                  ? 'border-[#e7e2d7] text-[#e7e2d7] bg-[#e7e2d7]/8'
                  : 'border-transparent text-[#e7e2d7]/55 hover:text-[#e7e2d7]/85 hover:bg-[#e7e2d7]/4'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3 shrink-0" />
              <span>Luz &amp; Filtro</span>
            </button>
          </nav>

          {/* Subtle pipeline hint when adjusting controls while outside PURE_ASCII/MATRIX */}
          {!isGrainradPipelineActive ? (
            <div className="px-4 py-2 border-b border-[#e7e2d7]/12 bg-[#e7e2d7]/5 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[10px] text-[#e7e2d7]/70 leading-snug">
                Pipeline atual: <strong className="text-[#e7e2d7]">{renderMode}</strong>
              </span>
              <button
                type="button"
                onClick={() => onSelectRenderMode('PURE_ASCII')}
                className="px-2 py-1 text-[10px] font-medium border border-[#e7e2d7]/30 bg-[#e7e2d7]/12 hover:bg-[#e7e2d7]/20 text-[#e7e2d7] transition-colors cursor-pointer shrink-0"
              >
                Ativar Grainrad
              </button>
            </div>
          ) : null}

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-5">
            {activeTab === 'presets' ? (
              <>
                {/* Pipeline Kuroji Quick Selector */}
                <section className="space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Pipeline Kuroji
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PIPELINE_OPTIONS.map((option) => {
                      const active = renderMode === option.mode;
                      return (
                        <button
                          key={option.mode}
                          type="button"
                          data-testid={`grainrad-pipeline-${option.mode.toLowerCase()}`}
                          onClick={() => onSelectRenderMode(option.mode)}
                          className={`px-2 py-2 border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/14 text-[#e7e2d7]'
                              : 'border-[#e7e2d7]/15 bg-[#0f1318]/80 text-[#e7e2d7]/65 hover:border-[#e7e2d7]/35 hover:text-[#e7e2d7]'
                          }`}
                        >
                          <div className="text-[10px] font-medium leading-tight">
                            {option.label}
                          </div>
                          <div className="text-[9px] font-mono text-[#e7e2d7]/45 mt-0.5 truncate">
                            {option.tag}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* 7 Grainrad Presets */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                      Presets Grainrad (7)
                    </span>
                    <span className="text-[10px] font-mono text-[#e7e2d7]/40">
                      Ativa PURE_ASCII
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {PRESET_ITEMS.map((preset) => {
                      const active = settings.presetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-testid={`grainrad-preset-${preset.id}`}
                          onClick={() => onSelectPreset(preset.id)}
                          className={`w-full px-3 py-2 border text-left transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                            active
                              ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/12 text-[#e7e2d7]'
                              : 'border-[#e7e2d7]/12 bg-[#0d1116]/75 text-[#e7e2d7]/80 hover:border-[#e7e2d7]/35 hover:bg-[#e7e2d7]/6'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium leading-snug">
                              {preset.name}
                            </div>
                            <div className="text-[10px] text-[#e7e2d7]/50 leading-snug mt-0.5">
                              {preset.subtitle}
                            </div>
                          </div>
                          {active ? (
                            <Check className="w-3.5 h-3.5 text-[#e7e2d7] shrink-0 mt-0.5" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* 6 Modular Render Modes */}
                <section className="space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Modos Modulares (6)
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {MODULAR_RENDER_MODES.map((mode) => {
                      const active = settings.renderMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          data-testid={`grainrad-rendermode-${mode.id}`}
                          onClick={() => onUpdateSettings({ renderMode: mode.id })}
                          className={`px-2 py-1.5 border text-[11px] text-center transition-colors cursor-pointer ${
                            active
                              ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/14 text-[#e7e2d7] font-medium'
                              : 'border-[#e7e2d7]/14 bg-[#0d1116]/75 text-[#e7e2d7]/65 hover:border-[#e7e2d7]/35 hover:text-[#e7e2d7]'
                          }`}
                        >
                          {mode.label}
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Ambient / Experimental Toggles */}
                <section className="space-y-2 pt-1 border-t border-[#e7e2d7]/12">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Efeitos Especiais
                  </div>
                  <label className="flex items-center justify-between gap-3 px-3 py-2 border border-[#e7e2d7]/12 bg-[#0d1116]/70 hover:border-[#e7e2d7]/28 cursor-pointer">
                    <span className="text-[11px] text-[#e7e2d7]/85">Pixel Sorting</span>
                    <input
                      type="checkbox"
                      data-testid="grainrad-toggle-pixelsorting"
                      checked={settings.pixelSorting}
                      onChange={(event) =>
                        onUpdateSettings({ pixelSorting: event.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#e7e2d7] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 px-3 py-2 border border-[#e7e2d7]/12 bg-[#0d1116]/70 hover:border-[#e7e2d7]/28 cursor-pointer">
                    <span className="text-[11px] text-[#e7e2d7]/85">
                      Matrix Rain Ambiental
                    </span>
                    <input
                      type="checkbox"
                      data-testid="grainrad-toggle-matrixrain"
                      checked={settings.matrixRain}
                      onChange={(event) =>
                        onUpdateSettings({ matrixRain: event.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#e7e2d7] cursor-pointer"
                    />
                  </label>
                </section>
              </>
            ) : null}

            {activeTab === 'grid_color' ? (
              <>
                {/* Grid & Sampling */}
                <section className="space-y-3.5">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Grade &amp; Resolução ASCII
                  </div>
                  <SliderRow
                    id="grainrad-ascii-scale"
                    label="ASCII Scale"
                    value={settings.asciiScale}
                    min={3.0}
                    max={14.0}
                    step={0.1}
                    displayValue={`${settings.asciiScale.toFixed(1)}px`}
                    onChange={(asciiScale) => onUpdateSettings({ asciiScale })}
                  />
                  <SliderRow
                    id="grainrad-char-spacing"
                    label="Character Spacing"
                    value={settings.characterSpacing}
                    min={0.75}
                    max={1.4}
                    step={0.01}
                    displayValue={`${settings.characterSpacing.toFixed(2)}×`}
                    onChange={(characterSpacing) =>
                      onUpdateSettings({ characterSpacing })
                    }
                  />
                  <SliderRow
                    id="grainrad-output-width"
                    label="Output Width"
                    value={settings.outputWidth}
                    min={80}
                    max={440}
                    step={4}
                    displayValue={`${Math.round(settings.outputWidth)} col`}
                    onChange={(outputWidth) =>
                      onUpdateSettings({ outputWidth: Math.round(outputWidth) })
                    }
                  />
                  <SliderRow
                    id="grainrad-bg-intensity"
                    label="Background Intensity"
                    value={settings.backgroundIntensity}
                    min={0}
                    max={0.45}
                    step={0.01}
                    displayValue={`${Math.round(settings.backgroundIntensity * 100)}%`}
                    onChange={(backgroundIntensity) =>
                      onUpdateSettings({ backgroundIntensity })
                    }
                  />
                </section>

                {/* Calibrated Character Set */}
                <section className="space-y-2 pt-3 border-t border-[#e7e2d7]/12">
                  <label
                    htmlFor="grainrad-charset-select"
                    className="block text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50"
                  >
                    Character Set (Calibrado por Tinta)
                  </label>
                  <select
                    id="grainrad-charset-select"
                    data-testid="grainrad-charset-select"
                    value={settings.characterSetId}
                    onChange={(event) =>
                      onUpdateSettings({
                        characterSetId: event.target.value as GrainradCharsetId,
                      })
                    }
                    className="w-full px-2.5 py-2 text-[11px] bg-[#0d1116] border border-[#e7e2d7]/20 text-[#e7e2d7] focus:outline-none focus:border-[#e7e2d7]/55 cursor-pointer"
                  >
                    {CHARSET_ORDER.map((id) => {
                      const def = GRAINRAD_CHARACTER_SETS[id];
                      return (
                        <option key={id} value={id} className="bg-[#090b0e] text-[#e7e2d7]">
                          {def.label} ({def.chars.length} glifos)
                        </option>
                      );
                    })}
                  </select>
                  <div className="px-2.5 py-2 border border-[#e7e2d7]/12 bg-[#05070a] font-mono text-[11px] text-[#e7e2d7]/75 break-all leading-relaxed tracking-wider">
                    {activeCharset.chars}
                  </div>
                </section>

                {/* Color System */}
                <section className="space-y-2.5 pt-3 border-t border-[#e7e2d7]/12">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Sistema de Cores
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {COLOR_MODE_OPTIONS.map((mode) => {
                      const active = settings.colorMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          data-testid={`grainrad-colormode-${mode.id}`}
                          onClick={() => onUpdateSettings({ colorMode: mode.id })}
                          className={`px-2.5 py-2 border text-[11px] text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/14 text-[#e7e2d7] font-medium'
                              : 'border-[#e7e2d7]/14 bg-[#0d1116]/75 text-[#e7e2d7]/65 hover:border-[#e7e2d7]/35 hover:text-[#e7e2d7]'
                          }`}
                        >
                          {mode.label}
                        </button>
                      );
                    })}
                  </div>

                  {settings.colorMode === 'monochrome' ? (
                    <div className="space-y-2 pt-2">
                      <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-[#e7e2d7]/50">
                        Matiz Monocromático
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {MONO_TINT_OPTIONS.map((tint) => {
                          const active = settings.monochromeTint === tint.id;
                          return (
                            <button
                              key={tint.id}
                              type="button"
                              data-testid={`grainrad-monotint-${tint.id}`}
                              onClick={() =>
                                onUpdateSettings({ monochromeTint: tint.id })
                              }
                              className={`px-2.5 py-1.5 border text-[11px] flex items-center gap-2 transition-colors cursor-pointer ${
                                active
                                  ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/14 text-[#e7e2d7] font-medium'
                                  : 'border-[#e7e2d7]/14 bg-[#0d1116]/75 text-[#e7e2d7]/65 hover:border-[#e7e2d7]/35 hover:text-[#e7e2d7]'
                              }`}
                            >
                              <span
                                className={`w-2.5 h-2.5 shrink-0 border border-black/40 ${tint.swatchClass}`}
                              />
                              <span>{tint.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}

            {activeTab === 'light_filter' ? (
              <>
                {/* Pre-Grading Sliders */}
                <section className="space-y-3.5">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Pré-Grading &amp; Luz
                  </div>
                  <SliderRow
                    id="grainrad-brightness"
                    label="Brightness"
                    value={settings.brightness}
                    min={-0.35}
                    max={0.35}
                    step={0.01}
                    displayValue={`${settings.brightness >= 0 ? '+' : ''}${settings.brightness.toFixed(2)}`}
                    onChange={(brightness) => onUpdateSettings({ brightness })}
                  />
                  <SliderRow
                    id="grainrad-contrast"
                    label="Contrast"
                    value={settings.contrast}
                    min={0.6}
                    max={2.2}
                    step={0.02}
                    displayValue={`${settings.contrast.toFixed(2)}×`}
                    onChange={(contrast) => onUpdateSettings({ contrast })}
                  />
                  <SliderRow
                    id="grainrad-saturation"
                    label="Saturation"
                    value={settings.saturation}
                    min={0}
                    max={2.2}
                    step={0.02}
                    displayValue={`${settings.saturation.toFixed(2)}×`}
                    onChange={(saturation) => onUpdateSettings({ saturation })}
                  />
                  <SliderRow
                    id="grainrad-hue"
                    label="Hue"
                    value={settings.hue}
                    min={-180}
                    max={180}
                    step={1}
                    displayValue={`${Math.round(settings.hue)}°`}
                    onChange={(hue) => onUpdateSettings({ hue: Math.round(hue) })}
                  />
                  <SliderRow
                    id="grainrad-sharpness"
                    label="Sharpness"
                    value={settings.sharpness}
                    min={0}
                    max={2.0}
                    step={0.02}
                    displayValue={settings.sharpness.toFixed(2)}
                    onChange={(sharpness) => onUpdateSettings({ sharpness })}
                  />
                  <SliderRow
                    id="grainrad-gamma"
                    label="Gamma"
                    value={settings.gamma}
                    min={0.5}
                    max={2.2}
                    step={0.02}
                    displayValue={settings.gamma.toFixed(2)}
                    onChange={(gamma) => onUpdateSettings({ gamma })}
                  />
                </section>

                {/* Dithering & Contours */}
                <section className="space-y-3.5 pt-3 border-t border-[#e7e2d7]/12">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/50">
                    Dithering, Contornos &amp; Estabilidade
                  </div>
                  <div className="space-y-2">
                    <SliderRow
                      id="grainrad-dithering"
                      label="Dithering Intensity"
                      value={settings.ditheringIntensity}
                      min={0}
                      max={1.0}
                      step={0.01}
                      displayValue={`${Math.round(settings.ditheringIntensity * 100)}%`}
                      onChange={(ditheringIntensity) =>
                        onUpdateSettings({ ditheringIntensity })
                      }
                    />
                    <div className="grid grid-cols-3 gap-1.5">
                      {DITHER_ALGO_OPTIONS.map((algo) => {
                        const active = settings.ditherAlgorithm === algo.id;
                        return (
                          <button
                            key={algo.id}
                            type="button"
                            data-testid={`grainrad-dither-${algo.id}`}
                            onClick={() =>
                              onUpdateSettings({ ditherAlgorithm: algo.id })
                            }
                            className={`px-2 py-1.5 border text-[10px] text-center transition-colors cursor-pointer ${
                              active
                                ? 'border-[#e7e2d7]/70 bg-[#e7e2d7]/14 text-[#e7e2d7] font-medium'
                                : 'border-[#e7e2d7]/14 bg-[#0d1116]/75 text-[#e7e2d7]/65 hover:border-[#e7e2d7]/35 hover:text-[#e7e2d7]'
                            }`}
                          >
                            {algo.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <SliderRow
                    id="grainrad-edge-detection"
                    label="Edge Detection"
                    value={settings.edgeDetectionIntensity}
                    min={0}
                    max={1.5}
                    step={0.02}
                    displayValue={`${Math.round(settings.edgeDetectionIntensity * 100)}%`}
                    onChange={(edgeDetectionIntensity) =>
                      onUpdateSettings({ edgeDetectionIntensity })
                    }
                  />
                  <SliderRow
                    id="grainrad-bloom"
                    label="Intermediate Bloom"
                    value={settings.bloomIntensity}
                    min={0}
                    max={1.2}
                    step={0.02}
                    displayValue={`${Math.round(settings.bloomIntensity * 100)}%`}
                    onChange={(bloomIntensity) =>
                      onUpdateSettings({ bloomIntensity })
                    }
                  />
                  <SliderRow
                    id="grainrad-temporal-stability"
                    label="Estabilidade Temporal"
                    value={settings.temporalStability}
                    min={0}
                    max={0.92}
                    step={0.02}
                    displayValue={`${Math.round(settings.temporalStability * 100)}%`}
                    onChange={(temporalStability) =>
                      onUpdateSettings({ temporalStability })
                    }
                  />
                </section>
              </>
            ) : null}
          </div>

          {/* Footer */}
          <footer className="px-4 py-3 border-t border-[#e7e2d7]/15 bg-[#06080b]/85 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              data-testid="grainrad-reset-btn"
              onClick={onResetDefault}
              className="flex-1 px-2.5 py-2 border border-[#e7e2d7]/18 bg-[#e7e2d7]/6 hover:bg-[#e7e2d7]/14 hover:border-[#e7e2d7]/40 text-[11px] text-[#e7e2d7]/85 hover:text-[#e7e2d7] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Restaurar padrão Dark Fantasy</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 border border-[#e7e2d7]/20 bg-transparent hover:bg-[#e7e2d7]/10 text-[11px] text-[#e7e2d7]/80 hover:text-[#e7e2d7] transition-colors cursor-pointer shrink-0"
            >
              Fechar
            </button>
          </footer>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
