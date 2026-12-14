export type InteractableKind = 'npc' | 'lantern' | 'gate' | 'bell' | 'relic';

export interface InteractableTarget {
  id: string;
  kind: InteractableKind;
  x: number;
  y: number;
  z: number;
  /** Prompt text displayed next to `[F]`, e.g. `Conversar · Monge Ren`. */
  getPromptLabel: () => string;
  /** Executes the contextual interaction and returns a brief feedback message if any. */
  onInteract: () => string | void;
  /** Optional override interaction radius (defaults to 3.0 m). */
  radius?: number;
}

export interface ActiveInteractionPrompt {
  id: string;
  kind: InteractableKind;
  label: string;
  distance: number;
}

/**
 * Unified `[F]` World Interaction Resolver:
 * Selects the closest interactable entity/object within `defaultRadius` (3.0 m)
 * prioritizing targets roughly in front of the player's facing direction.
 * Completely pure & decoupled from Three.js/DOM for fast unit testing.
 */
export class InteractionSystem {
  public readonly defaultRadius: number;
  private readonly targets = new Map<string, InteractableTarget>();
  private activePrompt: ActiveInteractionPrompt | null = null;

  constructor(defaultRadius = 3.0) {
    this.defaultRadius = defaultRadius;
  }

  public register(target: InteractableTarget): void {
    this.targets.set(target.id, target);
  }

  public updateTargetPosition(id: string, x: number, y: number, z: number): void {
    const existing = this.targets.get(id);
    if (!existing) return;
    existing.x = x;
    existing.y = y;
    existing.z = z;
  }

  public unregister(id: string): void {
    this.targets.delete(id);
    if (this.activePrompt?.id === id) {
      this.activePrompt = null;
    }
  }

  public unregisterByPrefix(prefix: string): void {
    for (const id of Array.from(this.targets.keys())) {
      if (id.startsWith(prefix)) {
        this.targets.delete(id);
      }
    }
    if (this.activePrompt && this.activePrompt.id.startsWith(prefix)) {
      this.activePrompt = null;
    }
  }

  public clear(): void {
    this.targets.clear();
    this.activePrompt = null;
  }

  public getTargetCount(): number {
    return this.targets.size;
  }

  public getActivePrompt(): Readonly<ActiveInteractionPrompt> | null {
    return this.activePrompt;
  }

  /**
   * Evaluates the closest valid interactable in front of the player.
   * Player facing vector uses Three.js character yaw (`fx = sin(yaw), fz = cos(yaw)`).
   */
  public evaluate(
    playerX: number,
    playerZ: number,
    playerYaw: number
  ): Readonly<ActiveInteractionPrompt> | null {
    const fx = Math.sin(playerYaw);
    const fz = Math.cos(playerYaw);

    let bestTarget: InteractableTarget | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const target of this.targets.values()) {
      const dx = target.x - playerX;
      const dz = target.z - playerZ;
      const maxR = target.radius ?? this.defaultRadius;
      const distSq = dx * dx + dz * dz;
      if (distSq > maxR * maxR) continue;

      const dist = Math.sqrt(distSq);
      // Slight directional preference for targets ahead of the player, while still allowing close radial pickup
      const dot = dist > 0.05 ? (dx / dist) * fx + (dz / dist) * fz : 1.0;
      if (dist > 1.35 && dot < -0.35) continue;

      const facingPenalty = (1.0 - Math.max(-1, Math.min(1, dot))) * 0.75;
      const score = dist + facingPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestDist = dist;
        bestTarget = target;
      }
    }

    if (!bestTarget) {
      this.activePrompt = null;
      return null;
    }

    this.activePrompt = {
      id: bestTarget.id,
      kind: bestTarget.kind,
      label: bestTarget.getPromptLabel(),
      distance: bestDist,
    };
    return this.activePrompt;
  }

  /**
   * Triggers the currently focused interactable target (or re-evaluates first if coordinates given).
   */
  public triggerActive(
    playerX?: number,
    playerZ?: number,
    playerYaw?: number
  ): { target: InteractableTarget; feedback: string | null } | null {
    if (
      typeof playerX === 'number' &&
      typeof playerZ === 'number' &&
      typeof playerYaw === 'number'
    ) {
      this.evaluate(playerX, playerZ, playerYaw);
    }
    if (!this.activePrompt) return null;
    const target = this.targets.get(this.activePrompt.id);
    if (!target) {
      this.activePrompt = null;
      return null;
    }
    const rawFeedback = target.onInteract();
    const feedback = typeof rawFeedback === 'string' ? rawFeedback : null;
    // Refresh label immediately after toggle (e.g. Abrir Portão -> Fechar Portão)
    this.activePrompt = {
      ...this.activePrompt,
      label: target.getPromptLabel(),
    };
    return { target, feedback };
  }
}
