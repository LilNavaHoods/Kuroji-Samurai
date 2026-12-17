import * as THREE from 'three';

export interface GameLoopCallbacks {
  onUpdate: (dt: number, elapsedTime: number) => void;
  onRender: (elapsedTime: number) => void;
  onMetrics?: (fps: number, frameTimeMs: number) => void;
}

/**
 * Decoupled fixed-clamped GameLoop with zero per-frame allocations.
 * Uses requestAnimationFrame on GPUs and WebGL2 fenceSync afterDraw pacing on software WebGL
 * so headless browsers and CPU renderers never starve input or UI painting.
 */
export class GameLoop {
  private readonly callbacks: GameLoopCallbacks;
  private readonly isSoftwareGl: boolean;
  private readonly webglRenderer: THREE.WebGLRenderer;

  private running = false;
  private rafId: number | null = null;
  private timeoutId: number | null = null;
  private pendingSync: WebGLSync | null = null;
  private pendingSyncGl: WebGL2RenderingContext | null = null;
  private lastTimestamp = 0;
  private elapsedTime = 0;

  private fpsFrameCount = 0;
  private fpsAccumSeconds = 0;
  private frameWorkAccumMs = 0;
  private currentFps = 60;
  private currentFrameTimeMs = 16.6;

  constructor(
    webglRenderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
    callbacks: GameLoopCallbacks
  ) {
    this.webglRenderer = webglRenderer;
    this.isSoftwareGl = isSoftwareGl;
    this.callbacks = callbacks;
  }

  public getFps(): number {
    return this.currentFps;
  }

  public getFrameTimeMs(): number {
    return this.currentFrameTimeMs;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimestamp = performance.now();
    this.scheduleNext(true);
  }

  public stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timeoutId !== null) {
      window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    this.releasePendingSync();
  }

  private releasePendingSync(): void {
    if (this.pendingSync !== null && this.pendingSyncGl !== null) {
      this.pendingSyncGl.deleteSync(this.pendingSync);
    }
    this.pendingSync = null;
    this.pendingSyncGl = null;
  }

  private readonly tickFromTimeout = (): void => {
    this.timeoutId = null;
    this.tick(performance.now());
  };

  private readonly pollSoftwareSync = (): void => {
    this.timeoutId = null;
    if (!this.running) {
      this.releasePendingSync();
      return;
    }
    const gl = this.pendingSyncGl;
    const sync = this.pendingSync;
    if (!gl || !sync) {
      this.timeoutId = window.setTimeout(this.tickFromTimeout, 80);
      return;
    }
    const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
    if (status === gl.UNSIGNALED) {
      this.timeoutId = window.setTimeout(this.pollSoftwareSync, 5);
    } else {
      this.releasePendingSync();
      this.timeoutId = window.setTimeout(this.tickFromTimeout, 80);
    }
  };

  private scheduleNext(immediate: boolean): void {
    if (!this.running) return;

    if (!this.isSoftwareGl || immediate) {
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }

    // Software WebGL path: wait for WebGL2 fence completion, then yield 80ms
    const gl = this.webglRenderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      this.releasePendingSync();
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (sync) {
        this.pendingSync = sync;
        this.pendingSyncGl = gl;
        this.timeoutId = window.setTimeout(this.pollSoftwareSync, 5);
        return;
      }
    }
    this.timeoutId = window.setTimeout(this.tickFromTimeout, 90);
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.running) return;

    const safeNow = Number.isFinite(now) ? now : performance.now();
    const rawDt = Math.max(0.0001, (safeNow - this.lastTimestamp) * 0.001);
    this.lastTimestamp = safeNow;
    const clampedDt = Math.min(rawDt, 0.05);
    const fpsDt = Math.min(rawDt, 0.25);
    this.elapsedTime += clampedDt;

    const frameStart = performance.now();
    this.callbacks.onUpdate(clampedDt, this.elapsedTime);
    this.callbacks.onRender(this.elapsedTime);
    const frameWorkMs = Math.max(0.1, performance.now() - frameStart);

    this.fpsFrameCount++;
    this.fpsAccumSeconds += fpsDt;
    this.frameWorkAccumMs += frameWorkMs;

    if (this.fpsAccumSeconds >= 0.4) {
      this.currentFps = Math.max(1, Math.round(this.fpsFrameCount / this.fpsAccumSeconds));
      this.currentFrameTimeMs = this.frameWorkAccumMs / this.fpsFrameCount;
      this.fpsFrameCount = 0;
      this.fpsAccumSeconds = 0;
      this.frameWorkAccumMs = 0;
      this.callbacks.onMetrics?.(this.currentFps, this.currentFrameTimeMs);
    }

    this.scheduleNext(false);
  };
}
