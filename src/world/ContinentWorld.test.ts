import assert from 'node:assert/strict';
import test from 'node:test';
import { createBiomeWeights } from './BiomeSystem';
import {
  CITY_RESERVATION_HALF_SPAN,
  CONTINENT_BASE_RADIUS,
  CONTINENT_BRIDGE_SPOTS,
  CONTINENT_HARD_LIMIT,
  CONTINENT_PORTS,
  FOREST_LAKE_CENTER,
  FOREST_LAKE_RADIUS,
  OPEN_WORLD_WATER_LEVEL,
  TerrainHeightfield,
} from './TerrainHeightfield';
import { WorldTimeWeatherController } from './WorldTimeWeather';
import { resolveNpcDailyRoutine } from '../entities/npcAi';
import { WildlifeEntityState, stepWildlifeEntityAi } from '../entities/wildlifeAi';

function sampleBiomeAt(hf: TerrainHeightfield, x: number, z: number) {
  return hf.sampleBiomeWeightsInto(x, z, createBiomeWeights());
}

test('Finite organic continent has inland land at center and deep surrounding ocean past CONTINENT_HARD_LIMIT', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-01');

  // Center capital is firmly inland & above water
  assert.ok(hf.sampleCoastSignedDistance(0, 0) > 250, 'Capital center must be deep inland');
  assert.ok(hf.getHeight(0, 0) > OPEN_WORLD_WATER_LEVEL + 2.0, 'Capital elevation must stay well above sea level');

  // Far perimeter beyond CONTINENT_HARD_LIMIT is surrounded by deep ocean on all 8 compass bearings
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const x = Math.cos(angle) * (CONTINENT_HARD_LIMIT + 12);
    const z = Math.sin(angle) * (CONTINENT_HARD_LIMIT + 12);
    const coastSdf = hf.sampleCoastSignedDistance(x, z);
    const h = hf.getHeight(x, z);
    assert.ok(coastSdf < -20, `Compass bearing ${i} beyond hard limit must be offshore ocean (got ${coastSdf})`);
    assert.ok(h < OPEN_WORLD_WATER_LEVEL - 1.5, `Compass bearing ${i} beyond hard limit must be deep ocean (got ${h})`);
  }

  // Organic coastline varies naturally around CONTINENT_BASE_RADIUS (not a rigid square or perfect circle)
  const sampleSdfs = [
    hf.sampleCoastSignedDistance(CONTINENT_BASE_RADIUS, 0),
    hf.sampleCoastSignedDistance(-CONTINENT_BASE_RADIUS, 0),
    hf.sampleCoastSignedDistance(0, CONTINENT_BASE_RADIUS),
    hf.sampleCoastSignedDistance(0, -CONTINENT_BASE_RADIUS),
  ];
  const minSdf = Math.min(...sampleSdfs);
  const maxSdf = Math.max(...sampleSdfs);
  assert.ok(maxSdf - minSdf > 10, 'Coastline SDF should vary organically across cardinal bearings');
});

test('Cardinal biomes map to North Snowy Highlands, West Forest/Groves, East Savanna/Desert, South Wetlands/Beaches, and Forest Mirror Lake with smooth transitions', () => {
  const hf = new TerrainHeightfield('KUROJI-CONTINENT-01');

  // Reserved central capital core (0,0) keeps reservation weight = 1 without introducing an extra BiomeId
  assert.equal(hf.getCityReservationWeight(0, 0), 1.0, 'Center (0,0) must be inside reserved capital area');
  assert.equal(sampleBiomeAt(hf, 0, 0), 'moonlit_plains', 'Reserved center defaults to neutral moonlit_plains terrain');

  const northBiome = sampleBiomeAt(hf, 0, -1250);
  assert.ok(
    northBiome === 'snowy_highlands' || northBiome === 'highland_cliffs',
    `North (-Z) must be snowy highlands or cliffs (got ${northBiome})`
  );

  const westBiome = sampleBiomeAt(hf, -1100, 0);
  assert.equal(westBiome, 'shadow_forest', `West (-X) must favor shadow_forest (got ${westBiome})`);

  const eastMidBiome = sampleBiomeAt(hf, 860, 0);
  assert.equal(eastMidBiome, 'savanna', `Mid-East (+X) must favor savanna (got ${eastMidBiome})`);

  const eastFarBiome = sampleBiomeAt(hf, 1380, 0);
  assert.equal(eastFarBiome, 'desert', `Far-East (+X) must transition into desert (got ${eastFarBiome})`);

  const southInlandBiome = sampleBiomeAt(hf, 0, 1050);
  assert.ok(
    southInlandBiome === 'misty_wetlands' || southInlandBiome === 'coastal_beach',
    `South inland (+Z) must favor wetlands/deltas (got ${southInlandBiome})`
  );

  const southCoastBiome = sampleBiomeAt(hf, 0, 1520);
  assert.equal(southCoastBiome, 'coastal_beach', `South coast (+Z) must be coastal_beach (got ${southCoastBiome})`);

  // Forest Mirror Lake basin is submerged & surrounded by dense shadow_forest
  const lakeCenterH = hf.getHeight(FOREST_LAKE_CENTER.x, FOREST_LAKE_CENTER.z);
  assert.ok(
    lakeCenterH < OPEN_WORLD_WATER_LEVEL - 0.8,
    `Forest Mirror Lake center must be deep water (got ${lakeCenterH})`
  );
  const lakeShoreBiome = sampleBiomeAt(
    hf,
    FOREST_LAKE_CENTER.x,
    FOREST_LAKE_CENTER.z + FOREST_LAKE_RADIUS + 8
  );
  assert.equal(lakeShoreBiome, 'shadow_forest', 'Forest Mirror Lake must sit inside dense forest');

  // Smooth transition check across the 1,152x1,152m reserved capital boundary
  const capWInside = hf.getCityReservationWeight(CITY_RESERVATION_HALF_SPAN - 4, 0);
  const capWOutside = hf.getCityReservationWeight(CITY_RESERVATION_HALF_SPAN + 18, 0);
  assert.ok(capWInside > 0.2 && capWInside < 1.0, 'Capital reservation boundary blends smoothly');
  assert.ok(capWOutside < capWInside, 'Capital reservation weight falls off smoothly outside border');
});

test('1-hour real-time day/night cycle (3600s) drives solar/lunar factors, stars, and timeScale cleanly', () => {
  const ctrl = new WorldTimeWeatherController({ initialHour: 12.0, initialWeather: 'clear', seed: 42 });
  assert.equal(ctrl.periodSeconds, 3600, 'Default cycle period must be exactly 1 real-time hour (3600s)');
  assert.equal(ctrl.getTimeScale(), 1.0, 'Default timeScale must be 1.0x');

  // High noon
  const noon = ctrl.update(0.016, 'moonlit_plains');
  assert.ok(noon.dayFactor > 0.85, `Expected bright noon dayFactor > 0.85 (got ${noon.dayFactor})`);
  assert.ok(noon.starsVisibility < 0.05, 'Stars must not be visible at high noon');

  // Advance by 900 real seconds (= 6 in-game hours at 1.0x -> 18:00)
  for (let i = 0; i < 4500; i++) {
    ctrl.update(0.2, 'moonlit_plains');
  }
  assert.ok(Math.abs(ctrl.snapshot.hour24 - 18.0) < 0.05, `Expected ~18:00 after 900s (got ${ctrl.snapshot.hour24})`);

  // Midnight
  ctrl.setHour(23.5);
  const midnight = ctrl.update(0.016, 'shadow_forest');
  assert.ok(midnight.nightFactor > 0.85, `Expected nightFactor > 0.85 at 23:30 (got ${midnight.nightFactor})`);
  assert.ok(midnight.starsVisibility > 0.7, `Expected clear midnight starsVisibility > 0.7 (got ${midnight.starsVisibility})`);
  assert.ok(midnight.artificialLightFactor > 0.7, 'Capital neons/streetlamps must glow brightly at night');
});

test('Dynamic weather accumulates persistent post-rain puddles during storms and evaporates gradually in clear sky', () => {
  const ctrl = new WorldTimeWeatherController({ initialHour: 16.0, initialWeather: 'clear', seed: 7 });
  const clearStart = ctrl.snapshot.puddleLevel;

  // Trigger torrential storm
  ctrl.setWeatherState('storm', true);
  assert.equal(ctrl.snapshot.weather, 'storm');
  assert.ok(ctrl.snapshot.rainIntensity > 0.9, 'Storm must produce heavy rain intensity');
  assert.ok(ctrl.snapshot.puddleLevel > 0.9, 'Torrential storm must saturate puddles');

  // Switch to clear (non-instant) and verify puddles persist before slowly evaporating
  ctrl.setWeatherState('clear', false);
  for (let i = 0; i < 15; i++) {
    ctrl.update(0.2, 'moonlit_plains');
  }
  const after3sClear = ctrl.snapshot.puddleLevel;
  assert.ok(after3sClear > 0.75, `Post-rain puddles must persist immediately after rain (got ${after3sClear})`);

  // Run longer clear period and confirm gradual evaporation
  for (let i = 0; i < 200; i++) {
    ctrl.update(0.2, 'moonlit_plains');
  }
  const after43sClear = ctrl.snapshot.puddleLevel;
  assert.ok(after43sClear < after3sClear, 'Puddles must evaporate gradually once rain stops');
  assert.ok(clearStart < 0.5, 'Initial clear puddle baseline stays low');
});

test('Continent includes 8 bridges/footbridges and 4 coastal harbors across all cardinal coasts', () => {
  assert.equal(CONTINENT_BRIDGE_SPOTS.length, 8, 'Expected 8 continental bridges/footbridges');
  assert.equal(CONTINENT_PORTS.length, 4, 'Expected 4 cardinal coastal ports');

  // Static CONTINENT_PORTS align to the default-seed organic shoreline
  const hf = new TerrainHeightfield();
  for (const port of CONTINENT_PORTS) {
    const sdf = hf.sampleCoastSignedDistance(port.x, port.z);
    assert.ok(
      sdf > -45 && sdf < 120,
      `Port ${port.id} should sit near the coastline (got coast SDF ${sdf})`
    );
  }
});

test('NPC daily/storm routines and domestic village wildlife respond deterministically', () => {
  assert.equal(resolveNpcDailyRoutine(11.0, false), 'work_market');
  assert.equal(resolveNpcDailyRoutine(19.0, false), 'evening_gather');
  assert.equal(resolveNpcDailyRoutine(2.0, false), 'shelter_night');
  assert.equal(resolveNpcDailyRoutine(11.0, true), 'storm_shelter');

  const domesticFox: WildlifeEntityState = {
    id: 'village_fox',
    species: 'fox',
    state: 'wander',
    x: 2,
    y: 1,
    z: 2,
    yaw: 0,
    vx: 0,
    vz: 0,
    homeX: 0,
    homeZ: 0,
    baseAltitude: 1,
    stateTimer: 1.5,
    animPhase: 0,
    soundCooldown: 1,
    domestic: true,
  };
  stepWildlifeEntityAi(
    domesticFox,
    {
      playerX: 4,
      playerY: 1,
      playerZ: 2,
      playerSprinting: false,
      playerSpeed: 2.5,
      abilityPulseActive: false,
      hour24: 14,
      isStorming: false,
    },
    0.04,
    () => 1.0,
    () => false
  );
  assert.notEqual(domesticFox.state, 'flee', 'Domestic village companion should remain calm near walking player');
});
