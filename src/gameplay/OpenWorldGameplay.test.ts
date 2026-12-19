import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InteractionSystem } from './InteractionSystem';
import {
  evaluateNpcState,
  generateNpcProfile,
  NpcPropertyContext,
  NpcStateSnapshot,
} from '../entities/npcAi';
import {
  stepWildlifeEntityAi,
  WildlifeEntityState,
  WildlifeStimulus,
} from '../entities/wildlifeAi';
import { TerrainHeightfield } from '../world/TerrainHeightfield';
import {
  ALL_STRUCTURE_ARCHETYPES,
  STRUCTURE_REGION_CHUNKS,
  StructureArchetypeId,
} from '../world/StructurePlanner';
import { buildChunkStructures } from '../world/BuildingGenerator';
import {
  ASCII_MATERIAL_PRESETS,
  resolveAsciiMaterialPreset,
} from '../graphics/asciiWorldPresets';

describe('InteractionSystem', () => {
  it('selects the nearest forward-facing target within range and ignores out-of-range targets', () => {
    const sys = new InteractionSystem(3.0);
    let gateOpen = false;

    sys.register({
      id: 'chunk:0,0:lantern:1',
      kind: 'lantern',
      x: 0.0,
      y: 0.0,
      z: -2.4,
      getPromptLabel: () => 'Apagar Lanterna',
      onInteract: () => 'Lanterna apagada',
    });

    sys.register({
      id: 'chunk:0,0:gate:1',
      kind: 'gate',
      x: 0.2,
      y: 0.0,
      z: 2.1, // in front when yaw = 0 (+z)
      getPromptLabel: () => (gateOpen ? 'Fechar Portão' : 'Abrir Portão'),
      onInteract: () => {
        gateOpen = !gateOpen;
        return gateOpen ? 'Portão aberto' : 'Portão fechado';
      },
    });

    sys.register({
      id: 'chunk:0,0:bell:far',
      kind: 'bell',
      x: 0.0,
      y: 0.0,
      z: 6.5, // beyond 3.0m
      getPromptLabel: () => 'Tocar Sino',
      onInteract: () => 'Sino tocado',
    });

    // Player at origin facing +Z (yaw = 0)
    const prompt = sys.evaluate(0, 0, 0);
    assert.ok(prompt, 'expected an active prompt');
    assert.equal(prompt.id, 'chunk:0,0:gate:1');
    assert.equal(prompt.label, 'Abrir Portão');

    const triggered = sys.triggerActive();
    assert.ok(triggered, 'expected triggerActive to return result');
    assert.equal(triggered.feedback, 'Portão aberto');
    assert.equal(sys.getActivePrompt()?.label, 'Fechar Portão');

    // Out of range returns null
    const farPrompt = sys.evaluate(20, 20, 0);
    assert.equal(farPrompt, null);
  });

  it('supports zero-allocation updateTargetPosition and chunk prefix cleanup', () => {
    const sys = new InteractionSystem(3.0);
    sys.register({
      id: 'chunk:1,0:npc:patrol',
      kind: 'npc',
      x: 10.0,
      y: 0.0,
      z: 10.0,
      getPromptLabel: () => 'Conversar · Guardião Kenji',
      onInteract: () => 'Conversa iniciada',
    });

    assert.equal(sys.evaluate(0, 0, 0), null);
    sys.updateTargetPosition('chunk:1,0:npc:patrol', 0.0, 0.5, 1.8);
    const updated = sys.evaluate(0, 0, 0);
    assert.ok(updated);
    assert.equal(updated.id, 'chunk:1,0:npc:patrol');

    sys.unregisterByPrefix('chunk:1,0:');
    assert.equal(sys.getTargetCount(), 0);
    assert.equal(sys.getActivePrompt(), null);
  });
});

describe('NpcSystem state machine & deterministic dialogue profiles', () => {
  const flatGround = (x: number, z: number): number => 1.2 + Math.sin(x * 0.1 + z * 0.1) * 0.2;
  const noWater = (): boolean => false;

  it('transitions cleanly across patrol_property -> greet_player -> talk and back', () => {
    const npc: NpcStateSnapshot = {
      id: 'npc_test_guardian',
      archetype: 'guardian',
      state: 'patrol_property',
      x: 10.0,
      y: 1.2,
      z: 10.0,
      yaw: 0,
      homeX: 10.0,
      homeZ: 10.0,
      patrolRadius: 2.5,
      patrolAngle: 0,
      patrolSpeed: 0.5,
      talkTimer: 0,
      stateTimer: 5.0,
    };

    // Far player -> continues patrolling and updates elevation
    const s1 = evaluateNpcState(npc, 30.0, 30.0, 0.05, flatGround, noWater);
    assert.equal(s1, 'patrol_property');
    assert.ok(Math.abs(npc.y - flatGround(npc.x, npc.z)) < 1e-6);

    // Player approaches within 4.5m -> greets player
    const s2 = evaluateNpcState(npc, npc.x + 2.5, npc.z, 0.05, flatGround, noWater);
    assert.equal(s2, 'greet_player');

    // Begin conversation -> talk state
    npc.talkTimer = 10.0;
    const s3 = evaluateNpcState(npc, npc.x + 2.0, npc.z, 0.05, flatGround, noWater);
    assert.equal(s3, 'talk');
    assert.ok(npc.talkTimer < 10.0);

    // Player walks away (> 7.5m) -> ends talk & resumes patrol
    evaluateNpcState(npc, npc.x + 12.0, npc.z, 0.05, flatGround, noWater);
    assert.equal(npc.talkTimer, 0);
    const s4 = evaluateNpcState(npc, npc.x + 12.0, npc.z, 0.05, flatGround, noWater);
    assert.equal(s4, 'patrol_property');
  });

  it('reverses patrol direction rather than stepping into water', () => {
    const npc: NpcStateSnapshot = {
      id: 'npc_water_guard',
      archetype: 'guardian',
      state: 'patrol_property',
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      homeX: 0,
      homeZ: 0,
      patrolRadius: 3.0,
      patrolAngle: 0,
      patrolSpeed: 0.6,
      talkTimer: 0,
      stateTimer: 5.0,
    };

    const initialSpeed = npc.patrolSpeed;
    evaluateNpcState(npc, 20, 20, 0.05, flatGround, () => true);
    assert.equal(npc.x, 0);
    assert.equal(npc.z, 0);
    assert.equal(npc.patrolSpeed, -initialSpeed);
  });

  it('generates deterministic Portuguese profiles and contextual actions per archetype', () => {
    const prop: NpcPropertyContext = {
      id: 'prop_0_0',
      name: 'Santuário da Névoa',
      type: 'Santuário',
      faction: 'Ordem da Névoa',
      centerX: 11.5,
      centerZ: -13.5,
      radius: 8.5,
    };

    const monkA = generateNpcProfile('n1', 'monk', 12345, 'highland_cliffs', prop);
    const monkB = generateNpcProfile('n1', 'monk', 12345, 'highland_cliffs', prop);
    assert.deepEqual(monkA, monkB);
    assert.equal(monkA.actionKind, 'bless_stamina');
    assert.ok(monkA.lore.includes('Santuário da Névoa'));

    const guardian = generateNpcProfile('n2', 'guardian', 54321, 'shadow_forest', prop);
    assert.equal(guardian.actionKind, 'light_lanterns');

    const merchant = generateNpcProfile('n3', 'merchant', 777, 'misty_wetlands', prop);
    assert.equal(merchant.actionKind, 'mark_landmark');
  });
});

describe('WildlifeSystem AI state machine', () => {
  const terrainHeight = (x: number, z: number): number => 0.5 + x * 0.02 - z * 0.01;
  const dryLand = (): boolean => false;

  it('transitions Deer from graze -> alert -> flee when player sprints or uses [E]', () => {
    const deer: WildlifeEntityState = {
      id: 'deer_1',
      species: 'deer',
      state: 'graze',
      x: 0,
      y: 0.5,
      z: 0,
      yaw: 0,
      vx: 0,
      vz: 0,
      homeX: 0,
      homeZ: 0,
      baseAltitude: 0,
      stateTimer: 4.0,
      animPhase: 0,
      soundCooldown: 0,
    };

    const farStimulus: WildlifeStimulus = {
      playerX: 25,
      playerY: 0,
      playerZ: 0,
      playerSprinting: false,
      playerSpeed: 0,
      abilityPulseActive: false,
    };
    const soundFar = stepWildlifeEntityAi(deer, farStimulus, 0.05, terrainHeight, dryLand);
    assert.equal(deer.state, 'graze');
    assert.equal(soundFar, false);

    // Walking within 11.5m puts deer on alert
    const alertStimulus: WildlifeStimulus = {
      playerX: 8.0,
      playerY: 0,
      playerZ: 0,
      playerSprinting: false,
      playerSpeed: 4.0,
      abilityPulseActive: false,
    };
    stepWildlifeEntityAi(deer, alertStimulus, 0.05, terrainHeight, dryLand);
    assert.equal(deer.state, 'alert');

    // Sprinting within 10.5m triggers flee away from player + emits audio cue
    const startX = deer.x;
    const sprintStimulus: WildlifeStimulus = {
      playerX: 8.0,
      playerY: 0,
      playerZ: 0,
      playerSprinting: true,
      playerSpeed: 9.2,
      abilityPulseActive: false,
    };
    const bolted = stepWildlifeEntityAi(deer, sprintStimulus, 0.05, terrainHeight, dryLand);
    assert.equal(deer.state, 'flee');
    assert.equal(bolted, true);
    assert.ok(deer.x < startX, 'deer should flee away from player at +X');
    assert.ok(Math.abs(deer.y - terrainHeight(deer.x, deer.z)) < 1e-6);
  });

  it('startles perched Nocturnal Crow into circling flight with spatial audio cue', () => {
    const crow: WildlifeEntityState = {
      id: 'crow_1',
      species: 'crow',
      state: 'perch',
      x: 4.0,
      y: 4.5,
      z: -4.0,
      yaw: 0,
      vx: 0,
      vz: 0,
      homeX: 4.0,
      homeZ: -4.0,
      baseAltitude: 8.0,
      stateTimer: 0,
      animPhase: 0,
      soundCooldown: 0,
    };

    const startle: WildlifeStimulus = {
      playerX: 5.0,
      playerY: 0.5,
      playerZ: -5.0,
      playerSprinting: false,
      playerSpeed: 5.0,
      abilityPulseActive: false,
    };

    const cawed = stepWildlifeEntityAi(crow, startle, 0.05, terrainHeight, dryLand);
    assert.equal(crow.state, 'circle_fly');
    assert.equal(cawed, true);
    assert.ok(crow.y > terrainHeight(crow.x, crow.z) + 4.0, 'crow should climb above terrain');
  });

  it('causes Spirit Fox to observe from medium distance and flee only when rushed closely', () => {
    const fox: WildlifeEntityState = {
      id: 'fox_1',
      species: 'fox',
      state: 'wander',
      x: 0,
      y: 0.5,
      z: 0,
      yaw: 0,
      vx: 0,
      vz: 0,
      homeX: 0,
      homeZ: 0,
      baseAltitude: 0,
      stateTimer: 0,
      animPhase: 0,
      soundCooldown: 0,
    };

    const mediumWatch: WildlifeStimulus = {
      playerX: 6.5,
      playerY: 0.5,
      playerZ: 0,
      playerSprinting: false,
      playerSpeed: 3.0,
      abilityPulseActive: false,
    };
    const alerted = stepWildlifeEntityAi(fox, mediumWatch, 0.05, terrainHeight, dryLand);
    assert.equal(fox.state, 'alert');
    assert.equal(alerted, true);

    fox.soundCooldown = 0;
    const rush: WildlifeStimulus = {
      playerX: 2.5,
      playerY: 0.5,
      playerZ: 0,
      playerSprinting: true,
      playerSpeed: 9.2,
      abilityPulseActive: false,
    };
    const fled = stepWildlifeEntityAi(fox, rush, 0.05, terrainHeight, dryLand);
    assert.equal(fox.state, 'flee');
    assert.equal(fled, true);
  });
});

describe('Module B: Macro-Region StructurePlanner & Biome Diversity', () => {
  it('enforces at most 1 structure per 3x3 macro-region and keeps >=80% of chunks pure wilderness', () => {
    const terrain = new TerrainHeightfield('KUROJI-7713');
    const regionCounts = new Map<string, number>();
    let totalChunks = 0;
    let occupiedChunks = 0;

    for (let cx = -7; cx <= 7; cx++) {
      for (let cz = -7; cz <= 7; cz++) {
        totalChunks++;
        const spec = terrain.getChunkPropertySpec(cx, cz);
        if (spec) {
          occupiedChunks++;
          const regKey = `${Math.floor(cx / STRUCTURE_REGION_CHUNKS)},${Math.floor(cz / STRUCTURE_REGION_CHUNKS)}`;
          regionCounts.set(regKey, (regionCounts.get(regKey) ?? 0) + 1);
          assert.equal(spec.chunkX, cx);
          assert.equal(spec.chunkZ, cz);
        }
      }
    }

    const wildernessRatio = (totalChunks - occupiedChunks) / totalChunks;
    assert.ok(
      wildernessRatio >= 0.8,
      `expected >=80% wilderness chunks, got ${(wildernessRatio * 100).toFixed(1)}% (${occupiedChunks}/${totalChunks} occupied)`
    );

    for (const [regKey, count] of regionCounts.entries()) {
      assert.ok(count <= 1, `macro-region ${regKey} exceeded max 1 structure (found ${count})`);
    }

    // Module 1 requirement: central 1,152x1,152m reserved capital (including chunk (0,0)) receives ZERO random rural structures
    assert.equal(
      terrain.getChunkPropertySpec(0, 0),
      null,
      'reserved central capital chunk (0,0) must not receive random rural structures'
    );

    // Determinism check on an outer rural continent chunk
    let sampleRuralSpec = null;
    for (let cx = 13; cx <= 28 && !sampleRuralSpec; cx++) {
      for (let cz = -15; cz <= 15 && !sampleRuralSpec; cz++) {
        sampleRuralSpec = terrain.getChunkPropertySpec(cx, cz);
      }
    }
    assert.ok(sampleRuralSpec, 'expected deterministic rural structures outside the reserved capital');
    assert.ok(sampleRuralSpec.padHeight > terrain.waterLevel + 0.1, 'rural structure must sit above waterLevel');

    const terrainClone = new TerrainHeightfield('KUROJI-7713');
    assert.deepEqual(
      terrainClone.getChunkPropertySpec(sampleRuralSpec.chunkX, sampleRuralSpec.chunkZ),
      sampleRuralSpec
    );
  });

  it('generates multiple distinct biome-aligned archetypes with rare grand_pagoda_shrine and non-flattening river_crossing', () => {
    const counts = new Map<StructureArchetypeId, number>();
    let highlandTotal = 0;
    let highlandPagodas = 0;
    let totalStructures = 0;

    const seeds = ['KUROJI-7713', 'SHOGUN-2026', 'HIGHLAND-42', 'WETLANDS-99'];
    for (const seed of seeds) {
      const terrain = new TerrainHeightfield(seed);
      for (let cx = -15; cx <= 15; cx++) {
        for (let cz = -15; cz <= 15; cz++) {
          const spec = terrain.getChunkPropertySpec(cx, cz);
          if (!spec) continue;
          totalStructures++;
          counts.set(spec.archetype, (counts.get(spec.archetype) ?? 0) + 1);

          if (spec.biome === 'highland_cliffs') {
            highlandTotal++;
            if (spec.archetype === 'grand_pagoda_shrine') highlandPagodas++;
          }

          if (spec.archetype === 'river_crossing') {
            assert.equal(spec.flattenTerrain, false, 'river_crossing must not flatten its river channel dry');
          } else {
            assert.equal(spec.flattenTerrain, true, `${spec.archetype} must flatten its foundation pad`);
          }
        }
      }
    }

    assert.ok(totalStructures >= 40, `expected broad structure sample, got ${totalStructures}`);
    assert.ok(
      counts.size >= 5,
      `expected at least 5 of 6 distinct archetypes across world sweep, got ${counts.size}: ${Array.from(counts.keys()).join(', ')}`
    );

    const pagodaCount = counts.get('grand_pagoda_shrine') ?? 0;
    assert.ok(pagodaCount >= 1, 'grand_pagoda_shrine should still appear as a rare landmark');
    assert.ok(
      pagodaCount / totalStructures < 0.22,
      `grand_pagoda_shrine must remain rare (got ${pagodaCount}/${totalStructures})`
    );
    if (highlandTotal >= 10) {
      assert.ok(
        highlandPagodas / highlandTotal < 0.35,
        `grand_pagoda_shrine should be rare even inside highland_cliffs (${highlandPagodas}/${highlandTotal})`
      );
    }

    // Sanity check catalog completeness
    assert.equal(ALL_STRUCTURE_ARCHETYPES.length, 6);
  });

  it('defines dedicated ASCII fauna material presets with dark nocturnal and amber spirit palettes', () => {
    const faunaPresets = ['wildlifeDarkCoat', 'spiritFoxAmber', 'ravenSilhouette'] as const;
    for (const id of faunaPresets) {
      assert.ok(ASCII_MATERIAL_PRESETS[id], `missing ASCII fauna preset ${id}`);
      const resolved = resolveAsciiMaterialPreset(id);
      assert.ok(resolved.density >= 0.5 && resolved.density <= 8.0);
      assert.ok(resolved.charScale >= 0.05 && resolved.charScale <= 4.0);
      assert.ok(resolved.primaryColor !== 0xffffff, `fauna preset ${id} must not be plain white plastic`);
    }
    assert.ok(
      (ASCII_MATERIAL_PRESETS.spiritFoxAmber.emissiveLift ?? 0) > 0 &&
        (ASCII_MATERIAL_PRESETS.spiritFoxAmber.rimStrength ?? 0) >= 0.7,
      'spiritFoxAmber should carry subtle amber luminescence and rim glow'
    );
  });

  it('builds valid merged geometries with finite bounding spheres (zero NaNs) across generated archetypes', () => {
    const builtArchetypes = new Set<StructureArchetypeId>();
    const terrain = new TerrainHeightfield('KUROJI-7713');

    // Scan across outer continent chunks (outside [-12, 11] central capital reservation)
    for (let cx = -28; cx <= 28 && builtArchetypes.size < 6; cx++) {
      for (let cz = -28; cz <= 28 && builtArchetypes.size < 6; cz++) {
        const spec = terrain.getChunkPropertySpec(cx, cz);
        if (!spec || builtArchetypes.has(spec.archetype)) continue;
        builtArchetypes.add(spec.archetype);

        const res = buildChunkStructures(cx, cz, terrain);
        const geos = [
          res.stoneGeometry,
          res.timberGeometry,
          res.roofSlateGeometry,
          res.emissiveWarmGeometry,
        ];
        for (const g of geos) {
          if (!g) continue;
          g.computeBoundingSphere();
          assert.ok(
            g.boundingSphere && Number.isFinite(g.boundingSphere.radius),
            `archetype ${spec.archetype} produced non-finite boundingSphere radius`
          );
          g.dispose();
        }
      }
    }
    assert.ok(builtArchetypes.size >= 4, `expected to validate >=4 archetypes, got ${builtArchetypes.size}`);
  });
});

