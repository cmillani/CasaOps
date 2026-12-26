export interface FirebaseClientConfig {
  readonly apiKey: string;
  readonly authDomain: string;
  readonly projectId: string;
  readonly appId: string;
}

export interface FirebaseRuntimeOptions {
  readonly config: FirebaseClientConfig | null;
  readonly emulatorHost: string | null;
}

function readTrimmedEnvString(
  env: Record<string, string | boolean | undefined>,
  key: string,
): string | null {
  const value = env[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isLocalEmulatorHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function resolveDefaultEnv(): Record<string, string | boolean | undefined> {
  return {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
    VITE_FIREBASE_EMULATOR_HOST: import.meta.env.VITE_FIREBASE_EMULATOR_HOST,
  };
}

function resolveDefaultHostname(): string {
  if (typeof globalThis.location?.hostname === "string") {
    return globalThis.location.hostname;
  }
  return "";
}

export function readFirebaseRuntimeOptions(
  env?: Record<string, string | boolean | undefined>,
  hostname?: string,
): FirebaseRuntimeOptions {
  const sourceEnv = env ?? resolveDefaultEnv();
  const apiKey = readTrimmedEnvString(sourceEnv, "VITE_FIREBASE_API_KEY");
  const authDomain = readTrimmedEnvString(sourceEnv, "VITE_FIREBASE_AUTH_DOMAIN");
  const projectId = readTrimmedEnvString(sourceEnv, "VITE_FIREBASE_PROJECT_ID");
  const appId = readTrimmedEnvString(sourceEnv, "VITE_FIREBASE_APP_ID");

  if (apiKey === null || authDomain === null || projectId === null || appId === null) {
    return {
      config: null,
      emulatorHost: null,
    };
  }

  const resolvedHostname = hostname ?? resolveDefaultHostname();
  const rawEmulatorHost = readTrimmedEnvString(sourceEnv, "VITE_FIREBASE_EMULATOR_HOST");
  const emulatorHost =
    rawEmulatorHost !== null && isLocalEmulatorHostname(resolvedHostname) ? rawEmulatorHost : null;

  return {
    config: {
      apiKey,
      authDomain,
      projectId,
      appId,
    },
    emulatorHost,
  };
}

export function isCloudSyncConfigured(env?: Record<string, string | boolean | undefined>): boolean {
  return readFirebaseRuntimeOptions(env).config !== null;
}
