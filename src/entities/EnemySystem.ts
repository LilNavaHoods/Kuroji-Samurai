import * as THREE from 'three';
import {
  CombatCallbacks,
  CombatPlayerContext,
  CombatStepResult,
  CombatSystem,
  ENEMY_ARCHETYPE_SPECS,
  ENEMY_DISSOLVE_DURATION,
  ENEMY_HIT_FLASH_DURATION,
  EnemyArchetype,
  EnemyRuntimeState,
  MAX_ACTIVE_ENEMIES,
  MAX_VOID_PROJECTILES,
} from '../combat/CombatSystem';
import type { EventBus, KurojiEventMap, SpellCastPayload } from '../core/EventBus';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { mergeNormalizedGeometries, MergeGeometryEntry } from '../graphics/EmissiveFxBuilder';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralPbrTextureSet, ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import type { BiomeId } from '../world/BiomeSystem';
import type { StructureArchetypeId } from '../world/StructurePlanner';

const _mat4 = new THREE.Matrix4();
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

const DISSOLVE_PARTICLE_POOL = 96;
const BLOOD_DECAL_POOL = 64;
const BLOOD_DECAL_LIFETIME = 14.0;
const BLOOD_DECAL_FADE_START = 10.0;
const TO_ASCII_WAVE_DURATION = 0.68;
const PROJECTILE_TRAIL_SEGMENTS = 4;

function makeBoxMatrix(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  _dummy.position.set(px, py, pz);
  _dummy.rotation.set(rx, ry, rz);
  _dummy.scale.set(sx, sy, sz);
  _dummy.updateMatrix();
  return _dummy.matrix.clone();
}

function hash2i(cx: number, cz: number, salt: number): number {
  let h = (Math.imul(cx, 374761393) + Math.imul(cz, 668265263) + Math.imul(salt, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

interface EnemyVisualSlot {
  root: THREE.Group;
  archetypeGroups: Record<EnemyArchetype, THREE.Group>;
  materials: AsciiSurfaceMaterial[];
  juggernautWeaponPivot: THREE.Group;
  channelerSigilOuter: THREE.Mesh;
  channelerSigilInner: THREE.Mesh;
  stalkerBladePivot: THREE.Group;
  hpBarGroup: THREE.Group;
  hpFillMesh: THREE.Mesh;
  telegraphCircleMesh: THREE.Mesh;
  telegraphCircleMat: THREE.ShaderMaterial;
  telegraphLineMesh: THREE.Mesh;
  telegraphLineMat: THREE.ShaderMaterial;
  asciiConvertProgress: number;
  asciiConvertSpeed: number;
  lastObservedHp: number;
}

interface BloodDecalSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  age: number;
  maxLife: number;
  glyphIndex: number;
  shade: number;
}

interface DissolveParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale: number;
  glyphIndex: number;
  r: number;
  g: number;
  b: number;
}

interface SharedEnemyGeometries {
  juggernautArmor: THREE.BufferGeometry;
  juggernautCrimson: THREE.BufferGeometry;
  juggernautCleaver: THREE.BufferGeometry;
  channelerRobe: THREE.BufferGeometry;
  channelerSigilOuter: THREE.BufferGeometry;
  channelerSigilInner: THREE.BufferGeometry;
  stalkerArmor: THREE.BufferGeometry;
  stalkerCyanTrim: THREE.BufferGeometry;
  stalkerBlade: THREE.BufferGeometry;
  hpBg: THREE.BufferGeometry;
  hpFill: THREE.BufferGeometry;
  telegraphDisc: THREE.BufferGeometry;
  telegraphStrip: THREE.BufferGeometry;
  projectileOrb: THREE.BufferGeometry;
  projectileRing: THREE.BufferGeometry;
  dissolveQuad: THREE.BufferGeometry;
  bloodQuad: THREE.BufferGeometry;
}

function createDashedCircleTelegraphMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(0xff5a36) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;

        float angle = atan(p.y, p.x);
        float dash = step(0.18, fract(angle * 3.8197 + uTime * 0.55));
        float outerRing = smoothstep(0.99, 0.94, r) * smoothstep(0.84, 0.90, r) * dash;
        float innerDashed = smoothstep(0.68, 0.64, r) * smoothstep(0.56, 0.61, r) * step(0.32, fract(angle * 2.546 - uTime * 0.4));

        // Expanding fill wave synchronized with telegraph progress [0..1]
        float fillRadius = mix(0.08, 0.94, uProgress);
        float fillBand = smoothstep(fillRadius + 0.04, fillRadius - 0.02, r) * (0.14 + 0.24 * uProgress);
        float fillFront = smoothstep(fillRadius + 0.03, fillRadius, r) * smoothstep(fillRadius - 0.09, fillRadius - 0.01, r);

        // Tactical crosshair spokes
        float crossX = smoothstep(0.024, 0.008, abs(p.x)) * step(0.25, r) * step(r, 0.85) * 0.28;
        float crossY = smoothstep(0.024, 0.008, abs(p.y)) * step(0.25, r) * step(r, 0.85) * 0.28;

        float pulse = 0.85 + 0.25 * sin(uTime * 14.0 + uProgress * 10.0);
        float alpha = (outerRing * 0.95 + innerDashed * 0.55 + fillFront * 0.88 + fillBand + crossX + crossY) * pulse;
        vec3 col = mix(uColor, vec3(1.18, 0.96, 0.68), clamp(fillFront * 0.7 + uProgress * 0.25, 0.0, 1.0));
        gl_FragColor = vec4(col * 1.15, clamp(alpha, 0.0, 0.92));
      }
    `,
  });
}

function createDashedLineTelegraphMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(0x38bdf8) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vUv;

      void main() {
        float xDist = abs(vUv.x - 0.5) * 2.0;
        float dashSide = step(0.22, fract(vUv.y * 8.0 - uTime * 2.4));
        float border = smoothstep(0.76, 0.92, xDist) * dashSide;
        float centerDash = smoothstep(0.16, 0.04, xDist) * step(0.32, fract(vUv.y * 10.0 - uTime * 3.8));
        float fill = smoothstep(uProgress + 0.04, uProgress - 0.05, vUv.y) * (0.22 + 0.34 * uProgress);
        float tip = smoothstep(0.92, 0.98, vUv.y) * (1.0 - xDist);
        float alpha = border * 0.9 + centerDash * 0.75 + fill + tip * 0.85;
        vec3 col = mix(uColor, vec3(1.1, 0.35, 0.42), clamp(uProgress * 0.65, 0.0, 0.72));
        gl_FragColor = vec4(col * 1.18, clamp(alpha, 0.0, 0.92));
      }
    `,
  });
}

function buildSharedEnemyGeometries(): SharedEnemyGeometries {
  // 1. Iron Juggernaut (Colosso Blindado): broad 2.5m silhouette + tiered pauldrons + gorget + horned helm
  const juggArmorEntries: MergeGeometryEntry[] = [
    // Heavy greaves & armored boots
    { geometry: new THREE.CylinderGeometry(0.22, 0.27, 0.95, 8), matrix: makeBoxMatrix(-0.34, 0.48, 0) },
    { geometry: new THREE.CylinderGeometry(0.22, 0.27, 0.95, 8), matrix: makeBoxMatrix(0.34, 0.48, 0) },
    { geometry: new THREE.BoxGeometry(0.32, 0.14, 0.46), matrix: makeBoxMatrix(-0.34, 0.07, 0.08) },
    { geometry: new THREE.BoxGeometry(0.32, 0.14, 0.46), matrix: makeBoxMatrix(0.34, 0.07, 0.08) },
    // Broad armored torso, waist belt ring & collar gorget
    { geometry: new THREE.CylinderGeometry(0.68, 0.52, 1.05, 10), matrix: makeBoxMatrix(0, 1.42, 0) },
    { geometry: new THREE.TorusGeometry(0.54, 0.065, 6, 16), matrix: makeBoxMatrix(0, 0.96, 0, Math.PI * 0.5, 0, 0) },
    { geometry: new THREE.TorusGeometry(0.34, 0.06, 6, 14), matrix: makeBoxMatrix(0, 1.98, 0, Math.PI * 0.5, 0, 0) },
    // Massive 2-tier layered sode pauldrons
    { geometry: new THREE.BoxGeometry(0.58, 0.26, 0.68), matrix: makeBoxMatrix(-0.84, 1.96, 0, 0, 0, 0.18) },
    { geometry: new THREE.BoxGeometry(0.62, 0.24, 0.72), matrix: makeBoxMatrix(-0.90, 1.72, 0, 0, 0, 0.24) },
    { geometry: new THREE.BoxGeometry(0.58, 0.26, 0.68), matrix: makeBoxMatrix(0.84, 1.96, 0, 0, 0, -0.18) },
    { geometry: new THREE.BoxGeometry(0.62, 0.24, 0.72), matrix: makeBoxMatrix(0.90, 1.72, 0, 0, 0, -0.24) },
    // Left & right armored gauntlets
    { geometry: new THREE.CylinderGeometry(0.18, 0.2, 0.78, 8), matrix: makeBoxMatrix(-0.88, 1.28, 0.14, 0.25, 0, 0.08) },
    { geometry: new THREE.CylinderGeometry(0.18, 0.2, 0.78, 8), matrix: makeBoxMatrix(0.88, 1.28, 0.14, 0.25, 0, -0.08) },
    // Horned iron kabuto helm + shikoro neck flair
    { geometry: new THREE.CylinderGeometry(0.30, 0.35, 0.44, 10), matrix: makeBoxMatrix(0, 2.22, 0.04) },
    { geometry: new THREE.CylinderGeometry(0.36, 0.48, 0.24, 10, 1, true, Math.PI * 0.3, Math.PI * 1.4), matrix: makeBoxMatrix(0, 2.02, -0.02) },
    { geometry: new THREE.ConeGeometry(0.085, 0.52, 6), matrix: makeBoxMatrix(-0.34, 2.50, 0.04, 0, 0, 0.48) },
    { geometry: new THREE.ConeGeometry(0.085, 0.52, 6), matrix: makeBoxMatrix(0.34, 2.50, 0.04, 0, 0, -0.48) },
  ];
  const juggernautArmor = mergeNormalizedGeometries(juggArmorEntries, true);

  // Juggernaut glowing crimson chest core + front battle tabard/banner
  const juggCrimsonEntries: MergeGeometryEntry[] = [
    { geometry: new THREE.OctahedronGeometry(0.24, 0), matrix: makeBoxMatrix(0, 1.56, 0.54, 0, 0, Math.PI * 0.25, 1.05, 1.15, 0.55) },
    { geometry: new THREE.BoxGeometry(0.46, 0.88, 0.08), matrix: makeBoxMatrix(0, 0.78, 0.52, -0.08, 0, 0) },
    { geometry: new THREE.BoxGeometry(0.32, 0.12, 0.14), matrix: makeBoxMatrix(0, 2.22, 0.32) },
  ];
  const juggernautCrimson = mergeNormalizedGeometries(juggCrimsonEntries, true);

  // Juggernaut oversized iron cleaver / greataxe
  const juggCleaverEntries: MergeGeometryEntry[] = [
    { geometry: new THREE.CylinderGeometry(0.055, 0.065, 2.15, 6), matrix: makeBoxMatrix(0, 0.45, 0.22, 0.18, 0, 0) },
    { geometry: new THREE.BoxGeometry(0.11, 0.92, 0.48), matrix: makeBoxMatrix(0, 1.18, 0.48, 0.18, 0, 0) },
    { geometry: new THREE.ConeGeometry(0.24, 0.48, 4), matrix: makeBoxMatrix(0, 1.68, 0.52, 0.28, 0, 0) },
  ];
  const juggernautCleaver = mergeNormalizedGeometries(juggCleaverEntries, true);

  // 2. Void Channeler (Conjurador Espectral): slender floating dark-robed caster + layered mantle + hood
  const chanRobeEntries: MergeGeometryEntry[] = [
    // Tapered floating lower mantle (hovers above ground)
    { geometry: new THREE.CylinderGeometry(0.26, 0.56, 1.25, 12), matrix: makeBoxMatrix(0, 0.95, 0) },
    // Slender upper torso, waist sash & draped shoulder mantle
    { geometry: new THREE.CylinderGeometry(0.24, 0.28, 0.68, 10), matrix: makeBoxMatrix(0, 1.68, 0) },
    { geometry: new THREE.TorusGeometry(0.27, 0.038, 6, 14), matrix: makeBoxMatrix(0, 1.38, 0, Math.PI * 0.5, 0, 0) },
    { geometry: new THREE.CylinderGeometry(0.18, 0.42, 0.32, 10), matrix: makeBoxMatrix(0, 1.94, 0) },
    { geometry: new THREE.ConeGeometry(0.29, 0.60, 9), matrix: makeBoxMatrix(0, 2.24, -0.02, -0.1, 0, 0) },
    // Raised conjuring wide-sleeved arms
    { geometry: new THREE.CylinderGeometry(0.075, 0.115, 0.68, 7), matrix: makeBoxMatrix(-0.36, 1.88, 0.22, -0.78, 0, 0.48) },
    { geometry: new THREE.CylinderGeometry(0.075, 0.115, 0.68, 7), matrix: makeBoxMatrix(0.36, 1.88, 0.22, -0.78, 0, -0.48) },
  ];
  const channelerRobe = mergeNormalizedGeometries(chanRobeEntries, true);
  const channelerSigilOuter = new THREE.TorusGeometry(0.74, 0.045, 6, 6);
  const channelerSigilInner = new THREE.TorusGeometry(0.48, 0.036, 6, 4);

  // 3. Shadow Stalker (Batedor Sombrio): agile lean dark-iron warrior + swept scarf + curved guards & katana
  const stalkerArmorEntries: MergeGeometryEntry[] = [
    { geometry: new THREE.CylinderGeometry(0.11, 0.13, 0.84, 7), matrix: makeBoxMatrix(-0.17, 0.42, 0.04, 0.12, 0, 0) },
    { geometry: new THREE.CylinderGeometry(0.11, 0.13, 0.84, 7), matrix: makeBoxMatrix(0.17, 0.42, -0.04, -0.12, 0, 0) },
    { geometry: new THREE.CylinderGeometry(0.26, 0.20, 0.72, 8), matrix: makeBoxMatrix(0, 1.15, 0.04, 0.14, 0, 0) },
    // Swept shoulder cowl, tiered shoulder guards & twin scarf tails
    { geometry: new THREE.BoxGeometry(0.74, 0.18, 0.34), matrix: makeBoxMatrix(0, 1.48, 0.04, 0.12, 0, 0) },
    { geometry: new THREE.BoxGeometry(0.22, 0.22, 0.30), matrix: makeBoxMatrix(-0.38, 1.40, 0.04, 0.10, 0, 0.24) },
    { geometry: new THREE.BoxGeometry(0.22, 0.22, 0.30), matrix: makeBoxMatrix(0.38, 1.40, 0.04, 0.10, 0, -0.24) },
    { geometry: new THREE.BoxGeometry(0.16, 0.62, 0.06), matrix: makeBoxMatrix(0.09, 1.24, -0.28, 0.56, 0.18, 0) },
    { geometry: new THREE.BoxGeometry(0.13, 0.48, 0.05), matrix: makeBoxMatrix(-0.08, 1.28, -0.25, 0.46, -0.16, 0) },
    // Sleek stealth helmet & menpo jaw mask
    { geometry: new THREE.SphereGeometry(0.21, 9, 7), matrix: makeBoxMatrix(0, 1.72, 0.08) },
    { geometry: new THREE.BoxGeometry(0.22, 0.14, 0.18), matrix: makeBoxMatrix(0, 1.62, 0.18, 0.14, 0, 0) },
  ];
  const stalkerArmor = mergeNormalizedGeometries(stalkerArmorEntries, true);

  const stalkerCyanTrim = mergeNormalizedGeometries(
    [
      // Glowing cyan visor slit
      { geometry: new THREE.BoxGeometry(0.32, 0.065, 0.16), matrix: makeBoxMatrix(0, 1.73, 0.22) },
      // Glowing cyan chest slash crest
      { geometry: new THREE.BoxGeometry(0.26, 0.055, 0.06), matrix: makeBoxMatrix(0, 1.24, 0.24, 0, 0, 0.42) },
    ],
    true
  );

  const stalkerBlade = mergeNormalizedGeometries(
    [
      { geometry: new THREE.CylinderGeometry(0.028, 0.032, 0.32, 5), matrix: makeBoxMatrix(0, 0, 0) },
      { geometry: new THREE.CylinderGeometry(0.065, 0.065, 0.018, 10), matrix: makeBoxMatrix(0, 0.16, 0.02, Math.PI * 0.5, 0, 0) },
      { geometry: new THREE.BoxGeometry(0.035, 0.06, 1.22), matrix: makeBoxMatrix(0, 0.02, 0.74) },
    ],
    true
  );

  const hpBg = new THREE.PlaneGeometry(1.16, 0.11);
  const hpFill = new THREE.PlaneGeometry(1.1, 0.07);
  hpFill.translate(0.55, 0, 0); // Anchor left edge for clean scale.x = hpRatio

  const telegraphDisc = new THREE.PlaneGeometry(2.0, 2.0, 1, 1);
  telegraphDisc.rotateX(-Math.PI * 0.5);

  const telegraphStrip = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
  telegraphStrip.rotateX(-Math.PI * 0.5);
  telegraphStrip.translate(0, 0, 0.5); // Extends along +Z from origin

  const projectileOrb = new THREE.OctahedronGeometry(0.26, 0);
  const projectileRing = new THREE.TorusGeometry(0.4, 0.035, 5, 6);
  const dissolveQuad = new THREE.PlaneGeometry(0.34, 0.34);
  const bloodQuad = new THREE.PlaneGeometry(0.58, 0.58);
  bloodQuad.rotateX(-Math.PI * 0.5);

  return {
    juggernautArmor,
    juggernautCrimson,
    juggernautCleaver,
    channelerRobe,
    channelerSigilOuter,
    channelerSigilInner,
    stalkerArmor,
    stalkerCyanTrim,
    stalkerBlade,
    hpBg,
    hpFill,
    telegraphDisc,
    telegraphStrip,
    projectileOrb,
    projectileRing,
    dissolveQuad,
    bloodQuad,
  };
}

export interface EnemySystemOptions {
  atlas: GlyphAtlasGenerator;
  spellAtlas: GlyphAtlasGenerator;
  lightRegistry: SceneLightRegistry;
  groundHeightSampler: (x: number, z: number) => number;
  pbrTextures?: ProceduralTextureLibrary;
  eventBus?: EventBus<KurojiEventMap>;
  maxActiveEnemies?: number;
}

/**
 * Pooled Three.js visual renderer & chunk-encounter manager for Kuroji's 3 ASCII enemy archetypes:
 * 1. Iron Juggernaut (`iron_juggernaut`) — 2.5m armored colossus + crimson core/banner + cleaver + red-gold slam circle
 * 2. Void Channeler (`void_channeler`) — floating dark-robed caster + orbiting violet sigils + violet circle & homing orbs
 * 3. Shadow Stalker (`shadow_stalker`) — agile dark-iron assassin + cyan visor/blade + crisp dashed lunge line
 *
 * Strictly zero per-frame geometry/material/DOM allocations.
 */
export class EnemySystem {
  public readonly group = new THREE.Group();
  public readonly combat: CombatSystem;

  private readonly groundSampler: (x: number, z: number) => number;
  private readonly eventBus?: EventBus<KurojiEventMap>;
  private readonly geometries: SharedEnemyGeometries;
  private readonly slots: EnemyVisualSlot[] = [];

  private readonly hpBgMat: THREE.MeshBasicMaterial;
  private readonly hpFillMat: THREE.MeshBasicMaterial;
  private readonly projectileMat: THREE.MeshBasicMaterial;
  private readonly projectileGroups: THREE.Group[] = [];
  private readonly projectileTrailMesh: THREE.InstancedMesh;
  private readonly projectileTrailMat: THREE.ShaderMaterial;

  private readonly dissolveMesh: THREE.InstancedMesh;
  private readonly dissolveMat: THREE.ShaderMaterial;
  private readonly dissolveGlyphAttr: THREE.InstancedBufferAttribute;
  private readonly dissolveAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly dissolveParticles: DissolveParticle[];

  // Pooled ground ASCII blood splatter decals ('@' and '0' in crimson 0xd91424, zero-GC)
  private readonly bloodAtlas: GlyphAtlasGenerator;
  private readonly bloodMesh: THREE.InstancedMesh;
  private readonly bloodMat: THREE.ShaderMaterial;
  private readonly bloodGlyphAttr: THREE.InstancedBufferAttribute;
  private readonly bloodAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly bloodDecals: BloodDecalSlot[];
  private nextBloodSlot = 0;
  private activeBloodCount = 0;
  private bloodNeedsUpload = false;

  private lastPublishedBloodDecals = -1;
  private lastStatsActiveEnemies = -1;
  private lastStatsDefeatedEnemies = -1;
  private lastStatsActiveTelegraphs = -1;
  private lastStatsInCombat = false;
  private disposed = false;

  constructor(options: EnemySystemOptions) {
    this.group.name = 'EnemySystemGroup';
    this.groundSampler = options.groundHeightSampler;
    this.eventBus = options.eventBus;
    this.combat = new CombatSystem(options.maxActiveEnemies ?? MAX_ACTIVE_ENEMIES);
    this.geometries = buildSharedEnemyGeometries();

    this.hpBgMat = new THREE.MeshBasicMaterial({
      color: 0x05090e,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.hpFillMat = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      side: THREE.DoubleSide,
      depthTest: false,
      toneMapped: false,
    });

    // Build pre-allocated visual slots (one per pooled EnemyRuntimeState, zero runtime allocation!)
    for (let i = 0; i < this.combat.enemies.length; i++) {
      const slot = this.createEnemyVisualSlot(
        options.atlas,
        options.lightRegistry,
        options.pbrTextures
      );
      slot.root.visible = false;
      slot.telegraphCircleMesh.visible = false;
      slot.telegraphLineMesh.visible = false;
      this.group.add(slot.root, slot.telegraphCircleMesh, slot.telegraphLineMesh);
      this.slots.push(slot);
    }

    // Pre-allocated Void Channeler homing projectiles + ASCII trail InstancedMesh
    this.projectileMat = new THREE.MeshBasicMaterial({
      color: 0xd8b4fe,
      toneMapped: false,
    });
    for (let i = 0; i < MAX_VOID_PROJECTILES; i++) {
      const pg = new THREE.Group();
      const orb = new THREE.Mesh(this.geometries.projectileOrb, this.projectileMat);
      const ring = new THREE.Mesh(this.geometries.projectileRing, this.projectileMat);
      pg.add(orb, ring);
      pg.visible = false;
      this.group.add(pg);
      this.projectileGroups.push(pg);
    }

    // Pooled instanced ASCII glyph quad shader (shared by dissolve bursts & projectile trails)
    const makeGlyphParticleShader = (atlas: GlyphAtlasGenerator): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uAtlas: { value: atlas.surfaceTexture },
          uGlyphCount: { value: atlas.glyphCount },
        },
        vertexShader: /* glsl */ `
          attribute float aGlyphIndex;
          attribute float aAlpha;
          varying vec2 vUv;
          varying float vGlyph;
          varying float vAlpha;
          varying vec3 vColor;
          void main() {
            vUv = uv;
            vGlyph = aGlyphIndex;
            vAlpha = aAlpha;
            #ifdef USE_INSTANCING_COLOR
              vColor = instanceColor;
            #else
              vColor = vec3(1.0);
            #endif
            vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform sampler2D uAtlas;
          uniform float uGlyphCount;
          varying vec2 vUv;
          varying float vGlyph;
          varying float vAlpha;
          varying vec3 vColor;
          void main() {
            if (vAlpha <= 0.01) discard;
            vec2 uv = vec2((floor(vGlyph) + mix(0.08, 0.92, vUv.x)) / max(uGlyphCount, 1.0), mix(0.08, 0.92, vUv.y));
            float mask = smoothstep(0.32, 0.62, texture2D(uAtlas, uv).r);
            float a = mask * vAlpha;
            if (a < 0.03) discard;
            gl_FragColor = vec4(vColor * 1.25, a);
          }
        `,
      });

    this.dissolveMat = makeGlyphParticleShader(options.spellAtlas);
    this.dissolveMesh = new THREE.InstancedMesh(
      this.geometries.dissolveQuad,
      this.dissolveMat,
      DISSOLVE_PARTICLE_POOL
    );
    this.dissolveMesh.frustumCulled = false;
    const dGlyphs = new Float32Array(DISSOLVE_PARTICLE_POOL);
    const dAlphas = new Float32Array(DISSOLVE_PARTICLE_POOL);
    this.dissolveGlyphAttr = new THREE.InstancedBufferAttribute(dGlyphs, 1);
    this.dissolveAlphaAttr = new THREE.InstancedBufferAttribute(dAlphas, 1);
    this.dissolveMesh.geometry.setAttribute('aGlyphIndex', this.dissolveGlyphAttr);
    this.dissolveMesh.geometry.setAttribute('aAlpha', this.dissolveAlphaAttr);
    for (let i = 0; i < DISSOLVE_PARTICLE_POOL; i++) {
      _mat4.makeScale(0, 0, 0);
      this.dissolveMesh.setMatrixAt(i, _mat4);
      _tmpColor.setRGB(1, 0.6, 0.3);
      this.dissolveMesh.setColorAt(i, _tmpColor);
    }
    this.dissolveMesh.instanceMatrix.needsUpdate = true;
    if (this.dissolveMesh.instanceColor) this.dissolveMesh.instanceColor.needsUpdate = true;
    this.group.add(this.dissolveMesh);

    this.dissolveParticles = Array.from({ length: DISSOLVE_PARTICLE_POOL }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0.55,
      scale: 0.35,
      glyphIndex: 2,
      r: 1,
      g: 0.5,
      b: 0.25,
    }));

    const trailCount = MAX_VOID_PROJECTILES * PROJECTILE_TRAIL_SEGMENTS;
    this.projectileTrailMat = makeGlyphParticleShader(options.spellAtlas);
    const trailGeo = this.geometries.dissolveQuad.clone();
    const tGlyphs = new Float32Array(trailCount);
    const tAlphas = new Float32Array(trailCount);
    for (let i = 0; i < trailCount; i++) {
      tGlyphs[i] = 4 + (i % 4);
      tAlphas[i] = 0;
    }
    trailGeo.setAttribute('aGlyphIndex', new THREE.InstancedBufferAttribute(tGlyphs, 1));
    trailGeo.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(tAlphas, 1));
    this.projectileTrailMesh = new THREE.InstancedMesh(trailGeo, this.projectileTrailMat, trailCount);
    this.projectileTrailMesh.frustumCulled = false;
    for (let i = 0; i < trailCount; i++) {
      _mat4.makeScale(0, 0, 0);
      this.projectileTrailMesh.setMatrixAt(i, _mat4);
      _tmpColor.setHex(0xc084fc);
      this.projectileTrailMesh.setColorAt(i, _tmpColor);
    }
    this.projectileTrailMesh.instanceMatrix.needsUpdate = true;
    if (this.projectileTrailMesh.instanceColor) this.projectileTrailMesh.instanceColor.needsUpdate = true;
    this.group.add(this.projectileTrailMesh);

    // Pooled 64-quad ASCII ground blood decals ('@' and '0' in crimson 0xd91424, Vídeo 2 00:08-00:14)
    this.bloodAtlas = new GlyphAtlasGenerator({
      ramp: ' @0',
      glyphWidth: 48,
      glyphHeight: 64,
      fontWeight: 800,
    });
    this.bloodMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      toneMapped: false,
      uniforms: {
        uAtlas: { value: this.bloodAtlas.surfaceTexture },
        uGlyphCount: { value: 3.0 },
        uBloodColor: { value: new THREE.Color(0xd91424) },
      },
      vertexShader: /* glsl */ `
        attribute float aGlyphIndex;
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vGlyph;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vUv = uv;
          vGlyph = aGlyphIndex;
          vAlpha = aAlpha;
          #ifdef USE_INSTANCING_COLOR
            vColor = instanceColor;
          #else
            vColor = vec3(1.0);
          #endif
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D uAtlas;
        uniform float uGlyphCount;
        uniform vec3 uBloodColor;
        varying vec2 vUv;
        varying float vGlyph;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          if (vAlpha <= 0.01) discard;
          if (vUv.x < 0.06 || vUv.x > 0.94 || vUv.y < 0.05 || vUv.y > 0.95) discard;
          vec2 inset = (vUv - vec2(0.06, 0.05)) / vec2(0.88, 0.90);
          vec2 uv = vec2((floor(vGlyph + 0.5) + mix(0.06, 0.94, inset.x)) / max(uGlyphCount, 1.0), mix(0.06, 0.94, inset.y));
          float mask = smoothstep(0.24, 0.58, texture2D(uAtlas, uv).r);
          float a = mask * vAlpha;
          if (a < 0.03) discard;
          vec3 col = uBloodColor * vColor * 1.28;
          gl_FragColor = vec4(col, clamp(a, 0.0, 0.96));
        }
      `,
    });
    this.bloodMesh = new THREE.InstancedMesh(
      this.geometries.bloodQuad,
      this.bloodMat,
      BLOOD_DECAL_POOL
    );
    this.bloodMesh.frustumCulled = false;
    this.bloodMesh.visible = false;
    this.bloodMesh.renderOrder = 3;
    this.bloodMesh.userData.skipNormalPass = true;
    this.bloodMesh.userData.skipWaterReflection = true;

    this.bloodGlyphAttr = new THREE.InstancedBufferAttribute(new Float32Array(BLOOD_DECAL_POOL), 1);
    this.bloodAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(BLOOD_DECAL_POOL), 1);
    this.bloodMesh.geometry.setAttribute('aGlyphIndex', this.bloodGlyphAttr);
    this.bloodMesh.geometry.setAttribute('aAlpha', this.bloodAlphaAttr);
    for (let i = 0; i < BLOOD_DECAL_POOL; i++) {
      _mat4.makeScale(0, 0, 0);
      this.bloodMesh.setMatrixAt(i, _mat4);
      _tmpColor.setRGB(1.0, 1.0, 1.0);
      this.bloodMesh.setColorAt(i, _tmpColor);
    }
    this.bloodMesh.instanceMatrix.needsUpdate = true;
    if (this.bloodMesh.instanceColor) this.bloodMesh.instanceColor.needsUpdate = true;
    this.group.add(this.bloodMesh);

    this.bloodDecals = Array.from({ length: BLOOD_DECAL_POOL }, () => ({
      active: false,
      x: 0,
      y: -100,
      z: 0,
      rotY: 0,
      scale: 1,
      age: 0,
      maxLife: BLOOD_DECAL_LIFETIME,
      glyphIndex: 1,
      shade: 1,
    }));
  }

  private createEnemyVisualSlot(
    atlas: GlyphAtlasGenerator,
    lightRegistry: SceneLightRegistry,
    pbrTextures?: ProceduralTextureLibrary
  ): EnemyVisualSlot {
    const root = new THREE.Group();
    const materials: AsciiSurfaceMaterial[] = [];
    const makeMat = (
      preset: keyof typeof import('../graphics/AsciiSurfaceMaterial').ASCII_SURFACE_PRESETS,
      pbrSet?: ProceduralPbrTextureSet,
      normalScale = 1.05
    ) => {
      const m = new AsciiSurfaceMaterial({
        atlas,
        lightRegistry,
        preset,
        pbrSet,
        normalScale,
        surfaceRole: 'character',
      });
      materials.push(m);
      return m;
    };

    const armorPbr = pbrTextures?.samuraiArmorPlates;
    const clothPbr = pbrTextures?.wovenHakamaCloth;

    // Archetype 1: Iron Juggernaut
    const juggGroup = new THREE.Group();
    const juggIronMat = makeMat('enemyJuggernautIron', armorPbr, 1.15);
    const juggCrimsonMat = makeMat('enemyCrimsonCore', armorPbr, 1.05);
    juggGroup.add(new THREE.Mesh(this.geometries.juggernautArmor, juggIronMat));
    juggGroup.add(new THREE.Mesh(this.geometries.juggernautCrimson, juggCrimsonMat));
    const juggernautWeaponPivot = new THREE.Group();
    juggernautWeaponPivot.position.set(0.86, 1.38, 0.2);
    juggernautWeaponPivot.add(new THREE.Mesh(this.geometries.juggernautCleaver, juggIronMat));
    juggGroup.add(juggernautWeaponPivot);
    root.add(juggGroup);

    // Archetype 2: Void Channeler
    const chanGroup = new THREE.Group();
    const chanRobeMat = makeMat('enemyVoidRobe', clothPbr, 1.15);
    const chanSigilMat = makeMat('enemyVoidSigil', armorPbr, 0.65);
    chanGroup.add(new THREE.Mesh(this.geometries.channelerRobe, chanRobeMat));
    const channelerSigilOuter = new THREE.Mesh(this.geometries.channelerSigilOuter, chanSigilMat);
    channelerSigilOuter.position.set(0, 1.55, 0);
    const channelerSigilInner = new THREE.Mesh(this.geometries.channelerSigilInner, chanSigilMat);
    channelerSigilInner.position.set(0, 1.55, 0);
    chanGroup.add(channelerSigilOuter, channelerSigilInner);
    root.add(chanGroup);

    // Archetype 3: Shadow Stalker
    const stalkGroup = new THREE.Group();
    const stalkIronMat = makeMat('enemyShadowIron', armorPbr, 1.12);
    const stalkCyanMat = makeMat('enemyCyanEdge', armorPbr, 0.65);
    stalkGroup.add(new THREE.Mesh(this.geometries.stalkerArmor, stalkIronMat));
    stalkGroup.add(new THREE.Mesh(this.geometries.stalkerCyanTrim, stalkCyanMat));
    const stalkerBladePivot = new THREE.Group();
    stalkerBladePivot.position.set(0.36, 1.08, 0.12);
    stalkerBladePivot.add(new THREE.Mesh(this.geometries.stalkerBlade, stalkCyanMat));
    stalkGroup.add(stalkerBladePivot);
    root.add(stalkGroup);

    // Diegetic overhead crisp HP bar (visible when damaged or telegraphing)
    const hpBarGroup = new THREE.Group();
    const hpBgMesh = new THREE.Mesh(this.geometries.hpBg, this.hpBgMat);
    const hpFillMesh = new THREE.Mesh(this.geometries.hpFill, this.hpFillMat);
    hpFillMesh.position.set(-0.55, 0, 0.004);
    hpBarGroup.add(hpBgMesh, hpFillMesh);
    hpBarGroup.visible = false;
    root.add(hpBarGroup);

    // Ground telegraph circle + lunge strip
    const telegraphCircleMat = createDashedCircleTelegraphMaterial();
    const telegraphCircleMesh = new THREE.Mesh(this.geometries.telegraphDisc, telegraphCircleMat);
    telegraphCircleMesh.renderOrder = 4;
    telegraphCircleMesh.userData.skipWaterReflection = true;

    const telegraphLineMat = createDashedLineTelegraphMaterial();
    const telegraphLineMesh = new THREE.Mesh(this.geometries.telegraphStrip, telegraphLineMat);
    telegraphLineMesh.renderOrder = 4;
    telegraphLineMesh.userData.skipWaterReflection = true;

    return {
      root,
      archetypeGroups: {
        iron_juggernaut: juggGroup,
        void_channeler: chanGroup,
        shadow_stalker: stalkGroup,
      },
      materials,
      juggernautWeaponPivot,
      channelerSigilOuter,
      channelerSigilInner,
      stalkerBladePivot,
      hpBarGroup,
      hpFillMesh,
      telegraphCircleMesh,
      telegraphCircleMat,
      telegraphLineMesh,
      telegraphLineMat,
      asciiConvertProgress: 1.0,
      asciiConvertSpeed: 1.0 / TO_ASCII_WAVE_DURATION,
      lastObservedHp: -1,
    };
  }

  /**
   * Spawns enemies in Open World ruins, watchtower outposts, and distant wilderness chunks
   * while keeping friendly villages & shrines peaceful.
   */
  public onChunkLoaded(
    chunkKey: string,
    chunkX: number,
    chunkZ: number,
    biome: BiomeId,
    structureArchetype: StructureArchetypeId | null,
    structureCenter?: { x: number; z: number }
  ): void {
    if (this.disposed) return;
    // Keep starter chunk (0,0) and friendly villages/shrines free of hostile camps
    if (Math.abs(chunkX) <= 0 && Math.abs(chunkZ) <= 0) return;
    if (
      structureArchetype === 'hamlet_village' ||
      structureArchetype === 'grand_pagoda_shrine' ||
      structureArchetype === 'forest_hermit_hut' ||
      structureArchetype === 'river_crossing'
    ) {
      return;
    }
    if (this.combat.getActiveEnemyCount() >= MAX_ACTIVE_ENEMIES - 1) return;

    const r = hash2i(chunkX, chunkZ, 419);
    const isHostileLandmark =
      structureArchetype === 'ancient_ruins' || structureArchetype === 'watchtower_outpost';

    if (!isHostileLandmark && r > 0.38) return;

    const baseX = structureCenter ? structureCenter.x + 5.0 : chunkX * 48 + (r - 0.5) * 18;
    const baseZ = structureCenter ? structureCenter.z + 5.0 : chunkZ * 48 + (hash2i(chunkX, chunkZ, 733) - 0.5) * 18;
    const baseY = this.groundSampler(baseX, baseZ);
    // Avoid spawning deep underwater
    if (baseY < -0.25) return;

    if (structureArchetype === 'ancient_ruins') {
      this.combat.spawnEnemy('void_channeler', baseX, baseZ, { y: baseY, chunkKey });
      this.combat.spawnEnemy('shadow_stalker', baseX + 3.0, baseZ - 2.2, {
        y: this.groundSampler(baseX + 3.0, baseZ - 2.2),
        chunkKey,
      });
    } else if (structureArchetype === 'watchtower_outpost') {
      this.combat.spawnEnemy('iron_juggernaut', baseX, baseZ, { y: baseY, chunkKey });
      this.combat.spawnEnemy('shadow_stalker', baseX - 2.8, baseZ + 2.4, {
        y: this.groundSampler(baseX - 2.8, baseZ + 2.4),
        chunkKey,
      });
    } else if (biome === 'highland_cliffs') {
      this.combat.spawnEnemy('iron_juggernaut', baseX, baseZ, { y: baseY, chunkKey });
    } else if (biome === 'shadow_forest') {
      this.combat.spawnEnemy('shadow_stalker', baseX, baseZ, { y: baseY, chunkKey });
      if (this.combat.getActiveEnemyCount() < MAX_ACTIVE_ENEMIES) {
        this.combat.spawnEnemy('shadow_stalker', baseX + 2.6, baseZ + 2.0, {
          y: this.groundSampler(baseX + 2.6, baseZ + 2.0),
          chunkKey,
        });
      }
    } else {
      this.combat.spawnEnemy('void_channeler', baseX, baseZ, { y: baseY, chunkKey });
    }
  }

  public onChunkUnloaded(chunkKey: string): void {
    this.combat.despawnByChunk(chunkKey);
  }

  public spawnTestWave(centerX: number, centerZ: number, facingYaw: number): EnemyRuntimeState[] {
    const spawned = this.combat.spawnTestWave(centerX, centerZ, facingYaw, this.groundSampler);
    for (let i = 0; i < spawned.length; i++) {
      const slot = this.slots[spawned[i].poolIndex];
      if (slot) {
        slot.asciiConvertProgress = 0.0;
        slot.asciiConvertSpeed = 1.0 / TO_ASCII_WAVE_DURATION;
      }
    }
    this.emitStatsIfChanged(true);
    return spawned;
  }

  /**
   * Triggers a "To ASCII" spatial conversion wave (`uAsciiConvert: 0.0 -> 1.0`) across a specific
   * enemy slot or all active enemies.
   */
  public triggerToAsciiWave(slotIndex?: number, duration = TO_ASCII_WAVE_DURATION): void {
    const speed = 1.0 / Math.max(0.15, duration);
    if (typeof slotIndex === 'number') {
      const slot = this.slots[slotIndex];
      if (slot) {
        slot.asciiConvertProgress = 0.0;
        slot.asciiConvertSpeed = speed;
      }
      return;
    }
    for (let i = 0; i < this.slots.length; i++) {
      if (this.combat.enemies[i]?.active) {
        this.slots[i].asciiConvertProgress = 0.0;
        this.slots[i].asciiConvertSpeed = speed;
      }
    }
  }

  /**
   * Emits pooled ground-lying crimson ASCII blood splatter decals (`@` and `0` in `0xd91424`)
   * at `y = groundY + 0.03` that persist and slowly fade after ~14s (zero-GC).
   */
  public spawnBloodSplatter(x: number, z: number, count = 4): void {
    if (this.disposed) return;
    for (let i = 0; i < count; i++) {
      const slotIdx = this.nextBloodSlot;
      this.nextBloodSlot = (this.nextBloodSlot + 1) % BLOOD_DECAL_POOL;
      const d = this.bloodDecals[slotIdx];

      const angle = ((slotIdx * 2.39996) + i * 1.17) % (Math.PI * 2);
      const radius = 0.22 + ((slotIdx * 37 + i * 53) % 100) * 0.0145;
      const bx = x + Math.cos(angle) * radius;
      const bz = z + Math.sin(angle) * radius;
      const by = this.groundSampler(bx, bz) + 0.085;

      d.active = true;
      d.x = bx;
      d.y = by;
      d.z = bz;
      d.rotY = ((slotIdx * 71 + i * 19) % 360) * (Math.PI / 180);
      d.scale = 0.62 + ((slotIdx * 29 + i * 13) % 100) * 0.0068;
      d.age = 0;
      d.maxLife = BLOOD_DECAL_LIFETIME + ((slotIdx % 5) - 2) * 0.5;
      // 1 = '@', 2 = '0' in ' @0' strip atlas
      d.glyphIndex = (slotIdx + i) % 2 === 0 ? 1 : 2;
      d.shade = 0.84 + ((slotIdx * 17) % 100) * 0.0028;

      _dummy.position.set(d.x, d.y, d.z);
      _dummy.rotation.set(0, d.rotY, 0);
      _dummy.scale.setScalar(d.scale);
      _dummy.updateMatrix();
      this.bloodMesh.setMatrixAt(slotIdx, _dummy.matrix);
      this.bloodGlyphAttr.setX(slotIdx, d.glyphIndex);
      this.bloodAlphaAttr.setX(slotIdx, 0.94);
      _tmpColor.setRGB(d.shade, d.shade * 0.92, d.shade * 0.95);
      this.bloodMesh.setColorAt(slotIdx, _tmpColor);
    }
    this.bloodMesh.visible = true;
    this.bloodNeedsUpload = true;
  }

  public getActiveBloodCount(): number {
    return this.activeBloodCount;
  }

  public handlePlayerSpellCast(payload: SpellCastPayload, callbacks?: CombatCallbacks): number {
    return this.combat.handlePlayerSpellCast(payload, this.wrapCallbacks(callbacks));
  }

  public spawnDissolveBurst(x: number, y: number, z: number, colorHex: number, count = 22): void {
    _tmpColor.setHex(colorHex);
    let spawned = 0;
    for (let i = 0; i < this.dissolveParticles.length && spawned < count; i++) {
      const p = this.dissolveParticles[i];
      if (p.active) continue;
      const angle = (spawned / Math.max(1, count)) * Math.PI * 2 + (i % 5) * 0.27;
      const radial = 0.25 + ((spawned * 37) % 100) * 0.008;
      p.active = true;
      p.x = x + Math.cos(angle) * radial;
      p.y = y + 0.35 + ((spawned * 53) % 100) * 0.017;
      p.z = z + Math.sin(angle) * radial;
      p.vx = Math.cos(angle) * (0.9 + (spawned % 4) * 0.45);
      p.vy = 2.6 + (spawned % 5) * 0.72;
      p.vz = Math.sin(angle) * (0.9 + (spawned % 3) * 0.45);
      p.life = 0;
      p.maxLife = 0.45 + (spawned % 4) * 0.1;
      p.scale = 0.32 + (spawned % 3) * 0.1;
      p.glyphIndex = 2 + (spawned % 6);
      p.r = _tmpColor.r;
      p.g = _tmpColor.g;
      p.b = _tmpColor.b;
      spawned++;
    }
  }

  private wrapCallbacks(callbacks?: CombatCallbacks): CombatCallbacks {
    return {
      onEnemyHit: (ev) => {
        this.spawnBloodSplatter(ev.x, ev.z, ev.heavy ? 5 : 3);
        const slot = this.slots[ev.enemy.poolIndex];
        if (slot) {
          slot.lastObservedHp = ev.enemy.hp;
        }
        callbacks?.onEnemyHit?.(ev);
      },
      onEnemyKilled: (enemy, totalDefeated) => {
        const spec = ENEMY_ARCHETYPE_SPECS[enemy.archetype];
        this.spawnBloodSplatter(enemy.x, enemy.z, 8);
        this.triggerToAsciiWave(enemy.poolIndex, 0.45);
        if (this.slots[enemy.poolIndex]) {
          this.slots[enemy.poolIndex].lastObservedHp = 0;
        }
        this.spawnDissolveBurst(enemy.x, enemy.y, enemy.z, spec.accentColorHex, 24);
        this.eventBus?.emit('combat:enemyKilled', {
          archetype: enemy.archetype,
          x: enemy.x,
          y: enemy.y,
          z: enemy.z,
          totalDefeated,
        });
        callbacks?.onEnemyKilled?.(enemy, totalDefeated);
      },
      onEnemyAttackExecute: (enemy) => {
        callbacks?.onEnemyAttackExecute?.(enemy);
      },
      onPlayerHit: (ev) => {
        callbacks?.onPlayerHit?.(ev);
      },
      onFloatingText: (x, y, z, text, kind) => {
        this.eventBus?.emit('combat:floatingText', {
          worldX: x,
          worldY: y,
          worldZ: z,
          text,
          kind,
        });
        callbacks?.onFloatingText?.(x, y, z, text, kind);
      },
      onHitstopTriggered: (duration, shakeIntensity) => {
        callbacks?.onHitstopTriggered?.(duration, shakeIntensity);
      },
    };
  }

  public update(
    dt: number,
    elapsedTime: number,
    camera: THREE.Camera,
    player: CombatPlayerContext,
    callbacks?: CombatCallbacks
  ): Readonly<CombatStepResult> {
    const res = this.combat.step(dt, player, this.groundSampler, this.wrapCallbacks(callbacks));

    // Sync enemy visual slots, hit-flash, dissolve, animations, HP bars & ground telegraphs
    for (let i = 0; i < this.combat.enemies.length; i++) {
      const e = this.combat.enemies[i];
      const slot = this.slots[i];

      if (!e.active) {
        slot.root.visible = false;
        slot.telegraphCircleMesh.visible = false;
        slot.telegraphLineMesh.visible = false;
        slot.lastObservedHp = -1;
        continue;
      }

      // Catch direct damage applied outside player callbacks (e.g. Crimson Allies)
      if (slot.lastObservedHp >= 0 && e.hp < slot.lastObservedHp) {
        const killed = e.hp <= 0;
        this.spawnBloodSplatter(e.x, e.z, killed ? 8 : 4);
        if (killed) {
          this.triggerToAsciiWave(i, 0.45);
        }
      }
      slot.lastObservedHp = e.hp;

      const spec = ENEMY_ARCHETYPE_SPECS[e.archetype];
      slot.root.visible = true;

      // Subtle floating levitation for Void Channeler, grounded stance for others
      const hoverY =
        e.archetype === 'void_channeler'
          ? 0.24 + Math.sin(elapsedTime * 2.8 + e.animPhase) * 0.14
          : Math.abs(Math.sin(e.animPhase)) * (e.state === 'approach' || e.state === 'flank' ? 0.06 : 0.015);
      const staggerJitter = e.state === 'stagger' ? Math.sin(elapsedTime * 55.0) * 0.09 : 0;

      slot.root.position.set(e.x + staggerJitter, e.y + hoverY, e.z);
      slot.root.rotation.y = e.yaw;
      const dissolveScale = e.state === 'dissolving' ? 1.0 - e.dissolveProgress * 0.18 : 1.0;
      slot.root.scale.setScalar(dissolveScale);

      // Show only the matching archetype sub-group
      slot.archetypeGroups.iron_juggernaut.visible = e.archetype === 'iron_juggernaut';
      slot.archetypeGroups.void_channeler.visible = e.archetype === 'void_channeler';
      slot.archetypeGroups.shadow_stalker.visible = e.archetype === 'shadow_stalker';

      // Per-archetype combat pose animations
      if (e.archetype === 'iron_juggernaut') {
        if (e.state === 'telegraph') {
          slot.juggernautWeaponPivot.rotation.x = -0.35 - e.telegraphProgress * 1.45;
        } else if (e.state === 'attack') {
          slot.juggernautWeaponPivot.rotation.x = 1.15;
        } else {
          slot.juggernautWeaponPivot.rotation.x = Math.sin(e.animPhase * 0.7) * 0.14;
        }
      } else if (e.archetype === 'void_channeler') {
        const spinSpeed = e.state === 'telegraph' ? 4.8 : 1.5;
        slot.channelerSigilOuter.rotation.y = elapsedTime * spinSpeed + e.poolIndex;
        slot.channelerSigilOuter.rotation.x = 0.45 + Math.sin(elapsedTime * 1.8 + e.poolIndex) * 0.25;
        slot.channelerSigilInner.rotation.y = -elapsedTime * (spinSpeed * 1.4);
        slot.channelerSigilInner.rotation.z = elapsedTime * 1.1;
      } else {
        if (e.state === 'telegraph') {
          slot.stalkerBladePivot.rotation.y = -0.75;
          slot.stalkerBladePivot.rotation.x = -0.35;
        } else if (e.state === 'attack') {
          slot.stalkerBladePivot.rotation.y = 0.65;
          slot.stalkerBladePivot.rotation.x = 0.25;
        } else {
          slot.stalkerBladePivot.rotation.y = Math.sin(e.animPhase) * 0.18;
          slot.stalkerBladePivot.rotation.x = 0;
        }
      }

      // Hit-flash (crisp glowing ASCII flash for 0.11s) + 0.5s character-cell dissolve + To-ASCII sweep
      const flashRatio = e.hitFlashTimer > 0 ? e.hitFlashTimer / ENEMY_HIT_FLASH_DURATION : 0;
      const dissolve = e.state === 'dissolving' ? e.dissolveProgress : 0;
      if (slot.asciiConvertProgress < 1.0) {
        slot.asciiConvertProgress = Math.min(1.0, slot.asciiConvertProgress + dt * slot.asciiConvertSpeed);
      }
      for (let m = 0; m < slot.materials.length; m++) {
        slot.materials[m].setHitFlash(flashRatio, 0xfff1c9);
        slot.materials[m].setDissolve(dissolve);
        slot.materials[m].setAsciiConvert(slot.asciiConvertProgress);
      }

      // Diegetic enemy HP bar billboarding camera
      const showHp = e.state !== 'dissolving' && (e.hp < e.maxHp || e.state !== 'idle');
      slot.hpBarGroup.visible = showHp;
      if (showHp) {
        slot.hpBarGroup.position.set(0, spec.height + 0.32, 0);
        slot.hpBarGroup.quaternion.copy(camera.quaternion);
        slot.hpFillMesh.scale.x = Math.max(0.001, e.hp / Math.max(1, e.maxHp));
      }

      // Ground telegraphs (circle for Juggernaut/Channeler, dashed strip for Shadow Stalker)
      if (e.telegraphKind === 'circle') {
        const ty = this.groundSampler(e.telegraphX, e.telegraphZ) + 0.08;
        slot.telegraphCircleMesh.visible = true;
        slot.telegraphLineMesh.visible = false;
        slot.telegraphCircleMesh.position.set(e.telegraphX, ty, e.telegraphZ);
        slot.telegraphCircleMesh.scale.set(e.telegraphRadius, 1, e.telegraphRadius);
        slot.telegraphCircleMat.uniforms.uTime.value = elapsedTime;
        slot.telegraphCircleMat.uniforms.uProgress.value = e.telegraphProgress;
        (slot.telegraphCircleMat.uniforms.uColor.value as THREE.Color).setHex(e.telegraphColorHex);
      } else if (e.telegraphKind === 'line') {
        const ty = this.groundSampler(e.telegraphX, e.telegraphZ) + 0.09;
        slot.telegraphLineMesh.visible = true;
        slot.telegraphCircleMesh.visible = false;
        slot.telegraphLineMesh.position.set(e.telegraphX, ty, e.telegraphZ);
        slot.telegraphLineMesh.rotation.y = e.telegraphYaw;
        slot.telegraphLineMesh.scale.set(e.telegraphWidth, 1, e.telegraphLength);
        slot.telegraphLineMat.uniforms.uTime.value = elapsedTime;
        slot.telegraphLineMat.uniforms.uProgress.value = e.telegraphProgress;
        (slot.telegraphLineMat.uniforms.uColor.value as THREE.Color).setHex(e.telegraphColorHex);
      } else {
        slot.telegraphCircleMesh.visible = false;
        slot.telegraphLineMesh.visible = false;
      }
    }

    // Sync Void Channeler homing projectiles + ASCII character trails
    const trailAlphaAttr = this.projectileTrailMesh.geometry.getAttribute(
      'aAlpha'
    ) as THREE.InstancedBufferAttribute;
    let trailIdx = 0;
    for (let i = 0; i < this.combat.projectiles.length; i++) {
      const p = this.combat.projectiles[i];
      const pg = this.projectileGroups[i];
      if (!p.active) {
        pg.visible = false;
        for (let s = 0; s < PROJECTILE_TRAIL_SEGMENTS; s++) {
          _mat4.makeScale(0, 0, 0);
          this.projectileTrailMesh.setMatrixAt(trailIdx, _mat4);
          trailAlphaAttr.setX(trailIdx, 0);
          trailIdx++;
        }
        continue;
      }
      pg.visible = true;
      pg.position.set(p.x, p.y, p.z);
      pg.rotation.y = elapsedTime * 6.0;
      pg.rotation.x = elapsedTime * 4.2;

      const spd = Math.hypot(p.vx, p.vz) || 1;
      const backX = -p.vx / spd;
      const backZ = -p.vz / spd;
      for (let s = 0; s < PROJECTILE_TRAIL_SEGMENTS; s++) {
        const offset = (s + 1) * 0.42;
        const sc = 0.34 - s * 0.055;
        _dummy.position.set(p.x + backX * offset, p.y, p.z + backZ * offset);
        _dummy.quaternion.copy(camera.quaternion);
        _dummy.scale.setScalar(sc);
        _dummy.updateMatrix();
        this.projectileTrailMesh.setMatrixAt(trailIdx, _dummy.matrix);
        trailAlphaAttr.setX(trailIdx, 0.85 - s * 0.19);
        trailIdx++;
      }
    }
    this.projectileTrailMesh.instanceMatrix.needsUpdate = true;
    trailAlphaAttr.needsUpdate = true;

    // Step & render pooled ascending ASCII dissolve glyph particles (# @ % 0)
    const particleDt = Math.max(0, Math.min(dt, 0.05));
    let anyDissolveActive = false;
    for (let i = 0; i < this.dissolveParticles.length; i++) {
      const p = this.dissolveParticles[i];
      if (!p.active) {
        this.dissolveAlphaAttr.setX(i, 0);
        continue;
      }
      p.life += particleDt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _mat4.makeScale(0, 0, 0);
        this.dissolveMesh.setMatrixAt(i, _mat4);
        this.dissolveAlphaAttr.setX(i, 0);
        continue;
      }
      anyDissolveActive = true;
      p.x += p.vx * particleDt;
      p.y += p.vy * particleDt;
      p.z += p.vz * particleDt;
      p.vx *= Math.exp(-2.8 * particleDt);
      p.vz *= Math.exp(-2.8 * particleDt);

      const t = p.life / p.maxLife;
      const alpha = (1.0 - t) * (1.0 - t * 0.35);
      _q.copy(camera.quaternion);
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.quaternion.copy(_q);
      _dummy.scale.setScalar(p.scale * (1.0 + t * 0.45));
      _dummy.updateMatrix();
      this.dissolveMesh.setMatrixAt(i, _dummy.matrix);
      this.dissolveGlyphAttr.setX(i, p.glyphIndex);
      this.dissolveAlphaAttr.setX(i, alpha);
      _tmpColor.setRGB(p.r, p.g, p.b);
      this.dissolveMesh.setColorAt(i, _tmpColor);
    }
    if (anyDissolveActive || this.dissolveAlphaAttr.needsUpdate) {
      this.dissolveMesh.instanceMatrix.needsUpdate = true;
      this.dissolveGlyphAttr.needsUpdate = true;
      this.dissolveAlphaAttr.needsUpdate = true;
      if (this.dissolveMesh.instanceColor) this.dissolveMesh.instanceColor.needsUpdate = true;
    }

    // Step pooled ground ASCII blood splatter decals ('@' and '0' fading slowly after ~14s, zero-GC)
    let aliveBlood = 0;
    let bloodChanged = this.bloodNeedsUpload;
    for (let i = 0; i < BLOOD_DECAL_POOL; i++) {
      const d = this.bloodDecals[i];
      if (!d.active) continue;
      d.age += particleDt;
      if (d.age >= d.maxLife) {
        d.active = false;
        _mat4.makeScale(0, 0, 0);
        this.bloodMesh.setMatrixAt(i, _mat4);
        this.bloodAlphaAttr.setX(i, 0);
        bloodChanged = true;
        continue;
      }
      aliveBlood++;
      const fadeSpan = Math.max(0.5, d.maxLife - BLOOD_DECAL_FADE_START);
      const alpha =
        d.age <= BLOOD_DECAL_FADE_START
          ? 0.94
          : 0.94 * Math.max(0, 1.0 - (d.age - BLOOD_DECAL_FADE_START) / fadeSpan);
      if (d.age > BLOOD_DECAL_FADE_START) {
        this.bloodAlphaAttr.setX(i, alpha);
        bloodChanged = true;
      }
    }
    this.activeBloodCount = aliveBlood;
    if (bloodChanged) {
      this.bloodNeedsUpload = false;
      this.bloodMesh.instanceMatrix.needsUpdate = true;
      this.bloodGlyphAttr.needsUpdate = true;
      this.bloodAlphaAttr.needsUpdate = true;
      if (this.bloodMesh.instanceColor) this.bloodMesh.instanceColor.needsUpdate = true;
      this.bloodMesh.visible = aliveBlood > 0;
    }
    if (typeof document !== 'undefined' && aliveBlood !== this.lastPublishedBloodDecals) {
      this.lastPublishedBloodDecals = aliveBlood;
      document.body.dataset.bloodDecals = String(aliveBlood);
    }

    this.emitStatsIfChanged(false);
    void _up;
    void ENEMY_DISSOLVE_DURATION;
    return res;
  }

  private emitStatsIfChanged(force: boolean): void {
    const activeEnemies = this.combat.getActiveEnemyCount();
    const defeatedEnemies = this.combat.getDefeatedCount();
    const activeTelegraphs = this.combat.getActiveTelegraphCount();
    const inCombat = this.combat.getAliveEnemyCount() > 0;
    if (
      !force &&
      activeEnemies === this.lastStatsActiveEnemies &&
      defeatedEnemies === this.lastStatsDefeatedEnemies &&
      activeTelegraphs === this.lastStatsActiveTelegraphs &&
      inCombat === this.lastStatsInCombat
    ) {
      return;
    }
    this.lastStatsActiveEnemies = activeEnemies;
    this.lastStatsDefeatedEnemies = defeatedEnemies;
    this.lastStatsActiveTelegraphs = activeTelegraphs;
    this.lastStatsInCombat = inCombat;
    this.eventBus?.emit('combat:statsChanged', {
      activeEnemies,
      defeatedEnemies,
      inCombat,
      activeTelegraphs,
    });
  }

  public setWireframe(wireframe: boolean): void {
    for (let i = 0; i < this.slots.length; i++) {
      const mats = this.slots[i].materials;
      for (let m = 0; m < mats.length; m++) {
        mats[m].wireframe = wireframe;
      }
      this.slots[i].telegraphCircleMat.wireframe = wireframe;
      this.slots[i].telegraphLineMat.wireframe = wireframe;
    }
    this.projectileMat.wireframe = wireframe;
    this.bloodMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.combat.clearAll();

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      for (let m = 0; m < slot.materials.length; m++) {
        slot.materials[m].dispose();
      }
      slot.telegraphCircleMat.dispose();
      slot.telegraphLineMat.dispose();
    }
    this.slots.length = 0;

    this.hpBgMat.dispose();
    this.hpFillMat.dispose();
    this.projectileMat.dispose();
    this.projectileTrailMesh.geometry.dispose();
    this.projectileTrailMat.dispose();
    this.dissolveMat.dispose();
    this.bloodMesh.dispose();
    this.bloodMat.dispose();
    this.bloodAtlas.dispose();

    const geoValues = Object.values(this.geometries) as THREE.BufferGeometry[];
    for (let i = 0; i < geoValues.length; i++) {
      geoValues[i].dispose();
    }
    this.group.clear();
  }
}
