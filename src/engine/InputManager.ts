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
  | 'contextAction'
  | 'cameraLeft'
  | 'cameraRight'
  | 'cameraZoomIn'
  | 'cameraZoomOut';

export interface MovementAxes {
  forward: number;
  right: number;
}

export interface MouseDelta {
  dx: number;
  dy: number;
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
  KeyE: 'interact',
  KeyF: 'contextAction',
  KeyQ: 'cameraLeft',
  KeyC: 'cameraRight',
  Equal: 'cameraZoomIn',
  NumpadAdd: 'cameraZoomIn',
  Minus: 'cameraZoomOut',
  NumpadSubtract: 'cameraZoomOut',
};

/**
 * Checks whether the event originated from an editable form element so gameplay input
 * never interferes with typing or sliders.
 */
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
    // Allow range sliders to keep keyboard control free only when not focused on text input
    return inputType !== 'range' && inputType !== 'checkbox' && inputType !== 'button';
  }
  return false;
}

/**
 * Centralized, zero-allocation InputManager for keyboard movement & camera controls across scenes.
 * Tracks pressed/justPressed/justReleased states, supports PointerLock, click-drag, and
 * keyboard camera orbit/zoom, ignores text inputs, and exposes pure testable handlers.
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
    contextAction: 0,
    cameraLeft: 0,
    cameraRight: 0,
    cameraZoomIn: 0,
    cameraZoomOut: 0,
  };
  private readonly justPressedActions = new Set<InputAction>();
  private readonly justReleasedActions = new Set<InputAction>();

  // Pre-allocated output scratch structs (zero per-frame heap allocations)
  private readonly axesScratch: MovementAxes = { forward: 0, right: 0 };
  private readonly mouseScratch: MouseDelta = { dx: 0, dy: 0 };

  private accumMouseX = 0;
  private accumMouseY = 0;
  private accumWheelY = 0;
  private pointerLocked = false;
  private draggingCamera = false;
  private dragButton = -1;
  private dragDistance = 0;
  private lastDragX = 0;
  private lastDragY = 0;
  private enabled = true;
  private mouseLookEnabled = true;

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

  /**
   * Enables or disables mouse-drag/wheel/pointerlock camera capture (e.g. disabled in
   * OrbitControls scenes so mouse gestures don't conflict while keyboard controls stay active).
   */
  public setMouseLookEnabled(enabled: boolean): void {
    this.mouseLookEnabled = enabled;
    if (!enabled) {
      this.releasePointerLock();
      this.draggingCamera = false;
      this.accumMouseX = 0;
      this.accumMouseY = 0;
      this.accumWheelY = 0;
    }
  }

  public isMouseLookEnabled(): boolean {
    return this.mouseLookEnabled;
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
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

    // Prevent browser page scroll on Space / Arrow keys during active gameplay
    if (event.code === 'Space' || event.code.startsWith('Arrow')) {
      event.preventDefault?.();
    }

    // Ignore OS key auto-repeat events and already-held keys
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
    if (!this.mouseLookEnabled && !forceCapture) return;

    if (this.pointerLocked || forceCapture) {
      this.accumMouseX += event.movementX;
      this.accumMouseY += event.movementY;
      return;
    }

    if (this.draggingCamera) {
      const dx = event.clientX - this.lastDragX;
      const dy = event.clientY - this.lastDragY;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      this.dragDistance += Math.hypot(dx, dy);
      this.accumMouseX += dx;
      this.accumMouseY += dy;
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

  /**
   * Returns normalized movement axes into a reusable scratch object (zero allocation).
   * forward: +1 (W), -1 (S); right: +1 (D), -1 (A).
   */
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

  /**
   * Returns keyboard camera horizontal orbit axis: -1 (Q / left), +1 (C / right), 0 (neutral).
   */
  public getCameraTurnAxis(): number {
    return (this.isActionDown('cameraRight') ? 1 : 0) - (this.isActionDown('cameraLeft') ? 1 : 0);
  }

  /**
   * Returns keyboard camera zoom axis: -1 (+ / zoom in), +1 (- / zoom out), 0 (neutral).
   */
  public getCameraZoomAxis(): number {
    return (
      (this.isActionDown('cameraZoomOut') ? 1 : 0) - (this.isActionDown('cameraZoomIn') ? 1 : 0)
    );
  }

  /**
   * Consumes accumulated mouse delta since last frame (zero allocation).
   */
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

  /**
   * Clears single-frame edge-triggered states at the end of a simulation tick.
   */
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
    if (!this.enabled || !this.mouseLookEnabled) return;
    if (event.button !== 0 && event.button !== 2) return;

    if (this.pointerLocked) {
      if (event.button === 0) {
        this.justPressedActions.add('attack');
      } else if (event.button === 2) {
        this.justPressedActions.add('dash');
      }
      return;
    }

    this.draggingCamera = true;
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

  private readonly onMouseMoveDom = (event: MouseEvent): void => {
    this.handleMouseMove(event);
  };

  private readonly onMouseUpDom = (): void => {
    if (this.draggingCamera && this.dragDistance < 7) {
      if (this.dragButton === 0) {
        this.justPressedActions.add('attack');
      } else if (this.dragButton === 2) {
        this.justPressedActions.add('dash');
      }
    }
    this.draggingCamera = false;
    this.dragButton = -1;
    this.dragDistance = 0;
  };

  private readonly onCanvasContextMenu = (event: MouseEvent): void => {
    if (!this.enabled || !this.mouseLookEnabled) return;
    event.preventDefault();
  };

  private readonly onCanvasWheel = (event: WheelEvent): void => {
    if (!this.enabled || !this.mouseLookEnabled) return;
    event.preventDefault();
    this.accumWheelY += event.deltaY;
  };
}
