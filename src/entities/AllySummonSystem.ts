import * as THREE from 'three';
import type { CombatCallbacks } from '../combat/CombatSystem';
import type { EventBus, KurojiEventMap, SpellCastPayload } from '../core/EventBus';
import type { AsciiSpellVfx } from '../graphics/AsciiSpellVfx';
import { AsciiSurfaceMaterial, SceneLightRegistry } from '../graphics/AsciiSurfaceMaterial';
import { GlyphAtlasGenerator } from '../graphics/GlyphAtlasGenerator';
import type { ProceduralTextureLibrary } from '../graphics/ProceduralTextureLibrary';
import type { EnemySystem } from './EnemySystem';

const ALLY_POOL_SIZE = 2;
const ALLY_LIFETIME_SEC = 12.0;
const ALLY_SPAWN_DISSOLVE_SEC = 0.35;
const ALLY_DESPAWN_DISSOLVE_SEC = 0.6;
const ALLY_SEARCH_RADIUS = 20.0;
const ALLY_RUN_SPEED = 6.9;
const ALLY_ESCORT_SPEED = 7.4;
const ALLY_ATTACK_RANGE = 2.35;
const ALLY_ATTACK_DURATION = 0.34;
const ALLY_ATTACK_COOLDOWN = 0.82;
const ALLY_SLASH_DAMAGE = 24;
const ALLY_SLASH_KNOCKBACK = 3.4;

const DISSOLVE_PARTICLE_POOL = 76;

const DISSOLVE_PARTICLE_VERT = /* glsl */ `
  attribute float aGlyphIdx;
  attribute float aAlpha;
  attribute vec3 aColor;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vGlyphIdx = aGlyphIdx;
    vAlpha = aAlpha;
    vColor = aColor;

    // Camera-facing billboard extracted directly from instanceMatrix + viewMatrix (zero-GC)
    vec3 worldCenter = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    float sx = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));
    float sy = length(vec3(instanceMatrix[1][0], instanceMatrix[1][1], instanceMatrix[1][2]));

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = worldCenter + camRight * (position.x * sx) + camUp * (position.y * sy);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const DISSOLVE_PARTICLE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uAtlas;
  uniform float uGlyphCount;

  varying vec2 vUv;
  varying float vGlyphIdx;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    if (vAlpha <= 0.01) discard;
    if (vUv.x < 0.06 || vUv.x > 0.94 || vUv.y < 0.05 || vUv.y > 0.95) discard;
    vec2 insetUv = (vUv - vec2(0.06, 0.05)) / vec2(0.88, 0.90);
    float u = (clamp(floor(vGlyphIdx + 0.5), 0.0, uGlyphCount - 1.0) + clamp(insetUv.x, 0.02, 0.98)) / uGlyphCount;
    float v = clamp(insetUv.y, 0.02, 0.98);
    float mask = smoothstep(0.24, 0.60, texture2D(uAtlas, vec2(u, v)).r);
    float alpha = mask * vAlpha;
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(vColor, clamp(alpha, 0.0, 0.96));
  }
`;

const ALLY_SLASH_ARC_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ALLY_SLASH_ARC_FRAG = /* glsl */ `
  precision highp float;
  uniform float uStrength;
  varying vec2 vUv;
  void main() {
    if (uStrength <= 0.01) discard;
    float radial = abs(vUv.y - 0.5) * 2.0;
    float edgeFade = smoothstep(0.0, 0.2, vUv.x) * (1.0 - smoothstep(0.75, 1.0, vUv.x));
    float core = exp(-pow(radial / 0.22, 2.0));
    float halo = exp(-pow(radial / 0.62, 2.0));
    vec3 col = mix(vec3(1.52, 0.24, 0.68), vec3(1.85, 0.88, 0.45), core);
    float alpha = max(core, halo * 0.72) * edgeFade * uStrength;
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  }
`;

export interface AllySummonSystemOptions {
  scene: THREE.Scene;
  lightRegistry: SceneLightRegistry;
  heroAtlas: GlyphAtlasGenerator;
  pbrTextures?: ProceduralTextureLibrary;
  groundHeightSampler?: (x: number, z: number) => number;
  spellVfx?: AsciiSpellVfx;
  enemySystem?: EnemySystem;
  combatCallbacks?: CombatCallbacks;
  eventBus?: EventBus<KurojiEventMap>;
  onAllySlashSfx?: () => void;
  isSoftwareGl?: boolean;
}

interface AllyRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  slashArcMesh: THREE.Mesh;
  slashArcMat: THREE.ShaderMaterial;
  crimsonMat: AsciiSurfaceMaterial;
  ironMat: AsciiSurfaceMaterial;
  bladeMat: THREE.MeshBasicMaterial;
  crestMat: THREE.MeshBasicMaterial;
}

interface AllySlot {
  index: number;
  active: boolean;
  age: number;
  lifetime: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  spawnDirX: number;
  spawnDirZ: number;
  runCycle: number;
  attackTimer: number;
  attackCooldown: number;
  damageAppliedInSwing: boolean;
  dissolveEmitAccum: number;
  targetEnemySlot: number;
  rig: AllyRig;
}

interface DissolveParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  scale: number;
  glyphIdx: number;
  r: number;
  g: number;
  b: number;
}

function normalizeAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

const _particleMat4 = new THREE.Matrix4();

/**
 * Zero-GC Autonomous Crimson Allies Summon System (Vídeo 7):
 * - Pre-allocates a pool of 2 articulated crimson-lacquer & dark-iron ASCII samurai warriors
 *   wielding emissive rose-pink/orange katanas.
 * - Spawn: emerge from `AsciiSpellVfx.castCrimsonPortal(...)` in front of the player while
 *   `uDissolve` animates `1.0 -> 0.0` over `0.35s`.
 * - Autonomous AI (~12s): hunt the nearest active enemy in `EnemySystem`, sprint & slash with real
 *   combat damage via `EnemySystem.handlePlayerSpellCast`, or flank behind the player's shoulders
 *   in escort formation when no threats are nearby.
 * - Disintegration (final `0.6s`): animate `uDissolve` `0.0 -> 1.0` and release a rising cloud of
 *   glowing red/pink ASCII characters (`0`, `@`, `#`, `o`) via a single-draw-call `InstancedMesh`.
 */
export class AllySummonSystem {
  public readonly group = new THREE.Group();

  private readonly lightRegistry: SceneLightRegistry;
  private readonly groundHeightSampler?: (x: number, z: number) => number;
  private readonly spellVfx?: AsciiSpellVfx;
  private readonly enemySystem?: EnemySystem;
  private readonly combatCallbacks?: CombatCallbacks;
  private readonly eventBus?: EventBus<KurojiEventMap>;
  private readonly onAllySlashSfx?: () => void;

  private readonly allies: AllySlot[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];

  // Single-draw-call disintegration particle pool (' 0@#o')
  private readonly dissolveAtlas: GlyphAtlasGenerator;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particleMat: THREE.ShaderMaterial;
  private readonly particles: DissolveParticle[] = [];
  private readonly particleGlyphAttr: THREE.InstancedBufferAttribute;
  private readonly particleAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly particleColorAttr: THREE.InstancedBufferAttribute;
  private nextParticleSlot = 0;
  private activeParticleCount = 0;

  // Dynamic pink-crimson aura point light tracking summoned allies
  private readonly allyLightPos = new THREE.Vector3(0, -100, 0);
  private readonly allyThreeLight: THREE.PointLight;
  private readonly isSoftwareGl: boolean;

  // Pre-allocated scratch payloads (zero-GC)
  private readonly scratchPortalPos = { x: 0, y: 0, z: 0 };
  private readonly scratchSlashPayload: SpellCastPayload = {
    type: 'sword_slash',
    origin: { x: 0, y: 0, z: 0 },
    target: { x: 0, y: 0, z: 0 },
    direction: { x: 0, z: 1 },
    radius: 2.55,
    damage: ALLY_SLASH_DAMAGE,
    knockback: ALLY_SLASH_KNOCKBACK,
    comboStep: 2,
  };

  private disposed = false;

  constructor(options: AllySummonSystemOptions) {
    this.lightRegistry = options.lightRegistry;
    this.groundHeightSampler = options.groundHeightSampler;
    this.spellVfx = options.spellVfx;
    this.enemySystem = options.enemySystem;
    this.combatCallbacks = options.combatCallbacks;
    this.eventBus = options.eventBus;
    this.onAllySlashSfx = options.onAllySlashSfx;
    this.isSoftwareGl = options.isSoftwareGl ?? false;

    this.group.name = 'AllySummonSystem';
    this.group.userData.skipWaterReflection = true;

    // Shared geometries for the 2 crimson samurai rigs
    const sharedGeos = this.createSharedSamuraiGeometries();

    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      const rig = this.createAllyRig(i, sharedGeos, options.heroAtlas, options.pbrTextures);
      rig.root.visible = false;
      this.group.add(rig.root);

      this.allies.push({
        index: i,
        active: false,
        age: 0,
        lifetime: ALLY_LIFETIME_SEC,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vz: 0,
        yaw: 0,
        spawnDirX: 0,
        spawnDirZ: 1,
        runCycle: i * Math.PI,
        attackTimer: 0,
        attackCooldown: 0,
        damageAppliedInSwing: false,
        dissolveEmitAccum: 0,
        targetEnemySlot: -1,
        rig,
      });
    }

    // Dynamic rose-crimson point light shared by active allies
    this.allyThreeLight = new THREE.PointLight(0xff427a, 0, 10.5, 1.55);
    options.scene.add(this.allyThreeLight);
    this.lightRegistry.registerPointLight({
      id: 'crimsonAllyLight',
      position: this.allyLightPos,
      color: 0xff427a,
      intensity: 0,
      distance: 10.0,
      decay: 1.55,
    });

    // Dedicated compact 5-glyph strip atlas (' 0@#o') for Video 7 disintegration cloud
    this.dissolveAtlas = new GlyphAtlasGenerator({
      ramp: ' 0@#o',
      glyphWidth: 48,
      glyphHeight: 64,
      fontWeight: 700,
    });

    const pQuad = this.trackGeo(new THREE.PlaneGeometry(0.30, 0.36, 1, 1));
    this.particleGlyphAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(DISSOLVE_PARTICLE_POOL),
      1
    );
    this.particleAlphaAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(DISSOLVE_PARTICLE_POOL),
      1
    );
    this.particleColorAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(DISSOLVE_PARTICLE_POOL * 3),
      3
    );
    pQuad.setAttribute('aGlyphIdx', this.particleGlyphAttr);
    pQuad.setAttribute('aAlpha', this.particleAlphaAttr);
    pQuad.setAttribute('aColor', this.particleColorAttr);

    this.particleMat = new THREE.ShaderMaterial({
      vertexShader: DISSOLVE_PARTICLE_VERT,
      fragmentShader: DISSOLVE_PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uAtlas: { value: this.dissolveAtlas.surfaceTexture },
        uGlyphCount: { value: 5.0 },
      },
    });
    this.disposableMaterials.push(this.particleMat);

    this.particleMesh = new THREE.InstancedMesh(pQuad, this.particleMat, DISSOLVE_PARTICLE_POOL);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.visible = false;
    this.particleMesh.userData.skipNormalPass = true;
    this.particleMesh.userData.skipWaterReflection = true;
    this.particleMesh.renderOrder = 8;

    for (let i = 0; i < DISSOLVE_PARTICLE_POOL; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.75,
        scale: 0.7,
        glyphIdx: 1,
        r: 1.55,
        g: 0.24,
        b: 0.48,
      });
      _particleMat4.makeScale(0.0001, 0.0001, 0.0001);
      this.particleMesh.setMatrixAt(i, _particleMat4);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.particleMesh);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private createSharedSamuraiGeometries() {
    const cuirass = this.trackGeo(new THREE.BoxGeometry(0.56, 0.62, 0.36));
    const chestPlate = this.trackGeo(new THREE.BoxGeometry(0.60, 0.34, 0.40));
    const waistObi = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.28, 0.20, 8));
    const kusazuriSkirt = this.trackGeo(new THREE.CylinderGeometry(0.28, 0.46, 0.46, 8, 1, true));
    const headBase = this.trackGeo(new THREE.SphereGeometry(0.18, 10, 8));
    const kabutoDome = this.trackGeo(new THREE.SphereGeometry(0.22, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56));
    const kabutoBrim = this.trackGeo(new THREE.CylinderGeometry(0.22, 0.31, 0.14, 10, 1, true));
    const kuwagataHorn = this.trackGeo(new THREE.BoxGeometry(0.05, 0.26, 0.03));
    const pauldron = this.trackGeo(new THREE.BoxGeometry(0.24, 0.28, 0.28));
    const armLimb = this.trackGeo(new THREE.CylinderGeometry(0.075, 0.068, 0.56, 7));
    armLimb.translate(0, -0.26, 0);
    const legLimb = this.trackGeo(new THREE.CylinderGeometry(0.095, 0.078, 0.78, 7));
    legLimb.translate(0, -0.39, 0);
    const shinGuard = this.trackGeo(new THREE.BoxGeometry(0.14, 0.38, 0.16));
    shinGuard.translate(0, -0.56, 0.02);
    const hilt = this.trackGeo(new THREE.CylinderGeometry(0.024, 0.026, 0.28, 6));
    const guard = this.trackGeo(new THREE.CylinderGeometry(0.065, 0.065, 0.025, 8));
    const blade = this.trackGeo(new THREE.BoxGeometry(0.036, 1.18, 0.088));
    blade.translate(0, 0.64, 0);
    const slashArc = this.trackGeo(new THREE.RingGeometry(0.75, 2.05, 20, 1, -Math.PI * 0.42, Math.PI * 0.84));
    slashArc.rotateX(-Math.PI * 0.5);
    const shadowDisc = this.trackGeo(new THREE.CircleGeometry(0.62, 14));
    shadowDisc.rotateX(-Math.PI * 0.5);

    return {
      cuirass,
      chestPlate,
      waistObi,
      kusazuriSkirt,
      headBase,
      kabutoDome,
      kabutoBrim,
      kuwagataHorn,
      pauldron,
      armLimb,
      legLimb,
      shinGuard,
      hilt,
      guard,
      blade,
      slashArc,
      shadowDisc,
    };
  }

  private createAllyRig(
    index: number,
    geos: ReturnType<AllySummonSystem['createSharedSamuraiGeometries']>,
    heroAtlas: GlyphAtlasGenerator,
    pbrTextures?: ProceduralTextureLibrary
  ): AllyRig {
    const crimsonMat = new AsciiSurfaceMaterial({
      lightRegistry: this.lightRegistry,
      atlas: heroAtlas,
      preset: 'samuraiCrimsonLacquer',
      surfaceRole: 'character',
      pbrSet: pbrTextures?.samuraiArmorPlates,
      underlayColor: 0x3b0912,
      selfEmissive: 0.34,
    });
    const ironMat = new AsciiSurfaceMaterial({
      lightRegistry: this.lightRegistry,
      atlas: heroAtlas,
      preset: 'samuraiDarkIron',
      surfaceRole: 'character',
      pbrSet: pbrTextures?.samuraiArmorPlates,
      selfEmissive: 0.18,
    });
    // Alternate rose-pink & fiery orange-rose emissive blades for striking Video 7 silhouette readability
    const bladeColor = index === 0 ? 0xff4f9e : 0xff6d3b;
    const bladeMat = new THREE.MeshBasicMaterial({
      color: bladeColor,
      toneMapped: false,
    });
    const crestMat = new THREE.MeshBasicMaterial({
      color: index === 0 ? 0xff85c0 : 0xffaa66,
      toneMapped: false,
    });
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x050208,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });
    const slashArcMat = new THREE.ShaderMaterial({
      vertexShader: ALLY_SLASH_ARC_VERT,
      fragmentShader: ALLY_SLASH_ARC_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uStrength: { value: 0 },
      },
    });
    this.disposableMaterials.push(bladeMat, crestMat, shadowMat, slashArcMat);

    const root = new THREE.Group();
    root.name = `CrimsonAlly_${index}`;
    root.userData.skipWaterReflection = true;

    const shadow = new THREE.Mesh(geos.shadowDisc, shadowMat);
    shadow.position.y = 0.03;
    shadow.userData.skipNormalPass = true;
    root.add(shadow);

    const bodyPivot = new THREE.Group();
    bodyPivot.position.y = 0.78;
    root.add(bodyPivot);

    // Torso: dark-iron under-cuirass + vibrant crimson lacquer chestplate + kusazuri tassets
    const cuirass = new THREE.Mesh(geos.cuirass, ironMat);
    cuirass.position.y = 0.34;
    cuirass.castShadow = !this.isSoftwareGl;
    bodyPivot.add(cuirass);

    const chestPlate = new THREE.Mesh(geos.chestPlate, crimsonMat);
    chestPlate.position.set(0, 0.44, 0.02);
    chestPlate.castShadow = !this.isSoftwareGl;
    bodyPivot.add(chestPlate);

    const obi = new THREE.Mesh(geos.waistObi, ironMat);
    obi.position.y = 0.06;
    bodyPivot.add(obi);

    const kusazuri = new THREE.Mesh(geos.kusazuriSkirt, crimsonMat);
    kusazuri.position.y = -0.14;
    bodyPivot.add(kusazuri);

    // Head + Kabuto helmet + glowing kuwagata horns
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.78, 0);
    bodyPivot.add(headPivot);

    const headBase = new THREE.Mesh(geos.headBase, ironMat);
    headPivot.add(headBase);

    const kabutoDome = new THREE.Mesh(geos.kabutoDome, crimsonMat);
    kabutoDome.position.y = 0.04;
    headPivot.add(kabutoDome);

    const kabutoBrim = new THREE.Mesh(geos.kabutoBrim, ironMat);
    kabutoBrim.position.set(0, -0.02, -0.02);
    headPivot.add(kabutoBrim);

    const leftHorn = new THREE.Mesh(geos.kuwagataHorn, crestMat);
    leftHorn.position.set(-0.11, 0.22, 0.16);
    leftHorn.rotation.z = 0.42;
    headPivot.add(leftHorn);

    const rightHorn = new THREE.Mesh(geos.kuwagataHorn, crestMat);
    rightHorn.position.set(0.11, 0.22, 0.16);
    rightHorn.rotation.z = -0.42;
    headPivot.add(rightHorn);

    // Left arm + crimson sode pauldron
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.37, 0.56, 0);
    bodyPivot.add(leftArmPivot);

    const leftPauldron = new THREE.Mesh(geos.pauldron, crimsonMat);
    leftPauldron.position.set(-0.04, -0.02, 0);
    leftPauldron.rotation.z = 0.16;
    leftArmPivot.add(leftPauldron);

    const leftArmMesh = new THREE.Mesh(geos.armLimb, ironMat);
    leftArmPivot.add(leftArmMesh);

    // Right arm + crimson sode pauldron + emissive rose-orange katana
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.37, 0.56, 0);
    bodyPivot.add(rightArmPivot);

    const rightPauldron = new THREE.Mesh(geos.pauldron, crimsonMat);
    rightPauldron.position.set(0.04, -0.02, 0);
    rightPauldron.rotation.z = -0.16;
    rightArmPivot.add(rightPauldron);

    const rightArmMesh = new THREE.Mesh(geos.armLimb, ironMat);
    rightArmPivot.add(rightArmMesh);

    const swordGroup = new THREE.Group();
    swordGroup.position.set(0.02, -0.52, 0.08);
    swordGroup.rotation.x = Math.PI * 0.44;
    rightArmPivot.add(swordGroup);

    const hiltMesh = new THREE.Mesh(geos.hilt, ironMat);
    swordGroup.add(hiltMesh);

    const guardMesh = new THREE.Mesh(geos.guard, crimsonMat);
    guardMesh.position.y = 0.14;
    swordGroup.add(guardMesh);

    const bladeMesh = new THREE.Mesh(geos.blade, bladeMat);
    bladeMesh.position.y = 0.12;
    bladeMesh.userData.skipNormalPass = true;
    swordGroup.add(bladeMesh);

    // Legs
    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-0.15, 0.78, 0);
    root.add(leftLegPivot);
    leftLegPivot.add(new THREE.Mesh(geos.legLimb, ironMat));
    leftLegPivot.add(new THREE.Mesh(geos.shinGuard, crimsonMat));

    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(0.15, 0.78, 0);
    root.add(rightLegPivot);
    rightLegPivot.add(new THREE.Mesh(geos.legLimb, ironMat));
    rightLegPivot.add(new THREE.Mesh(geos.shinGuard, crimsonMat));

    // Local emissive slash arc VFX mesh (visible during sword swings)
    const slashArcMesh = new THREE.Mesh(geos.slashArc, slashArcMat);
    slashArcMesh.position.set(0, 1.12, 0.35);
    slashArcMesh.visible = false;
    slashArcMesh.userData.skipNormalPass = true;
    slashArcMesh.renderOrder = 7;
    root.add(slashArcMesh);

    return {
      root,
      bodyPivot,
      headPivot,
      leftArmPivot,
      rightArmPivot,
      leftLegPivot,
      rightLegPivot,
      slashArcMesh,
      slashArcMat,
      crimsonMat,
      ironMat,
      bladeMat,
      crestMat,
    };
  }

  /**
   * Opens the Crimson Portal ahead of the player and materializes 2 autonomous Crimson Samurai Allies.
   */
  public summon(origin: { x: number; y: number; z: number }, yaw: number): number {
    if (this.disposed) return 0;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);

    const portalX = origin.x + fx * 2.15;
    const portalZ = origin.z + fz * 2.15;
    const portalY = this.groundHeightSampler ? this.groundHeightSampler(portalX, portalZ) : origin.y;

    this.scratchPortalPos.x = portalX;
    this.scratchPortalPos.y = portalY;
    this.scratchPortalPos.z = portalZ;
    this.spellVfx?.castCrimsonPortal(this.scratchPortalPos, yaw);

    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      const ally = this.allies[i];
      const side = i === 0 ? -0.92 : 0.92;
      const sx = portalX + rx * side;
      const sz = portalZ + rz * side;
      const sy = this.groundHeightSampler ? this.groundHeightSampler(sx, sz) : portalY;

      ally.active = true;
      ally.age = 0;
      ally.lifetime = ALLY_LIFETIME_SEC;
      ally.x = sx;
      ally.y = sy;
      ally.z = sz;
      ally.vx = 0;
      ally.vz = 0;
      ally.yaw = yaw;
      ally.spawnDirX = fx;
      ally.spawnDirZ = fz;
      ally.runCycle = i * Math.PI;
      ally.attackTimer = 0;
      ally.attackCooldown = 0.25 + i * 0.14;
      ally.damageAppliedInSwing = false;
      ally.dissolveEmitAccum = 0;
      ally.targetEnemySlot = -1;

      ally.rig.root.position.set(sx, sy, sz);
      ally.rig.root.rotation.set(0, yaw, 0);
      ally.rig.root.visible = true;
      ally.rig.slashArcMesh.visible = false;
      ally.rig.slashArcMat.uniforms.uStrength.value = 0;
      ally.rig.crimsonMat.setDissolve(1.0);
      ally.rig.ironMat.setDissolve(1.0);

      this.emitDissolveParticles(sx, sy + 1.0, sz, 6, 0.85);
    }

    this.allyLightPos.set(portalX, portalY + 1.5, portalZ);
    this.allyThreeLight.position.copy(this.allyLightPos);
    this.allyThreeLight.intensity = this.isSoftwareGl ? 0 : 12.0;
    this.lightRegistry.updatePointLight('crimsonAllyLight', this.allyLightPos, 1.9);

    return ALLY_POOL_SIZE;
  }

  private emitDissolveParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    spreadRadius = 0.55
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.nextParticleSlot];
      this.nextParticleSlot = (this.nextParticleSlot + 1) % DISSOLVE_PARTICLE_POOL;

      const angle = Math.random() * Math.PI * 2;
      const r = Math.random() * spreadRadius;
      p.active = true;
      p.x = x + Math.cos(angle) * r;
      p.y = y + (Math.random() - 0.35) * 1.15;
      p.z = z + Math.sin(angle) * r;
      p.vx = (Math.random() - 0.5) * 0.85;
      p.vy = 1.35 + Math.random() * 1.95;
      p.vz = (Math.random() - 0.5) * 0.85;
      p.age = 0;
      p.life = 0.52 + Math.random() * 0.42;
      p.scale = 0.58 + Math.random() * 0.52;
      // Indices 1..4 in ' 0@#o' -> '0', '@', '#', 'o'
      p.glyphIdx = 1 + (i % 4);

      const roseTint = i % 3 === 0;
      const whiteCore = i % 5 === 0;
      p.r = whiteCore ? 1.72 : 1.62;
      p.g = whiteCore ? 0.92 : roseTint ? 0.32 : 0.14;
      p.b = whiteCore ? 1.18 : roseTint ? 0.68 : 0.28;
    }
    this.particleMesh.visible = true;
  }

  private findTargetEnemySlot(
    ally: AllySlot,
    playerPos: { x: number; y: number; z: number },
    preferredAvoidSlot: number
  ): number {
    if (!this.enemySystem) return -1;
    const enemies = this.enemySystem.combat.enemies;
    const maxDistSq = ALLY_SEARCH_RADIUS * ALLY_SEARCH_RADIUS;
    let bestSlot = -1;
    let bestScore = Infinity;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.active || e.state === 'dead' || e.state === 'dissolving' || e.hp <= 0) {
        continue;
      }
      const dxA = e.x - ally.x;
      const dzA = e.z - ally.z;
      const dSqA = dxA * dxA + dzA * dzA;
      const dxP = e.x - playerPos.x;
      const dzP = e.z - playerPos.z;
      const dSqP = dxP * dxP + dzP * dzP;
      if (dSqA > maxDistSq && dSqP > maxDistSq) continue;

      // Slight penalty if the other ally already targeted this enemy so the pair flanks cleanly
      const splitPenalty = i === preferredAvoidSlot ? 9.0 : 0.0;
      const score = dSqA + splitPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestSlot = i;
      }
    }
    return bestSlot;
  }

  private executeAllySlash(ally: AllySlot, targetX: number, targetY: number, targetZ: number): void {
    const fx = Math.sin(ally.yaw);
    const fz = Math.cos(ally.yaw);

    if (this.enemySystem) {
      const p = this.scratchSlashPayload;
      p.type = 'sword_slash';
      p.origin.x = ally.x;
      p.origin.y = ally.y;
      p.origin.z = ally.z;
      p.target.x = targetX;
      p.target.y = targetY;
      p.target.z = targetZ;
      p.direction.x = fx;
      p.direction.z = fz;
      p.radius = 2.65;
      p.damage = ALLY_SLASH_DAMAGE;
      p.knockback = ALLY_SLASH_KNOCKBACK;
      p.comboStep = ally.index === 0 ? 2 : 3;

      const hits = this.enemySystem.handlePlayerSpellCast(p, this.combatCallbacks);
      if (hits > 0 && this.eventBus) {
        this.eventBus.emit('combat:floatingText', {
          worldX: targetX,
          worldY: targetY + 2.1,
          worldZ: targetZ,
          text: `${ALLY_SLASH_DAMAGE}`,
          kind: 'heavy',
        });
      }
    }

    this.spellVfx?.spawnDirectionalSparks(
      ally.x + fx * 1.25,
      ally.y + 1.15,
      ally.z + fz * 1.25,
      ally.yaw,
      8,
      'magenta'
    );
    this.onAllySlashSfx?.();
  }

  public update(
    dt: number,
    elapsedTime: number,
    playerPos: { x: number; y: number; z: number },
    playerYaw: number
  ): void {
    if (this.disposed) return;
    const safeDt = Math.max(0.001, Math.min(dt, 0.05));

    let activeCount = 0;
    let avgX = 0;
    let avgY = 0;
    let avgZ = 0;
    let peakGlow = 0;

    const playerFx = Math.sin(playerYaw);
    const playerFz = Math.cos(playerYaw);
    const playerRx = Math.cos(playerYaw);
    const playerRz = -Math.sin(playerYaw);

    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      const ally = this.allies[i];
      if (!ally.active) continue;

      ally.age += safeDt;
      if (ally.age >= ally.lifetime) {
        this.emitDissolveParticles(ally.x, ally.y + 1.05, ally.z, 12, 0.55);
        ally.active = false;
        ally.rig.root.visible = false;
        ally.rig.slashArcMesh.visible = false;
        continue;
      }

      activeCount++;
      ally.attackCooldown = Math.max(0, ally.attackCooldown - safeDt);

      // Compute dissolve phase: spawn (0..0.35s) -> solid -> disintegration (final 0.6s)
      const timeRemaining = ally.lifetime - ally.age;
      let dissolve = 0.0;
      const isSpawning = ally.age < ALLY_SPAWN_DISSOLVE_SEC;
      const isDespawning = timeRemaining < ALLY_DESPAWN_DISSOLVE_SEC;

      if (isSpawning) {
        dissolve = Math.max(0, Math.min(1, 1.0 - ally.age / ALLY_SPAWN_DISSOLVE_SEC));
        // Step smoothly forward out of the waist-height crimson portal slit
        ally.x += ally.spawnDirX * 1.85 * safeDt;
        ally.z += ally.spawnDirZ * 1.85 * safeDt;
      } else if (isDespawning) {
        dissolve = Math.max(0, Math.min(1, 1.0 - timeRemaining / ALLY_DESPAWN_DISSOLVE_SEC));
        ally.dissolveEmitAccum += safeDt;
        if (ally.dissolveEmitAccum >= 0.055) {
          ally.dissolveEmitAccum = 0;
          this.emitDissolveParticles(ally.x, ally.y + 0.95, ally.z, 3, 0.45);
        }
      }

      ally.rig.crimsonMat.setDissolve(dissolve);
      ally.rig.ironMat.setDissolve(dissolve);

      let moveSpeed = 0;
      let targetYaw = ally.yaw;

      if (!isSpawning && !isDespawning) {
        const otherAllyTarget = this.allies[1 - i].active ? this.allies[1 - i].targetEnemySlot : -1;
        const enemyIdx = this.findTargetEnemySlot(ally, playerPos, otherAllyTarget);
        ally.targetEnemySlot = enemyIdx;

        if (enemyIdx >= 0 && this.enemySystem) {
          const enemy = this.enemySystem.combat.enemies[enemyIdx];
          const dx = enemy.x - ally.x;
          const dz = enemy.z - ally.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.01) {
            targetYaw = Math.atan2(dx, dz);
          }

          if (ally.attackTimer > 0) {
            // Mid-slash animation: lunge slightly forward and apply damage at strike apex
            ally.attackTimer = Math.max(0, ally.attackTimer - safeDt);
            const swingProgress = 1.0 - ally.attackTimer / ALLY_ATTACK_DURATION;
            if (!ally.damageAppliedInSwing && swingProgress >= 0.36) {
              ally.damageAppliedInSwing = true;
              this.executeAllySlash(ally, enemy.x, enemy.y, enemy.z);
            }
            if (dist > 1.35) {
              ally.x += (dx / dist) * 2.4 * safeDt;
              ally.z += (dz / dist) * 2.4 * safeDt;
              moveSpeed = 2.4;
            }
          } else if (dist > ALLY_ATTACK_RANGE) {
            // Sprint toward target enemy with slight lateral flank angle so allies don't overlap
            const flankAngle = ally.index === 0 ? 0.14 : -0.14;
            const ca = Math.cos(flankAngle);
            const sa = Math.sin(flankAngle);
            const dirX = (dx / dist) * ca - (dz / dist) * sa;
            const dirZ = (dx / dist) * sa + (dz / dist) * ca;
            ally.vx = dirX * ALLY_RUN_SPEED;
            ally.vz = dirZ * ALLY_RUN_SPEED;
            ally.x += ally.vx * safeDt;
            ally.z += ally.vz * safeDt;
            moveSpeed = ALLY_RUN_SPEED;
          } else if (ally.attackCooldown <= 0) {
            // Trigger autonomous katana slash
            ally.attackTimer = ALLY_ATTACK_DURATION;
            ally.attackCooldown = ALLY_ATTACK_COOLDOWN;
            ally.damageAppliedInSwing = false;
          }
        } else {
          // Escort formation behind player's left & right shoulders (Vídeo 7, 00:19-00:21)
          const shoulderSide = ally.index === 0 ? -1.32 : 1.32;
          const escortX = playerPos.x - playerFx * 1.48 + playerRx * shoulderSide;
          const escortZ = playerPos.z - playerFz * 1.48 + playerRz * shoulderSide;
          const dx = escortX - ally.x;
          const dz = escortZ - ally.z;
          const dist = Math.hypot(dx, dz);

          if (dist > 0.28) {
            const desiredSpeed = Math.min(ALLY_ESCORT_SPEED, Math.max(2.6, dist * 3.4));
            ally.vx = (dx / dist) * desiredSpeed;
            ally.vz = (dz / dist) * desiredSpeed;
            ally.x += ally.vx * safeDt;
            ally.z += ally.vz * safeDt;
            moveSpeed = desiredSpeed;
            targetYaw = dist > 1.0 ? Math.atan2(dx, dz) : playerYaw;
          } else {
            ally.vx = 0;
            ally.vz = 0;
            targetYaw = playerYaw;
          }
        }
      }

      // Smooth angular turn + ground height conformance
      const yawDiff = normalizeAngleDelta(targetYaw - ally.yaw);
      ally.yaw += yawDiff * Math.min(1.0, safeDt * 11.0);
      ally.y = this.groundHeightSampler ? this.groundHeightSampler(ally.x, ally.z) : playerPos.y;

      // Update articulated procedural samurai pose (sprint / idle guard / katana slash)
      const rig = ally.rig;
      rig.root.position.set(ally.x, ally.y, ally.z);
      rig.root.rotation.set(0, ally.yaw, 0);

      const moveRatio = Math.min(1.0, moveSpeed / ALLY_RUN_SPEED);
      if (moveRatio > 0.08) {
        ally.runCycle += safeDt * (7.5 + moveRatio * 5.2);
      }
      const stride = Math.sin(ally.runCycle) * 0.72 * moveRatio;
      const breath = Math.sin(elapsedTime * 3.2 + ally.index * 1.9) * 0.025;

      rig.leftLegPivot.rotation.x = stride;
      rig.rightLegPivot.rotation.x = -stride;
      rig.bodyPivot.position.y = 0.78 + Math.abs(Math.cos(ally.runCycle)) * 0.06 * moveRatio + breath;
      rig.bodyPivot.rotation.x = 0.08 + 0.16 * moveRatio;

      if (ally.attackTimer > 0) {
        const swingT = 1.0 - ally.attackTimer / ALLY_ATTACK_DURATION;
        const swingCurve = Math.sin(swingT * Math.PI);
        rig.bodyPivot.rotation.y = -0.65 + swingT * 1.45;
        rig.rightArmPivot.rotation.set(-1.35 + swingT * 2.15, 0.35 - swingT * 1.1, -0.35);
        rig.leftArmPivot.rotation.set(-0.45 + swingCurve * 0.4, 0, 0.25);

        rig.slashArcMesh.visible = true;
        rig.slashArcMesh.rotation.y = (swingT - 0.5) * 1.15;
        rig.slashArcMat.uniforms.uStrength.value = swingCurve * 0.95;
      } else {
        rig.bodyPivot.rotation.y = Math.sin(ally.runCycle) * 0.09 * moveRatio;
        rig.rightArmPivot.rotation.set(-0.38 - stride * 0.45, 0.12, -0.14);
        rig.leftArmPivot.rotation.set(stride * 0.55 - 0.12, 0, 0.12);
        rig.slashArcMesh.visible = false;
        rig.slashArcMat.uniforms.uStrength.value = 0;
      }

      avgX += ally.x;
      avgY += ally.y + 1.35;
      avgZ += ally.z;
      peakGlow = Math.max(peakGlow, 1.0 - dissolve * 0.65);
    }

    if (activeCount > 0) {
      const inv = 1 / activeCount;
      this.allyLightPos.set(avgX * inv, avgY * inv, avgZ * inv);
      const pulse = 0.9 + 0.12 * Math.sin(elapsedTime * 7.5);
      this.allyThreeLight.position.copy(this.allyLightPos);
      this.allyThreeLight.intensity = this.isSoftwareGl ? 0 : 10.5 * peakGlow * pulse;
      this.lightRegistry.updatePointLight('crimsonAllyLight', this.allyLightPos, 1.75 * peakGlow * pulse);
    } else {
      this.allyThreeLight.intensity = 0;
      this.lightRegistry.updatePointLight('crimsonAllyLight', undefined, 0);
    }

    // Update 1-draw-call rising ASCII disintegration cloud ('0', '@', '#', 'o')
    let aliveParticles = 0;
    const glyphArr = this.particleGlyphAttr.array as Float32Array;
    const alphaArr = this.particleAlphaAttr.array as Float32Array;
    const colArr = this.particleColorAttr.array as Float32Array;

    for (let i = 0; i < DISSOLVE_PARTICLE_POOL; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.age += safeDt;
      if (p.age >= p.life) {
        p.active = false;
        alphaArr[i] = 0;
        _particleMat4.makeScale(0.0001, 0.0001, 0.0001);
        this.particleMesh.setMatrixAt(i, _particleMat4);
        continue;
      }

      aliveParticles++;
      p.x += p.vx * safeDt;
      p.y += p.vy * safeDt;
      p.z += p.vz * safeDt;
      p.vx *= 1.0 - 1.2 * safeDt;
      p.vz *= 1.0 - 1.2 * safeDt;

      const t = p.age / p.life;
      const curScale = p.scale * (0.8 + 0.45 * (1.0 - t));
      _particleMat4.makeScale(curScale, curScale, curScale);
      _particleMat4.setPosition(p.x, p.y, p.z);
      this.particleMesh.setMatrixAt(i, _particleMat4);

      glyphArr[i] = p.glyphIdx;
      alphaArr[i] = Math.sin(Math.min(1.0, t / 0.15) * Math.PI * 0.5) * Math.pow(1.0 - t, 1.2);
      colArr[i * 3] = p.r;
      colArr[i * 3 + 1] = p.g;
      colArr[i * 3 + 2] = p.b;
    }

    if (aliveParticles > 0 || this.activeParticleCount > 0) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      this.particleGlyphAttr.needsUpdate = true;
      this.particleAlphaAttr.needsUpdate = true;
      this.particleColorAttr.needsUpdate = true;
      this.particleMesh.visible = aliveParticles > 0;
    }
    this.activeParticleCount = aliveParticles;
  }

  public getActiveCount(): number {
    let count = 0;
    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      if (this.allies[i].active) count++;
    }
    return count;
  }

  public collectActivePositions(
    centerX: number,
    centerZ: number,
    maxDistSq: number,
    pool: Array<{ x: number; z: number }>,
    out: Array<{ x: number; z: number }>
  ): void {
    out.length = 0;
    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      const ally = this.allies[i];
      if (!ally.active) continue;
      const dx = ally.x - centerX;
      const dz = ally.z - centerZ;
      if (dx * dx + dz * dz > maxDistSq) continue;
      const idx = out.length;
      let slot = pool[idx];
      if (!slot) {
        slot = { x: 0, z: 0 };
        pool.push(slot);
      }
      slot.x = ally.x;
      slot.z = ally.z;
      out.push(slot);
    }
  }

  public setWireframe(wireframe: boolean): void {
    for (let i = 0; i < ALLY_POOL_SIZE; i++) {
      const rig = this.allies[i].rig;
      rig.crimsonMat.wireframe = wireframe;
      rig.ironMat.wireframe = wireframe;
      rig.bladeMat.wireframe = wireframe;
      rig.crestMat.wireframe = wireframe;
      rig.slashArcMat.wireframe = wireframe;
    }
    this.particleMat.wireframe = wireframe;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.allyThreeLight.parent?.remove(this.allyThreeLight);
    this.lightRegistry.removePointLight('crimsonAllyLight');

    for (let i = 0; i < this.allies.length; i++) {
      this.allies[i].rig.crimsonMat.dispose();
      this.allies[i].rig.ironMat.dispose();
    }
    this.particleMesh.dispose();
    this.dissolveAtlas.dispose();

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.disposableMaterials.length; i++) {
      this.disposableMaterials[i].dispose();
    }
    this.geometries.length = 0;
    this.disposableMaterials.length = 0;
  }
}
