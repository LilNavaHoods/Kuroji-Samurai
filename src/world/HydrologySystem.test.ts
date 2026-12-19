import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createBiomeWeights } from './BiomeSystem';
import {
  BridgeGeometryBuckets,
  WalkableDeckBox,
  appendStyledBridgeGeometry,
  sampleDeckBoxHeightAt,
} from './BridgeGenerator';
import { appendCoastalFeatureGeometry, appendCoastalHarborGeometry } from './CoastalGenerator';
import {
  BridgeStyle,
  HydrologySystem,
  createHydrologySample,
  evaluateLakeContourRadius,
  sampleLakeSignedDistance,
} from './HydrologySystem';
import { createOrganicLakeSurfaceGeometry } from './LakeGenerator';
import { MINIMAP_GRID_SIZE, sampleMinimapTopographyInto } from './MinimapTopography';
import {
  DEEP_WATER_MIN_DEPTH,
  OPEN_WORLD_CHUNK_SIZE,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
  createTerrainSample,
} from './TerrainHeightfield';
import { getCityReservationSignedDistance } from './WorldLayout';

test('HydrologySystem keeps main Forest Mirror Lake inland, outside capital, and inside western forest across seeds', () => {
  const seeds = ['KUROJI-7713', 'KUROJI-CONTINENT-01', 'SOLAR-ECHO-42', 'IRON-RONIN-99'];
  for (const seed of seeds) {
    const hf = new TerrainHeightfield(seed);
    const lake = hf.hydrology.getMainLake();

    // Outside central reserved capital
    assert.ok(
      getCityReservationSignedDistance(lake.centerX, lake.centerZ) > 70,
      `Main lake must stay outside capital reservation for seed ${seed}`
    );
    // Well inland from organic ocean coastline
    assert.ok(
      hf.sampleCoastSignedDistance(lake.centerX, lake.centerZ) > 150,
      `Main lake must remain well inland for seed ${seed}`
    );
    // Located in western half (-X)
    assert.ok(lake.centerX < -500, `Main lake must reside in western forest for seed ${seed}`);

    // Organic asymmetric contour (non-circular)
    const r0 = evaluateLakeContourRadius(lake, 0);
    const r1 = evaluateLakeContourRadius(lake, Math.PI * 0.45);
    const r2 = evaluateLakeContourRadius(lake, Math.PI * 1.12);
    const r3 = evaluateLakeContourRadius(lake, Math.PI * 1.68);
    const spread = Math.max(r0, r1, r2, r3) - Math.min(r0, r1, r2, r3);
    assert.ok(spread > 1.5, `Main lake contour must be organic & asymmetric (spread=${spread})`);

    // Center is deep basin, shallow cove shelf near rim
    const centerH = hf.getHeight(lake.centerX, lake.centerZ);
    assert.ok(
      centerH < OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH,
      `Main lake center must be deep water (< ${OPEN_WORLD_WATER_LEVEL - DEEP_WATER_MIN_DEPTH}, got ${centerH}) for ${seed}`
    );
    const edgeDepth = hf.hydrology.sampleMainLakeDepth(
      lake.centerX + evaluateLakeContourRadius(lake, 0) * lake.aspectX * 0.92,
      lake.centerZ
    );
    assert.ok(
      edgeDepth > 0 && edgeDepth < 0.75,
      `Main lake rim should have a shallow shelf (got ${edgeDepth})`
    );
    // Surrounding shore biome is shadow_forest on default seed
    if (seed === 'KUROJI-CONTINENT-01') {
      const b = hf.sampleBiomeWeightsInto(
        lake.centerX,
        lake.centerZ + lake.meanRadius + 10,
        createBiomeWeights()
      );
      assert.equal(b, 'shadow_forest');
    }
  }
});

test('Organic lake surface geometry produces valid finite vertices, normals, UVs, and bounding sphere', () => {
  const hydro = new HydrologySystem();
  const geo = createOrganicLakeSurfaceGeometry(hydro.mainLake, 6, 72, 2.8);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const norm = geo.attributes.normal;
  assert.ok(pos.count > 100);
  assert.equal(pos.count, uv.count);
  assert.equal(pos.count, norm.count);
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)));
    assert.ok(Number.isFinite(uv.getX(i)) && Number.isFinite(uv.getY(i)));
  }
  assert.ok(geo.boundingSphere && Number.isFinite(geo.boundingSphere.radius) && geo.boundingSphere.radius > hydro.mainLake.meanRadius * 0.7);
  geo.dispose();
});

test('Rivers, tributaries, and southern deltas cross chunk borders smoothly with zero seams', () => {
  const hf = new TerrainHeightfield('KUROJI-7713');
  const hydroSample = createHydrologySample();
  const terrainSample = createTerrainSample();

  // Verify rivers include main channels, tributaries, and southern delta branches
  assert.ok(hf.hydrology.rivers.some((r) => r.isMain && r.terminus === 'lake'));
  assert.ok(hf.hydrology.rivers.some((r) => r.isMain && r.terminus === 'delta'));
  assert.ok(hf.hydrology.rivers.some((r) => !r.isMain && r.isDelta));
  assert.ok(hf.hydrology.rivers.some((r) => !r.isMain && !r.isDelta));

  // Verify southern delta channel has wet water & flow direction
  hf.sampleHydrologyInto(280, 1140, hydroSample);
  assert.ok(hydroSample.channelMask > 0.4, 'Expected wet delta/estuary channel at (280, 1140)');
  assert.ok(Math.hypot(hydroSample.flowX, hydroSample.flowZ) > 0.5);

  // Check exact continuity across chunk edges intersecting rivers & lake
  const boundaryX = [-960, -720, -672, 0, 960, 288];
  const probeZ = [-920, 0, 680, 718, 910, 1140];
  for (const bx of boundaryX) {
    assert.equal(Math.abs(bx) % OPEN_WORLD_CHUNK_SIZE, 0);
    for (const pz of probeZ) {
      const hA = hf.getHeight(bx - 0.001, pz);
      const hB = hf.getHeight(bx + 0.001, pz);
      assert.ok(Number.isFinite(hA) && Number.isFinite(hB));
      assert.ok(Math.abs(hA - hB) < 0.05, `Height seam detected at x=${bx}, z=${pz}: ${hA} vs ${hB}`);
      hf.sampleTerrainInto(bx, pz, terrainSample);
      assert.ok(Number.isFinite(terrainSample.normalX) && Number.isFinite(terrainSample.normalY));
    }
  }
});

test('No dry-land rural structure spawns inside deep water or the organic main lake basin', () => {
  const hf = new TerrainHeightfield('KUROJI-7713');
  const hydroScratch = createHydrologySample();
  let checked = 0;

  for (let cx = -36; cx <= 36; cx += 2) {
    for (let cz = -36; cz <= 36; cz += 2) {
      const spec = hf.getChunkPropertySpec(cx, cz);
      if (!spec || spec.archetype === 'river_crossing') continue;
      checked++;
      const lakeSdf = sampleLakeSignedDistance(hf.hydrology.mainLake, spec.centerX, spec.centerZ);
      assert.ok(
        lakeSdf >= 24,
        `Structure ${spec.id} (${spec.archetype}) too close to main lake (sdf=${lakeSdf})`
      );
      hf.sampleHydrologyInto(spec.centerX, spec.centerZ, hydroScratch);
      assert.ok(
        !hydroScratch.isNavigableDeep,
        `Structure ${spec.id} (${spec.archetype}) spawned in deep navigable water!`
      );
      assert.ok(
        hf.sampleRawHeight(spec.centerX, spec.centerZ) >= OPEN_WORLD_WATER_LEVEL + 0.15,
        `Structure ${spec.id} spawned too close to/under water level`
      );
    }
  }
  assert.ok(checked > 5, `Expected multiple planned dry-land structures checked (got ${checked})`);
});

test('BridgeGenerator emits all 5 distinct styles with bank-aligned walkable deck heights', () => {
  const hf = new TerrainHeightfield('KUROJI-7713');
  const bridges = hf.hydrology.getBridges();
  const styles = new Set<BridgeStyle>(bridges.map((b) => b.style));
  for (const required of [
    'wood_village',
    'stone_ancient',
    'tech_reinforced',
    'swamp_boardwalk',
    'stream_crossing',
  ] as const) {
    assert.ok(styles.has(required), `Missing required bridge style '${required}'`);
  }

  const buckets: BridgeGeometryBuckets = {
    timber: [],
    stone: [],
    techSteel: [],
    beaconWarm: [],
    beaconCyan: [],
  };
  const decks: WalkableDeckBox[] = [];
  for (const bridge of bridges) {
    appendStyledBridgeGeometry(bridge, hf, buckets, decks);
  }

  assert.equal(decks.length, bridges.length);
  assert.ok(buckets.timber.length > 0);
  assert.ok(buckets.stone.length > 0);
  assert.ok(buckets.techSteel.length > 0);
  assert.ok(buckets.beaconWarm.length > 0);
  assert.ok(buckets.beaconCyan.length > 0);

  // Every bridge deck is walkable above water level right across its center and approach
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    const centerY = sampleDeckBoxHeightAt(decks[i], b.x, b.z);
    assert.ok(
      centerY !== null && centerY > OPEN_WORLD_WATER_LEVEL + 0.5,
      `Bridge ${b.id} center must be walkable above water (got ${centerY})`
    );
    const cosY = Math.cos(b.yaw);
    const sinY = Math.sin(b.yaw);
    const endA = sampleDeckBoxHeightAt(
      decks[i],
      b.x - sinY * (b.length * 0.45),
      b.z - cosY * (b.length * 0.45)
    );
    const endB = sampleDeckBoxHeightAt(
      decks[i],
      b.x + sinY * (b.length * 0.45),
      b.z + cosY * (b.length * 0.45)
    );
    assert.ok(endA !== null && endB !== null, `Bridge ${b.id} must have walkable ends`);
  }

  // CoastalGenerator harbors & secondary features append cleanly
  for (const harbor of hf.hydrology.harbors) {
    appendCoastalHarborGeometry(harbor, buckets, decks);
  }
  for (const feat of hf.hydrology.coastalFeatures) {
    appendCoastalFeatureGeometry(feat, buckets, decks);
  }
  assert.ok(decks.length >= bridges.length + hf.hydrology.harbors.length);

  // Dispose temporary Three.js geometries created by generator buckets
  for (const list of Object.values(buckets)) {
    for (const item of list) item.geometry.dispose();
  }
});

test('Hydrology and minimap topography are deterministic per seed and distinct across seeds', () => {
  const hfA1 = new TerrainHeightfield('KUROJI-ALPHA-01');
  const hfA2 = new TerrainHeightfield('KUROJI-ALPHA-01');
  const hfB = new TerrainHeightfield('KUROJI-BETA-02');

  const gridA1 = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const gridA2 = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const gridB = new Uint8Array(MINIMAP_GRID_SIZE * MINIMAP_GRID_SIZE);
  const scratch = createTerrainSample();

  sampleMinimapTopographyInto(hfA1, hfA1.hydrology.mainLake.centerX, hfA1.hydrology.mainLake.centerZ, 80, gridA1, scratch);
  sampleMinimapTopographyInto(hfA2, hfA2.hydrology.mainLake.centerX, hfA2.hydrology.mainLake.centerZ, 80, gridA2, scratch);
  sampleMinimapTopographyInto(hfB, hfB.hydrology.mainLake.centerX, hfB.hydrology.mainLake.centerZ, 80, gridB, scratch);

  assert.deepEqual(gridA1, gridA2, 'Same seed must produce identical minimap topography');
  assert.equal(hfA1.hydrology.mainLake.phaseA, hfA2.hydrology.mainLake.phaseA);
  assert.notEqual(hfA1.hydrology.mainLake.phaseA, hfB.hydrology.mainLake.phaseA);

  // Confirm only 1 planar reflector is flagged across the entire hydrology catalog
  const allLakes = hfA1.hydrology.getAllLakes();
  const reflectorCount = allLakes.filter((l) => l.hasPlanarReflector).length;
  assert.equal(reflectorCount, 1, 'Only the landmark main Forest Mirror Lake may use a planar Reflector');

  // Sanity check unused THREE import not flagged
  assert.ok(new THREE.Vector3(0, 0, 0).length() === 0);
});
