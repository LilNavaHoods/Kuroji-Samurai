import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFootstepCadence, computeSafeBufferOffset } from './InteractionSfx';
import { SoundManager } from './SoundManager';

function createMockAudioContextClass() {
  const startedNodes: Array<{ kind: string; stopped: boolean }> = [];
  const instances: MockAudioContext[] = [];

  class MockAudioParam {
    public value = 0;
    public setValueAtTime(v: number): void {
      this.value = v;
    }
    public setTargetAtTime(v: number): void {
      this.value = v;
    }
    public linearRampToValueAtTime(v: number): void {
      this.value = v;
    }
    public exponentialRampToValueAtTime(v: number): void {
      this.value = v;
    }
  }

  class MockAudioNode {
    public connect(): MockAudioNode {
      return this;
    }
    public disconnect(): void {}
  }

  class MockGainNode extends MockAudioNode {
    public readonly gain = new MockAudioParam();
  }

  class MockFilterNode extends MockAudioNode {
    public type: BiquadFilterType = 'lowpass';
    public readonly frequency = new MockAudioParam();
    public readonly Q = new MockAudioParam();
  }

  class MockCompressorNode extends MockAudioNode {
    public readonly threshold = new MockAudioParam();
    public readonly knee = new MockAudioParam();
    public readonly ratio = new MockAudioParam();
    public readonly attack = new MockAudioParam();
    public readonly release = new MockAudioParam();
  }

  class MockPannerNode extends MockAudioNode {
    public panningModel: PanningModelType = 'equalpower';
    public distanceModel: DistanceModelType = 'inverse';
    public refDistance = 1;
    public maxDistance = 100;
    public rolloffFactor = 1;
    public readonly positionX = new MockAudioParam();
    public readonly positionY = new MockAudioParam();
    public readonly positionZ = new MockAudioParam();
  }

  class MockBufferSourceNode extends MockAudioNode {
    public buffer: AudioBuffer | null = null;
    public loop = false;
    public onended: (() => void) | null = null;
    private readonly record = { kind: 'buffer', stopped: false };
    public start(): void {
      startedNodes.push(this.record);
    }
    public stop(): void {
      this.record.stopped = true;
    }
  }

  class MockOscillatorNode extends MockAudioNode {
    public type: OscillatorType = 'sine';
    public readonly frequency = new MockAudioParam();
    public onended: (() => void) | null = null;
    private readonly record = { kind: 'oscillator', stopped: false };
    public start(): void {
      startedNodes.push(this.record);
    }
    public stop(): void {
      this.record.stopped = true;
    }
  }

  class MockAudioContext {
    public state: AudioContextState = 'suspended';
    public currentTime = 0;
    public sampleRate = 48000;
    public readonly destination = new MockAudioNode();
    public readonly listener = {
      positionX: new MockAudioParam(),
      positionY: new MockAudioParam(),
      positionZ: new MockAudioParam(),
      forwardX: new MockAudioParam(),
      forwardY: new MockAudioParam(),
      forwardZ: new MockAudioParam(),
      upX: new MockAudioParam(),
      upY: new MockAudioParam(),
      upZ: new MockAudioParam(),
    };
    public closed = false;

    constructor() {
      instances.push(this);
    }

    public async resume(): Promise<void> {
      this.state = 'running';
    }

    public async close(): Promise<void> {
      this.state = 'closed';
      this.closed = true;
    }

    public createGain(): MockGainNode {
      return new MockGainNode();
    }

    public createBiquadFilter(): MockFilterNode {
      return new MockFilterNode();
    }

    public createDynamicsCompressor(): MockCompressorNode {
      return new MockCompressorNode();
    }

    public createPanner(): MockPannerNode {
      return new MockPannerNode();
    }

    public createBufferSource(): MockBufferSourceNode {
      return new MockBufferSourceNode();
    }

    public createOscillator(): MockOscillatorNode {
      return new MockOscillatorNode();
    }

    public createBuffer(_channels: number, length: number, sampleRate: number): AudioBuffer {
      const ch0 = new Float32Array(length);
      return {
        length,
        sampleRate,
        duration: length / sampleRate,
        numberOfChannels: 1,
        getChannelData: () => ch0,
      } as unknown as AudioBuffer;
    }
  }

  return { MockAudioContext, startedNodes, instances };
}

test('computeFootstepCadence and computeSafeBufferOffset produce bounded intervals without buffer overrun', () => {
  const walkSlow = computeFootstepCadence(false, 2.5);
  const walkNormal = computeFootstepCadence(false, 5.2);
  const sprintFast = computeFootstepCadence(true, 10.5);

  assert.ok(walkSlow > walkNormal);
  assert.ok(walkNormal > sprintFast);
  assert.ok(sprintFast >= 0.2 && sprintFast <= 0.45);

  // Even on a tiny buffer shorter than playDuration, offset clamps safely to 0
  assert.equal(computeSafeBufferOffset(0.12, 0.25, 0.9), 0);
  // On a 3s buffer, offset stays within [0, 3.0 - 0.5 - 0.05]
  const offset = computeSafeBufferOffset(3.0, 0.5, 1.0);
  assert.ok(offset >= 0 && offset <= 2.45 + 1e-6);
});

test('SoundManager unlocks Web Audio, starts ambient hum & beds, syncs footsteps, fires UI clicks, and cleans up listeners', async () => {
  const { MockAudioContext, startedNodes, instances } = createMockAudioContextClass();
  const g = globalThis as unknown as { AudioContext?: unknown };
  const prevAudioCtx = g.AudioContext;
  g.AudioContext = MockAudioContext;

  try {
    const fakeTarget = new EventTarget();
    let addCount = 0;
    let removeCount = 0;
    const origAdd = fakeTarget.addEventListener.bind(fakeTarget);
    const origRemove = fakeTarget.removeEventListener.bind(fakeTarget);
    fakeTarget.addEventListener = (...args: Parameters<EventTarget['addEventListener']>) => {
      addCount++;
      return origAdd(...args);
    };
    fakeTarget.removeEventListener = (...args: Parameters<EventTarget['removeEventListener']>) => {
      removeCount++;
      return origRemove(...args);
    };

    const sm = new SoundManager();
    sm.bindUserGestureUnlock(fakeTarget);
    assert.equal(addCount, 2, 'binds pointerdown + keydown unlock listeners');
    assert.equal(sm.isReady(), false);

    // Trigger unlock + UI click
    sm.playUiClick('toggle');
    await Promise.resolve();
    assert.equal(instances.length, 1);
    assert.equal(sm.getState().unlocked, true);
    assert.equal(sm.isReady(), true);
    assert.equal(removeCount, 2, 'unlock listeners automatically unbind once running');

    // Ambient soundscape hum & continuous beds initialize cleanly
    assert.equal(sm.ambient.isInitialized(), true);
    sm.updateAmbient(0.016, 1.0, {
      windSpeed: 1.4,
      rainIntensity: 0.35,
      altitudeY: 2.0,
      biome: 'shadow_forest',
      nearProperty: true,
      nearestWater: { dist: 6.0, x: 4, z: -2 },
    });

    // Movement-synced footsteps accumulate cadence and trigger step SFX
    const beforeSteps = startedNodes.length;
    for (let i = 0; i < 35; i++) {
      sm.updateFootsteps(0.02, 5.4, true, false, 'grass');
    }
    assert.ok(startedNodes.length > beforeSteps, 'footsteps and grass rustle trigger over stride period');

    // Volume & mute clamping
    sm.setMasterVolume(1.4);
    assert.equal(sm.getState().masterVolume, 1);
    sm.setMuted(true);
    assert.equal(sm.getState().muted, true);
    assert.equal(sm.toggleMute(), false);

    sm.dispose();
    assert.equal(instances[0].closed, true);
    assert.ok(startedNodes.some((n) => n.stopped), 'ambient beds & hum oscillators stop on dispose');

    // Verify disposing before unlock also removes gesture listeners cleanly
    const smPending = new SoundManager();
    const target2 = new EventTarget();
    let removed2 = 0;
    const origRem2 = target2.removeEventListener.bind(target2);
    target2.removeEventListener = (...args: Parameters<EventTarget['removeEventListener']>) => {
      removed2++;
      return origRem2(...args);
    };
    smPending.bindUserGestureUnlock(target2);
    smPending.dispose();
    assert.equal(removed2, 2, 'gesture listeners removed even if disposed before unlock');
  } finally {
    g.AudioContext = prevAudioCtx;
  }
});
