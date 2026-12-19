import type { NpcArchetype } from './npcAi';
import type { WeatherSnapshot, WeatherStateId } from '../world/WeatherSystem';

/**
 * Expanded Module 6 population role taxonomy.
 * Preserves all 4 interactive NpcSystem archetypes (`monk`, `guardian`, `merchant`, `hermit`)
 * while adding 8 urban/village civic roles for `UrbanPopulationSystem`.
 */
export type CitizenRole =
  | NpcArchetype
  | 'civilian'
  | 'worker'
  | 'urban_merchant'
  | 'urban_guard'
  | 'courier'
  | 'fisherman'
  | 'traveler'
  | 'transit_staff';

export const URBAN_ROLE_LIST: readonly CitizenRole[] = [
  'civilian',
  'worker',
  'urban_merchant',
  'urban_guard',
  'courier',
  'fisherman',
  'traveler',
  'transit_staff',
  'monk',
  'guardian',
  'merchant',
  'hermit',
];

export type ScheduleAnchorKind =
  | 'home'
  | 'work'
  | 'plaza'
  | 'market'
  | 'dock'
  | 'temple'
  | 'patrol'
  | 'shelter'
  | 'transit_stop';

export type ScheduleActivity =
  | 'sleep'
  | 'commute'
  | 'prepare_shop'
  | 'tend_shop'
  | 'close_shop'
  | 'work'
  | 'break_plaza'
  | 'patrol'
  | 'social_evening'
  | 'fish_dock'
  | 'temple_ceremony'
  | 'deliver'
  | 'transit_duty'
  | 'travel'
  | 'seek_shelter';

export interface ScheduleTimeBlock {
  readonly startHour: number; // inclusive [0, 24)
  readonly endHour: number; // exclusive (0, 24]; may wrap past midnight if endHour <= startHour
  readonly activity: ScheduleActivity;
  readonly anchor: ScheduleAnchorKind;
  readonly speedMultiplier: number;
  readonly prefersLantern: boolean;
}

export interface ScheduleWeatherContext {
  readonly hour24: number;
  readonly worldPhase?: number;
  readonly weatherState?: WeatherStateId;
  readonly rainIntensity: number;
  readonly isRaining: boolean;
  readonly isStorming: boolean;
}

export interface ResolvedScheduleDirective {
  activity: ScheduleActivity;
  anchor: ScheduleAnchorKind;
  speedMultiplier: number;
  seeksShelter: boolean;
  useCoveredPath: boolean;
  preferLantern: boolean;
}

export function createScheduleDirective(): ResolvedScheduleDirective {
  return {
    activity: 'work',
    anchor: 'work',
    speedMultiplier: 1.0,
    seeksShelter: false,
    useCoveredPath: false,
    preferLantern: false,
  };
}

export function createScheduleWeatherContext(): ScheduleWeatherContext {
  return {
    hour24: 12,
    worldPhase: 0.25,
    weatherState: 'clear',
    rainIntensity: 0,
    isRaining: false,
    isStorming: false,
  };
}

/**
 * Helper to copy a live `WeatherSnapshot` + `hour24` into a reusable scratch context (zero-GC).
 */
export function fillScheduleContextFromWeather(
  hour24: number,
  worldPhase: number,
  weather: WeatherSnapshot,
  out: {
    hour24: number;
    worldPhase?: number;
    weatherState?: WeatherStateId;
    rainIntensity: number;
    isRaining: boolean;
    isStorming: boolean;
  }
): void {
  out.hour24 = ((hour24 % 24) + 24) % 24;
  out.worldPhase = worldPhase;
  out.weatherState = weather.state;
  out.rainIntensity = weather.rainIntensity;
  out.isRaining = weather.isRaining;
  out.isStorming = weather.isStorming;
}

export const CITIZEN_ROLE_LABELS_PT: Readonly<Record<CitizenRole, string>> = {
  monk: 'Monge',
  guardian: 'Guardião',
  merchant: 'Mercador',
  hermit: 'Eremita',
  civilian: 'Morador',
  worker: 'Trabalhador',
  urban_merchant: 'Comerciante',
  urban_guard: 'Guarda Urbano',
  courier: 'Entregador',
  fisherman: 'Pescador',
  traveler: 'Viajante',
  transit_staff: 'Operador de Estação',
};

const ROLE_SCHEDULES: Readonly<Record<CitizenRole, readonly ScheduleTimeBlock[]>> = {
  urban_merchant: [
    { startHour: 5.5, endHour: 7.0, activity: 'prepare_shop', anchor: 'market', speedMultiplier: 1.0, prefersLantern: true },
    { startHour: 7.0, endHour: 18.0, activity: 'tend_shop', anchor: 'market', speedMultiplier: 0.72, prefersLantern: false },
    { startHour: 18.0, endHour: 19.5, activity: 'close_shop', anchor: 'market', speedMultiplier: 0.9, prefersLantern: true },
    { startHour: 19.5, endHour: 21.5, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.85, prefersLantern: true },
    { startHour: 21.5, endHour: 5.5, activity: 'sleep', anchor: 'home', speedMultiplier: 1.05, prefersLantern: false },
  ],
  merchant: [
    { startHour: 6.0, endHour: 7.5, activity: 'prepare_shop', anchor: 'market', speedMultiplier: 1.0, prefersLantern: true },
    { startHour: 7.5, endHour: 18.0, activity: 'tend_shop', anchor: 'market', speedMultiplier: 0.78, prefersLantern: false },
    { startHour: 18.0, endHour: 19.5, activity: 'close_shop', anchor: 'market', speedMultiplier: 0.92, prefersLantern: true },
    { startHour: 19.5, endHour: 21.0, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.82, prefersLantern: true },
    { startHour: 21.0, endHour: 6.0, activity: 'sleep', anchor: 'home', speedMultiplier: 1.05, prefersLantern: false },
  ],
  worker: [
    { startHour: 5.5, endHour: 6.8, activity: 'commute', anchor: 'work', speedMultiplier: 1.08, prefersLantern: true },
    { startHour: 6.8, endHour: 12.0, activity: 'work', anchor: 'work', speedMultiplier: 0.96, prefersLantern: false },
    { startHour: 12.0, endHour: 13.5, activity: 'break_plaza', anchor: 'plaza', speedMultiplier: 0.82, prefersLantern: false },
    { startHour: 13.5, endHour: 17.8, activity: 'work', anchor: 'work', speedMultiplier: 0.95, prefersLantern: false },
    { startHour: 17.8, endHour: 20.8, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.86, prefersLantern: true },
    { startHour: 20.8, endHour: 5.5, activity: 'sleep', anchor: 'home', speedMultiplier: 1.05, prefersLantern: false },
  ],
  urban_guard: [
    { startHour: 6.0, endHour: 18.0, activity: 'patrol', anchor: 'patrol', speedMultiplier: 1.05, prefersLantern: false },
    { startHour: 18.0, endHour: 6.0, activity: 'patrol', anchor: 'patrol', speedMultiplier: 0.98, prefersLantern: true },
  ],
  guardian: [
    { startHour: 6.0, endHour: 18.0, activity: 'patrol', anchor: 'patrol', speedMultiplier: 1.04, prefersLantern: false },
    { startHour: 18.0, endHour: 6.0, activity: 'patrol', anchor: 'patrol', speedMultiplier: 0.96, prefersLantern: true },
  ],
  civilian: [
    { startHour: 6.5, endHour: 9.0, activity: 'commute', anchor: 'market', speedMultiplier: 0.95, prefersLantern: false },
    { startHour: 9.0, endHour: 12.5, activity: 'break_plaza', anchor: 'plaza', speedMultiplier: 0.82, prefersLantern: false },
    { startHour: 12.5, endHour: 16.5, activity: 'tend_shop', anchor: 'market', speedMultiplier: 0.84, prefersLantern: false },
    { startHour: 16.5, endHour: 21.0, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.88, prefersLantern: true },
    { startHour: 21.0, endHour: 6.5, activity: 'sleep', anchor: 'home', speedMultiplier: 1.02, prefersLantern: false },
  ],
  fisherman: [
    { startHour: 4.8, endHour: 6.0, activity: 'commute', anchor: 'dock', speedMultiplier: 1.06, prefersLantern: true },
    { startHour: 6.0, endHour: 13.5, activity: 'fish_dock', anchor: 'dock', speedMultiplier: 0.8, prefersLantern: false },
    { startHour: 13.5, endHour: 16.5, activity: 'tend_shop', anchor: 'market', speedMultiplier: 0.85, prefersLantern: false },
    { startHour: 16.5, endHour: 19.5, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.82, prefersLantern: true },
    { startHour: 19.5, endHour: 4.8, activity: 'sleep', anchor: 'home', speedMultiplier: 1.0, prefersLantern: false },
  ],
  monk: [
    { startHour: 5.0, endHour: 7.5, activity: 'temple_ceremony', anchor: 'temple', speedMultiplier: 0.72, prefersLantern: true },
    { startHour: 7.5, endHour: 12.0, activity: 'work', anchor: 'temple', speedMultiplier: 0.76, prefersLantern: false },
    { startHour: 12.0, endHour: 17.0, activity: 'break_plaza', anchor: 'plaza', speedMultiplier: 0.74, prefersLantern: false },
    { startHour: 17.0, endHour: 20.5, activity: 'temple_ceremony', anchor: 'temple', speedMultiplier: 0.72, prefersLantern: true },
    { startHour: 20.5, endHour: 5.0, activity: 'sleep', anchor: 'shelter', speedMultiplier: 0.82, prefersLantern: true },
  ],
  hermit: [
    { startHour: 6.5, endHour: 12.0, activity: 'work', anchor: 'home', speedMultiplier: 0.7, prefersLantern: false },
    { startHour: 12.0, endHour: 18.0, activity: 'travel', anchor: 'plaza', speedMultiplier: 0.78, prefersLantern: false },
    { startHour: 18.0, endHour: 21.0, activity: 'social_evening', anchor: 'shelter', speedMultiplier: 0.72, prefersLantern: true },
    { startHour: 21.0, endHour: 6.5, activity: 'sleep', anchor: 'home', speedMultiplier: 0.75, prefersLantern: false },
  ],
  courier: [
    { startHour: 6.0, endHour: 19.5, activity: 'deliver', anchor: 'patrol', speedMultiplier: 1.28, prefersLantern: false },
    { startHour: 19.5, endHour: 21.5, activity: 'social_evening', anchor: 'plaza', speedMultiplier: 0.92, prefersLantern: true },
    { startHour: 21.5, endHour: 6.0, activity: 'sleep', anchor: 'home', speedMultiplier: 1.05, prefersLantern: false },
  ],
  traveler: [
    { startHour: 6.0, endHour: 18.5, activity: 'travel', anchor: 'plaza', speedMultiplier: 1.02, prefersLantern: false },
    { startHour: 18.5, endHour: 21.5, activity: 'social_evening', anchor: 'market', speedMultiplier: 0.86, prefersLantern: true },
    { startHour: 21.5, endHour: 6.0, activity: 'sleep', anchor: 'shelter', speedMultiplier: 0.92, prefersLantern: true },
  ],
  transit_staff: [
    { startHour: 5.0, endHour: 22.0, activity: 'transit_duty', anchor: 'transit_stop', speedMultiplier: 0.88, prefersLantern: true },
    { startHour: 22.0, endHour: 5.0, activity: 'sleep', anchor: 'shelter', speedMultiplier: 0.95, prefersLantern: true },
  ],
};

function isHourInBlock(hour: number, startHour: number, endHour: number): boolean {
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

/**
 * Pure, zero-GC schedule evaluation driven strictly by `WorldClock` hour (`[0, 24)`)
 * and `WeatherSystem` precipitation/storm state.
 */
export function resolveCitizenScheduleInto(
  role: CitizenRole,
  ctx: ScheduleWeatherContext,
  out: ResolvedScheduleDirective,
  hourOffset = 0
): ResolvedScheduleDirective {
  const shiftedHour = (((ctx.hour24 + hourOffset) % 24) + 24) % 24;
  const blocks = ROLE_SCHEDULES[role];
  let matched: ScheduleTimeBlock = blocks[0];
  for (let i = 0; i < blocks.length; i++) {
    if (isHourInBlock(shiftedHour, blocks[i].startHour, blocks[i].endHour)) {
      matched = blocks[i];
      break;
    }
  }

  out.activity = matched.activity;
  out.anchor = matched.anchor;
  out.speedMultiplier = matched.speedMultiplier;
  out.preferLantern = matched.prefersLantern;
  out.seeksShelter = false;
  out.useCoveredPath = false;

  const isGuard = role === 'urban_guard' || role === 'guardian';
  const isTransit = role === 'transit_staff';

  if (ctx.isStorming) {
    if (isGuard) {
      // Guards stay vigilant on tighter covered patrols with lanterns during storms
      out.activity = 'patrol';
      out.anchor = 'patrol';
      out.speedMultiplier = 0.88;
      out.seeksShelter = false;
      out.useCoveredPath = true;
      out.preferLantern = true;
    } else if (isTransit) {
      out.activity = 'transit_duty';
      out.anchor = 'shelter';
      out.speedMultiplier = 0.9;
      out.seeksShelter = true;
      out.useCoveredPath = true;
      out.preferLantern = true;
    } else {
      out.activity = 'seek_shelter';
      out.anchor = 'shelter';
      out.speedMultiplier = 1.42;
      out.seeksShelter = true;
      out.useCoveredPath = true;
      out.preferLantern = true;
    }
    return out;
  }

  if (ctx.isRaining && ctx.rainIntensity > 0.25) {
    out.useCoveredPath = true;
    out.preferLantern = true;
    // Heavy rain shifts outdoor casual leisure/travel into sheltered market/plaza stops
    if (
      !isGuard &&
      !isTransit &&
      ctx.rainIntensity > 0.58 &&
      (matched.activity === 'break_plaza' || matched.activity === 'travel' || matched.activity === 'social_evening')
    ) {
      out.activity = 'seek_shelter';
      out.anchor = 'shelter';
      out.seeksShelter = true;
      out.speedMultiplier = Math.max(1.12, matched.speedMultiplier);
    }
  }

  return out;
}

/**
 * Convenience wrapper returning the schedule table for a role (for deterministic tests/UI).
 */
export function getRoleScheduleBlocks(role: CitizenRole): readonly ScheduleTimeBlock[] {
  return ROLE_SCHEDULES[role];
}

/**
 * Zero-GC phase-based wrapper converting WorldClock phase `[0, 1)` to hour `[0, 24)`.
 * Keeps strict alignment with Module 5: 0.00 = 06:00, 0.25 = 12:00, 0.50 = 18:00, 0.75 = 00:00.
 */
export function worldPhaseToHour24(phase: number): number {
  const wrapped = ((phase % 1) + 1) % 1;
  return ((wrapped * 24 + 6) % 24 + 24) % 24;
}

export class NpcScheduleSystem {
  private readonly directiveScratch = createScheduleDirective();
  private readonly contextScratch: {
    hour24: number;
    worldPhase?: number;
    weatherState?: WeatherStateId;
    rainIntensity: number;
    isRaining: boolean;
    isStorming: boolean;
  } = createScheduleWeatherContext();

  public evaluate(
    role: CitizenRole,
    hour24: number,
    rainIntensity: number,
    isStorming: boolean,
    hourOffset = 0,
    out?: ResolvedScheduleDirective
  ): ResolvedScheduleDirective {
    this.contextScratch.hour24 = ((hour24 % 24) + 24) % 24;
    this.contextScratch.rainIntensity = Math.max(0, Math.min(1, rainIntensity));
    this.contextScratch.isRaining = this.contextScratch.rainIntensity > 0.12;
    this.contextScratch.isStorming = isStorming;
    return resolveCitizenScheduleInto(role, this.contextScratch, out ?? this.directiveScratch, hourOffset);
  }
}
