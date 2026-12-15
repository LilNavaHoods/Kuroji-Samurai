import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PlayerMovementState } from '../../core/EventBus';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../../graphics/GlyphAtlasGenerator';
import {
  computeNormalizedGlbScale,
  mapClipNameToStateKey,
  SkinnedAnimationSlot,
} from '../../graphics/asciiMath';

export type PlayerModelMode = 'procedural' | 'glb';

export interface SkinnedGlbStatus {
  loaded: boolean;
  sourceLabel: string;
  clipCount: number;
  errorMessage: string | null;
}

export interface SkinnedAsciiCharacterOptions {
  lightRegistry: SceneLightRegistry;
  atlas: GlyphAtlasGenerator;
  targetHeight?: number;
  crossfadeDuration?: number;
}

export const DEFAULT_SAMURAI_GLB_URL = '/models/kuroji_samurai.glb';

const _boxScratch = new THREE.Box3();
const _sizeScratch = new THREE.Vector3();
const _centerScratch = new THREE.Vector3();

function stateToAnimationSlot(state: PlayerMovementState): SkinnedAnimationSlot {
  switch (state) {
    case 'WALKING':
      return 'walk';
    case 'RUNNING':
      return 'run';
    case 'JUMPING':
    case 'FALLING':
    case 'LANDING':
      return 'jump';
    case 'DASHING':
      return 'dash';
    case 'ATTACK_1':
    case 'ATTACK_2':
    case 'ATTACK_3':
      return 'attack';
    case 'CAST_ABILITY':
    case 'INTERACT':
      return 'cast';
    case 'IDLE':
    default:
      return 'idle';
  }
}

/**
 * Drop-in SkinnedMesh `.glb` loader for Kuroji:
 * - Loads `/models/kuroji_samurai.glb` or a local uploaded `.glb` via `URL.createObjectURL`
 * - Normalizes any Mixamo/Blender height to `1.85m` via `THREE.Box3` with feet grounded at `y = 0`
 * - Automatically converts every Mesh/SkinnedMesh material into `AsciiSurfaceMaterial` with
 *   `USE_SKINNING` and `uAutoZoneFromAlbedo = 1.0` (auto-classifying crimson, indigo, gold, iron)
 * - Drives `THREE.AnimationMixer` with smooth `0.15s` crossfades synced to `PlayerStateMachine`.
 */
export class SkinnedAsciiCharacter {
  public readonly group = new THREE.Group();

  private readonly lightRegistry: SceneLightRegistry;
  private readonly atlas: GlyphAtlasGenerator;
  private readonly targetHeight: number;
  private readonly crossfadeDuration: number;
  private readonly loader = new GLTFLoader();

  private loadedRoot: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actionsBySlot = new Map<SkinnedAnimationSlot, THREE.AnimationAction>();
  private activeAction: THREE.AnimationAction | null = null;
  private activeSlot: SkinnedAnimationSlot | null = null;

  private readonly ownedMaterials: AsciiSurfaceMaterial[] = [];
  private readonly ownedTextures = new Set<THREE.Texture>();
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private activeBlobUrl: string | null = null;
  private loadSequence = 0;
  private disposed = false;

  private status: SkinnedGlbStatus = {
    loaded: false,
    sourceLabel: 'Nenhum .glb carregado',
    clipCount: 0,
    errorMessage: null,
  };

  constructor(options: SkinnedAsciiCharacterOptions) {
    this.lightRegistry = options.lightRegistry;
    this.atlas = options.atlas;
    this.targetHeight = options.targetHeight ?? 1.85;
    this.crossfadeDuration = options.crossfadeDuration ?? 0.18;
    this.group.visible = false;
  }

  public isLoaded(): boolean {
    return this.status.loaded && this.loadedRoot !== null;
  }

  public getStatus(): Readonly<SkinnedGlbStatus> {
    return this.status;
  }

  /**
   * Attempts to load `/models/kuroji_samurai.glb` silently without throwing unhandled errors.
   */
  public async tryLoadDefaultModel(): Promise<boolean> {
    return this.loadFromUrl(DEFAULT_SAMURAI_GLB_URL, 'kuroji_samurai.glb');
  }

  /**
   * Loads a user-selected local `.glb` / `.gltf` file directly in the browser via `URL.createObjectURL`.
   */
  public async loadFromFile(file: File): Promise<boolean> {
    if (this.disposed) return false;
    const blobUrl = URL.createObjectURL(file);
    const ok = await this.loadFromUrl(blobUrl, file.name, true);
    if (!ok) {
      URL.revokeObjectURL(blobUrl);
    }
    return ok;
  }

  public async loadFromUrl(
    url: string,
    sourceLabel = 'custom.glb',
    isBlobUrl = false
  ): Promise<boolean> {
    if (this.disposed) return false;
    const seq = ++this.loadSequence;

    try {
      const gltf = await this.loader.loadAsync(url);
      if (this.disposed || seq !== this.loadSequence) {
        this.disposeUnattachedScene(gltf.scene);
        if (isBlobUrl) URL.revokeObjectURL(url);
        return false;
      }

      this.clearCurrentModel();
      if (isBlobUrl) {
        this.activeBlobUrl = url;
      }

      const root = gltf.scene;
      this.normalizeModel(root);
      this.convertMaterialsToAscii(root);
      this.setupAnimations(root, gltf.animations ?? []);

      this.loadedRoot = root;
      this.group.add(root);
      this.status = {
        loaded: true,
        sourceLabel,
        clipCount: gltf.animations?.length ?? 0,
        errorMessage: null,
      };
      return true;
    } catch {
      if (this.disposed || seq !== this.loadSequence) return false;
      this.status = {
        loaded: this.loadedRoot !== null,
        sourceLabel: this.loadedRoot ? this.status.sourceLabel : 'Procedural (fallback)',
        clipCount: this.loadedRoot ? this.status.clipCount : 0,
        errorMessage: `Arquivo ${sourceLabel} indisponível — usando Samurai Procedural`,
      };
      return false;
    }
  }

  private normalizeModel(root: THREE.Object3D): void {
    root.updateMatrixWorld(true);
    _boxScratch.setFromObject(root);
    if (_boxScratch.isEmpty()) return;

    _boxScratch.getSize(_sizeScratch);
    const scale = computeNormalizedGlbScale(_sizeScratch.y, this.targetHeight);
    root.scale.multiplyScalar(scale);

    root.updateMatrixWorld(true);
    _boxScratch.setFromObject(root);
    _boxScratch.getCenter(_centerScratch);

    // Center horizontally at X=0, Z=0 and rest feet flush on Y=0
    root.position.x -= _centerScratch.x;
    root.position.z -= _centerScratch.z;
    root.position.y -= _boxScratch.min.y;
    root.updateMatrixWorld(true);
  }

  private convertMaterialsToAscii(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;

      mesh.frustumCulled = false;
      if (mesh.geometry) {
        this.ownedGeometries.add(mesh.geometry);
      }

      const isSkinned = Boolean((obj as THREE.SkinnedMesh).isSkinnedMesh);
      const sourceMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const converted: AsciiSurfaceMaterial[] = [];

      for (let i = 0; i < sourceMats.length; i++) {
        const src = sourceMats[i] as THREE.MeshStandardMaterial | undefined;
        const mapTex = src?.map ?? null;
        const normalTex = src?.normalMap ?? null;
        const roughTex = src?.roughnessMap ?? null;

        if (mapTex) this.ownedTextures.add(mapTex);
        if (normalTex) this.ownedTextures.add(normalTex);
        if (roughTex) this.ownedTextures.add(roughTex);

        const baseHex = src?.color ? src.color.getHex() : 0xd8e2ec;
        const asciiMat = new AsciiSurfaceMaterial({
          atlas: this.atlas,
          lightRegistry: this.lightRegistry,
          preset: 'samuraiDarkIron',
          skinning: isSkinned,
          autoZoneFromAlbedo: true,
          map: mapTex,
          normalMap: normalTex,
          roughnessMap: roughTex,
          baseColor: baseHex,
          tileScale: [28, 28],
          underlayStrength: 0.74,
          contrast: 1.46,
          gamma: 0.84,
          normalScale: 1.25,
          side: src?.side ?? THREE.FrontSide,
        });
        this.ownedMaterials.push(asciiMat);
        converted.push(asciiMat);

        if (src && typeof src.dispose === 'function') {
          src.dispose();
        }
      }

      mesh.material = converted.length === 1 ? converted[0] : converted;
    });
  }

  private setupAnimations(root: THREE.Object3D, clips: THREE.AnimationClip[]): void {
    this.actionsBySlot.clear();
    this.activeAction = null;
    this.activeSlot = null;

    if (clips.length === 0) {
      this.mixer = null;
      return;
    }

    const mixer = new THREE.AnimationMixer(root);
    this.mixer = mixer;

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      const slot = mapClipNameToStateKey(clip.name);
      if (slot && !this.actionsBySlot.has(slot)) {
        const action = mixer.clipAction(clip);
        if (slot === 'attack' || slot === 'cast' || slot === 'dash') {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        }
        this.actionsBySlot.set(slot, action);
      }
    }

    if (!this.actionsBySlot.has('idle') && clips[0]) {
      this.actionsBySlot.set('idle', mixer.clipAction(clips[0]));
    }

    const initial = this.actionsBySlot.get('idle') ?? null;
    if (initial) {
      initial.reset().play();
      this.activeAction = initial;
      this.activeSlot = 'idle';
    }
  }

  public update(dt: number, state: PlayerMovementState): void {
    if (this.disposed || !this.mixer || !this.group.visible) return;
    const safeDt = Math.max(0.0001, Math.min(dt, 0.05));

    const desiredSlot = stateToAnimationSlot(state);
    const resolvedAction =
      this.actionsBySlot.get(desiredSlot) ??
      (desiredSlot === 'run' ? this.actionsBySlot.get('walk') : undefined) ??
      this.actionsBySlot.get('idle') ??
      null;

    if (resolvedAction && resolvedAction !== this.activeAction) {
      resolvedAction.reset();
      resolvedAction.enabled = true;
      resolvedAction.setEffectiveWeight(1.0);
      if (this.activeAction) {
        this.activeAction.crossFadeTo(resolvedAction, this.crossfadeDuration, true);
      }
      resolvedAction.play();
      this.activeAction = resolvedAction;
      this.activeSlot = desiredSlot;
    } else if (
      resolvedAction &&
      desiredSlot !== this.activeSlot &&
      (desiredSlot === 'attack' || desiredSlot === 'cast' || desiredSlot === 'dash')
    ) {
      resolvedAction.reset().play();
      this.activeSlot = desiredSlot;
    }

    this.mixer.update(safeDt);
  }

  private disposeUnattachedScene(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        m?.dispose();
      }
    });
  }

  private clearCurrentModel(): void {
    if (this.mixer && this.loadedRoot) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.loadedRoot);
    }
    this.mixer = null;
    this.actionsBySlot.clear();
    this.activeAction = null;
    this.activeSlot = null;

    if (this.loadedRoot) {
      this.group.remove(this.loadedRoot);
      this.loadedRoot = null;
    }

    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;

    this.ownedGeometries.forEach((geo) => geo.dispose());
    this.ownedGeometries.clear();

    this.ownedTextures.forEach((tex) => tex.dispose());
    this.ownedTextures.clear();

    if (this.activeBlobUrl) {
      URL.revokeObjectURL(this.activeBlobUrl);
      this.activeBlobUrl = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCurrentModel();
    this.group.clear();
  }
}
