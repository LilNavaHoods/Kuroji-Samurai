import { SceneLightRegistry } from './AsciiSurfaceMaterial';
import { AsciiWorldMaterial } from './AsciiWorldMaterial';
import {
  ASCII_WORLD_PRESET_IDS,
  ASCII_WORLD_PRESETS,
  AsciiWorldMaterialConfig,
  AsciiWorldPresetId,
  resolveAsciiWorldPreset,
} from './asciiWorldPresets';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

export {
  ASCII_WORLD_PRESET_IDS,
  ASCII_WORLD_PRESETS,
  resolveAsciiWorldPreset,
};
export type { AsciiWorldMaterialConfig, AsciiWorldPresetId };

/**
 * Factory and lifecycle registry for Full-ASCII 3D world materials.
 * Shares a single GlyphAtlasGenerator and SceneLightRegistry across all created materials
 * and exposes unified global calibration, update, and WebGL disposal.
 */
export class AsciiMaterialFactory {
  private readonly atlas: GlyphAtlasGenerator;
  private readonly lightRegistry: SceneLightRegistry;
  private readonly ownedMaterials: Set<AsciiWorldMaterial> = new Set();
  private readonly cachedPresets: Map<AsciiWorldPresetId, AsciiWorldMaterial> = new Map();
  private disposed = false;

  constructor(atlas: GlyphAtlasGenerator, lightRegistry: SceneLightRegistry) {
    this.atlas = atlas;
    this.lightRegistry = lightRegistry;
  }

  public getLightRegistry(): SceneLightRegistry {
    return this.lightRegistry;
  }

  /**
   * Returns a shared cached material for the preset when no overrides are given,
   * or creates a tracked specialized material when overrides are provided.
   */
  public getOrCreate(
    preset: AsciiWorldPresetId,
    overrides?: Partial<AsciiWorldMaterialConfig>
  ): AsciiWorldMaterial {
    if (!overrides) {
      const cached = this.cachedPresets.get(preset);
      if (cached) return cached;
    }

    const config = resolveAsciiWorldPreset(preset, overrides);
    const mat = new AsciiWorldMaterial({
      ...config,
      atlas: this.atlas,
      lightRegistry: this.lightRegistry,
    });

    this.ownedMaterials.add(mat);
    if (!overrides) {
      this.cachedPresets.set(preset, mat);
    }
    return mat;
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.ownedMaterials.forEach((mat) => mat.update(dt, elapsedTime));
  }

  public setGlobalDensityMultiplier(multiplier: number): void {
    this.ownedMaterials.forEach((mat) => mat.setGlobalDensityMultiplier(multiplier));
  }

  public setGlobalContrastGamma(contrast: number, gamma: number): void {
    this.ownedMaterials.forEach((mat) => mat.setContrastGamma(contrast, gamma));
  }

  public setGlobalWindMultiplier(multiplier: number): void {
    this.ownedMaterials.forEach((mat) => mat.setWindGlobalMultiplier(multiplier));
  }

  public setGlobalRawMode(raw: boolean): void {
    this.ownedMaterials.forEach((mat) => mat.setRawMode(raw));
  }

  public setGlobalWireframe(wireframe: boolean): void {
    this.ownedMaterials.forEach((mat) => {
      mat.wireframe = wireframe;
    });
  }

  public getMaterialCount(): number {
    return this.ownedMaterials.size;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ownedMaterials.forEach((mat) => mat.dispose());
    this.ownedMaterials.clear();
    this.cachedPresets.clear();
  }
}
