import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getStorageEstimate,
  isStoragePersisted,
  requestPersistentStorage,
} from "./persistentStorage";

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function mockNavigator(value: unknown): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value,
  });
}

function mockNavigatorGetter(getter: () => unknown): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    get: getter,
  });
}

afterEach(() => {
  if (originalNavigatorDescriptor !== undefined) {
    Object.defineProperty(globalThis, "navigator", originalNavigatorDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "navigator");
  }
  vi.restoreAllMocks();
});

describe("persistentStorage helpers", () => {
  describe("requestPersistentStorage", () => {
    it('returns "granted" when navigator.storage.persist() resolves to true', async () => {
      mockNavigator({
        storage: {
          persist: vi.fn().mockResolvedValue(true),
        },
      });

      await expect(requestPersistentStorage()).resolves.toBe("granted");
    });

    it('returns "denied" when navigator.storage.persist() resolves to false', async () => {
      mockNavigator({
        storage: {
          persist: vi.fn().mockResolvedValue(false),
        },
      });

      await expect(requestPersistentStorage()).resolves.toBe("denied");
    });

    it('returns "unsupported" when navigator or navigator.storage.persist is unavailable', async () => {
      mockNavigator(undefined);
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");

      mockNavigator({});
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");

      mockNavigator({ storage: {} });
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");
    });

    it('returns "unsupported" when accessing navigator.storage throws or persist() rejects', async () => {
      mockNavigatorGetter(() => {
        throw new Error("Restricted context");
      });
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");

      mockNavigator({
        get storage() {
          throw new DOMException("Access denied", "SecurityError");
        },
      });
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");

      mockNavigator({
        storage: {
          persist: vi.fn().mockRejectedValue(new DOMException("Blocked", "SecurityError")),
        },
      });
      await expect(requestPersistentStorage()).resolves.toBe("unsupported");
    });

    it('returns "unsupported" when persist() resolves to a non-boolean value', async () => {
      mockNavigator({
        storage: {
          persist: vi.fn().mockResolvedValue("yes"),
        },
      });

      await expect(requestPersistentStorage()).resolves.toBe("unsupported");
    });
  });

  describe("isStoragePersisted", () => {
    it("returns boolean result when navigator.storage.persisted() succeeds", async () => {
      mockNavigator({
        storage: {
          persisted: vi.fn().mockResolvedValue(true),
        },
      });
      await expect(isStoragePersisted()).resolves.toBe(true);

      mockNavigator({
        storage: {
          persisted: vi.fn().mockResolvedValue(false),
        },
      });
      await expect(isStoragePersisted()).resolves.toBe(false);
    });

    it('returns "unsupported" when navigator.storage.persisted is missing, throws, or rejects', async () => {
      mockNavigator(undefined);
      await expect(isStoragePersisted()).resolves.toBe("unsupported");

      mockNavigator({ storage: {} });
      await expect(isStoragePersisted()).resolves.toBe("unsupported");

      mockNavigator({
        get storage() {
          throw new Error("Blocked");
        },
      });
      await expect(isStoragePersisted()).resolves.toBe("unsupported");

      mockNavigator({
        storage: {
          persisted: vi.fn().mockRejectedValue(new Error("Internal error")),
        },
      });
      await expect(isStoragePersisted()).resolves.toBe("unsupported");

      mockNavigator({
        storage: {
          persisted: vi.fn().mockResolvedValue(null),
        },
      });
      await expect(isStoragePersisted()).resolves.toBe("unsupported");
    });
  });

  describe("getStorageEstimate", () => {
    it("returns usage, quota, and computed usage_ratio when both are finite and quota > 0", async () => {
      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({ usage: 250, quota: 1000 }),
        },
      });

      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: 250,
        quota_bytes: 1000,
        usage_ratio: 0.25,
      });
    });

    it("returns usage_ratio of 0 when usage is 0 and quota > 0", async () => {
      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({ usage: 0, quota: 2048 }),
        },
      });

      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: 0,
        quota_bytes: 2048,
        usage_ratio: 0,
      });
    });

    it("returns null usage_ratio when quota is 0 or non-positive", async () => {
      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({ usage: 100, quota: 0 }),
        },
      });

      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: 100,
        quota_bytes: 0,
        usage_ratio: null,
      });
    });

    it("returns null for non-finite, negative, or missing usage/quota fields", async () => {
      mockNavigator({
        storage: {
          estimate: vi
            .fn()
            .mockResolvedValue({ usage: Number.NaN, quota: Number.POSITIVE_INFINITY }),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: null,
        quota_bytes: null,
        usage_ratio: null,
      });

      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({ usage: -10, quota: 500 }),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: null,
        quota_bytes: 500,
        usage_ratio: null,
      });

      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({}),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: null,
        quota_bytes: null,
        usage_ratio: null,
      });

      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue({
            usage: Number.MAX_VALUE,
            quota: Number.MIN_VALUE,
          }),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({
        supported: true,
        usage_bytes: Number.MAX_VALUE,
        quota_bytes: Number.MIN_VALUE,
        usage_ratio: null,
      });
    });

    it("returns { supported: false } when estimate API is missing, throws, rejects, or returns non-object", async () => {
      mockNavigator(undefined);
      await expect(getStorageEstimate()).resolves.toEqual({ supported: false });

      mockNavigator({ storage: {} });
      await expect(getStorageEstimate()).resolves.toEqual({ supported: false });

      mockNavigator({
        get storage() {
          throw new Error("Blocked");
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({ supported: false });

      mockNavigator({
        storage: {
          estimate: vi.fn().mockRejectedValue(new Error("Storage unavailable")),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({ supported: false });

      mockNavigator({
        storage: {
          estimate: vi.fn().mockResolvedValue(null),
        },
      });
      await expect(getStorageEstimate()).resolves.toEqual({ supported: false });
    });
  });
});
