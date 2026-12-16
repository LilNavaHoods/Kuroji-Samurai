import * as THREE from 'three';

export type InputAction =
  | 'moveForward'
  | 'moveBackward'
  | 'moveLeft'
  | 'moveRight'
  | 'sprint'
  | 'jump'
  | 'dash'
  | 'attack'
  | 'interact'
  | 'spellFlame'
  | 'spellPillars'
  | 'spellNova'
  | 'contextAction'
  | 'cameraLeft'
  | 'cameraRight'
  | 'cameraZoomIn'
  | 'cameraZoomOut'
  | 'spawnEnemyWave';

export interface MovementAxes {
  forward: number;
  right: number;
}

export interface MouseDelta {
  dx: number;
  dy: number;
}

export interface PointerCursorState {
  clientX: number;
  clientY: number;
  insideCanvas: boolean;
  overUi: boolean;
  pointerLocked: boolean;
}

export interface KeyboardEventLike {
  code: string;
  key?: string;
  repeat?: boolean;
  target?: unknown;
  preventDefault?: () => void;
}

export interface MouseMoveEventLike {
  movementX: number;
  movementY: number;
  clientX: number;
  clientY: number;
  buttons?: number;
}

const KEY_CODE_TO_ACTION: Readonly<Record<string, InputAction>> = {
  KeyW: 'moveForward',
  ArrowUp: 'moveForward',
  KeyS: 'moveBackward',
  ArrowDown: 'moveBackward',
  KeyA: 'moveLeft',
  ArrowLeft: 'moveLeft',
  KeyD: 'moveRight',
  ArrowRight: 'moveRight',
  ShiftLeft: 'sprint',
  ShiftRight: 'sprint',
  Space: 'jump',
  ControlLeft: 'dash',
  ControlRight: 'dash',
  KeyJ: 'attack',
  KeyQ: 'spellFlame',
  KeyE: 'spellPillars',
  KeyR: 'spellNova',
  KeyF: 'contextAction',
  KeyZ: 'cameraLeft',
  BracketLeft: 'cameraLeft',
  KeyC: 'cameraRight',
  BracketRight: 'cameraRight',
  Equal: 'cameraZoomIn',
  NumpadAdd: 'cameraZoomIn',
  Minus: 'cameraZoomOut',
  NumpadSubtract: 'cameraZoomOut',
  KeyK: 'spawnEnemyWave',
};

export function isTextInputTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
  };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = el.type?.toLowerCase() ?? 'text';
    return inputType !== 'range' && inputType !== 'checkbox' && inputType !== 'button';
  }
  return false;
}

function isInteractiveUiTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  if (typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest('[data-studio-ui], button, input, select, textarea, a, [role="button"]')
  );
}

/**
 * Centralized, zero-allocation InputManager for keyboard movement, camera controls,
 * 3D-ASCII spell hotkeys ([Q]/[E]/[R]), and live cursor world-plane aiming across scenes.
 */
export class InputManager {
  private readonly pressedCodes = new Set<string>();
  private readonly actionCount: Record<InputAction, number> = {
    moveForward: 0,
    moveBackward: 0,
    moveLeft: 0,
    moveRight: 0,
    sprint: 0,
    jump: 0,
    dash: 0,
    attack: 0,
    interact: 0,
    spellFlame: 0,
    spellPillars: 0,
    spellNova: 0,
    contextAction: 0,
    cameraLeft: 0,
    cameraRight: 0,
    cameraZoomIn: 0,
    cameraZoomOut: 0,
    spawnEnemyWave: 0,
  };
  private readonly justPressedActions = new Set<InputAction>();
  private readonly justReleasedActions = new Set<InputAction>();

  // Pre-allocated output & raycast scratch structs (zero per-frame heap allocations)
  private readonly axesScratch: MovementAxes = { forward: 0, right: 0 };
  private readonly mouseScratch: MouseDelta = { dx: 0, dy: 0 };
  private readonly pointerScratch: PointerCursorState = {
    clientX: 0,
    clientY: 0,
    insideCanvas: false,
    overUi: false,
    pointerLocked: false,
  };
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private accumMouseX = 0;
  private accumMouseY = 0;
  private accumWheelY = 0;
  private pointerLocked = false;
  private draggingCamera = false;
  private trackingClick = false;
  private dragButton = -1;
  private dragDistance = 0;
  private lastDragX = 0;
  private lastDragY = 0;
  private pointerClientX = 0;
  private pointerClientY = 0;
  private pointerInsideCanvas = false;
  private pointerOverUi = false;
  private enabled = true;
  private mouseLookEnabled = false;

  private boundWindow: Window | null = null;
  private boundCanvas: HTMLElement | null = null;
  private boundDocument: Document | null = null;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetAll();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setMouseLookEnabled(enabled: boolean): void {
    this.mouseLookEnabled = enabled;
    if (!enabled) {
      this.releasePointerLock();
      this.draggingCamera = false;
      this.accumMouseX = 0;
      this.accumMouseY = 0;
    }
  }

  public isMouseLookEnabled(): boolean {
    return this.mouseLookEnabled;
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public getPointerState(): Readonly<PointerCursorState> {
    this.pointerScratch.clientX = this.pointerClientX;
    this.pointerScratch.clientY = this.pointerClientY;
    this.pointerScratch.insideCanvas = this.pointerInsideCanvas;
    this.pointerScratch.overUi = this.pointerOverUi;
    this.pointerScratch.pointerLocked = this.pointerLocked;
    return this.pointerScratch;
  }

  /**
   * Raycasts the active mouse cursor (or viewport center when pointer-locked) onto
   * horizontal ground plane `y = planeY` with zero per-call heap allocations.
   */
  public raycastPointerToHorizontalPlane(
    camera: THREE.Camera,
    planeY: number,
    out: THREE.Vector3
  ): boolean {
    if (!this.boundCanvas) return false;
    if (!this.pointerLocked && !this.pointerInsideCanvas) return false;

    if (this.pointerLocked) {
      this.pointerNdc.set(0, 0);
    } else {
      const rect = this.boundCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      this.pointerNdc.set(
        ((this.pointerClientX - rect.left) / rect.width) * 2 - 1,
        -((this.pointerClientY - rect.top) / rect.height) * 2 + 1
      );
    }

    this.aimPlane.constant = -planeY;
    this.raycaster.setFromCamera(this.pointerNdc, camera);
    return this.raycaster.ray.intersectPlane(this.aimPlane, out) !== null;
  }

  public attach(win: Window, canvasElement: HTMLElement, doc: Document = document): void {
    this.detach();
    this.boundWindow = win;
    this.boundCanvas = canvasElement;
    this.boundDocument = doc;

    win.addEventListener('keydown', this.onKeyDownDom);
    win.addEventListener('keyup', this.onKeyUpDom);
    win.addEventListener('blur', this.onWindowBlur);
    doc.addEventListener('pointerlockchange', this.onPointerLockChange);
    win.addEventListener('mousemove', this.onMouseMoveDom);
    win.addEventListener('mouseup', this.onMouseUpDom);
    canvasElement.addEventListener('mousedown', this.onCanvasMouseDown);
    canvasElement.addEventListener('dblclick', this.onCanvasDoubleClick);
    canvasElement.addEventListener('mouseenter', this.onCanvasMouseEnter);
    canvasElement.addEventListener('mouseleave', this.onCanvasMouseLeave);
    canvasElement.addEventListener('wheel', this.onCanvasWheel, { passive: false });
    canvasElement.addEventListener('contextmenu', this.onCanvasContextMenu);
  }

  public detach(): void {
    if (this.boundWindow) {
      this.boundWindow.removeEventListener('keydown', this.onKeyDownDom);
      this.boundWindow.removeEventListener('keyup', this.onKeyUpDom);
      this.boundWindow.removeEventListener('blur', this.onWindowBlur);
      this.boundWindow.removeEventListener('mousemove', this.onMouseMoveDom);
      this.boundWindow.removeEventListener('mouseup', this.onMouseUpDom);
    }
    if (this.boundDocument) {
      this.boundDocument.removeEventListener('pointerlockchange', this.onPointerLockChange);
    }
    if (this.boundCanvas) {
      this.boundCanvas.removeEventListener('mousedown', this.onCanvasMouseDown);
      this.boundCanvas.removeEventListener('dblclick', this.onCanvasDoubleClick);
      this.boundCanvas.removeEventListener('mouseenter', this.onCanvasMouseEnter);
      this.boundCanvas.removeEventListener('mouseleave', this.onCanvasMouseLeave);
      this.boundCanvas.removeEventListener('wheel', this.onCanvasWheel);
      this.boundCanvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    }

    this.releasePointerLock();
    this.boundWindow = null;
    this.boundCanvas = null;
    this.boundDocument = null;
    this.resetAll();
  }

  public releasePointerLock(): void {
    if (this.boundDocument && this.boundDocument.pointerLockElement === this.boundCanvas) {
      this.boundDocument.exitPointerLock?.();
    }
    this.pointerLocked = false;
    this.draggingCamera = false;
    this.trackingClick = false;
  }

  public handleKeyDown(event: KeyboardEventLike): boolean {
    if (!this.enabled) return false;
    if (isTextInputTarget(event.target)) return false;

    if (event.code === 'Escape') {
      this.releasePointerLock();
      return true;
    }

    const action = KEY_CODE_TO_ACTION[event.code];
    if (!action) return false;

    if (event.code === 'Space' || event.code.startsWith('Arrow')) {
      event.preventDefault?.();
    }

    if (event.repeat || this.pressedCodes.has(event.code)) {
      return true;
    }

    this.pressedCodes.add(event.code);
    const prev = this.actionCount[action];
    this.actionCount[action] = prev + 1;
    if (prev === 0) {
      this.justPressedActions.add(action);
    }
    return true;
  }

  public handleKeyUp(event: KeyboardEventLike): boolean {
    if (!this.pressedCodes.has(event.code)) return false;
    this.pressedCodes.delete(event.code);

    const action = KEY_CODE_TO_ACTION[event.code];
    if (!action) return false;

    const next = Math.max(0, this.actionCount[action] - 1);
    this.actionCount[action] = next;
    if (next === 0) {
      this.justReleasedActions.add(action);
    }
    return true;
  }

  public handleMouseMove(event: MouseMoveEventLike, forceCapture = false): void {
    if (!this.enabled) return;

    this.pointerClientX = event.clientX;
    this.pointerClientY = event.clientY;

    if (this.trackingClick) {
      const dx = event.clientX - this.lastDragX;
      const dy = event.clientY - this.lastDragY;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      this.dragDistance += Math.hypot(dx, dy);

      if ((this.mouseLookEnabled || forceCapture) && this.draggingCamera && !this.pointerLocked) {
        this.accumMouseX += dx;
        this.accumMouseY += dy;
      }
      return;
    }

    if (!this.mouseLookEnabled && !forceCapture) return;

    if (this.pointerLocked || forceCapture) {
      this.accumMouseX += event.movementX;
      this.accumMouseY += event.movementY;
    }
  }

  public isActionDown(action: InputAction): boolean {
    return this.actionCount[action] > 0;
  }

  public wasActionJustPressed(action: InputAction): boolean {
    return this.justPressedActions.has(action);
  }

  public wasActionJustReleased(action: InputAction): boolean {
    return this.justReleasedActions.has(action);
  }

  public getMovementAxes(): Readonly<MovementAxes> {
    const f = (this.isActionDown('moveForward') ? 1 : 0) - (this.isActionDown('moveBackward') ? 1 : 0);
    const r = (this.isActionDown('moveRight') ? 1 : 0) - (this.isActionDown('moveLeft') ? 1 : 0);
    const len = Math.hypot(f, r);
    if (len > 1) {
      this.axesScratch.forward = f / len;
      this.axesScratch.right = r / len;
    } else {
      this.axesScratch.forward = f;
      this.axesScratch.right = r;
    }
    return this.axesScratch;
  }

  public getCameraTurnAxis(): number {
    return (this.isActionDown('cameraRight') ? 1 : 0) - (this.isActionDown('cameraLeft') ? 1 : 0);
  }

  public getCameraZoomAxis(): number {
    return (
      (this.isActionDown('cameraZoomOut') ? 1 : 0) - (this.isActionDown('cameraZoomIn') ? 1 : 0)
    );
  }

  public consumeMouseDelta(): Readonly<MouseDelta> {
    this.mouseScratch.dx = this.accumMouseX;
    this.mouseScratch.dy = this.accumMouseY;
    this.accumMouseX = 0;
    this.accumMouseY = 0;
    return this.mouseScratch;
  }

  public consumeWheelDelta(): number {
    const delta = this.accumWheelY;
    this.accumWheelY = 0;
    return delta;
  }

  public endFrame(): void {
    this.justPressedActions.clear();
    this.justReleasedActions.clear();
  }

  public resetAll(): void {
    this.pressedCodes.clear();
    this.justPressedActions.clear();
    this.justReleasedActions.clear();
    (Object.keys(this.actionCount) as InputAction[]).forEach((k) => {
      this.actionCount[k] = 0;
    });
    this.accumMouseX = 0;
    this.accumMouseY = 0;
    this.accumWheelY = 0;
    this.draggingCamera = false;
    this.trackingClick = false;
  }

  public dispose(): void {
    this.detach();
  }

  private readonly onKeyDownDom = (event: KeyboardEvent): void => {
    this.handleKeyDown(event);
  };

  private readonly onKeyUpDom = (event: KeyboardEvent): void => {
    this.handleKeyUp(event);
  };

  private readonly onWindowBlur = (): void => {
    this.resetAll();
  };

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked =
      Boolean(this.boundCanvas) &&
      this.boundDocument?.pointerLockElement === this.boundCanvas;
  };

  private readonly onCanvasMouseDown = (event: MouseEvent): void => {
    if (!this.enabled) return;
    if (event.button !== 0 && event.button !== 2) return;

    this.pointerClientX = event.clientX;
    this.pointerClientY = event.clientY;
    this.pointerInsideCanvas = true;
    this.pointerOverUi = false;

    if (this.pointerLocked || !this.mouseLookEnabled) {
      if (event.button === 0) {
        this.justPressedActions.add('attack');
      } else if (event.button === 2) {
        this.justPressedActions.add('dash');
      }
      return;
    }

    this.trackingClick = true;
    this.draggingCamera = this.mouseLookEnabled;
    this.dragButton = event.button;
    this.dragDistance = 0;
    this.lastDragX = event.clientX;
    this.lastDragY = event.clientY;
  };

  private readonly onCanvasDoubleClick = (): void => {
    if (!this.enabled || !this.mouseLookEnabled) return;
    if (this.boundCanvas && typeof this.boundCanvas.requestPointerLock === 'function') {
      try {
        const res = this.boundCanvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Pointer lock may be declined in embedded iframes; drag rotation remains active
          });
        }
      } catch {
        // Fallback drag rotation already active
      }
    }
  };

  private readonly onCanvasMouseEnter = (event: MouseEvent): void => {
    this.pointerClientX = event.clientX;
    this.pointerClientY = event.clientY;
    this.pointerOverUi = isInteractiveUiTarget(event.target);
    this.pointerInsideCanvas = !this.pointerOverUi;
  };

  private readonly onCanvasMouseLeave = (): void => {
    this.pointerInsideCanvas = false;
  };

  private readonly onMouseMoveDom = (event: MouseEvent): void => {
    this.pointerOverUi = isInteractiveUiTarget(event.target);
    if (this.boundCanvas) {
      const rect = this.boundCanvas.getBoundingClientRect();
      this.pointerInsideCanvas =
        !this.pointerOverUi &&
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
    }
    this.handleMouseMove(event);
  };

  private readonly onMouseUpDom = (): void => {
    if (this.trackingClick && this.dragDistance < 6) {
      if (this.dragButton === 0) {
        this.justPressedActions.add('attack');
      } else if (this.dragButton === 2) {
        this.justPressedActions.add('dash');
      }
    }
    this.trackingClick = false;
    this.draggingCamera = false;
    this.dragButton = -1;
    this.dragDistance = 0;
  };

  private readonly onCanvasContextMenu = (event: MouseEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
  };

  private readonly onCanvasWheel = (event: WheelEvent): void => {
    if (!this.enabled) return;
    event.preventDefault();
    this.accumWheelY += event.deltaY;
  };
}
