import * as THREE from 'three';
import { PlayerMovementState } from '../../core/EventBus';
import { AsciiMaterialFactory } from '../../graphics/AsciiMaterialFactory';
import { AsciiWorldMaterial } from '../../graphics/AsciiWorldMaterial';
import { mergeNormalizedGeometries } from '../../graphics/EmissiveFxBuilder';
import type { ActionAnimationSnapshot } from './PlayerStateMachine';

const AFTERIMAGE_POOL_SIZE = 5;
const RUN_AFTERIMAGE_LIFETIME = 0.24;
const DASH_AFTERIMAGE_LIFETIME = 0.34;
const RUN_AFTERIMAGE_INTERVAL = 0.068;
const DASH_AFTERIMAGE_INTERVAL = 0.032;

const CONTACT_SHADOW_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CONTACT_SHADOW_FRAG = /* glsl */ `
  precision highp float;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 3.8);
    // Dark grounded occlusion pool with ultra-faint cyan rim ring for Pure ASCII legibility
    float subtleRing = exp(-pow((r - 0.72) / 0.11, 2.0)) * 0.14;
    vec3 col = mix(vec3(0.01, 0.015, 0.025), vec3(0.24, 0.42, 0.56), subtleRing);
    float alpha = clamp((core * 0.78 + subtleRing) * uOpacity, 0.0, 0.85);
    gl_FragColor = vec4(col, alpha);
  }
`;

interface AfterimageSlot {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  lifetime: number;
  peakOpacity: number;
  active: boolean;
}

export interface PlayerSyncExtras {
  verticalVelocity?: number;
  grounded?: boolean;
  bankAngle?: number;
  slopePitch?: number;
  slopeRoll?: number;
  groundHeight?: number;
  action?: Readonly<ActionAnimationSnapshot>;
  onFootstep?: (foot: 'left' | 'right', isRunning: boolean) => void;
}

// Pre-allocated scratch helpers (zero per-frame GC)
const _scratchMat = new THREE.Matrix4();

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * Playable Third-Person Articulated Protagonist entity.
 *
 * Hierarchy:
 * `group -> visualPivot -> pelvis ->`
 *   - `torso -> headGroup (head + wide kasa hat + luminous gold rim halo)`
 *   - `torso -> leftShoulder -> leftArm`
 *   - `torso -> rightShoulder -> rightArm -> swordPivot (glowing rose-crimson katana)`
 *   - `torso -> capeSeg0 -> capeSeg1 -> capeSeg2` (3-segment velocity & wind-reactive spring cape)
 *   - `leftHip -> leftLeg -> leftKnee`
 *   - `rightHip -> rightLeg -> rightKnee`
 * Plus a grounded contact shadow disc & zero-GC 5-slot single-mesh afterimage pool.
 */
export class Player {
  public readonly group = new THREE.Group();
  public readonly visualPivot = new THREE.Group();
  /** Independent world-space group for sprint/dash afterimages (added to scene alongside player.group). */
  public readonly afterimageGroup = new THREE.Group();

  private readonly cloakMat: AsciiWorldMaterial;
  private readonly capeMat: AsciiWorldMaterial;

  // Hierarchical articulated rig pivots
  private readonly pelvis = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly leftShoulder = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightShoulder = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly swordPivot = new THREE.Group();

  private readonly leftHip = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly leftKnee = new THREE.Group();
  private readonly rightHip = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private readonly rightKnee = new THREE.Group();

  private readonly capeSeg0 = new THREE.Group();
  private readonly capeSeg1 = new THREE.Group();
  private readonly capeSeg2 = new THREE.Group();

  private readonly contactShadowMesh: THREE.Mesh;
  private readonly contactShadowMat: THREE.ShaderMaterial;

  private readonly charmLightPos = new THREE.Vector3();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly afterimageSlots: AfterimageSlot[] = [];

  // Procedural animation & cape spring state (zero heap allocations)
  private animPhase = 0;
  private prevStrideSign = 1;
  private stepCooldown = 0;
  private squashY = 1.0;
  private squashVel = 0;
  private capePitch0 = 0.14;
  private capePitch1 = 0.08;
  private capePitch2 = 0.06;
  private capeRoll0 = 0;
  private capeRoll1 = 0;
  private capeRoll2 = 0;
  private prevYaw = 0;

  private nextAfterimageIdx = 0;
  private afterimageCooldown = 0;
  private lastGhostX = Number.NaN;
  private lastGhostY = Number.NaN;
  private lastGhostZ = Number.NaN;
  private disposed = false;

  constructor(materialFactory: AsciiMaterialFactory) {
    // High-contrast nocturnal indigo cloak with crisp silver-cyan silhouette rim light
    this.cloakMat = materialFactory.getOrCreate('CHARACTER', {
      primaryColor: 0x486b90,
      secondaryColor: 0x09111c,
      rimColor: 0xd6f3ff,
      rimStrength: 1.38,
      underlayStrength: 0.54,
      edgeBoost: 0.84,
      clothSway: 0.022,
      charScale: 0.36,
    });

    this.capeMat = materialFactory.getOrCreate('CHARACTER', {
      primaryColor: 0x3b5b7e,
      secondaryColor: 0x080f1a,
      rimColor: 0xd2efff,
      rimStrength: 1.42,
      underlayStrength: 0.54,
      edgeBoost: 0.82,
      clothSway: 0.032,
      charScale: 0.36,
      doubleSided: true,
    });

    const hatMat = materialFactory.getOrCreate('CHARACTER', {
      primaryColor: 0xc0daee,
      secondaryColor: 0x0b141f,
      rimColor: 0xffe4a6,
      rimStrength: 1.05,
      underlayStrength: 0.38,
      edgeBoost: 0.68,
      clothSway: 0.0,
      charScale: 0.38,
    });

    const charmMat = materialFactory.getOrCreate('EFFECT', {
      primaryColor: 0xffd170,
      emissiveLift: 1.22,
      charScale: 0.34,
    });

    const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
      this.geometries.push(geo);
      return geo;
    };
    const trackMat = <T extends THREE.Material>(mat: T): T => {
      this.ownedMaterials.push(mat);
      return mat;
    };

    // --- 1. Grounded Contact Shadow Disc (stays flush with terrain under feet) ---
    const shadowGeo = trackGeo(new THREE.PlaneGeometry(1.75, 1.75, 1, 1));
    shadowGeo.rotateX(-Math.PI * 0.5);
    this.contactShadowMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: CONTACT_SHADOW_VERT,
        fragmentShader: CONTACT_SHADOW_FRAG,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uOpacity: { value: 0.85 },
        },
      })
    );
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, this.contactShadowMat);
    this.contactShadowMesh.position.y = 0.035;
    this.contactShadowMesh.userData.skipNormalPass = true;
    this.contactShadowMesh.renderOrder = 1;
    this.group.add(this.contactShadowMesh);

    // --- 2. Pelvis & Articulated Legs (Left/Right Hip -> Thigh -> Knee -> Shin/Foot) ---
    this.pelvis.position.set(0, 0.96, 0);
    this.visualPivot.add(this.pelvis);

    // Hakama hip waist wrap (merged into pelvis)
    const pelvisGeo = trackGeo(new THREE.CylinderGeometry(0.28, 0.36, 0.3, 12));
    const pelvisMesh = new THREE.Mesh(pelvisGeo, this.cloakMat);
    pelvisMesh.position.y = -0.02;
    this.pelvis.add(pelvisMesh);

    const thighGeo = trackGeo(new THREE.CylinderGeometry(0.145, 0.165, 0.48, 10));
    thighGeo.translate(0, -0.24, 0);

    const shinGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.125, 0.095, 0.44, 9),
            matrix: _scratchMat.makeTranslation(0, -0.22, 0).clone(),
          },
          {
            geometry: new THREE.BoxGeometry(0.16, 0.08, 0.28),
            matrix: _scratchMat.makeTranslation(0, -0.44, 0.055).clone(),
          },
        ],
        true
      )
    );

    this.leftHip.position.set(-0.17, -0.04, 0);
    this.leftLeg.add(new THREE.Mesh(thighGeo, this.cloakMat));
    this.leftKnee.position.set(0, -0.46, 0);
    this.leftKnee.add(new THREE.Mesh(shinGeo, this.cloakMat));
    this.leftLeg.add(this.leftKnee);
    this.leftHip.add(this.leftLeg);
    this.pelvis.add(this.leftHip);

    this.rightHip.position.set(0.17, -0.04, 0);
    this.rightLeg.add(new THREE.Mesh(thighGeo, this.cloakMat));
    this.rightKnee.position.set(0, -0.46, 0);
    this.rightKnee.add(new THREE.Mesh(shinGeo, this.cloakMat));
    this.rightLeg.add(this.rightKnee);
    this.rightHip.add(this.rightLeg);
    this.pelvis.add(this.rightHip);

    // --- 3. Articulated Torso (Chest + Haori Shoulder Mantle + Luminous Obi Sash & Lantern Charm) ---
    this.torso.position.set(0, 0.14, 0);
    this.pelvis.add(this.torso);

    const torsoGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.32, 0.28, 0.72, 12),
            matrix: _scratchMat.makeTranslation(0, 0.36, 0).clone(),
          },
          {
            // Wide sculpted ronin shoulder mantle for clear ASCII upper-body silhouette
            geometry: new THREE.CylinderGeometry(0.24, 0.52, 0.36, 14),
            matrix: _scratchMat.makeTranslation(0, 0.68, 0).clone(),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(torsoGeo, this.cloakMat));

    const sashAndCharmGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.TorusGeometry(0.31, 0.032, 8, 20),
            matrix: new THREE.Matrix4()
              .makeTranslation(0, 0.12, 0)
              .multiply(new THREE.Matrix4().makeRotationX(Math.PI * 0.5)),
          },
          {
            geometry: new THREE.OctahedronGeometry(0.105, 0),
            matrix: _scratchMat.makeTranslation(0.32, 0.12, 0.2).clone(),
          },
        ],
        true
      )
    );
    this.torso.add(new THREE.Mesh(sashAndCharmGeo, charmMat));

    // --- 4. Head + Wide Conical Kasa Hat + Thin Luminous Rim Halo ---
    this.headGroup.position.set(0, 0.88, 0);
    this.torso.add(this.headGroup);

    const headAndHatGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.SphereGeometry(0.185, 10, 8),
            matrix: _scratchMat.makeTranslation(0, 0.16, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.22, 0.76, 0.16, 22),
            matrix: _scratchMat.makeTranslation(0, 0.34, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.16, 0.22, 0.27, 14),
            matrix: _scratchMat.makeTranslation(0, 0.52, 0).clone(),
          },
        ],
        true
      )
    );
    this.headGroup.add(new THREE.Mesh(headAndHatGeo, hatMat));

    const hatHaloGeo = trackGeo(new THREE.TorusGeometry(0.76, 0.02, 10, 40));
    const hatHalo = new THREE.Mesh(hatHaloGeo, charmMat);
    hatHalo.rotation.x = Math.PI * 0.5;
    hatHalo.position.y = 0.28;
    this.headGroup.add(hatHalo);

    // --- 5. Articulated Shoulders, Flared Sleeves & Right-Hand Glowing Spirit Katana ---
    const armGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.11, 0.21, 0.48, 10),
            matrix: _scratchMat.makeTranslation(0, -0.24, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.12, 0.085, 0.36, 9),
            matrix: _scratchMat.makeTranslation(0, -0.58, 0.03).clone(),
          },
        ],
        true
      )
    );

    this.leftShoulder.position.set(-0.4, 0.72, 0.02);
    this.leftArm.add(new THREE.Mesh(armGeo, this.cloakMat));
    this.leftShoulder.add(this.leftArm);
    this.torso.add(this.leftShoulder);

    this.rightShoulder.position.set(0.4, 0.72, 0.02);
    this.rightArm.add(new THREE.Mesh(armGeo, this.cloakMat));
    this.rightShoulder.add(this.rightArm);
    this.torso.add(this.rightShoulder);

    // Katana attached to right hand pivot (swings cleanly through full 3-hit combo!)
    const bladeMetalMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.42, 1.04, 0.38),
        toneMapped: false,
      })
    );
    const bladeEdgeMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(2.45, 0.54, 0.92),
        toneMapped: false,
      })
    );
    const katanaHiltGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.026, 0.03, 0.36, 7),
            matrix: _scratchMat.makeTranslation(0, -0.18, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.095, 0.095, 0.026, 10),
            matrix: _scratchMat.makeTranslation(0, 0.01, 0).clone(),
          },
        ],
        true
      )
    );
    this.swordPivot.add(new THREE.Mesh(katanaHiltGeo, bladeMetalMat));

    const bladeGeo = trackGeo(new THREE.BoxGeometry(0.056, 1.88, 0.028));
    const bladeMesh = new THREE.Mesh(bladeGeo, bladeEdgeMat);
    bladeMesh.position.y = 0.94;
    this.swordPivot.add(bladeMesh);

    this.swordPivot.position.set(0.03, -0.74, 0.08);
    this.rightArm.add(this.swordPivot);

    // --- 6. 3-Segment Spring-Lagged Cloak/Cape (reacts to speed, turns, fall & wind) ---
    const createCapePanelGeo = (topW: number, botW: number, height: number): THREE.BufferGeometry => {
      const geo = new THREE.PlaneGeometry(1, height, 4, 2);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i); // -0.5..0.5
        const y = pos.getY(i); // -h/2..h/2
        const t = 0.5 - y / height; // 0 at top, 1 at bottom
        const width = topW + (botW - topW) * t;
        const curveZ = -Math.cos(x * Math.PI) * 0.1;
        pos.setXYZ(i, x * width, y - height * 0.5, curveZ);
      }
      geo.computeVertexNormals();
      return trackGeo(geo);
    };

    const capeGeo0 = createCapePanelGeo(0.76, 0.92, 0.52);
    const capeGeo1 = createCapePanelGeo(0.92, 1.08, 0.52);
    const capeGeo2 = createCapePanelGeo(1.08, 1.24, 0.48);

    this.capeSeg0.position.set(0, 0.74, -0.26);
    this.capeSeg0.add(new THREE.Mesh(capeGeo0, this.capeMat));

    this.capeSeg1.position.set(0, -0.5, 0);
    this.capeSeg1.add(new THREE.Mesh(capeGeo1, this.capeMat));
    this.capeSeg0.add(this.capeSeg1);

    this.capeSeg2.position.set(0, -0.5, 0);
    this.capeSeg2.add(new THREE.Mesh(capeGeo2, this.capeMat));
    this.capeSeg1.add(this.capeSeg2);

    this.torso.add(this.capeSeg0);

    this.group.add(this.visualPivot);

    // --- 7. Zero-GC 5-Slot Single-Mesh Afterimage Pool (only 1 DC per active ghost!) ---
    const ghostGeo = trackGeo(
      mergeNormalizedGeometries(
        [
          {
            geometry: new THREE.CylinderGeometry(0.32, 0.5, 1.78, 12),
            matrix: _scratchMat.makeTranslation(0, 0.92, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.22, 0.76, 0.16, 18),
            matrix: _scratchMat.makeTranslation(0, 2.34, 0).clone(),
          },
          {
            geometry: new THREE.CylinderGeometry(0.16, 0.22, 0.26, 12),
            matrix: _scratchMat.makeTranslation(0, 2.52, 0).clone(),
          },
        ],
        true
      )
    );

    for (let i = 0; i < AFTERIMAGE_POOL_SIZE; i++) {
      const ghostMat = trackMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(0.38, 0.68, 0.92),
          transparent: true,
          opacity: 0.0,
          depthWrite: false,
          blending: THREE.NormalBlending,
          toneMapped: true,
        })
      );
      const ghostMesh = new THREE.Mesh(ghostGeo, ghostMat);
      ghostMesh.visible = false;
      ghostMesh.userData.skipNormalPass = true;
      ghostMesh.renderOrder = 3;

      this.afterimageGroup.add(ghostMesh);
      this.afterimageSlots.push({
        mesh: ghostMesh,
        material: ghostMat,
        age: RUN_AFTERIMAGE_LIFETIME,
        lifetime: RUN_AFTERIMAGE_LIFETIME,
        peakOpacity: 0.3,
        active: false,
      });
    }
  }

  /**
   * Triggers a squash impulse on landing or jump take-off.
   */
  public triggerSquash(impulse: number): void {
    this.squashVel -= Math.max(0.2, Math.min(2.6, impulse));
  }

  /**
   * Immediately spawns a crisp non-blooming spectral afterimage ghost at the current pose.
   */
  public spawnAfterimage(isDash: boolean, force = false): void {
    if (this.disposed) return;

    const px = this.group.position.x;
    const py = this.group.position.y + this.visualPivot.position.y;
    const pz = this.group.position.z;
    if (!force && Number.isFinite(this.lastGhostX)) {
      const movedSq =
        (px - this.lastGhostX) ** 2 +
        (py - this.lastGhostY) ** 2 +
        (pz - this.lastGhostZ) ** 2;
      // Enforce spatial separation so ghosts form a clean trailing cadence rather than stacking
      if (movedSq < (isDash ? 0.42 * 0.42 : 0.65 * 0.65)) {
        return;
      }
    }
    this.lastGhostX = px;
    this.lastGhostY = py;
    this.lastGhostZ = pz;

    const slot = this.afterimageSlots[this.nextAfterimageIdx];
    this.nextAfterimageIdx = (this.nextAfterimageIdx + 1) % AFTERIMAGE_POOL_SIZE;

    slot.mesh.position.set(px, py, pz);
    slot.mesh.rotation.set(
      this.visualPivot.rotation.x + (isDash ? 0.22 : 0.08),
      this.group.rotation.y,
      this.visualPivot.rotation.z
    );
    slot.mesh.scale.set(0.98, 0.99, 0.98);
    slot.age = 0;
    slot.lifetime = isDash ? DASH_AFTERIMAGE_LIFETIME : RUN_AFTERIMAGE_LIFETIME;
    slot.peakOpacity = isDash ? 0.36 : 0.24;
    if (isDash) {
      slot.material.color.setRGB(0.42, 0.78, 0.98);
    } else {
      slot.material.color.setRGB(0.32, 0.56, 0.78);
    }
    slot.material.opacity = slot.peakOpacity;
    slot.active = true;
    slot.mesh.visible = true;
  }

  public syncTransform(
    position: { x: number; y: number; z: number },
    yaw: number,
    state: PlayerMovementState,
    horizontalSpeed: number,
    dt: number,
    elapsedTime: number,
    extras?: PlayerSyncExtras
  ): void {
    if (this.disposed) return;
    const safeDt = Math.max(0.0001, Math.min(dt, 0.05));

    this.group.position.set(position.x, position.y, position.z);
    this.group.rotation.y = yaw;
    this.cloakMat.setMoveSpeed(horizontalSpeed);
    this.capeMat.setMoveSpeed(horizontalSpeed);

    // 1. Contact shadow stays flush on ground beneath player & fades gently during jump
    const groundY = extras?.groundHeight ?? position.y;
    const heightAboveGround = Math.max(0, position.y - groundY);
    this.contactShadowMesh.position.y = Math.max(-heightAboveGround + 0.035, -3.5);
    const shadowScale = 1.0 + Math.min(0.65, heightAboveGround * 0.22);
    this.contactShadowMesh.scale.set(shadowScale, 1, shadowScale);
    this.contactShadowMat.uniforms.uOpacity.value = Math.max(
      0.18,
      0.86 * (1.0 - heightAboveGround * 0.26)
    );

    // 2. Spring squash & stretch (landing compression & jump rebound)
    const springK = 165.0;
    const springDamp = 16.5;
    const accel = (1.0 - this.squashY) * springK - this.squashVel * springDamp;
    this.squashVel += accel * safeDt;
    this.squashY = THREE.MathUtils.clamp(this.squashY + this.squashVel * safeDt, 0.72, 1.2);
    const invXZ = 1.0 / Math.sqrt(Math.max(0.5, this.squashY));
    this.visualPivot.scale.set(invXZ, this.squashY, invXZ);

    // 3. Terrain slope + lateral banking alignment on root visualPivot
    const bankAngle = extras?.bankAngle ?? 0;
    const slopePitch = extras?.slopePitch ?? 0;
    const slopeRoll = extras?.slopeRoll ?? 0;
    const action = extras?.action;

    // Default neutral pose targets
    let pelvisY = 0.96;
    let pelvisPitch = 0;
    let pelvisYaw = 0;
    let torsoPitch = 0;
    let torsoYaw = 0;
    let torsoRoll = 0;
    let headPitch = 0;
    let headYaw = 0;
    let headRoll = 0;

    let lHipX = 0;
    let lKneeX = 0;
    let rHipX = 0;
    let rKneeX = 0;

    let lShX = 0.08;
    let lShZ = 0.24;
    let rShX = 0.14;
    let rShZ = -0.24;
    let rArmX = -0.18;
    let rArmY = 0;

    // Default ready katana pose held low-back at right side (clean heroic silhouette)
    let swordX = 1.25;
    let swordY = 0.18;
    let swordZ = -0.35;

    let blendLambda = 15.0;
    this.stepCooldown = Math.max(0, this.stepCooldown - safeDt);

    if (state === 'WALKING' || state === 'RUNNING') {
      const isRun = state === 'RUNNING';
      const speedNorm = THREE.MathUtils.clamp(horizontalSpeed / (isRun ? 8.5 : 4.8), 0.35, 1.35);
      const freq = isRun ? 11.4 * Math.min(1.2, speedNorm) : 7.8 * Math.min(1.25, speedNorm);
      this.animPhase += safeDt * freq;

      const sinP = Math.sin(this.animPhase);
      const cosP = Math.cos(this.animPhase);

      // Emit phase-locked footstep on exact stride zero-crossing
      const curSign = sinP >= 0 ? 1 : -1;
      if (curSign !== this.prevStrideSign && this.stepCooldown <= 0) {
        this.prevStrideSign = curSign;
        this.stepCooldown = isRun ? 0.18 : 0.28;
        extras?.onFootstep?.(curSign > 0 ? 'right' : 'left', isRun);
      }

      const strideAmp = isRun ? 0.78 : 0.46;
      const kneeAmp = isRun ? 0.95 : 0.48;
      const bobAmp = isRun ? 0.095 : 0.048;

      pelvisY = 0.94 + Math.abs(sinP) * bobAmp - (isRun ? 0.05 : 0.01);
      pelvisPitch = isRun ? 0.16 : 0.06;
      pelvisYaw = -sinP * (isRun ? 0.18 : 0.1);
      torsoPitch = isRun ? 0.18 : 0.06;
      torsoYaw = sinP * (isRun ? 0.24 : 0.13);
      torsoRoll = -sinP * (isRun ? 0.06 : 0.03);
      headPitch = -(pelvisPitch + torsoPitch) * 0.75;
      headRoll = sinP * 0.04;

      // Natural biped gait: trailing knee bends during swing phase
      lHipX = sinP * strideAmp;
      rHipX = -sinP * strideAmp;
      lKneeX = Math.max(0, -cosP) * kneeAmp + 0.08;
      rKneeX = Math.max(0, cosP) * kneeAmp + 0.08;

      lShX = -sinP * (isRun ? 0.68 : 0.36) + (isRun ? 0.18 : 0.06);
      lShZ = isRun ? 0.3 : 0.22;
      rShX = sinP * (isRun ? 0.36 : 0.22) + (isRun ? 0.28 : 0.14);
      rShZ = isRun ? -0.34 : -0.24;
      rArmX = isRun ? -0.34 : -0.18;
      swordX = isRun ? 1.62 : 1.32;
      swordZ = isRun ? -0.52 : -0.36;
    } else if (state === 'JUMPING' || state === 'FALLING') {
      const vy = extras?.verticalVelocity ?? (state === 'JUMPING' ? 4 : -4);
      const isAscent = state === 'JUMPING' || vy > 0.2;
      blendLambda = 18.0;

      pelvisY = isAscent ? 1.02 : 0.98;
      pelvisPitch = isAscent ? -0.1 : 0.12;
      torsoPitch = isAscent ? -0.08 : 0.14;
      headPitch = isAscent ? -0.12 : 0.18;

      // Dynamic martial-arts airborne tuck
      lHipX = isAscent ? -0.58 : -0.34;
      lKneeX = isAscent ? 0.92 : 0.56;
      rHipX = isAscent ? 0.32 : 0.22;
      rKneeX = isAscent ? 0.38 : 0.44;

      lShX = isAscent ? -0.55 : -0.82;
      lShZ = 0.58;
      rShX = isAscent ? -0.32 : -0.56;
      rShZ = -0.52;
      swordX = 1.48;
      swordZ = -0.45;
    } else if (state === 'LANDING') {
      const p = action?.landingProgress ?? 0.5;
      const impact = action?.landingImpact ?? 0.6;
      const crouch = Math.sin(p * Math.PI) * (0.18 + 0.18 * impact);
      blendLambda = 24.0;

      pelvisY = 0.96 - crouch;
      pelvisPitch = 0.22 * impact;
      torsoPitch = 0.28 * impact;
      headPitch = -0.25 * impact;
      lHipX = -0.52 * impact;
      lKneeX = 0.98 * impact;
      rHipX = -0.36 * impact;
      rKneeX = 0.82 * impact;
      lShX = 0.32;
      lShZ = 0.46;
      rShX = 0.28;
      rShZ = -0.44;
      swordX = 1.55;
    } else if (state === 'DASHING') {
      blendLambda = 28.0;
      pelvisY = 0.78;
      pelvisPitch = 0.38;
      torsoPitch = 0.34;
      torsoYaw = -0.32;
      headPitch = -0.42;
      headYaw = 0.26;
      lHipX = -0.68;
      lKneeX = 0.84;
      rHipX = 0.62;
      rKneeX = 0.38;
      lShX = 0.64;
      lShZ = 0.42;
      rShX = 0.76;
      rShZ = -0.38;
      swordX = 1.85;
      swordZ = -0.25;
    } else if (state === 'ATTACK_1' || state === 'ATTACK_2' || state === 'ATTACK_3') {
      const t = action?.attackProgress ?? 0.5;
      // Fast windup -> explosive whip swing -> brief crisp follow-through
      const swing =
        t < 0.22
          ? -(t / 0.22) * 0.25
          : t < 0.68
            ? -0.25 + ((t - 0.22) / 0.46) * 1.25
            : 1.0;
      blendLambda = 30.0;

      if (state === 'ATTACK_1') {
        // Diagonal downward cut Right -> Left
        pelvisY = 0.87;
        pelvisPitch = 0.14;
        pelvisYaw = THREE.MathUtils.lerp(-0.42, 0.58, Math.max(0, swing));
        torsoPitch = 0.22;
        torsoYaw = THREE.MathUtils.lerp(-0.68, 0.86, Math.max(0, swing));
        headYaw = -torsoYaw * 0.65;
        lHipX = -0.45;
        lKneeX = 0.58;
        rHipX = 0.42;
        rKneeX = 0.32;
        lShX = 0.28;
        lShZ = 0.55;
        rShX = THREE.MathUtils.lerp(-2.25, 0.88, Math.max(0, swing));
        rShZ = THREE.MathUtils.lerp(-0.92, 0.48, Math.max(0, swing));
        rArmX = -0.35;
        swordX = 0.42;
        swordY = 0.15;
        swordZ = THREE.MathUtils.lerp(-0.4, 0.55, Math.max(0, swing));
      } else if (state === 'ATTACK_2') {
        // Ascending reverse cut Left -> Right + aggressive lunge
        pelvisY = 0.84;
        pelvisPitch = 0.18;
        pelvisYaw = THREE.MathUtils.lerp(0.62, -0.56, Math.max(0, swing));
        torsoPitch = 0.18;
        torsoYaw = THREE.MathUtils.lerp(0.84, -0.82, Math.max(0, swing));
        headYaw = -torsoYaw * 0.68;
        lHipX = 0.46;
        lKneeX = 0.28;
        rHipX = -0.52;
        rKneeX = 0.66;
        lShX = 0.45;
        lShZ = 0.64;
        rShX = THREE.MathUtils.lerp(0.95, -2.05, Math.max(0, swing));
        rShZ = THREE.MathUtils.lerp(0.65, -1.05, Math.max(0, swing));
        rArmX = -0.25;
        swordX = 0.58;
        swordY = -0.25;
        swordZ = THREE.MathUtils.lerp(0.55, -0.65, Math.max(0, swing));
      } else {
        // Wide spinning horizontal finisher (360° heroic katana sweep)
        const spin = Math.max(0, swing) * Math.PI * 2.0;
        pelvisY = 0.82;
        pelvisPitch = 0.22;
        pelvisYaw = -spin * 0.55;
        torsoPitch = 0.24;
        torsoYaw = -spin * 0.45;
        headYaw = 0;
        lHipX = -0.48;
        lKneeX = 0.62;
        rHipX = 0.46;
        rKneeX = 0.44;
        lShX = -0.38;
        lShZ = 0.92;
        rShX = -1.28;
        rShZ = -1.35;
        rArmY = 0.4;
        swordX = 0.12;
        swordZ = -0.88;
      }
    } else if (state === 'CAST_ABILITY') {
      const t = action?.castProgress ?? 0.5;
      const lift = Math.sin(Math.min(1, t * 1.45) * Math.PI * 0.5) * (1.0 - Math.max(0, t - 0.72) * 2.5);
      blendLambda = 20.0;
      pelvisY = 0.98 + lift * 0.08;
      torsoPitch = -0.14 * lift;
      headPitch = -0.22 * lift;
      lHipX = -0.18;
      lKneeX = 0.24;
      rHipX = 0.18;
      rKneeX = 0.24;
      lShX = -1.35 * lift;
      lShZ = 0.72 * lift + 0.2;
      rShX = -2.45 * lift;
      rShZ = -0.35 * lift - 0.2;
      swordX = 0.1;
      swordZ = 0;
    } else if (state === 'INTERACT') {
      const t = action?.interactProgress ?? 0.5;
      const bow = Math.sin(t * Math.PI);
      blendLambda = 18.0;
      pelvisY = 0.95 - bow * 0.04;
      torsoPitch = bow * 0.26;
      headPitch = bow * 0.18;
      lShX = -bow * 0.58;
      lShZ = 0.18;
      rShX = 0.16;
      rShZ = -0.24;
    } else {
      // Calm, grounded IDLE breathing & micro stance sway
      const breath = Math.sin(elapsedTime * 2.15);
      const sway = Math.sin(elapsedTime * 1.15);
      blendLambda = 12.0;

      pelvisY = 0.96 + breath * 0.018;
      torsoPitch = 0.02 + breath * 0.022;
      torsoYaw = sway * 0.04;
      headPitch = -breath * 0.02;
      headYaw = -sway * 0.05;
      lHipX = -0.04;
      lKneeX = 0.07;
      rHipX = 0.05;
      rKneeX = 0.06;
      lShX = 0.06 + breath * 0.03;
      lShZ = 0.22 + breath * 0.02;
      rShX = 0.14 - breath * 0.02;
      rShZ = -0.24 - breath * 0.02;
      swordX = 1.28 + breath * 0.03;
      swordZ = -0.34;
    }

    // 4. Smoothly damp all articulated pivots toward target pose
    this.visualPivot.rotation.x = damp(this.visualPivot.rotation.x, slopePitch, 12.0, safeDt);
    this.visualPivot.rotation.z = damp(
      this.visualPivot.rotation.z,
      bankAngle + slopeRoll,
      12.0,
      safeDt
    );

    this.pelvis.position.y = damp(this.pelvis.position.y, pelvisY, blendLambda, safeDt);
    this.pelvis.rotation.x = damp(this.pelvis.rotation.x, pelvisPitch, blendLambda, safeDt);
    this.pelvis.rotation.y = damp(this.pelvis.rotation.y, pelvisYaw, blendLambda, safeDt);

    this.torso.rotation.x = damp(this.torso.rotation.x, torsoPitch, blendLambda, safeDt);
    this.torso.rotation.y = damp(this.torso.rotation.y, torsoYaw, blendLambda, safeDt);
    this.torso.rotation.z = damp(this.torso.rotation.z, torsoRoll, blendLambda, safeDt);

    this.headGroup.rotation.x = damp(this.headGroup.rotation.x, headPitch, blendLambda, safeDt);
    this.headGroup.rotation.y = damp(this.headGroup.rotation.y, headYaw, blendLambda, safeDt);
    this.headGroup.rotation.z = damp(this.headGroup.rotation.z, headRoll, blendLambda, safeDt);

    this.leftHip.rotation.x = damp(this.leftHip.rotation.x, lHipX, blendLambda, safeDt);
    this.leftKnee.rotation.x = damp(this.leftKnee.rotation.x, lKneeX, blendLambda, safeDt);
    this.rightHip.rotation.x = damp(this.rightHip.rotation.x, rHipX, blendLambda, safeDt);
    this.rightKnee.rotation.x = damp(this.rightKnee.rotation.x, rKneeX, blendLambda, safeDt);

    this.leftShoulder.rotation.x = damp(this.leftShoulder.rotation.x, lShX, blendLambda, safeDt);
    this.leftShoulder.rotation.z = damp(this.leftShoulder.rotation.z, lShZ, blendLambda, safeDt);
    this.rightShoulder.rotation.x = damp(this.rightShoulder.rotation.x, rShX, blendLambda, safeDt);
    this.rightShoulder.rotation.z = damp(this.rightShoulder.rotation.z, rShZ, blendLambda, safeDt);
    this.rightArm.rotation.x = damp(this.rightArm.rotation.x, rArmX, blendLambda, safeDt);
    this.rightArm.rotation.y = damp(this.rightArm.rotation.y, rArmY, blendLambda, safeDt);

    this.swordPivot.rotation.x = damp(this.swordPivot.rotation.x, swordX, blendLambda, safeDt);
    this.swordPivot.rotation.y = damp(this.swordPivot.rotation.y, swordY, blendLambda, safeDt);
    this.swordPivot.rotation.z = damp(this.swordPivot.rotation.z, swordZ, blendLambda, safeDt);

    // 5. 3-Segment Spring-Lagged Cloak / Cape Simulation (velocity + turn + fall + wind)
    let yawDelta = yaw - this.prevYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    this.prevYaw = yaw;
    const turnVel = THREE.MathUtils.clamp(yawDelta / safeDt, -8, 8);

    const vy = extras?.verticalVelocity ?? 0;
    const windWave = Math.sin(elapsedTime * 3.1) * 0.08 + Math.sin(elapsedTime * 5.7) * 0.04;
    const speedLift = THREE.MathUtils.clamp(horizontalSpeed * 0.068, 0, 0.78);
    const dashLift = state === 'DASHING' ? 0.36 : 0;
    const fallLift = vy < -0.6 ? Math.min(0.55, Math.abs(vy) * 0.06) : 0;

    const targetCape0 = 0.14 + speedLift * 0.65 + dashLift + fallLift * 0.55 + windWave * 0.5;
    const targetCape1 = 0.06 + speedLift * 0.45 + fallLift * 0.4 + Math.sin(elapsedTime * 4.2 - 0.8) * (0.06 + speedLift * 0.14);
    const targetCape2 = 0.05 + speedLift * 0.35 + Math.sin(elapsedTime * 5.4 - 1.6) * (0.08 + speedLift * 0.18);

    const targetRoll = THREE.MathUtils.clamp(-turnVel * 0.09, -0.45, 0.45);

    this.capePitch0 = damp(this.capePitch0, targetCape0, 10.5, safeDt);
    this.capePitch1 = damp(this.capePitch1, targetCape1, 8.0, safeDt);
    this.capePitch2 = damp(this.capePitch2, targetCape2, 6.5, safeDt);

    this.capeRoll0 = damp(this.capeRoll0, targetRoll, 9.5, safeDt);
    this.capeRoll1 = damp(this.capeRoll1, this.capeRoll0 * 0.85, 7.2, safeDt);
    this.capeRoll2 = damp(this.capeRoll2, this.capeRoll1 * 0.8, 5.8, safeDt);

    this.capeSeg0.rotation.set(this.capePitch0, 0, this.capeRoll0);
    this.capeSeg1.rotation.set(this.capePitch1, 0, this.capeRoll1);
    this.capeSeg2.rotation.set(this.capePitch2, 0, this.capeRoll2);

    // 6. Zero-GC 5-Slot Afterimage Trail (rapid burst during DASHING, subtle trail during RUNNING)
    const isDash = state === 'DASHING';
    const shouldTrail = isDash || state === 'RUNNING' || horizontalSpeed > 5.8;
    if (shouldTrail) {
      this.afterimageCooldown -= safeDt;
      if (this.afterimageCooldown <= 0) {
        this.afterimageCooldown = isDash ? DASH_AFTERIMAGE_INTERVAL : RUN_AFTERIMAGE_INTERVAL;
        this.spawnAfterimage(isDash);
      }
    } else {
      this.afterimageCooldown = 0;
    }

    for (let i = 0; i < this.afterimageSlots.length; i++) {
      const slot = this.afterimageSlots[i];
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.lifetime) {
        slot.active = false;
        slot.mesh.visible = false;
        slot.material.opacity = 0;
      } else {
        const lifeT = slot.age / slot.lifetime;
        slot.material.opacity = slot.peakOpacity * (1.0 - lifeT) * (1.0 - lifeT * 0.35);
        const expand = 1.0 + lifeT * 0.08;
        slot.mesh.scale.set(expand, 1.0 + lifeT * 0.025, expand);
      }
    }
  }

  public getLanternLightPosition(): THREE.Vector3 {
    this.charmLightPos.set(
      this.group.position.x,
      this.group.position.y + 1.95,
      this.group.position.z
    );
    return this.charmLightPos;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;
    this.afterimageSlots.length = 0;
    this.afterimageGroup.clear();
    this.group.clear();
  }
}
