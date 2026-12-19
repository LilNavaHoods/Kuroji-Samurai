import { BiomeId } from '../world/BiomeSystem';
import type { WildlifeStimulus } from './wildlifeAi';

export type BirdFlockStyle = 'crane_glide' | 'shrine_ravens' | 'canopy_crows' | 'plains_swallows';

export interface FlockingBirdState {
  id: string;
  flockId: string;
  biome: BiomeId;
  style: BirdFlockStyle;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  homeX: number;
  homeZ: number;
  preferredAltitude: number;
  orbitRadius: number;
  wingPhase: number;
  bankAngle: number;
  scatterTimer: number;
}

export interface FlockSoundCue {
  kind: 'flock_scatter';
  x: number;
  y: number;
  z: number;
}

export interface BoidTuning {
  neighborRadius: number;
  separationRadius: number;
  separationWeight: number;
  alignmentWeight: number;
  cohesionWeight: number;
  homePullWeight: number;
  minSpeed: number;
  maxSpeed: number;
  maxForce: number;
}

export const BIOME_FLOCK_TUNING: Readonly<
  Record<
    BiomeId,
    { style: BirdFlockStyle; altitudeOffset: number; orbitRadius: number; tuning: BoidTuning }
  >
> = {
  misty_wetlands: {
    style: 'crane_glide',
    altitudeOffset: 8.2,
    orbitRadius: 18.0,
    tuning: {
      neighborRadius: 7.5,
      separationRadius: 2.3,
      separationWeight: 2.6,
      alignmentWeight: 1.55,
      cohesionWeight: 1.05,
      homePullWeight: 0.72,
      minSpeed: 4.0,
      maxSpeed: 7.2,
      maxForce: 9.5,
    },
  },
  highland_cliffs: {
    style: 'shrine_ravens',
    altitudeOffset: 9.6,
    orbitRadius: 15.0,
    tuning: {
      neighborRadius: 6.8,
      separationRadius: 2.1,
      separationWeight: 2.8,
      alignmentWeight: 1.6,
      cohesionWeight: 1.15,
      homePullWeight: 0.85,
      minSpeed: 4.5,
      maxSpeed: 8.2,
      maxForce: 11.0,
    },
  },
  shadow_forest: {
    style: 'canopy_crows',
    altitudeOffset: 7.4,
    orbitRadius: 14.0,
    tuning: {
      neighborRadius: 6.2,
      separationRadius: 1.9,
      separationWeight: 2.9,
      alignmentWeight: 1.7,
      cohesionWeight: 1.25,
      homePullWeight: 0.92,
      minSpeed: 4.8,
      maxSpeed: 8.8,
      maxForce: 12.0,
    },
  },
  moonlit_plains: {
    style: 'plains_swallows',
    altitudeOffset: 7.0,
    orbitRadius: 16.5,
    tuning: {
      neighborRadius: 6.4,
      separationRadius: 1.85,
      separationWeight: 2.7,
      alignmentWeight: 1.65,
      cohesionWeight: 1.2,
      homePullWeight: 0.88,
      minSpeed: 5.0,
      maxSpeed: 9.0,
      maxForce: 12.5,
    },
  },
  snowy_highlands: {
    style: 'shrine_ravens',
    altitudeOffset: 10.2,
    orbitRadius: 18.0,
    tuning: {
      neighborRadius: 7.0,
      separationRadius: 2.2,
      separationWeight: 2.8,
      alignmentWeight: 1.55,
      cohesionWeight: 1.1,
      homePullWeight: 0.82,
      minSpeed: 4.4,
      maxSpeed: 8.2,
      maxForce: 10.5,
    },
  },
  coastal_beach: {
    style: 'crane_glide',
    altitudeOffset: 8.8,
    orbitRadius: 21.0,
    tuning: {
      neighborRadius: 7.8,
      separationRadius: 2.3,
      separationWeight: 2.5,
      alignmentWeight: 1.6,
      cohesionWeight: 1.05,
      homePullWeight: 0.74,
      minSpeed: 4.5,
      maxSpeed: 8.0,
      maxForce: 10.0,
    },
  },
  desert: {
    style: 'shrine_ravens',
    altitudeOffset: 11.4,
    orbitRadius: 22.0,
    tuning: {
      neighborRadius: 8.0,
      separationRadius: 2.5,
      separationWeight: 2.7,
      alignmentWeight: 1.45,
      cohesionWeight: 0.95,
      homePullWeight: 0.68,
      minSpeed: 4.2,
      maxSpeed: 7.8,
      maxForce: 9.2,
    },
  },
  savanna: {
    style: 'plains_swallows',
    altitudeOffset: 7.6,
    orbitRadius: 18.5,
    tuning: {
      neighborRadius: 6.6,
      separationRadius: 1.95,
      separationWeight: 2.7,
      alignmentWeight: 1.6,
      cohesionWeight: 1.15,
      homePullWeight: 0.84,
      minSpeed: 4.8,
      maxSpeed: 8.8,
      maxForce: 11.8,
    },
  },
};

function clampMagnitude3(
  x: number,
  y: number,
  z: number,
  maxMag: number
): [number, number, number] {
  const lenSq = x * x + y * y + z * z;
  if (lenSq <= maxMag * maxMag || lenSq < 1e-10) return [x, y, z];
  const scale = maxMag / Math.sqrt(lenSq);
  return [x * scale, y * scale, z * scale];
}

/**
 * Pure, unit-testable Reynolds 3D Boids step (Separation + Alignment + Cohesion +
 * Biome Orbit + Terrain Clearance + Player/Ability Scatter Impulse).
 */
export function stepBirdFlock(
  birds: FlockingBirdState[],
  stimulus: WildlifeStimulus,
  dt: number,
  sampleHeight: (x: number, z: number) => number,
  tuningOverride?: BoidTuning
): boolean {
  const safeDt = Math.max(0, Math.min(dt, 0.05));
  if (birds.length === 0 || safeDt <= 0) return false;

  const count = birds.length;
  let scatteredThisStep = false;

  for (let i = 0; i < count; i++) {
    const b = birds[i];
    const tuning = tuningOverride ?? BIOME_FLOCK_TUNING[b.biome].tuning;
    const neighborRadSq = tuning.neighborRadius * tuning.neighborRadius;
    const sepRadSq = tuning.separationRadius * tuning.separationRadius;

    let sepX = 0;
    let sepY = 0;
    let sepZ = 0;
    let sepCount = 0;

    let aliX = 0;
    let aliY = 0;
    let aliZ = 0;

    let cohX = 0;
    let cohY = 0;
    let cohZ = 0;
    let neighborCount = 0;

    for (let j = 0; j < count; j++) {
      if (i === j) continue;
      const other = birds[j];
      const dx = b.x - other.x;
      const dy = b.y - other.y;
      const dz = b.z - other.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > neighborRadSq || distSq < 1e-8) continue;

      neighborCount++;
      aliX += other.vx;
      aliY += other.vy;
      aliZ += other.vz;

      cohX += other.x;
      cohY += other.y;
      cohZ += other.z;

      if (distSq < sepRadSq) {
        const dist = Math.sqrt(distSq);
        const inv = 1.0 / Math.max(0.15, dist);
        sepX += (dx / dist) * inv;
        sepY += (dy / dist) * inv;
        sepZ += (dz / dist) * inv;
        sepCount++;
      }
    }

    let ax = 0;
    let ay = 0;
    let az = 0;

    if (sepCount > 0) {
      ax += (sepX / sepCount) * tuning.separationWeight * 4.5;
      ay += (sepY / sepCount) * tuning.separationWeight * 3.5;
      az += (sepZ / sepCount) * tuning.separationWeight * 4.5;
    }

    if (neighborCount > 0) {
      const avgVx = aliX / neighborCount;
      const avgVy = aliY / neighborCount;
      const avgVz = aliZ / neighborCount;
      ax += (avgVx - b.vx) * tuning.alignmentWeight;
      ay += (avgVy - b.vy) * tuning.alignmentWeight;
      az += (avgVz - b.vz) * tuning.alignmentWeight;

      const cx = cohX / neighborCount - b.x;
      const cy = cohY / neighborCount - b.y;
      const cz = cohZ / neighborCount - b.z;
      ax += cx * tuning.cohesionWeight;
      ay += cy * tuning.cohesionWeight * 0.65;
      az += cz * tuning.cohesionWeight;
    }

    const hx = b.homeX - b.x;
    const hz = b.homeZ - b.z;
    const hDist = Math.hypot(hx, hz);
    if (hDist > b.orbitRadius) {
      const excess = (hDist - b.orbitRadius) / Math.max(1.0, b.orbitRadius);
      ax += (hx / hDist) * tuning.homePullWeight * (2.2 + excess * 4.2);
      az += (hz / hDist) * tuning.homePullWeight * (2.2 + excess * 4.2);
    } else if (hDist > 0.5) {
      const tangX = -hz / hDist;
      const tangZ = hx / hDist;
      ax += tangX * 1.15;
      az += tangZ * 1.15;
    }

    const groundY = sampleHeight(b.x, b.z);
    const minSafeAlt = groundY + 4.4;
    const targetY = Math.max(minSafeAlt + 1.2, groundY + b.preferredAltitude);
    ay += (targetY - b.y) * 1.35;
    if (b.y < minSafeAlt) {
      ay += (minSafeAlt - b.y) * 9.5;
    }

    const pdx = b.x - stimulus.playerX;
    const pdy = b.y - (stimulus.playerY + 1.5);
    const pdz = b.z - stimulus.playerZ;
    const pDist = Math.hypot(pdx, pdy, pdz);
    const scatterRadius = stimulus.abilityPulseActive ? 22.0 : stimulus.playerSprinting ? 10.5 : 6.0;

    if (pDist < scatterRadius) {
      if (b.scatterTimer <= 0) {
        scatteredThisStep = true;
      }
      b.scatterTimer = 2.6;
      const invP = 1.0 / Math.max(0.5, pDist);
      const strength = stimulus.abilityPulseActive ? 18.0 : 11.5;
      ax += pdx * invP * strength;
      ay += Math.max(0.45, Math.abs(pdy) * invP) * strength * 0.9;
      az += pdz * invP * strength;
    } else if (b.scatterTimer > 0) {
      b.scatterTimer = Math.max(0, b.scatterTimer - safeDt);
    }

    const [clampedAx, clampedAy, clampedAz] = clampMagnitude3(ax, ay, az, tuning.maxForce);
    const prevVx = b.vx;
    const prevVz = b.vz;

    b.vx += clampedAx * safeDt;
    b.vy += clampedAy * safeDt;
    b.vz += clampedAz * safeDt;

    const speedLimit = b.scatterTimer > 0 ? tuning.maxSpeed * 1.35 : tuning.maxSpeed;
    const speed = Math.hypot(b.vx, b.vy, b.vz);
    if (speed > speedLimit) {
      const s = speedLimit / speed;
      b.vx *= s;
      b.vy *= s;
      b.vz *= s;
    } else if (speed < tuning.minSpeed) {
      if (speed > 1e-5) {
        const s = tuning.minSpeed / speed;
        b.vx *= s;
        b.vy *= s;
        b.vz *= s;
      } else {
        b.vx = tuning.minSpeed;
        b.vy = 0;
        b.vz = 0;
      }
    }

    const maxVy = speedLimit * 0.42;
    b.vy = Math.max(-maxVy, Math.min(maxVy, b.vy));

    b.x += b.vx * safeDt;
    b.y += b.vy * safeDt;
    b.z += b.vz * safeDt;

    const finalGround = sampleHeight(b.x, b.z);
    if (b.y < finalGround + 3.6) {
      b.y = finalGround + 3.6;
      if (b.vy < 0) b.vy = Math.abs(b.vy) * 0.5 + 1.0;
    }

    const crossTurn = prevVx * b.vz - prevVz * b.vx;
    const targetBank = Math.max(-0.68, Math.min(0.68, crossTurn * 0.14));
    b.bankAngle += (targetBank - b.bankAngle) * Math.min(1, safeDt * 6.5);

    const flapSpeed = b.scatterTimer > 0 ? 18.0 : b.style === 'crane_glide' ? 8.5 : 13.5;
    b.wingPhase += safeDt * flapSpeed;
  }

  return scatteredThisStep;
}
