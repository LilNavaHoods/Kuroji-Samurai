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
  private frameId = 0;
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
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
  }

  private scheduleNext(immediate: boolean): void {
    if (!this.running) return;

    if (!this.isSoftwareGl || immediate) {
      this.frameId = requestAnimationFrame(this.tick);
      return;
    }

    // Software WebGL path: wait for WebGL2 fence completion, then yield 80ms
    const gl = this.webglRenderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (!this.running) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(() => this.tick(performance.now()), 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(() => this.tick(performance.now()), 90);
    }
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;

    const rawDt = Math.max(0.0001, (now - this.lastTimestamp) * 0.001);
    this.lastTimestamp = now;
    const clampedDt = Math.min(rawDt, 0.05);
    this.elapsedTime += clampedDt;

    const frameStart = performance.now();
    this.callbacks.onUpdate(clampedDt, this.elapsedTime);
    this.callbacks.onRender(this.elapsedTime);
    const frameWorkMs = Math.max(0.1, performance.now() - frameStart);

    this.fpsFrameCount++;
    this.fpsAccumSeconds += rawDt;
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
