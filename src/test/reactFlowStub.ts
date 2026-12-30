const DEFAULT_VIEWPORT_WIDTH = 1280;
const DEFAULT_VIEWPORT_HEIGHT = 800;
const DEFAULT_NODE_WIDTH = 248;
const DEFAULT_NODE_HEIGHT = 100;

class StubResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;
  private disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element): void {
    if (this.disconnected || !target.isConnected) {
      return;
    }
    const { width, height } = resolveElementSize(target);
    const rect = createDomRect(width, height);
    const entry: ResizeObserverEntry = {
      target,
      contentRect: rect,
      borderBoxSize: [{ inlineSize: width, blockSize: height }],
      contentBoxSize: [{ inlineSize: width, blockSize: height }],
      devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }],
    };
    this.callback([entry], this);
  }

  unobserve(_target: Element): void {
    // No-op in jsdom stub
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class StubDOMMatrixReadOnly {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
  readonly m11: number;
  readonly m12: number;
  readonly m13 = 0;
  readonly m14 = 0;
  readonly m21: number;
  readonly m22: number;
  readonly m23 = 0;
  readonly m24 = 0;
  readonly m31 = 0;
  readonly m32 = 0;
  readonly m33 = 1;
  readonly m34 = 0;
  readonly m41: number;
  readonly m42: number;
  readonly m43 = 0;
  readonly m44 = 1;
  readonly is2D = true;
  readonly isIdentity: boolean;

  constructor(init?: string | readonly number[]) {
    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    let e = 0;
    let f = 0;

    if (Array.isArray(init)) {
      if (init.length === 6) {
        a = init[0] ?? 1;
        b = init[1] ?? 0;
        c = init[2] ?? 0;
        d = init[3] ?? 1;
        e = init[4] ?? 0;
        f = init[5] ?? 0;
      } else if (init.length === 16) {
        a = init[0] ?? 1;
        b = init[1] ?? 0;
        c = init[4] ?? 0;
        d = init[5] ?? 1;
        e = init[12] ?? 0;
        f = init[13] ?? 0;
      }
    } else if (typeof init === "string" && init.trim().length > 0 && init !== "none") {
      const matrixMatch = /matrix\(([^)]+)\)/.exec(init);
      if (matrixMatch?.[1] !== undefined) {
        const parts = matrixMatch[1].split(",").map((part) => Number.parseFloat(part.trim()));
        if (parts.length === 6 && parts.every((value) => Number.isFinite(value))) {
          a = parts[0] ?? 1;
          b = parts[1] ?? 0;
          c = parts[2] ?? 0;
          d = parts[3] ?? 1;
          e = parts[4] ?? 0;
          f = parts[5] ?? 0;
        }
      } else {
        const translateMatch = /translate(?:3d)?\(([^)]+)\)/.exec(init);
        if (translateMatch?.[1] !== undefined) {
          const parts = translateMatch[1].split(",").map((part) => Number.parseFloat(part.trim()));
          if (Number.isFinite(parts[0])) {
            e = parts[0] ?? 0;
          }
          if (Number.isFinite(parts[1])) {
            f = parts[1] ?? 0;
          }
        }
        const scaleMatch = /scale\(([^)]+)\)/.exec(init);
        if (scaleMatch?.[1] !== undefined) {
          const parts = scaleMatch[1].split(",").map((part) => Number.parseFloat(part.trim()));
          if (Number.isFinite(parts[0])) {
            a = parts[0] ?? 1;
            d = Number.isFinite(parts[1]) ? (parts[1] ?? a) : a;
          }
        }
      }
    }

    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
    this.m11 = a;
    this.m12 = b;
    this.m21 = c;
    this.m22 = d;
    this.m41 = e;
    this.m42 = f;
    this.isIdentity = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0;
  }
}

function resolveElementSize(element: Element): { readonly width: number; readonly height: number } {
  const isNode = element.classList.contains("react-flow__node");
  return {
    width: isNode ? DEFAULT_NODE_WIDTH : DEFAULT_VIEWPORT_WIDTH,
    height: isNode ? DEFAULT_NODE_HEIGHT : DEFAULT_VIEWPORT_HEIGHT,
  };
}

function createDomRect(width: number, height: number): DOMRectReadOnly {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON() {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        width,
        height,
      };
    },
  };
}

function restoreProperty(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor !== undefined) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
}

export function installReactFlowTestStubs(): () => void {
  const originalGlobalResizeObserver = Object.getOwnPropertyDescriptor(
    globalThis,
    "ResizeObserver",
  );
  const originalWindowResizeObserver =
    typeof window !== "undefined"
      ? Object.getOwnPropertyDescriptor(window, "ResizeObserver")
      : undefined;

  const shouldStubDomMatrix = typeof globalThis.DOMMatrixReadOnly === "undefined";
  const originalGlobalDomMatrix = Object.getOwnPropertyDescriptor(globalThis, "DOMMatrixReadOnly");
  const originalWindowDomMatrix =
    typeof window !== "undefined"
      ? Object.getOwnPropertyDescriptor(window, "DOMMatrixReadOnly")
      : undefined;

  const originalGetBoundingClientRect = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );

  const svgProto = typeof SVGElement !== "undefined" ? SVGElement.prototype : null;
  const shouldStubGetBBox =
    svgProto !== null && typeof (svgProto as { getBBox?: unknown }).getBBox !== "function";
  const originalGetBBox =
    svgProto !== null ? Object.getOwnPropertyDescriptor(svgProto, "getBBox") : undefined;

  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: StubResizeObserver,
  });
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: StubResizeObserver,
    });
  }

  if (shouldStubDomMatrix) {
    Object.defineProperty(globalThis, "DOMMatrixReadOnly", {
      configurable: true,
      writable: true,
      value: StubDOMMatrixReadOnly,
    });
    if (typeof window !== "undefined") {
      Object.defineProperty(window, "DOMMatrixReadOnly", {
        configurable: true,
        writable: true,
        value: StubDOMMatrixReadOnly,
      });
    }
  }

  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: HTMLElement): DOMRect {
      const { width, height } = resolveElementSize(this);
      return createDomRect(width, height) as DOMRect;
    },
  });

  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement): number {
      return resolveElementSize(this).width;
    },
  });

  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return resolveElementSize(this).height;
    },
  });

  if (svgProto !== null && shouldStubGetBBox) {
    Object.defineProperty(svgProto, "getBBox", {
      configurable: true,
      writable: true,
      value(): DOMRect {
        return createDomRect(100, 100) as DOMRect;
      },
    });
  }

  let restored = false;
  return () => {
    if (restored) {
      return;
    }
    restored = true;
    restoreProperty(globalThis, "ResizeObserver", originalGlobalResizeObserver);
    if (typeof window !== "undefined") {
      restoreProperty(window, "ResizeObserver", originalWindowResizeObserver);
    }
    if (shouldStubDomMatrix) {
      restoreProperty(globalThis, "DOMMatrixReadOnly", originalGlobalDomMatrix);
      if (typeof window !== "undefined") {
        restoreProperty(window, "DOMMatrixReadOnly", originalWindowDomMatrix);
      }
    }
    restoreProperty(HTMLElement.prototype, "getBoundingClientRect", originalGetBoundingClientRect);
    restoreProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
    restoreProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
    if (svgProto !== null && shouldStubGetBBox) {
      restoreProperty(svgProto, "getBBox", originalGetBBox);
    }
  };
}
