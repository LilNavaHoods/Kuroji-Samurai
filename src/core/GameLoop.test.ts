import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { GameLoop } from './GameLoop';

describe('GameLoop reliability & GPU resource lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('cleans up pending WebGL2 fenceSync objects when stopped mid-poll', () => {
    vi.useFakeTimers();

    const fakeSync = { __tag: 'sync' } as unknown as WebGLSync;
    const deleteSync = vi.fn();
    const fenceSync = vi.fn(() => fakeSync);
    const flush = vi.fn();
    const getSyncParameter = vi.fn(() => 0x9118); // UNSIGNALED

    const fakeGl = {
      SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
      SYNC_STATUS: 0x9114,
      UNSIGNALED: 0x9118,
      SIGNALED: 0x9119,
      fenceSync,
      flush,
      getSyncParameter,
      deleteSync,
    };

    const fakeRenderer = {
      getContext: () => fakeGl,
    } as unknown as THREE.WebGLRenderer;

    let rafCallback: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const onUpdate = vi.fn();
    const onRender = vi.fn();
    const loop = new GameLoop(fakeRenderer, true, { onUpdate, onRender });

    loop.start();
    expect(rafCallback).not.toBeNull();
    rafCallback!(performance.now() + 16);

    expect(fenceSync).toHaveBeenCalledTimes(1);
    expect(deleteSync).not.toHaveBeenCalled();

    // Stopping while the fence is still pending must delete the WebGLSync object (no GPU leak)
    loop.stop();
    expect(deleteSync).toHaveBeenCalledTimes(1);
    expect(deleteSync).toHaveBeenCalledWith(fakeSync);

    // Advancing timers after stop must not fire extra frames
    vi.advanceTimersByTime(500);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onRender).toHaveBeenCalledTimes(1);
  });

  it('clamps simulation dt and protects FPS metrics across long tab-resume pauses', () => {
    const fakeRenderer = {
      getContext: () => ({}),
    } as unknown as THREE.WebGLRenderer;

    let rafCallback: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 42;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const dts: number[] = [];
    const metricsSpy = vi.fn();
    const loop = new GameLoop(fakeRenderer, false, {
      onUpdate: (dt) => dts.push(dt),
      onRender: () => undefined,
      onMetrics: metricsSpy,
    });

    const t0 = performance.now();
    loop.start();
    // Simulate returning from a 30-second background tab pause
    rafCallback!(t0 + 30_000);
    // Followed by a normal 16ms frame
    rafCallback!(t0 + 30_016);
    loop.stop();

    expect(dts.length).toBe(2);
    expect(dts[0]).toBeLessThanOrEqual(0.05);
    expect(dts[1]).toBeCloseTo(0.016, 2);
    // Single tab-resume frame must not immediately emit a bogus 1 FPS report
    expect(metricsSpy).not.toHaveBeenCalled();
  });
});
