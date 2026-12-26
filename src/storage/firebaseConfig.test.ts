import { describe, expect, it } from "vitest";
import { isCloudSyncConfigured, readFirebaseRuntimeOptions } from "./firebaseConfig";

const VALID_ENV: Record<string, string> = {
  VITE_FIREBASE_API_KEY: "test-api-key-synthetic",
  VITE_FIREBASE_AUTH_DOMAIN: "casaops-test.firebaseapp.com",
  VITE_FIREBASE_PROJECT_ID: "casaops-test",
  VITE_FIREBASE_APP_ID: "1:000000000000:web:0000000000000000",
};

describe("firebaseConfig", () => {
  it("returns null config when any required VITE_FIREBASE_* variable is missing or blank", () => {
    expect(readFirebaseRuntimeOptions({})).toEqual({
      config: null,
      emulatorHost: null,
    });
    expect(isCloudSyncConfigured({})).toBe(false);

    for (const key of Object.keys(VALID_ENV)) {
      const missing = { ...VALID_ENV };
      delete missing[key];
      expect(readFirebaseRuntimeOptions(missing).config).toBeNull();
      expect(isCloudSyncConfigured(missing)).toBe(false);

      const blank = { ...VALID_ENV, [key]: "   " };
      expect(readFirebaseRuntimeOptions(blank).config).toBeNull();
      expect(isCloudSyncConfigured(blank)).toBe(false);
    }
  });

  it("ignores non-string values for required variables", () => {
    const envWithBoolean: Record<string, string | boolean | undefined> = {
      ...VALID_ENV,
      VITE_FIREBASE_PROJECT_ID: true,
    };
    expect(readFirebaseRuntimeOptions(envWithBoolean).config).toBeNull();
    expect(isCloudSyncConfigured(envWithBoolean)).toBe(false);
  });

  it("parses and trims all 4 required variables when configured", () => {
    const paddedEnv = {
      VITE_FIREBASE_API_KEY: "  test-api-key-synthetic  ",
      VITE_FIREBASE_AUTH_DOMAIN: " casaops-test.firebaseapp.com ",
      VITE_FIREBASE_PROJECT_ID: " casaops-test ",
      VITE_FIREBASE_APP_ID: " 1:000000000000:web:0000000000000000 ",
    };

    expect(readFirebaseRuntimeOptions(paddedEnv, "example.github.io")).toEqual({
      config: {
        apiKey: "test-api-key-synthetic",
        authDomain: "casaops-test.firebaseapp.com",
        projectId: "casaops-test",
        appId: "1:000000000000:web:0000000000000000",
      },
      emulatorHost: null,
    });
    expect(isCloudSyncConfigured(paddedEnv)).toBe(true);
  });

  it("honors VITE_FIREBASE_EMULATOR_HOST strictly on localhost or 127.0.0.1", () => {
    const envWithEmulator = {
      ...VALID_ENV,
      VITE_FIREBASE_EMULATOR_HOST: "  127.0.0.1  ",
    };

    expect(readFirebaseRuntimeOptions(envWithEmulator, "localhost").emulatorHost).toBe("127.0.0.1");
    expect(readFirebaseRuntimeOptions(envWithEmulator, "127.0.0.1").emulatorHost).toBe("127.0.0.1");
    expect(
      readFirebaseRuntimeOptions(envWithEmulator, "casaops.github.io").emulatorHost,
    ).toBeNull();
    expect(
      readFirebaseRuntimeOptions(envWithEmulator, "localhost.evil.test").emulatorHost,
    ).toBeNull();
    expect(readFirebaseRuntimeOptions(envWithEmulator, "").emulatorHost).toBeNull();
  });

  it("ignores blank emulatorHost and suppresses emulatorHost when unconfigured", () => {
    const blankEmulator = {
      ...VALID_ENV,
      VITE_FIREBASE_EMULATOR_HOST: "   ",
    };
    expect(readFirebaseRuntimeOptions(blankEmulator, "localhost").emulatorHost).toBeNull();

    const unconfiguredWithEmulator = {
      VITE_FIREBASE_EMULATOR_HOST: "127.0.0.1",
    };
    expect(readFirebaseRuntimeOptions(unconfiguredWithEmulator, "localhost")).toEqual({
      config: null,
      emulatorHost: null,
    });
  });
});
