export const WORLD_CYCLE_DURATION_SECONDS = 3600;
export const WORLD_DAY_DURATION_SECONDS = 1800;
export const WORLD_NIGHT_DURATION_SECONDS = 1800;

export interface WorldClockState {
  cycleTimeSeconds: number;
  elapsedGameSeconds: number;
  dayCount: number;
  paused: boolean;
  timeScale: number;
}

export interface WorldClockOptions {
  /** Total duration of one full day/night cycle in game seconds (default: 3600). */
  cycleDurationSeconds?: number;
  /** Initial normalized phase in [0, 1): 0.00 sunrise, 0.25 noon, 0.50 sunset, 0.75 midnight. */
  initialPhase?: number;
  /** Optional initial 24h clock hour in [0, 24) (06:00 = phase 0.00). Overridden by initialPhase if both set. */
  initialHour?: number;
  /** Start paused? (default: false). */
  paused?: boolean;
  /** Debug time multiplier (default: 1.0 = 1 game second per GameLoop second). */
  timeScale?: number;
}

function wrapUnit(value: number): number {
  const m = value % 1;
  const w = m < 0 ? m + 1 : m;
  return w >= 1 ? 0 : w;
}

function wrapSeconds(seconds: number, period: number): number {
  const m = seconds % period;
  const w = m < 0 ? m + period : m;
  return w >= period ? 0 : w;
}

/**
 * Formats a normalized phase [0, 1) (0.00 = 06:00 sunrise) into `HH:MM`.
 */
export function formatPhaseClockLabel(phase: number): string {
  const hour24 = ((wrapUnit(phase) * 24 + 6) % 24 + 24) % 24;
  const hh = Math.floor(hour24);
  const mm = Math.floor((hour24 - hh) * 60);
  const hStr = hh < 10 ? `0${hh}` : `${hh}`;
  const mStr = mm < 10 ? `0${mm}` : `${mm}`;
  return `${hStr}:${mStr}`;
}

/**
 * Single authoritative source of world time for Kuroji Samurai (Module 5).
 *
 * Cycle specification (exact):
 * - Full cycle duration: 3,600 game seconds.
 * - Daytime `[0.00, 0.50)`: 1,800 game seconds (0.00 = sunrise / 06:00, 0.25 = noon / 12:00).
 * - Nighttime `[0.50, 1.00)`: 1,800 game seconds (0.50 = sunset / 18:00, 0.75 = midnight / 00:00).
 * - Strictly driven by GameLoop `dt` (never `Date.now()` or wall clock).
 * - FPS-independent accumulation with exact wrap even for very small or very large `dt`.
 * - Never accelerated or altered by the weather system.
 */
export class WorldClock {
  public readonly cycleDurationSeconds: number;
  public readonly dayDurationSeconds: number;
  public readonly nightDurationSeconds: number;

  private cycleTimeSeconds: number;
  private elapsedGameSeconds = 0;
  private dayCount = 0;
  private paused: boolean;
  private timeScale: number;
  private cachedMinuteKey = -1;
  private cachedClockLabel = '06:00';

  constructor(options: WorldClockOptions = {}) {
    const rawDuration = options.cycleDurationSeconds ?? WORLD_CYCLE_DURATION_SECONDS;
    this.cycleDurationSeconds =
      Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : WORLD_CYCLE_DURATION_SECONDS;
    this.dayDurationSeconds = this.cycleDurationSeconds * 0.5;
    this.nightDurationSeconds = this.cycleDurationSeconds * 0.5;

    let initialPhase = 0;
    if (typeof options.initialPhase === 'number' && Number.isFinite(options.initialPhase)) {
      initialPhase = wrapUnit(options.initialPhase);
    } else if (typeof options.initialHour === 'number' && Number.isFinite(options.initialHour)) {
      initialPhase = wrapUnit((options.initialHour - 6) / 24);
    }

    this.cycleTimeSeconds = initialPhase * this.cycleDurationSeconds;
    this.paused = Boolean(options.paused);
    this.timeScale =
      typeof options.timeScale === 'number' && Number.isFinite(options.timeScale)
        ? Math.max(0, Math.min(240, options.timeScale))
        : 1.0;

    this.refreshClockLabel();
  }

  private refreshClockLabel(): void {
    const hour24 = this.getHour24();
    const minuteKey = Math.floor(hour24 * 60);
    if (minuteKey !== this.cachedMinuteKey) {
      this.cachedMinuteKey = minuteKey;
      const hh = Math.floor(hour24);
      const mm = Math.floor((hour24 - hh) * 60);
      const hStr = hh < 10 ? `0${hh}` : `${hh}`;
      const mStr = mm < 10 ? `0${mm}` : `${mm}`;
      this.cachedClockLabel = `${hStr}:${mStr}`;
    }
  }

  /**
   * Advances world time by GameLoop delta seconds (FPS-independent, supports huge/tiny `dt`).
   * Does nothing when paused or when `dt <= 0` / non-finite.
   */
  public advance(dt: number): number {
    if (this.paused || !Number.isFinite(dt) || dt <= 0) {
      return this.getPhase();
    }
    const deltaGame = dt * this.timeScale;
    this.elapsedGameSeconds += deltaGame;

    const total = this.cycleTimeSeconds + deltaGame;
    const wrappedDays = Math.floor(total / this.cycleDurationSeconds);
    if (wrappedDays !== 0) {
      this.dayCount += wrappedDays;
    }
    this.cycleTimeSeconds = wrapSeconds(total, this.cycleDurationSeconds);
    this.refreshClockLabel();
    return this.getPhase();
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    this.paused = false;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setTimeScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.timeScale = Math.max(0, Math.min(240, scale));
  }

  public getTimeScale(): number {
    return this.timeScale;
  }

  /** Seeks directly to an absolute cycle time in seconds (wraps into `[0, cycleDurationSeconds)`). */
  public setTime(cycleSeconds: number): void {
    if (!Number.isFinite(cycleSeconds)) return;
    this.cycleTimeSeconds = wrapSeconds(cycleSeconds, this.cycleDurationSeconds);
    this.cachedMinuteKey = -1;
    this.refreshClockLabel();
  }

  /** Alias for `setTime` with explicit units. */
  public setTimeSeconds(cycleSeconds: number): void {
    this.setTime(cycleSeconds);
  }

  /** Seeks to a normalized phase in `[0, 1)` (0.00 sunrise, 0.25 noon, 0.50 sunset, 0.75 midnight). */
  public seek(phase: number): void {
    if (!Number.isFinite(phase)) return;
    this.cycleTimeSeconds = wrapUnit(phase) * this.cycleDurationSeconds;
    this.cachedMinuteKey = -1;
    this.refreshClockLabel();
  }

  /** Alias for `seek`. */
  public setPhase(phase: number): void {
    this.seek(phase);
  }

  /** Seeks using 24h display hours (`06:00` = phase `0.00`, `12:00` = `0.25`, `18:00` = `0.50`, `00:00` = `0.75`). */
  public setHour(hour24: number): void {
    if (!Number.isFinite(hour24)) return;
    const phase = wrapUnit((hour24 - 6) / 24);
    this.seek(phase);
  }

  /** Continuous normalized cycle phase in `[0, 1)`. */
  public getPhase(): number {
    return wrapUnit(this.cycleTimeSeconds / this.cycleDurationSeconds);
  }

  /** Current position inside the 3,600 s cycle in seconds `[0, cycleDurationSeconds)`. */
  public getTimeSeconds(): number {
    return this.cycleTimeSeconds;
  }

  /** Cumulative un-wrapped game seconds since clock creation/import. */
  public getElapsedGameSeconds(): number {
    return this.elapsedGameSeconds;
  }

  /** Completed full day/night cycles. */
  public getDayCount(): number {
    return this.dayCount;
  }

  /** Display hour in `[0, 24)` (`0.00` phase => `6.0`, `0.25` => `12.0`, `0.50` => `18.0`, `0.75` => `0.0`). */
  public getHour24(): number {
    return ((this.getPhase() * 24 + 6) % 24 + 24) % 24;
  }

  public getClockLabel(): string {
    return this.cachedClockLabel;
  }

  /** True strictly during the daylight half `[0.00, 0.50)` (1,800 game seconds). */
  public isDaytime(): boolean {
    const p = this.getPhase();
    return p >= 0.0 && p < 0.5;
  }

  /** Serializes clock state for future save/persistence systems. */
  public exportState(): WorldClockState {
    return {
      cycleTimeSeconds: this.cycleTimeSeconds,
      elapsedGameSeconds: this.elapsedGameSeconds,
      dayCount: this.dayCount,
      paused: this.paused,
      timeScale: this.timeScale,
    };
  }

  /** Restores previously exported clock state safely. */
  public importState(state: Partial<WorldClockState>): void {
    if (typeof state.cycleTimeSeconds === 'number' && Number.isFinite(state.cycleTimeSeconds)) {
      this.cycleTimeSeconds = wrapSeconds(state.cycleTimeSeconds, this.cycleDurationSeconds);
    }
    if (typeof state.elapsedGameSeconds === 'number' && Number.isFinite(state.elapsedGameSeconds)) {
      this.elapsedGameSeconds = Math.max(0, state.elapsedGameSeconds);
    }
    if (typeof state.dayCount === 'number' && Number.isFinite(state.dayCount)) {
      this.dayCount = Math.max(0, Math.floor(state.dayCount));
    }
    if (typeof state.paused === 'boolean') {
      this.paused = state.paused;
    }
    if (typeof state.timeScale === 'number' && Number.isFinite(state.timeScale)) {
      this.timeScale = Math.max(0, Math.min(240, state.timeScale));
    }
    this.cachedMinuteKey = -1;
    this.refreshClockLabel();
  }
}
