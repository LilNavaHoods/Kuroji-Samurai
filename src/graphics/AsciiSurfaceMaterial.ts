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

  // Pre-allocated uniform arrays to avoid any heap allocations during frame updates
  private readonly packedPositions: THREE.Vector3[];
  private readonly packedColors: THREE.Color[];
  private readonly packedDistances: Float32Array;
  private readonly packedDecays: Float32Array;
  private activePointLightCount = 0;

  private readonly pointLights: Map<string, PointLightRegistration> = new Map();
  private readonly trackedMaterials: Set<AsciiSurfaceMaterial> = new Set();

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
  }

  public setDirectionalLight(
    direction: THREE.Vector3,
    color: THREE.Color | number,
    intensity: number
  ): void {
    this.dirLightDir.copy(direction).normalize();
    if (typeof color === 'number') this.dirLightColor.setHex(color);
    else this.dirLightColor.copy(color);
    this.dirLightIntensity = Math.max(0, intensity);
  }

  public setHemisphereLight(
    skyColor: THREE.Color | number,
    groundColor: THREE.Color | number,
    intensity: number
  ): void {
    if (typeof skyColor === 'number') this.hemiSkyColor.setHex(skyColor);
    else this.hemiSkyColor.copy(skyColor);
    if (typeof groundColor === 'number') this.hemiGroundColor.setHex(groundColor);
    else this.hemiGroundColor.copy(groundColor);
    this.hemiIntensity = Math.max(0, intensity);
  }

  public setFog(color: THREE.Color | number, density: number): void {
    if (typeof color === 'number') this.fogColor.setHex(color);
    else this.fogColor.copy(color);
    this.fogDensity = Math.max(0, density);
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
  }

  public update(dt: number, elapsedTime: number): void {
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

  public dispose(): void {
    this.pointLights.clear();
    this.trackedMaterials.clear();
  }
}

export interface AsciiSurfacePresetConfig {
  baseColor: number;
  bgColor: number;
  rimColor: number;
  rimStrength: number;
  rimPower: number;
  tileScale: [number, number];
  useTriplanar: boolean;
  triplanarScale: number;
  minGlyph: number;
  maxGlyph: number;
  glyphSharpness: number;
  cellJitter: number;
  contrast: number;
  gamma: number;
  underlayStrength?: number;
  edgeBoost?: number;
  wetSpecularity?: number;
  clothSway?: number;
}

const roofPreset = ASCII_MATERIAL_PRESETS.roofSlate;
const paverPreset = ASCII_MATERIAL_PRESETS.wetStonePaver;
const woodPreset = ASCII_MATERIAL_PRESETS.darkWood;
const pillarPreset = ASCII_MATERIAL_PRESETS.shrinePillar;
const cloakPreset = ASCII_MATERIAL_PRESETS.characterCloak;

export const ASCII_SURFACE_PRESETS: Record<string, AsciiSurfacePresetConfig> = {
  characterCloak: {
    baseColor: cloakPreset.primaryColor,
    bgColor: cloakPreset.secondaryColor,
    rimColor: cloakPreset.rimColor ?? 0xd4ecff,
    rimStrength: cloakPreset.rimStrength ?? 0.76,
    rimPower: cloakPreset.rimPower ?? 2.15,
    tileScale: cloakPreset.uvTileScale ?? [11, 14],
    useTriplanar: false,
    triplanarScale: 4.0,
    minGlyph: cloakPreset.minGlyph ?? 4,
    maxGlyph: cloakPreset.maxGlyph ?? 23,
    glyphSharpness: cloakPreset.glyphSharpness ?? 0.76,
    cellJitter: cloakPreset.glyphVariation,
    contrast: cloakPreset.contrast,
    gamma: cloakPreset.gamma,
    underlayStrength: cloakPreset.underlayStrength ?? 0.78,
    edgeBoost: cloakPreset.edgeBoost ?? 0.76,
    wetSpecularity: cloakPreset.wetSpecularity ?? 0.15,
    clothSway: cloakPreset.clothSway ?? 0.04,
  },
  heroCloak: {
    baseColor: cloakPreset.primaryColor,
    bgColor: cloakPreset.secondaryColor,
    rimColor: cloakPreset.rimColor ?? 0xd4ecff,
    rimStrength: cloakPreset.rimStrength ?? 0.76,
    rimPower: cloakPreset.rimPower ?? 2.15,
    tileScale: [11, 14],
    useTriplanar: false,
    triplanarScale: 4.0,
    minGlyph: 4,
    maxGlyph: 23,
    glyphSharpness: 0.76,
    cellJitter: 0.1,
    contrast: 1.44,
    gamma: 0.84,
    underlayStrength: 0.78,
    edgeBoost: 0.76,
    wetSpecularity: 0.15,
    clothSway: 0.04,
  },
  heroHat: {
    baseColor: 0xcbd8e6,
    bgColor: 0x101c2a,
    rimColor: 0xffd98a,
    rimStrength: 0.56,
    rimPower: 2.35,
    tileScale: [10, 10],
    useTriplanar: true,
    triplanarScale: 4.2,
    minGlyph: 4,
    maxGlyph: 21,
    glyphSharpness: 0.72,
    cellJitter: 0.09,
    contrast: 1.32,
    gamma: 0.9,
    underlayStrength: 0.72,
    edgeBoost: 0.78,
    wetSpecularity: 0.24,
    clothSway: 0.0,
  },
  npcCrimson: {
    baseColor: 0xc95462,
    bgColor: 0x1a0c12,
    rimColor: 0xf798a4,
    rimStrength: 0.48,
    rimPower: 2.6,
    tileScale: [11, 14],
    useTriplanar: false,
    triplanarScale: 4.0,
    minGlyph: 4,
    maxGlyph: 22,
    glyphSharpness: 0.68,
    cellJitter: 0.08,
    contrast: 1.4,
    gamma: 0.86,
    underlayStrength: 0.74,
    edgeBoost: 0.65,
    wetSpecularity: 0.12,
    clothSway: 0.022,
  },
  npcJade: {
    baseColor: 0x52a38a,
    bgColor: 0x0b1a18,
    rimColor: 0x90e0c6,
    rimStrength: 0.48,
    rimPower: 2.6,
    tileScale: [11, 14],
    useTriplanar: false,
    triplanarScale: 4.0,
    minGlyph: 4,
    maxGlyph: 22,
    glyphSharpness: 0.68,
    cellJitter: 0.08,
    contrast: 1.4,
    gamma: 0.86,
    underlayStrength: 0.74,
    edgeBoost: 0.65,
    wetSpecularity: 0.12,
    clothSway: 0.022,
  },
  wetStonePaver: {
    baseColor: paverPreset.primaryColor,
    bgColor: paverPreset.secondaryColor,
    rimColor: paverPreset.rimColor ?? 0xbcd4e8,
    rimStrength: paverPreset.rimStrength ?? 0.34,
    rimPower: paverPreset.rimPower ?? 2.8,
    tileScale: [6, 6],
    useTriplanar: true,
    triplanarScale: 4.8,
    minGlyph: paverPreset.minGlyph ?? 2,
    maxGlyph: paverPreset.maxGlyph ?? 21,
    glyphSharpness: paverPreset.glyphSharpness ?? 0.72,
    cellJitter: paverPreset.glyphVariation,
    contrast: paverPreset.contrast,
    gamma: paverPreset.gamma,
    underlayStrength: paverPreset.underlayStrength ?? 0.76,
    edgeBoost: paverPreset.edgeBoost ?? 0.78,
    wetSpecularity: paverPreset.wetSpecularity ?? 0.52,
    clothSway: 0.0,
  },
  stoneSlab: {
    baseColor: paverPreset.primaryColor,
    bgColor: paverPreset.secondaryColor,
    rimColor: paverPreset.rimColor ?? 0xbcd4e8,
    rimStrength: paverPreset.rimStrength ?? 0.34,
    rimPower: paverPreset.rimPower ?? 2.8,
    tileScale: [6, 6],
    useTriplanar: true,
    triplanarScale: 4.8,
    minGlyph: 2,
    maxGlyph: 21,
    glyphSharpness: 0.72,
    cellJitter: 0.15,
    contrast: 1.34,
    gamma: 0.88,
    underlayStrength: 0.76,
    edgeBoost: 0.78,
    wetSpecularity: 0.52,
    clothSway: 0.0,
  },
  roofSlate: {
    baseColor: roofPreset.primaryColor,
    bgColor: roofPreset.secondaryColor,
    rimColor: roofPreset.rimColor ?? 0xbce0ff,
    rimStrength: roofPreset.rimStrength ?? 0.52,
    rimPower: roofPreset.rimPower ?? 2.35,
    tileScale: [18, 14],
    useTriplanar: true,
    triplanarScale: 4.1,
    minGlyph: roofPreset.minGlyph ?? 2,
    maxGlyph: roofPreset.maxGlyph ?? 22,
    glyphSharpness: roofPreset.glyphSharpness ?? 0.72,
    cellJitter: roofPreset.glyphVariation,
    contrast: roofPreset.contrast,
    gamma: roofPreset.gamma,
    underlayStrength: roofPreset.underlayStrength ?? 0.8,
    edgeBoost: roofPreset.edgeBoost ?? 0.92,
    wetSpecularity: roofPreset.wetSpecularity ?? 0.42,
    clothSway: 0.0,
  },
  darkWood: {
    baseColor: woodPreset.primaryColor,
    bgColor: woodPreset.secondaryColor,
    rimColor: woodPreset.rimColor ?? 0xc99c74,
    rimStrength: woodPreset.rimStrength ?? 0.28,
    rimPower: woodPreset.rimPower ?? 2.8,
    tileScale: [10, 12],
    useTriplanar: true,
    triplanarScale: 4.4,
    minGlyph: woodPreset.minGlyph ?? 2,
    maxGlyph: woodPreset.maxGlyph ?? 19,
    glyphSharpness: woodPreset.glyphSharpness ?? 0.66,
    cellJitter: woodPreset.glyphVariation,
    contrast: woodPreset.contrast,
    gamma: woodPreset.gamma,
    underlayStrength: woodPreset.underlayStrength ?? 0.78,
    edgeBoost: woodPreset.edgeBoost ?? 0.68,
    wetSpecularity: woodPreset.wetSpecularity ?? 0.18,
    clothSway: 0.0,
  },
  darkTimber: {
    baseColor: woodPreset.primaryColor,
    bgColor: woodPreset.secondaryColor,
    rimColor: woodPreset.rimColor ?? 0xc99c74,
    rimStrength: woodPreset.rimStrength ?? 0.28,
    rimPower: woodPreset.rimPower ?? 2.8,
    tileScale: [10, 12],
    useTriplanar: true,
    triplanarScale: 4.4,
    minGlyph: 2,
    maxGlyph: 19,
    glyphSharpness: 0.66,
    cellJitter: 0.12,
    contrast: 1.28,
    gamma: 0.92,
    underlayStrength: 0.78,
    edgeBoost: 0.68,
    wetSpecularity: 0.18,
    clothSway: 0.0,
  },
  shrinePillar: {
    baseColor: pillarPreset.primaryColor,
    bgColor: pillarPreset.secondaryColor,
    rimColor: pillarPreset.rimColor ?? 0xf0ad7e,
    rimStrength: pillarPreset.rimStrength ?? 0.42,
    rimPower: pillarPreset.rimPower ?? 2.5,
    tileScale: [10, 12],
    useTriplanar: true,
    triplanarScale: 4.3,
    minGlyph: pillarPreset.minGlyph ?? 3,
    maxGlyph: pillarPreset.maxGlyph ?? 20,
    glyphSharpness: pillarPreset.glyphSharpness ?? 0.7,
    cellJitter: pillarPreset.glyphVariation,
    contrast: pillarPreset.contrast,
    gamma: pillarPreset.gamma,
    underlayStrength: pillarPreset.underlayStrength ?? 0.82,
    edgeBoost: pillarPreset.edgeBoost ?? 0.75,
    wetSpecularity: pillarPreset.wetSpecularity ?? 0.28,
    clothSway: 0.0,
  },
};

export interface AsciiSurfaceMaterialOptions extends Partial<AsciiSurfacePresetConfig> {
  atlas: GlyphAtlasGenerator;
  lightRegistry: SceneLightRegistry;
  preset?: keyof typeof ASCII_SURFACE_PRESETS;
  side?: THREE.Side;
}

/**
 * Layer 1 Surface-Space 3D ASCII ShaderMaterial.
 * Projects high-resolution monospace glyphs directly onto 3D geometry UVs or triplanar axes
 * with InstancedMesh support, shaded material underlay, warm/cool light-driven glyph density,
 * Fresnel + curvature edge highlighting, cloth vertex deformation, and distance comfort fade.
 */
export class AsciiSurfaceMaterial extends THREE.ShaderMaterial {
  private readonly lightRegistry: SceneLightRegistry;
  private disposed = false;

  constructor(options: AsciiSurfaceMaterialOptions) {
    const presetConfig = options.preset
      ? ASCII_SURFACE_PRESETS[options.preset]
      : ASCII_SURFACE_PRESETS.wetStonePaver;

    const baseColor = options.baseColor ?? presetConfig.baseColor;
    const bgColor = options.bgColor ?? presetConfig.bgColor;
    const rimColor = options.rimColor ?? presetConfig.rimColor;
    const tileScale = options.tileScale ?? presetConfig.tileScale;
    const maxIndex = Math.max(0, options.atlas.glyphCount - 1);

    const pointPos = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Vector3());
    const pointCol = Array.from({ length: MAX_SURFACE_POINT_LIGHTS }, () => new THREE.Color(0, 0, 0));
    const pointDist = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    const pointDecay = new Float32Array(MAX_SURFACE_POINT_LIGHTS);
    pointDecay.fill(1.5);

    super({
      vertexShader: asciiSurfaceVert,
      fragmentShader: asciiSurfaceFrag,
      side: options.side ?? THREE.FrontSide,
      toneMapped: false,
      uniforms: {
        uTime: { value: 0 },
        uClothSway: { value: options.clothSway ?? presetConfig.clothSway ?? 0.0 },
        uMoveSpeed: { value: 0.0 },

        uGlyphAtlas: { value: options.atlas.surfaceTexture },
        uGlyphCount: { value: options.atlas.glyphCount },
        uTileScale: { value: new THREE.Vector2(tileScale[0], tileScale[1]) },
        uDensityMultiplier: { value: 1.0 },
        uUseTriplanar: { value: (options.useTriplanar ?? presetConfig.useTriplanar) ? 1.0 : 0.0 },
        uTriplanarScale: { value: options.triplanarScale ?? presetConfig.triplanarScale },
        uMinGlyph: { value: Math.min(options.minGlyph ?? presetConfig.minGlyph, maxIndex) },
        uMaxGlyph: { value: Math.min(options.maxGlyph ?? presetConfig.maxGlyph, maxIndex) },
        uGlyphSharpness: { value: options.glyphSharpness ?? presetConfig.glyphSharpness },
        uCellJitter: { value: options.cellJitter ?? presetConfig.cellJitter },
        uContrast: { value: options.contrast ?? presetConfig.contrast },
        uGamma: { value: options.gamma ?? presetConfig.gamma },
        uRawMode: { value: 1.0 },
        uUnderlayStrength: { value: options.underlayStrength ?? presetConfig.underlayStrength ?? 0.72 },
        uEdgeBoost: { value: options.edgeBoost ?? presetConfig.edgeBoost ?? 0.65 },
        uWetSpecularity: { value: options.wetSpecularity ?? presetConfig.wetSpecularity ?? 0.25 },

        uBaseColor: { value: new THREE.Color(baseColor) },
        uBgColor: { value: new THREE.Color(bgColor) },
        uRimColor: { value: new THREE.Color(rimColor) },
        uRimStrength: { value: options.rimStrength ?? presetConfig.rimStrength },
        uRimPower: { value: options.rimPower ?? presetConfig.rimPower },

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
      },
    });

    this.lightRegistry = options.lightRegistry;
    this.lightRegistry.attachMaterial(this);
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

  public setFog(color: THREE.Color | number, density: number): void {
    const uCol = this.uniforms.uFogColor.value as THREE.Color;
    if (typeof color === 'number') uCol.setHex(color);
    else uCol.copy(color);
    this.uniforms.uFogDensity.value = Math.max(0, density);
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lightRegistry.detachMaterial(this);
    super.dispose();
  }
}
