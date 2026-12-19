import * as THREE from 'three';
import asciiSurfaceVert from './shaders/asciiSurface.vert.glsl';
import asciiSurfaceFrag from './shaders/asciiSurface.frag.glsl';
import { ASCII_MATERIAL_PRESETS } from './asciiWorldPresets';
import { GlyphAtlasGenerator } from './GlyphAtlasGenerator';

export const MAX_SURFACE_POINT_LIGHTS = 12;

export interface PointLightRegistration {
  id: string;
  position: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  distance: number;
  decay: number;
  enabled: boolean;
}

export interface PointLightInput {
  id: string;
  position: THREE.Vector3;
  color: THREE.Color | number;
  intensity: number;
  distance: number;
  decay?: number;
  enabled?: boolean;
}

/**
 * Central zero-GC light and fog registry shared across all `AsciiSurfaceMaterial` instances
 * and `AsciiWorldMaterial` instances.
 */
export class SceneLightRegistry {
  public readonly dirLightDir = new THREE.Vector3(-14, 24, 11).normalize();
  public readonly dirLightColor = new THREE.Color(0x74b3e0);
  public dirLightIntensity = 0.95;

  public readonly hemiSkyColor = new THREE.Color(0x21425c);
  public readonly hemiGroundColor = new THREE.Color(0x0b0d10);
  public hemiIntensity = 0.55;

  public readonly fogColor = new THREE.Color(0x060e18);
  public fogDensity = 0.022;

  // Base lunar colors & warm amber targets for optional ambient temperature cycle (zero-GC)
  private readonly baseDirLightColor = new THREE.Color(0x74b3e0);
  private readonly baseHemiSkyColor = new THREE.Color(0x21425c);
  private readonly baseHemiGroundColor = new THREE.Color(0x0b0d10);
  private readonly warmDirTint = new THREE.Color(0xffcfa0);
  private readonly warmHemiSkyTint = new THREE.Color(0xc48e62);
  private readonly warmHemiGroundTint = new THREE.Color(0x32231a);
  private tempCycleEnabled = true;
  private tempCyclePeriodSec = 28.0;
  private tempCycleStrength = 0.28;
  private currentTempMix = 0.0;

  // Pre-allocated uniform arrays to avoid any heap allocations during frame updates
  private readonly packedPositions: THREE.Vector3[];
  private readonly packedColors: THREE.Color[];
  private readonly packedDistances: Float32Array;
  private readonly packedDecays: Float32Array;
  private activePointLightCount = 0;

  private readonly pointLights: Map<string, PointLightRegistration> = new Map();
  private readonly trackedMaterials: Set<AsciiSurfaceMaterial> = new Set();
  private sceneryBrightnessScale = 1.0;
  private foldContrast = 1.0;
  private crimsonArmorGlow = 1.0;
  private indigoArmorGlow = 1.0;
  private globalPuddleWetness = 0.0;
  public readonly playerWorldPos = new THREE.Vector3(0, -100, 0);

  private readonly fallbackShadowTexture: THREE.DataTexture;
  public fakeShadowTexture: THREE.Texture;
  public readonly fakeShadowCenter = new THREE.Vector2(0, 0);
  public fakeShadowExtent = 64.0;

  constructor() {
    this.packedPositions = Array.from(
      { length: MAX_SURFACE_POINT_LIGHTS },
      () => new THREE.Vector3()
    );
    this.packedColors = Array.from(
      { length: MAX_SURFACE_POINT_LIGHTS },
      () => new THREE.Color(0, 0, 0)
    );
    this.packedDistances = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    this.packedDecays = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    this.packedDecays.fill(1.5);

    this.fallbackShadowTexture = new THREE.DataTexture(
      new Uint8Array([255, 255, 255, 255]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackShadowTexture.minFilter = THREE.LinearFilter;
    this.fallbackShadowTexture.magFilter = THREE.LinearFilter;
    this.fallbackShadowTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.fallbackShadowTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.fallbackShadowTexture.generateMipmaps = false;
    this.fallbackShadowTexture.needsUpdate = true;
    this.fakeShadowTexture = this.fallbackShadowTexture;
  }

  public setDirectionalLight(
    direction: THREE.Vector3,
    color: THREE.Color | number,
    intensity: number
  ): void {
    this.dirLightDir.copy(direction).normalize();
    if (typeof color === 'number') this.baseDirLightColor.setHex(color);
    else this.baseDirLightColor.copy(color);
    this.dirLightColor.copy(this.baseDirLightColor);
    this.dirLightIntensity = Math.max(0, intensity);
  }

  public setHemisphereLight(
    skyColor: THREE.Color | number,
    groundColor: THREE.Color | number,
    intensity: number
  ): void {
    if (typeof skyColor === 'number') this.baseHemiSkyColor.setHex(skyColor);
    else this.baseHemiSkyColor.copy(skyColor);
    if (typeof groundColor === 'number') this.baseHemiGroundColor.setHex(groundColor);
    else this.baseHemiGroundColor.copy(groundColor);
    this.hemiSkyColor.copy(this.baseHemiSkyColor);
    this.hemiGroundColor.copy(this.baseHemiGroundColor);
    this.hemiIntensity = Math.max(0, intensity);
  }

  public setTemperatureCycleEnabled(enabled: boolean): void {
    this.tempCycleEnabled = enabled;
    if (!enabled) {
      this.currentTempMix = 0.0;
      this.dirLightColor.copy(this.baseDirLightColor);
      this.hemiSkyColor.copy(this.baseHemiSkyColor);
      this.hemiGroundColor.copy(this.baseHemiGroundColor);
    }
  }

  public isTemperatureCycleEnabled(): boolean {
    return this.tempCycleEnabled;
  }

  public setTemperatureCycleParams(periodSec: number, strength: number): void {
    this.tempCyclePeriodSec = Math.max(4.0, Math.min(180.0, periodSec));
    this.tempCycleStrength = Math.max(0.0, Math.min(0.65, strength));
  }

  public getTemperatureMix(): number {
    return this.currentTempMix;
  }

  public setFog(color: THREE.Color | number, density: number): void {
    if (typeof color === 'number') this.fogColor.setHex(color);
    else this.fogColor.copy(color);
    this.fogDensity = Math.max(0, density);
  }

  /**
   * Updates the shared player world position once per frame (zero GC) for ARPG Bayer cutout occlusion.
   */
  public setPlayerWorldPosition(x: number, y: number, z: number): void {
    this.playerWorldPos.set(x, y, z);
  }

  public setFakeShadowMap(
    texture: THREE.Texture | null,
    center?: THREE.Vector2,
    extent?: number
  ): void {
    this.fakeShadowTexture = texture ?? this.fallbackShadowTexture;
    if (center) {
      this.fakeShadowCenter.copy(center);
    }
    if (typeof extent === 'number' && extent > 0.001) {
      this.fakeShadowExtent = extent;
    }
  }

  public registerPointLight(input: PointLightInput): PointLightRegistration {
    const existing = this.pointLights.get(input.id);
    if (existing) {
      existing.position.copy(input.position);
      if (typeof input.color === 'number') existing.color.setHex(input.color);
      else existing.color.copy(input.color);
      existing.intensity = input.intensity;
      existing.distance = input.distance;
      existing.decay = input.decay ?? 1.5;
      existing.enabled = input.enabled ?? true;
      return existing;
    }

    const entry: PointLightRegistration = {
      id: input.id,
      position: input.position.clone(),
      color: typeof input.color === 'number' ? new THREE.Color(input.color) : input.color.clone(),
      intensity: input.intensity,
      distance: input.distance,
      decay: input.decay ?? 1.5,
      enabled: input.enabled ?? true,
    };
    this.pointLights.set(input.id, entry);
    return entry;
  }

  public updatePointLight(
    id: string,
    position?: THREE.Vector3,
    intensity?: number,
    color?: THREE.Color | number,
    enabled?: boolean
  ): void {
    const entry = this.pointLights.get(id);
    if (!entry) return;
    if (position) entry.position.copy(position);
    if (typeof intensity === 'number') entry.intensity = intensity;
    if (typeof color === 'number') entry.color.setHex(color);
    else if (color) entry.color.copy(color);
    if (typeof enabled === 'boolean') entry.enabled = enabled;
  }

  public removePointLight(id: string): void {
    this.pointLights.delete(id);
  }

  public attachMaterial(material: AsciiSurfaceMaterial): void {
    this.trackedMaterials.add(material);
  }

  public detachMaterial(material: AsciiSurfaceMaterial): void {
    this.trackedMaterials.delete(material);
  }

  public getPointLightCount(): number {
    return this.activePointLightCount;
  }

  /**
   * Packs active point lights into pre-allocated typed/vector arrays (zero GC).
   */
  public packLights(): void {
    let idx = 0;
    this.pointLights.forEach((light) => {
      if (!light.enabled || light.intensity <= 0.001 || idx >= MAX_SURFACE_POINT_LIGHTS) return;
      this.packedPositions[idx].copy(light.position);
      // Pre-multiply color by intensity in linear space for compact fragment evaluation
      this.packedColors[idx].copy(light.color).multiplyScalar(light.intensity);
      this.packedDistances[idx] = light.distance;
      this.packedDecays[idx] = light.decay;
      idx++;
    });

    for (let i = idx; i < MAX_SURFACE_POINT_LIGHTS; i++) {
      this.packedColors[i].setRGB(0, 0, 0);
      this.packedDistances[i] = 0;
      this.packedDecays[i] = 1.5;
    }

    this.activePointLightCount = idx;
  }

  public applyToUniforms(uniforms: Record<string, THREE.IUniform>): void {
    (uniforms.uDirLightDir.value as THREE.Vector3).copy(this.dirLightDir);
    (uniforms.uDirLightColor.value as THREE.Color).copy(this.dirLightColor);
    uniforms.uDirLightIntensity.value = this.dirLightIntensity;

    (uniforms.uHemiSkyColor.value as THREE.Color).copy(this.hemiSkyColor);
    (uniforms.uHemiGroundColor.value as THREE.Color).copy(this.hemiGroundColor);
    uniforms.uHemiIntensity.value = this.hemiIntensity;

    uniforms.uPointLightCount.value = this.activePointLightCount;
    const posArr = uniforms.uPointLightPos.value as THREE.Vector3[];
    const colArr = uniforms.uPointLightColor.value as THREE.Color[];
    const distArr = uniforms.uPointLightDistance.value as Float32Array;
    const decayArr = uniforms.uPointLightDecay.value as Float32Array;

    for (let i = 0; i < MAX_SURFACE_POINT_LIGHTS; i++) {
      posArr[i].copy(this.packedPositions[i]);
      colArr[i].copy(this.packedColors[i]);
      distArr[i] = this.packedDistances[i];
      decayArr[i] = this.packedDecays[i];
    }

    (uniforms.uFogColor.value as THREE.Color).copy(this.fogColor);
    uniforms.uFogDensity.value = this.fogDensity;
    if (uniforms.uFoldContrast) {
      uniforms.uFoldContrast.value = this.foldContrast;
    }
    if (uniforms.uCrimsonGlow) {
      uniforms.uCrimsonGlow.value = this.crimsonArmorGlow;
    }
    if (uniforms.uIndigoGlow) {
      uniforms.uIndigoGlow.value = this.indigoArmorGlow;
    }
    if (uniforms.uPlayerWorldPos) {
      (uniforms.uPlayerWorldPos.value as THREE.Vector3).copy(this.playerWorldPos);
    }
    if (uniforms.uFakeShadowMap) {
      uniforms.uFakeShadowMap.value = this.fakeShadowTexture;
    }
    if (uniforms.uFakeShadowCenter) {
      (uniforms.uFakeShadowCenter.value as THREE.Vector2).copy(this.fakeShadowCenter);
    }
    if (uniforms.uFakeShadowExtent) {
      uniforms.uFakeShadowExtent.value = this.fakeShadowExtent;
    }
  }

  public update(dt: number, elapsedTime: number): void {
    if (this.tempCycleEnabled && this.tempCycleStrength > 0.0001) {
      const phase = (elapsedTime * Math.PI * 2.0) / this.tempCyclePeriodSec;
      const wave = 0.5 - 0.5 * Math.cos(phase);
      const mixAmt = wave * this.tempCycleStrength;
      this.currentTempMix = mixAmt;
      this.dirLightColor.copy(this.baseDirLightColor).lerp(this.warmDirTint, mixAmt);
      this.hemiSkyColor.copy(this.baseHemiSkyColor).lerp(this.warmHemiSkyTint, mixAmt);
      this.hemiGroundColor
        .copy(this.baseHemiGroundColor)
        .lerp(this.warmHemiGroundTint, mixAmt * 0.78);
    } else if (this.currentTempMix !== 0.0) {
      this.currentTempMix = 0.0;
      this.dirLightColor.copy(this.baseDirLightColor);
      this.hemiSkyColor.copy(this.baseHemiSkyColor);
      this.hemiGroundColor.copy(this.baseHemiGroundColor);
    }

    this.packLights();
    this.trackedMaterials.forEach((mat) => {
      mat.update(dt, elapsedTime);
    });
  }

  public setGlobalDensityMultiplier(multiplier: number): void {
    this.trackedMaterials.forEach((mat) => mat.setDensityMultiplier(multiplier));
  }

  public setGlobalContrastGamma(contrast: number, gamma: number): void {
    this.trackedMaterials.forEach((mat) => mat.setContrastGamma(contrast, gamma));
  }

  public setGlobalRawMode(raw: boolean): void {
    this.trackedMaterials.forEach((mat) => mat.setRawMode(raw));
  }

  public setGlobalWireframe(wireframe: boolean): void {
    this.trackedMaterials.forEach((mat) => {
      mat.wireframe = wireframe;
    });
  }

  public getSceneryBrightnessScale(): number {
    return this.sceneryBrightnessScale;
  }

  public getFoldContrast(): number {
    return this.foldContrast;
  }

  public setGlobalSceneryBrightness(brightness: number): void {
    const clamped = Math.max(0.15, Math.min(0.55, brightness));
    this.sceneryBrightnessScale = clamped / 0.42;
    this.trackedMaterials.forEach((mat) => mat.setSceneryBrightnessScale(this.sceneryBrightnessScale));
  }

  public setGlobalFoldContrast(contrast: number): void {
    this.foldContrast = Math.max(0.3, Math.min(2.2, contrast));
    this.trackedMaterials.forEach((mat) => mat.setFoldContrast(this.foldContrast));
  }

  public getCrimsonArmorGlow(): number {
    return this.crimsonArmorGlow;
  }

  public getIndigoArmorGlow(): number {
    return this.indigoArmorGlow;
  }

  public setGlobalCrimsonArmorGlow(glow: number): void {
    this.crimsonArmorGlow = Math.max(0.3, Math.min(2.2, glow));
    this.trackedMaterials.forEach((mat) => mat.setArmorGlow(this.crimsonArmorGlow, this.indigoArmorGlow));
  }

  public setGlobalIndigoArmorGlow(glow: number): void {
    this.indigoArmorGlow = Math.max(0.3, Math.min(2.2, glow));
    this.trackedMaterials.forEach((mat) => mat.setArmorGlow(this.crimsonArmorGlow, this.indigoArmorGlow));
  }

  public setGlobalAsciiConvert(amount: number): void {
    const clamped = Math.max(0, Math.min(1, amount));
    this.trackedMaterials.forEach((mat) => mat.setAsciiConvert(clamped));
  }

  public getGlobalPuddleWetness(): number {
    return this.globalPuddleWetness;
  }

  public setGlobalPuddleWetness(level: number): void {
    const clamped = Math.max(0, Math.min(1, level));
    if (Math.abs(clamped - this.globalPuddleWetness) < 0.002) return;
    this.globalPuddleWetness = clamped;
    this.trackedMaterials.forEach((mat) => mat.setWetnessBoost(clamped));
  }

  public dispose(): void {
    this.pointLights.clear();
    this.trackedMaterials.clear();
    this.fallbackShadowTexture.dispose();
  }
}

export type SurfaceMappingMode = 'uv' | 'triplanar' | 'polar';
export type SurfaceRole = 'scenery' | 'character' | 'other';

export interface AsciiSurfacePresetConfig {
  baseColor: number;
  bgColor: number;
  underlayColor?: number;
  rimColor: number;
  rimStrength: number;
  rimPower: number;
  tileScale: [number, number];
  useTriplanar: boolean;
  mappingMode?: SurfaceMappingMode;
  triplanarScale: number;
  minGlyph: number;
  maxGlyph: number;
  glyphSharpness: number;
  cellJitter: number;
  contrast: number;
  gamma: number;
  lumScale?: number;
  underlayStrength?: number;
  edgeBoost?: number;
  wetSpecularity?: number;
  wetPuddleReflect?: number;
  clothSway?: number;
  clothFolds?: number;
  accentColor?: number;
  accentStrength?: number;
  armorZoneId?: number;
  metallicSheen?: number;
  odoshiBands?: number;
  selfEmissive?: number;
  autoZoneFromAlbedo?: boolean;
  cameraFadeEnabled?: boolean;
  fadeRadius?: number;
}

const roofPreset = ASCII_MATERIAL_PRESETS.roofSlate;
const paverPreset = ASCII_MATERIAL_PRESETS.wetStonePaver;
const woodPreset = ASCII_MATERIAL_PRESETS.darkWood;
const pillarPreset = ASCII_MATERIAL_PRESETS.shrinePillar;
const cloakPreset = ASCII_MATERIAL_PRESETS.characterCloak;
const wildlifeCoatPreset = ASCII_MATERIAL_PRESETS.wildlifeDarkCoat;
const spiritFoxPreset = ASCII_MATERIAL_PRESETS.spiritFoxAmber;
const ravenPreset = ASCII_MATERIAL_PRESETS.ravenSilhouette;

export const ASCII_SURFACE_PRESETS: Record<string, AsciiSurfacePresetConfig> = {
  heroGarment: {
    baseColor: 0xf6f9fc,
    bgColor: 0x020305,
    underlayColor: 0x010203,
    rimColor: 0xffffff,
    rimStrength: 1.08,
    rimPower: 1.85,
    tileScale: [15, 14],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 5.5,
    minGlyph: 1,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.03,
    contrast: 1.82,
    gamma: 0.74,
    lumScale: 1.14,
    underlayStrength: 0.12,
    edgeBoost: 0.88,
    wetSpecularity: 0.12,
    clothSway: 0.050,
    clothFolds: 0.062,
  },
  heroNeckDark: {
    baseColor: 0x1d2530,
    bgColor: 0x020305,
    underlayColor: 0x020305,
    rimColor: 0x526880,
    rimStrength: 0.24,
    rimPower: 2.9,
    tileScale: [12, 14],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 1,
    maxGlyph: 7,
    glyphSharpness: 0.8,
    cellJitter: 0.04,
    contrast: 1.22,
    gamma: 1.0,
    lumScale: 0.28,
    underlayStrength: 0.18,
    edgeBoost: 0.26,
    wetSpecularity: 0.08,
    clothSway: 0.0,
    clothFolds: 0.0,
  },
  heroLegDark: {
    baseColor: 0x3b4958,
    bgColor: 0x030508,
    underlayColor: 0x020305,
    rimColor: 0x7b95b2,
    rimStrength: 0.42,
    rimPower: 2.5,
    tileScale: [12, 16],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 1,
    maxGlyph: 9,
    glyphSharpness: 0.82,
    cellJitter: 0.05,
    contrast: 1.28,
    gamma: 0.94,
    lumScale: 0.44,
    underlayStrength: 0.22,
    edgeBoost: 0.48,
    wetSpecularity: 0.12,
    clothSway: 0.0,
    clothFolds: 0.0,
  },
  characterCloak: {
    baseColor: cloakPreset.primaryColor,
    bgColor: 0x030508,
    underlayColor: 0x020305,
    rimColor: cloakPreset.rimColor ?? 0xd4ecff,
    rimStrength: cloakPreset.rimStrength ?? 0.76,
    rimPower: cloakPreset.rimPower ?? 2.15,
    tileScale: cloakPreset.uvTileScale ?? [22, 26],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.0,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.88,
    cellJitter: 0.05,
    contrast: cloakPreset.contrast,
    gamma: cloakPreset.gamma,
    lumScale: 0.98,
    underlayStrength: 0.24,
    edgeBoost: cloakPreset.edgeBoost ?? 0.76,
    wetSpecularity: cloakPreset.wetSpecularity ?? 0.15,
    clothSway: cloakPreset.clothSway ?? 0.04,
    clothFolds: 0.04,
  },
  heroCloak: {
    baseColor: 0xf8fbff,
    bgColor: 0x010203,
    underlayColor: 0x161c24,
    rimColor: 0xffffff,
    rimStrength: 1.04,
    rimPower: 1.75,
    tileScale: [24, 24],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.8,
    minGlyph: 4,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.02,
    contrast: 1.46,
    gamma: 0.50,
    lumScale: 1.62,
    underlayStrength: 0.22,
    edgeBoost: 0.92,
    wetSpecularity: 0.14,
    clothSway: 0.046,
    clothFolds: 0.056,
    selfEmissive: 0.56,
  },
  heroHat: {
    baseColor: 0xe6edf8,
    bgColor: 0x010102,
    underlayColor: 0x010102,
    rimColor: 0xffffff,
    rimStrength: 0.72,
    rimPower: 2.15,
    tileScale: [30, 8],
    useTriplanar: false,
    mappingMode: 'polar',
    triplanarScale: 4.2,
    minGlyph: 1,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.02,
    contrast: 1.66,
    gamma: 0.72,
    lumScale: 1.04,
    underlayStrength: 0.04,
    edgeBoost: 0.78,
    wetSpecularity: 0.16,
    clothSway: 0.0,
    clothFolds: 0.0,
    selfEmissive: 0.16,
  },
  npcCrimson: {
    baseColor: 0xf43f5e,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0xff8da1,
    rimStrength: 0.86,
    rimPower: 1.95,
    tileScale: [18, 24],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 3,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.04,
    contrast: 1.48,
    gamma: 0.60,
    lumScale: 1.32,
    underlayStrength: 0.08,
    edgeBoost: 0.84,
    wetSpecularity: 0.12,
    clothSway: 0.024,
    clothFolds: 0.044,
    accentColor: 0xff6b82,
    accentStrength: 0.82,
    selfEmissive: 0.30,
  },
  npcEmerald: {
    baseColor: 0x4ae090,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0x86efac,
    rimStrength: 0.86,
    rimPower: 1.95,
    tileScale: [18, 24],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 3,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.04,
    contrast: 1.48,
    gamma: 0.60,
    lumScale: 1.32,
    underlayStrength: 0.08,
    edgeBoost: 0.84,
    wetSpecularity: 0.12,
    clothSway: 0.024,
    clothFolds: 0.044,
    accentColor: 0x6ee7a8,
    accentStrength: 0.82,
    selfEmissive: 0.30,
  },
  npcJade: {
    baseColor: 0x4ae090,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0x86efac,
    rimStrength: 0.86,
    rimPower: 1.95,
    tileScale: [18, 24],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 3,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.04,
    contrast: 1.48,
    gamma: 0.60,
    lumScale: 1.32,
    underlayStrength: 0.08,
    edgeBoost: 0.84,
    wetSpecularity: 0.12,
    clothSway: 0.024,
    clothFolds: 0.044,
    accentColor: 0x6ee7a8,
    accentStrength: 0.82,
    selfEmissive: 0.30,
  },
  npcSilver: {
    baseColor: 0xdce8f6,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0xf0f7ff,
    rimStrength: 0.86,
    rimPower: 1.95,
    tileScale: [18, 24],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.5,
    minGlyph: 3,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.04,
    contrast: 1.48,
    gamma: 0.62,
    lumScale: 1.28,
    underlayStrength: 0.08,
    edgeBoost: 0.84,
    wetSpecularity: 0.14,
    clothSway: 0.024,
    clothFolds: 0.044,
    accentColor: 0x9ab2ca,
    accentStrength: 0.72,
    selfEmissive: 0.26,
  },
  stonePaver: {
    baseColor: 0xb4c6d8,
    bgColor: 0x010203,
    underlayColor: 0x101820,
    rimColor: 0xd0e2f4,
    rimStrength: 0.28,
    rimPower: 2.6,
    tileScale: [13.0, 13.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 9.5,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.03,
    contrast: 1.48,
    gamma: 0.68,
    lumScale: 0.96,
    underlayStrength: 0.22,
    edgeBoost: 0.68,
    wetSpecularity: 0.26,
    clothSway: 0.0,
    selfEmissive: 0.14,
  },
  wetStonePaver: {
    baseColor: 0xb4c6d8,
    bgColor: 0x010203,
    underlayColor: 0x101820,
    rimColor: 0xd0e2f4,
    rimStrength: 0.28,
    rimPower: 2.6,
    tileScale: [13.0, 13.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 9.5,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.03,
    contrast: 1.48,
    gamma: 0.68,
    lumScale: 0.96,
    underlayStrength: 0.22,
    edgeBoost: 0.68,
    wetSpecularity: 0.26,
    clothSway: 0.0,
    selfEmissive: 0.14,
  },
  stoneSlab: {
    baseColor: 0xb8cadc,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0xd4e6f8,
    rimStrength: 0.26,
    rimPower: 2.6,
    tileScale: [6.8, 6.8],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.8,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.03,
    contrast: 1.46,
    gamma: 0.68,
    lumScale: 0.96,
    underlayStrength: 0.04,
    edgeBoost: 0.68,
    wetSpecularity: 0.28,
    clothSway: 0.0,
    selfEmissive: 0.14,
  },
  roofSlate: {
    baseColor: 0xc2d6ea,
    bgColor: 0x010203,
    underlayColor: 0x101822,
    rimColor: 0xe2f0ff,
    rimStrength: 0.48,
    rimPower: 2.25,
    tileScale: [18.0, 15.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 10.5,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.03,
    contrast: 1.52,
    gamma: 0.68,
    lumScale: 1.02,
    underlayStrength: 0.20,
    edgeBoost: 0.92,
    wetSpecularity: 0.34,
    clothSway: 0.0,
    selfEmissive: 0.14,
    cameraFadeEnabled: true,
    fadeRadius: 2.4,
  },
  barkAscii: {
    baseColor: 0x708796,
    bgColor: 0x030508,
    underlayColor: 0x020305,
    rimColor: 0x93cbe4,
    rimStrength: 0.42,
    rimPower: 2.25,
    tileScale: [9, 6],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 5.4,
    minGlyph: 1,
    maxGlyph: 8,
    glyphSharpness: 0.88,
    cellJitter: 0.12,
    contrast: 1.46,
    gamma: 0.84,
    lumScale: 0.52,
    underlayStrength: 0.18,
    edgeBoost: 0.6,
    wetSpecularity: 0.16,
    clothSway: 0.0,
  },
  darkWood: {
    baseColor: 0x786250,
    bgColor: 0x040303,
    underlayColor: 0x020202,
    rimColor: 0xa6866a,
    rimStrength: 0.24,
    rimPower: 2.9,
    tileScale: [8.5, 10],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 5.6,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.88,
    cellJitter: 0.08,
    contrast: 1.38,
    gamma: 0.90,
    lumScale: 0.44,
    underlayStrength: 0.16,
    edgeBoost: 0.56,
    wetSpecularity: 0.16,
    clothSway: 0.0,
  },
  darkTimber: {
    baseColor: 0x786250,
    bgColor: 0x040303,
    underlayColor: 0x16110e,
    rimColor: 0xa6866a,
    rimStrength: 0.24,
    rimPower: 2.9,
    tileScale: [14.0, 16.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 10.0,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.88,
    cellJitter: 0.08,
    contrast: 1.38,
    gamma: 0.90,
    lumScale: 0.44,
    underlayStrength: 0.26,
    edgeBoost: 0.56,
    wetSpecularity: 0.16,
    clothSway: 0.0,
    cameraFadeEnabled: true,
    fadeRadius: 2.4,
  },
  shrinePillar: {
    baseColor: 0x9aa8b6,
    bgColor: 0x020304,
    underlayColor: 0x010203,
    rimColor: 0xd0dce8,
    rimStrength: 0.34,
    rimPower: 2.6,
    tileScale: [8.5, 10.5],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 5.8,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.92,
    cellJitter: 0.06,
    contrast: 1.46,
    gamma: 0.84,
    lumScale: 0.54,
    underlayStrength: 0.15,
    edgeBoost: 0.64,
    wetSpecularity: 0.22,
    clothSway: 0.0,
  },
  terrainDark: {
    baseColor: 0x4c6858,
    bgColor: 0x020404,
    underlayColor: 0x0b1612,
    rimColor: 0x263830,
    rimStrength: 0.06,
    rimPower: 3.8,
    tileScale: [14.0, 14.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 10.5,
    minGlyph: 0,
    maxGlyph: 8,
    glyphSharpness: 0.82,
    cellJitter: 0.24,
    contrast: 1.24,
    gamma: 0.98,
    lumScale: 0.36,
    underlayStrength: 0.26,
    edgeBoost: 0.12,
    wetSpecularity: 0.10,
    clothSway: 0.0,
  },
  dashGlyph: {
    baseColor: 0xe6f8ff,
    bgColor: 0x02060a,
    underlayColor: 0x010305,
    rimColor: 0xffffff,
    rimStrength: 1.42,
    rimPower: 1.45,
    tileScale: [6.8, 9.2],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 4.0,
    minGlyph: 1,
    maxGlyph: 4,
    glyphSharpness: 0.96,
    cellJitter: 0.18,
    contrast: 1.74,
    gamma: 0.64,
    lumScale: 1.14,
    underlayStrength: 0.0,
    edgeBoost: 0.92,
    wetSpecularity: 0.0,
    clothSway: 0.0,
  },
  wildlifeDarkCoat: {
    baseColor: wildlifeCoatPreset.primaryColor,
    bgColor: wildlifeCoatPreset.secondaryColor,
    underlayColor: 0x030508,
    rimColor: wildlifeCoatPreset.rimColor ?? 0xb6d2e8,
    rimStrength: wildlifeCoatPreset.rimStrength ?? 0.64,
    rimPower: wildlifeCoatPreset.rimPower ?? 2.25,
    tileScale: [12, 12],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 8.6,
    minGlyph: 2,
    maxGlyph: 11,
    glyphSharpness: wildlifeCoatPreset.glyphSharpness ?? 0.82,
    cellJitter: 0.07,
    contrast: wildlifeCoatPreset.contrast,
    gamma: wildlifeCoatPreset.gamma,
    lumScale: 0.7,
    underlayStrength: wildlifeCoatPreset.underlayStrength ?? 0.64,
    edgeBoost: wildlifeCoatPreset.edgeBoost ?? 0.74,
    wetSpecularity: wildlifeCoatPreset.wetSpecularity ?? 0.18,
    clothSway: 0.0,
    clothFolds: 0.0,
  },
  spiritFoxAmber: {
    baseColor: spiritFoxPreset.primaryColor,
    bgColor: spiritFoxPreset.secondaryColor,
    underlayColor: 0x040303,
    rimColor: spiritFoxPreset.rimColor ?? 0xffc876,
    rimStrength: spiritFoxPreset.rimStrength ?? 0.86,
    rimPower: spiritFoxPreset.rimPower ?? 2.0,
    tileScale: [14, 14],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 9.2,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: spiritFoxPreset.glyphSharpness ?? 0.86,
    cellJitter: 0.06,
    contrast: spiritFoxPreset.contrast,
    gamma: spiritFoxPreset.gamma,
    lumScale: 0.88,
    underlayStrength: spiritFoxPreset.underlayStrength ?? 0.56,
    edgeBoost: spiritFoxPreset.edgeBoost ?? 0.8,
    wetSpecularity: spiritFoxPreset.wetSpecularity ?? 0.22,
    clothSway: 0.0,
    clothFolds: 0.0,
  },
  ravenSilhouette: {
    baseColor: ravenPreset.primaryColor,
    bgColor: ravenPreset.secondaryColor,
    underlayColor: 0x020306,
    rimColor: ravenPreset.rimColor ?? 0xa2cae8,
    rimStrength: ravenPreset.rimStrength ?? 0.78,
    rimPower: ravenPreset.rimPower ?? 2.05,
    tileScale: [12, 12],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 8.8,
    minGlyph: 1,
    maxGlyph: 10,
    glyphSharpness: ravenPreset.glyphSharpness ?? 0.84,
    cellJitter: 0.06,
    contrast: ravenPreset.contrast,
    gamma: ravenPreset.gamma,
    lumScale: 0.58,
    underlayStrength: ravenPreset.underlayStrength ?? 0.72,
    edgeBoost: ravenPreset.edgeBoost ?? 0.84,
    wetSpecularity: ravenPreset.wetSpecularity ?? 0.24,
    clothSway: 0.0,
    clothFolds: 0.0,
  },
  samuraiCrimsonLacquer: {
    baseColor: 0xe63946,
    bgColor: 0x0d0204,
    underlayColor: 0x080102,
    rimColor: 0xff8a7a,
    rimStrength: 0.92,
    rimPower: 1.95,
    tileScale: [18, 18],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 6.8,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.95,
    cellJitter: 0.04,
    contrast: 1.54,
    gamma: 0.80,
    lumScale: 1.12,
    underlayStrength: 0.22,
    edgeBoost: 0.94,
    wetSpecularity: 0.44,
    clothSway: 0.0,
    clothFolds: 0.0,
    armorZoneId: 1,
    metallicSheen: 0.28,
    odoshiBands: 0.52,
    selfEmissive: 0.28,
  },
  samuraiIndigoSteel: {
    baseColor: 0x3a78c2,
    bgColor: 0x0d182b,
    underlayColor: 0x0a1324,
    rimColor: 0x7ec8ff,
    rimStrength: 0.90,
    rimPower: 2.02,
    tileScale: [30, 22],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 8.5,
    minGlyph: 2,
    maxGlyph: 10,
    glyphSharpness: 0.95,
    cellJitter: 0.03,
    contrast: 1.46,
    gamma: 0.84,
    lumScale: 1.08,
    underlayStrength: 0.74,
    edgeBoost: 0.86,
    wetSpecularity: 0.56,
    clothSway: 0.0,
    clothFolds: 0.0,
    armorZoneId: 2,
    metallicSheen: 0.42,
    odoshiBands: 1.0,
    selfEmissive: 0.26,
  },
  samuraiAgedGold: {
    baseColor: 0xf5c542,
    bgColor: 0x3b2608,
    underlayColor: 0x342106,
    rimColor: 0xffe48c,
    rimStrength: 0.94,
    rimPower: 1.85,
    tileScale: [22, 22],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 7.2,
    minGlyph: 1,
    maxGlyph: 4,
    glyphSharpness: 0.88,
    cellJitter: 0.03,
    contrast: 1.40,
    gamma: 0.84,
    lumScale: 1.04,
    underlayStrength: 0.94,
    edgeBoost: 0.80,
    wetSpecularity: 0.86,
    clothSway: 0.0,
    clothFolds: 0.0,
    armorZoneId: 3,
    metallicSheen: 0.94,
    odoshiBands: 0.0,
    selfEmissive: 0.18,
  },
  samuraiDarkIron: {
    baseColor: 0x9bb2c9,
    bgColor: 0x141b26,
    underlayColor: 0x101620,
    rimColor: 0xeaf4ff,
    rimStrength: 0.88,
    rimPower: 1.9,
    tileScale: [26, 22],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 8.2,
    minGlyph: 1,
    maxGlyph: 12,
    glyphSharpness: 0.95,
    cellJitter: 0.04,
    contrast: 1.44,
    gamma: 0.86,
    lumScale: 1.06,
    underlayStrength: 0.68,
    edgeBoost: 0.92,
    wetSpecularity: 0.56,
    clothSway: 0.0,
    clothFolds: 0.0,
    armorZoneId: 4,
    metallicSheen: 0.62,
    odoshiBands: 0.24,
    selfEmissive: 0.22,
  },
  enemyJuggernautIron: {
    baseColor: 0xb4c8dc,
    bgColor: 0x06090e,
    underlayColor: 0x04060a,
    rimColor: 0xe6f0fa,
    rimStrength: 0.92,
    rimPower: 1.85,
    tileScale: [20, 19],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 6.4,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.95,
    cellJitter: 0.04,
    contrast: 1.72,
    gamma: 0.76,
    lumScale: 1.06,
    underlayStrength: 0.64,
    edgeBoost: 0.94,
    wetSpecularity: 0.52,
    clothSway: 0.0,
    clothFolds: 0.0,
    armorZoneId: 4,
    metallicSheen: 0.62,
    odoshiBands: 0.45,
    selfEmissive: 0.28,
  },
  enemyCrimsonCore: {
    baseColor: 0xff3b2f,
    bgColor: 0x1a0407,
    underlayColor: 0x140305,
    rimColor: 0xffa642,
    rimStrength: 1.12,
    rimPower: 1.6,
    tileScale: [18, 18],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 6.8,
    minGlyph: 4,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.06,
    contrast: 1.82,
    gamma: 0.68,
    lumScale: 1.18,
    underlayStrength: 0.66,
    edgeBoost: 0.96,
    wetSpecularity: 0.35,
    clothSway: 0.032,
    clothFolds: 0.038,
    armorZoneId: 1,
    metallicSheen: 0.18,
    odoshiBands: 0.28,
    selfEmissive: 0.72,
  },
  enemyVoidRobe: {
    baseColor: 0xb197fc,
    bgColor: 0x090516,
    underlayColor: 0x05020d,
    rimColor: 0xe9d5ff,
    rimStrength: 1.24,
    rimPower: 1.65,
    tileScale: [24, 26],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 7.0,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.94,
    cellJitter: 0.05,
    contrast: 1.76,
    gamma: 0.72,
    lumScale: 1.18,
    underlayStrength: 0.62,
    edgeBoost: 0.94,
    wetSpecularity: 0.28,
    clothSway: 0.055,
    clothFolds: 0.055,
    accentColor: 0xc084fc,
    accentStrength: 0.72,
    selfEmissive: 0.56,
  },
  enemyVoidSigil: {
    baseColor: 0xe9d5ff,
    bgColor: 0x16082c,
    underlayColor: 0x0c0418,
    rimColor: 0xfaf5ff,
    rimStrength: 1.32,
    rimPower: 1.4,
    tileScale: [12, 12],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 7.5,
    minGlyph: 5,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.08,
    contrast: 1.85,
    gamma: 0.64,
    lumScale: 1.28,
    underlayStrength: 0.2,
    edgeBoost: 0.98,
    wetSpecularity: 0.15,
    clothSway: 0.0,
    clothFolds: 0.0,
    selfEmissive: 1.05,
  },
  enemyShadowIron: {
    baseColor: 0x9ac0dc,
    bgColor: 0x050912,
    underlayColor: 0x04070e,
    rimColor: 0x67e8f9,
    rimStrength: 1.26,
    rimPower: 1.68,
    tileScale: [22, 22],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 7.5,
    minGlyph: 2,
    maxGlyph: 11,
    glyphSharpness: 0.95,
    cellJitter: 0.04,
    contrast: 1.72,
    gamma: 0.74,
    lumScale: 1.12,
    underlayStrength: 0.58,
    edgeBoost: 0.94,
    wetSpecularity: 0.46,
    clothSway: 0.036,
    clothFolds: 0.034,
    accentColor: 0x38bdf8,
    accentStrength: 0.52,
    selfEmissive: 0.44,
  },
  enemyCyanEdge: {
    baseColor: 0x67e8f9,
    bgColor: 0x041822,
    underlayColor: 0x031118,
    rimColor: 0xe0f2fe,
    rimStrength: 1.32,
    rimPower: 1.35,
    tileScale: [10, 14],
    useTriplanar: false,
    mappingMode: 'uv',
    triplanarScale: 8.0,
    minGlyph: 6,
    maxGlyph: 12,
    glyphSharpness: 0.98,
    cellJitter: 0.04,
    contrast: 1.9,
    gamma: 0.62,
    lumScale: 1.26,
    underlayStrength: 0.16,
    edgeBoost: 1.0,
    wetSpecularity: 0.25,
    clothSway: 0.0,
    clothFolds: 0.0,
    selfEmissive: 1.02,
  },
  wetFlagstone: {
    baseColor: 0xb8cade,
    bgColor: 0x010203,
    underlayColor: 0x010102,
    rimColor: 0xd6e8fa,
    rimStrength: 0.28,
    rimPower: 2.5,
    tileScale: [1.0, 1.0],
    useTriplanar: true,
    mappingMode: 'triplanar',
    triplanarScale: 5.2,
    minGlyph: 2,
    maxGlyph: 12,
    glyphSharpness: 0.96,
    cellJitter: 0.03,
    contrast: 1.50,
    gamma: 0.66,
    lumScale: 1.04,
    underlayStrength: 0.04,
    edgeBoost: 0.66,
    wetSpecularity: 0.36,
    wetPuddleReflect: 0.48,
    clothSway: 0.0,
    clothFolds: 0.0,
    selfEmissive: 0.16,
  },
};

export interface ProceduralPbrMapInput {
  map?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  roughnessMap?: THREE.Texture | null;
}

export interface AsciiSurfaceMaterialOptions extends Partial<AsciiSurfacePresetConfig> {
  atlas: GlyphAtlasGenerator;
  lightRegistry: SceneLightRegistry;
  preset?: keyof typeof ASCII_SURFACE_PRESETS;
  surfaceRole?: SurfaceRole;
  side?: THREE.Side;
  pbrSet?: ProceduralPbrMapInput;
  map?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  normalScale?: number;
  roughnessMap?: THREE.Texture | null;
  vertexColors?: boolean;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  blending?: THREE.Blending;
  /** Enables Three.js SkinnedMesh vertex skinning path (automatic on SkinnedMesh in WebGLRenderer). */
  skinning?: boolean;
}

const SCENERY_PRESETS = new Set([
  'stonePaver',
  'wetStonePaver',
  'wetFlagstone',
  'stoneSlab',
  'roofSlate',
  'barkAscii',
  'darkWood',
  'darkTimber',
  'shrinePillar',
  'terrainDark',
]);

/**
 * Layer 1 Surface-Space 3D ASCII ShaderMaterial.
 * Projects high-resolution monospace glyphs directly onto 3D geometry UVs or triplanar axes
 * with InstancedMesh support, shaded material underlay, warm/cool light-driven glyph density,
 * Fresnel + curvature edge highlighting, cloth vertex deformation, and distance comfort fade.
 */
export class AsciiSurfaceMaterial extends THREE.ShaderMaterial {
  private readonly lightRegistry: SceneLightRegistry;
  private readonly surfaceRole: SurfaceRole;
  private readonly baseLumScale: number;
  private readonly baseWetSpecularity: number;
  private readonly baseWetPuddleReflect: number;
  private disposed = false;

  constructor(options: AsciiSurfaceMaterialOptions) {
    const presetConfig = options.preset
      ? ASCII_SURFACE_PRESETS[options.preset]
      : ASCII_SURFACE_PRESETS.wetStonePaver;
    const role: SurfaceRole =
      options.surfaceRole ??
      (options.preset && SCENERY_PRESETS.has(options.preset) ? 'scenery' : 'character');
    const baseLumScale = options.lumScale ?? presetConfig.lumScale ?? 1.0;
    const initialLumScale =
      role === 'scenery' ? baseLumScale * options.lightRegistry.getSceneryBrightnessScale() : baseLumScale;

    const baseColor = options.baseColor ?? presetConfig.baseColor;
    const bgColor = options.bgColor ?? presetConfig.bgColor;
    const underlayColor = options.underlayColor ?? presetConfig.underlayColor ?? 0x040609;
    const rimColor = options.rimColor ?? presetConfig.rimColor;
    const tileScale = options.tileScale ?? presetConfig.tileScale;
    const maxIndex = Math.max(0, options.atlas.glyphCount - 1);

    const mapTex = options.map ?? options.pbrSet?.map ?? null;
    const normalTex = options.normalMap ?? options.pbrSet?.normalMap ?? null;
    const roughTex = options.roughnessMap ?? options.pbrSet?.roughnessMap ?? null;

    const mappingModeStr: SurfaceMappingMode =
      options.mappingMode ??
      presetConfig.mappingMode ??
      ((options.useTriplanar ?? presetConfig.useTriplanar) ? 'triplanar' : 'uv');
    const mappingModeFloat =
      mappingModeStr === 'polar' ? 2.0 : mappingModeStr === 'triplanar' ? 1.0 : 0.0;

    const isTransparent = options.transparent ?? (typeof options.opacity === 'number' && options.opacity < 0.995);

    const pointPos = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Vector3());
    const pointCol = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Color(0, 0, 0));
    const pointDist = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    const pointDecay = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    pointDecay.fill(1.5);

    super({
      vertexShader: asciiSurfaceVert,
      fragmentShader: asciiSurfaceFrag,
      side: options.side ?? THREE.FrontSide,
      vertexColors: options.vertexColors ?? false,
      transparent: isTransparent,
      depthWrite: options.depthWrite ?? !isTransparent,
      blending: options.blending ?? THREE.NormalBlending,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uClothSway: { value: options.clothSway ?? presetConfig.clothSway ?? 0.0 },
        uClothFolds: { value: options.clothFolds ?? presetConfig.clothFolds ?? 0.0 },
        uFoldContrast: { value: options.lightRegistry.getFoldContrast() },
        uMoveSpeed: { value: 0.0 },
        uClothVelocity: { value: new THREE.Vector3(0, 0, 0) },
        uStridePhase: { value: 0.0 },
        uClothFlare: { value: 0.0 },
        uAttackFlare: { value: 0.0 },

        uGlyphAtlas: { value: options.atlas.surfaceTexture },
        uGlyphCount: { value: options.atlas.glyphCount },
        uTileScale: { value: new THREE.Vector2(tileScale[0], tileScale[1]) },
        uDensityMultiplier: { value: 1.38 },
        uUseTriplanar: { value: mappingModeStr === 'triplanar' ? 1.0 : 0.0 },
        uMappingMode: { value: mappingModeFloat },
        uTriplanarScale: { value: options.triplanarScale ?? presetConfig.triplanarScale },
        uMinGlyph: { value: Math.min(options.minGlyph ?? presetConfig.minGlyph, maxIndex) },
        uMaxGlyph: { value: Math.min(options.maxGlyph ?? presetConfig.maxGlyph, maxIndex) },
        uGlyphSharpness: { value: options.glyphSharpness ?? presetConfig.glyphSharpness },
        uCellJitter: { value: options.cellJitter ?? presetConfig.cellJitter },
        uContrast: { value: options.contrast ?? presetConfig.contrast },
        uGamma: { value: options.gamma ?? presetConfig.gamma },
        uRawMode: { value: 0.0 },
        uUnderlayStrength: { value: options.underlayStrength ?? presetConfig.underlayStrength ?? 0.72 },
        uEdgeBoost: { value: options.edgeBoost ?? presetConfig.edgeBoost ?? 0.65 },
        uWetSpecularity: { value: options.wetSpecularity ?? presetConfig.wetSpecularity ?? 0.25 },
        uWetPuddleReflect: { value: options.wetPuddleReflect ?? presetConfig.wetPuddleReflect ?? 0.0 },
        uLumScale: { value: initialLumScale },
        uAlphaOpacity: { value: options.opacity ?? 1.0 },

        uHasMap: { value: mapTex ? 1.0 : 0.0 },
        uMap: { value: mapTex },
        uHasNormalMap: { value: normalTex ? 1.0 : 0.0 },
        uNormalMap: { value: normalTex },
        uNormalScale: { value: options.normalScale ?? 1.0 },
        uHasRoughnessMap: { value: roughTex ? 1.0 : 0.0 },
        uRoughnessMap: { value: roughTex },

        uBaseColor: { value: new THREE.Color(baseColor) },
        uBgColor: { value: new THREE.Color(bgColor) },
        uUnderlayColor: { value: new THREE.Color(underlayColor) },
        uRimColor: { value: new THREE.Color(rimColor) },
        uRimStrength: { value: options.rimStrength ?? presetConfig.rimStrength },
        uRimPower: { value: options.rimPower ?? presetConfig.rimPower },
        uAccentColor: { value: new THREE.Color(options.accentColor ?? presetConfig.accentColor ?? baseColor) },
        uAccentStrength: { value: options.accentStrength ?? presetConfig.accentStrength ?? 0.0 },
        uAutoZoneFromAlbedo: {
          value: (options.autoZoneFromAlbedo ?? presetConfig.autoZoneFromAlbedo ?? false) ? 1.0 : 0.0,
        },
        uArmorZoneId: { value: options.armorZoneId ?? presetConfig.armorZoneId ?? 0.0 },
        uCrimsonGlow: { value: options.lightRegistry.getCrimsonArmorGlow() },
        uIndigoGlow: { value: options.lightRegistry.getIndigoArmorGlow() },
        uMetallicSheen: { value: options.metallicSheen ?? presetConfig.metallicSheen ?? 0.0 },
        uOdoshiBands: { value: options.odoshiBands ?? presetConfig.odoshiBands ?? 0.0 },
        uSelfEmissive: { value: options.selfEmissive ?? presetConfig.selfEmissive ?? 0.0 },
        uHitFlash: { value: 0.0 },
        uHitFlashColor: { value: new THREE.Color(1.35, 1.12, 0.72) },
        uDissolve: { value: 0.0 },
        uAsciiConvert: { value: 1.0 },

        uDirLightDir: { value: options.lightRegistry.dirLightDir.clone() },
        uDirLightColor: { value: options.lightRegistry.dirLightColor.clone() },
        uDirLightIntensity: { value: options.lightRegistry.dirLightIntensity },

        uHemiSkyColor: { value: options.lightRegistry.hemiSkyColor.clone() },
        uHemiGroundColor: { value: options.lightRegistry.hemiGroundColor.clone() },
        uHemiIntensity: { value: options.lightRegistry.hemiIntensity },

        uPointLightCount: { value: 0 },
        uPointLightPos: { value: pointPos },
        uPointLightColor: { value: pointCol },
        uPointLightDistance: { value: pointDist },
        uPointLightDecay: { value: pointDecay },

        uFogColor: { value: options.lightRegistry.fogColor.clone() },
        uFogDensity: { value: options.lightRegistry.fogDensity },

        uCameraFadeEnabled: {
          value: (options.cameraFadeEnabled ?? presetConfig.cameraFadeEnabled ?? false) ? 1.0 : 0.0,
        },
        uPlayerWorldPos: { value: options.lightRegistry.playerWorldPos.clone() },
        uFadeRadius: { value: options.fadeRadius ?? presetConfig.fadeRadius ?? 2.4 },

        uFakeShadowMap: { value: options.lightRegistry.fakeShadowTexture },
        uFakeShadowCenter: { value: options.lightRegistry.fakeShadowCenter.clone() },
        uFakeShadowExtent: { value: options.lightRegistry.fakeShadowExtent },

        uSceneDepthTexture: { value: null },
        uCompositeResolution: { value: new THREE.Vector2(1, 1) },
        uUseExternalDepth: { value: 0.0 },
      },
    });

    this.lightRegistry = options.lightRegistry;
    this.surfaceRole = role;
    this.baseLumScale = baseLumScale;
    this.baseWetSpecularity = options.wetSpecularity ?? presetConfig.wetSpecularity ?? 0.25;
    this.baseWetPuddleReflect = options.wetPuddleReflect ?? presetConfig.wetPuddleReflect ?? 0.0;
    this.userData.usesSceneDepthOcclusion = true;
    this.lightRegistry.attachMaterial(this);
    this.setWetnessBoost(this.lightRegistry.getGlobalPuddleWetness());
    this.lightRegistry.applyToUniforms(this.uniforms);
  }

  public update(_dt: number, elapsedTime: number): void {
    if (this.disposed) return;
    this.uniforms.uTime.value = elapsedTime;
    this.lightRegistry.applyToUniforms(this.uniforms);
  }

  public setMoveSpeed(speed: number): void {
    this.uniforms.uMoveSpeed.value = Math.max(0, speed);
  }

  public setClothMotion(
    vx: number,
    vy: number,
    vz: number,
    stridePhase: number,
    clothFlare: number,
    attackFlare: number
  ): void {
    (this.uniforms.uClothVelocity.value as THREE.Vector3).set(vx, vy, vz);
    this.uniforms.uStridePhase.value = stridePhase;
    this.uniforms.uClothFlare.value = clothFlare;
    this.uniforms.uAttackFlare.value = attackFlare;
  }

  public setAlphaOpacity(opacity: number): void {
    this.uniforms.uAlphaOpacity.value = Math.max(0, Math.min(1, opacity));
  }

  public setDensityMultiplier(multiplier: number): void {
    this.uniforms.uDensityMultiplier.value = Math.max(0.25, Math.min(3.0, multiplier));
  }

  public setContrastGamma(contrast: number, gamma: number): void {
    this.uniforms.uContrast.value = Math.max(0.4, Math.min(3.0, contrast));
    this.uniforms.uGamma.value = Math.max(0.35, Math.min(2.2, gamma));
  }

  public setRawMode(raw: boolean): void {
    this.uniforms.uRawMode.value = raw ? 1.0 : 0.0;
  }

  public setSceneryBrightnessScale(scale: number): void {
    if (this.surfaceRole !== 'scenery') return;
    this.uniforms.uLumScale.value = this.baseLumScale * scale;
  }

  public setFoldContrast(contrast: number): void {
    this.uniforms.uFoldContrast.value = Math.max(0.3, Math.min(2.2, contrast));
  }

  public setArmorGlow(crimsonGlow: number, indigoGlow: number): void {
    if (this.uniforms.uCrimsonGlow) {
      this.uniforms.uCrimsonGlow.value = Math.max(0.3, Math.min(2.2, crimsonGlow));
    }
    if (this.uniforms.uIndigoGlow) {
      this.uniforms.uIndigoGlow.value = Math.max(0.3, Math.min(2.2, indigoGlow));
    }
  }

  public setHitFlash(amount: number, colorHex?: number): void {
    this.uniforms.uHitFlash.value = Math.max(0, Math.min(1, amount));
    if (typeof colorHex === 'number') {
      (this.uniforms.uHitFlashColor.value as THREE.Color).setHex(colorHex).multiplyScalar(1.35);
    }
  }

  public setDissolve(amount: number): void {
    this.uniforms.uDissolve.value = Math.max(0, Math.min(1, amount));
  }

  public setAsciiConvert(amount: number): void {
    this.uniforms.uAsciiConvert.value = Math.max(0, Math.min(1, amount));
  }

  public setFog(color: THREE.Color | number, density: number): void {
    const uCol = this.uniforms.uFogColor.value as THREE.Color;
    if (typeof color === 'number') uCol.setHex(color);
    else uCol.copy(color);
    this.uniforms.uFogDensity.value = Math.max(0, density);
  }

  public setWetnessBoost(level: number): void {
    if (this.surfaceRole !== 'scenery') return;
    const w = Math.max(0, Math.min(1, level));
    this.uniforms.uWetSpecularity.value = Math.min(1.18, this.baseWetSpecularity + w * 0.56);
    this.uniforms.uWetPuddleReflect.value = Math.min(1.25, this.baseWetPuddleReflect + w * 0.78);
  }

  public setCameraFade(enabled: boolean, radius?: number): void {
    this.uniforms.uCameraFadeEnabled.value = enabled ? 1.0 : 0.0;
    if (typeof radius === 'number') {
      this.uniforms.uFadeRadius.value = Math.max(0.25, radius);
    }
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lightRegistry.detachMaterial(this);
    super.dispose();
  }
}
