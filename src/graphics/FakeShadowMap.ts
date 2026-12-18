import * as THREE from 'three';

export interface FakeShadowCaster {
  x: number;
  z: number;
  radius: number;
  opacity: number;
  height?: number;
}

/**
 * Lightweight 256x256 top-down CanvasTexture shadow map centered on the player.
 * Replaces expensive unused 2048x2048 Three.js shadow passes with soft projected
 * radial casters sampled directly by ASCII surface and foliage shaders.
 */
export class FakeShadowMap {
  public readonly texture: THREE.CanvasTexture;
  public readonly extent: number;
  public readonly resolution: number;
  public readonly center = new THREE.Vector2(0, 0);

  private readonly canvas: HTMLCanvasElement | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly stampCanvas: HTMLCanvasElement | null;
  private disposed = false;

  constructor(resolution = 256, extent = 64.0) {
    this.resolution = Math.max(64, Math.floor(resolution));
    this.extent = Math.max(8.0, extent);

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = this.resolution;
      canvas.height = this.resolution;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, this.resolution, this.resolution);
      }
      this.canvas = canvas;
      this.ctx = ctx;
      this.stampCanvas = FakeShadowMap.createRadialStamp(64);
      this.texture = new THREE.CanvasTexture(canvas);
    } else {
      this.canvas = null;
      this.ctx = null;
      this.stampCanvas = null;
      this.texture = new THREE.CanvasTexture(undefined as unknown as HTMLCanvasElement);
    }

    this.texture.flipY = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  private static createRadialStamp(size: number): HTMLCanvasElement {
    const stamp = document.createElement('canvas');
    stamp.width = size;
    stamp.height = size;
    const sctx = stamp.getContext('2d');
    if (sctx) {
      const half = size * 0.5;
      const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, 'rgba(0, 0, 0, 1.0)');
      grad.addColorStop(0.38, 'rgba(0, 0, 0, 0.82)');
      grad.addColorStop(0.72, 'rgba(0, 0, 0, 0.34)');
      grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, size, size);
    }
    return stamp;
  }

  /**
   * Projects soft shadows onto the 256x256 canvas centered at (centerX, centerZ).
   * Zero per-frame heap allocations.
   */
  public update(
    centerX: number,
    centerZ: number,
    lightDir: THREE.Vector3,
    casters: readonly FakeShadowCaster[]
  ): void {
    if (this.disposed) return;
    this.center.set(centerX, centerZ);

    const ctx = this.ctx;
    const stamp = this.stampCanvas;
    if (!ctx || !stamp) return;

    const res = this.resolution;
    ctx.globalAlpha = 1.0;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, res, res);

    // lightDir points from surface toward light; shadow projects opposite in XZ
    const dirY = Math.max(0.48, Math.abs(lightDir.y));
    const projPerMeterX = Math.max(-0.85, Math.min(0.85, (-lightDir.x / dirY) * 0.36));
    const projPerMeterZ = Math.max(-0.85, Math.min(0.85, (-lightDir.z / dirY) * 0.36));
    const invExtent = 1.0 / this.extent;

    for (let i = 0; i < casters.length; i++) {
      const caster = casters[i];
      if (caster.opacity <= 0.01 || caster.radius <= 0.01) continue;
      const height = caster.height ?? 1.6;
      const sx = caster.x + projPerMeterX * height;
      const sz = caster.z + projPerMeterZ * height;

      const px = ((sx - centerX) * invExtent + 0.5) * res;
      const py = ((sz - centerZ) * invExtent + 0.5) * res;
      const pr = caster.radius * invExtent * res;

      if (px + pr < 0 || px - pr > res || py + pr < 0 || py - pr > res) {
        continue;
      }

      ctx.globalAlpha = Math.max(0, Math.min(0.95, caster.opacity));
      ctx.drawImage(stamp, px - pr, py - pr, pr * 2, pr * 2);
    }

    ctx.globalAlpha = 1.0;
    this.texture.needsUpdate = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.texture.dispose();
  }
}
