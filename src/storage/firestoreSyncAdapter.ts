import type { FirebaseApp } from "firebase/app";
import type { Auth } from "firebase/auth";
import type { DocumentReference, Firestore } from "firebase/firestore";
import { canonicalStringify } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import {
  classifyCloudSyncPayloadSize,
  type SyncError,
  sanitizeSyncActorLabel,
} from "../domain/syncState";
import type { CasaOpsGraph } from "../domain/types";
import { sha256Hex } from "./checksum";
import {
  type FirebaseClientConfig,
  type FirebaseRuntimeOptions,
  readFirebaseRuntimeOptions,
} from "./firebaseConfig";
import type {
  HouseholdAccess,
  PushRemoteInput,
  PushRemoteResult,
  RemoteChangeNotification,
  RemoteHouseholdDocument,
  SyncAdapter,
  SyncUser,
} from "./syncAdapter";

export interface FirebaseAppHandle {
  readonly name: string;
}

export interface FirebaseAuthUser {
  readonly uid: string;
  readonly displayName: string | null;
  readonly email: string | null;
}

export interface FirebaseAuthHandle {
  readonly currentUser: FirebaseAuthUser | null;
}

export interface FirestoreDocSnapshot {
  exists(): boolean;
  data(): Record<string, unknown> | undefined;
}

export interface FirestoreQueryDocSnapshot {
  readonly id: string;
  data(): Record<string, unknown>;
}

export interface FirestoreTransaction {
  get(ref: unknown): Promise<FirestoreDocSnapshot>;
  set(ref: unknown, data: Record<string, unknown>): void;
}

export interface FirebaseSdkModules {
  initializeApp(config: FirebaseClientConfig, name?: string): FirebaseAppHandle;
  getApps(): readonly FirebaseAppHandle[];
  deleteApp(app: FirebaseAppHandle): Promise<void>;
  getAuth(app: FirebaseAppHandle): FirebaseAuthHandle;
  connectAuthEmulator(auth: FirebaseAuthHandle, url: string): void;
  onAuthStateChanged(
    auth: FirebaseAuthHandle,
    callback: (user: FirebaseAuthUser | null) => void,
  ): () => void;
  signInWithGooglePopup(auth: FirebaseAuthHandle): Promise<FirebaseAuthUser>;
  signOut(auth: FirebaseAuthHandle): Promise<void>;
  getFirestore(app: FirebaseAppHandle): unknown;
  connectFirestoreEmulator(db: unknown, host: string, port: number): void;
  listHouseholdDocs(db: unknown, uid: string): Promise<readonly FirestoreQueryDocSnapshot[]>;
  getHouseholdStateDocRef(db: unknown, householdId: string): unknown;
  getDoc(ref: unknown): Promise<FirestoreDocSnapshot>;
  runTransaction<T>(
    db: unknown,
    updateFunction: (tx: FirestoreTransaction) => Promise<T>,
  ): Promise<T>;
  onSnapshot(
    ref: unknown,
    onNext: (snapshot: FirestoreDocSnapshot) => void,
    onError: (error: unknown) => void,
  ): () => void;
}

export interface FirestoreSyncAdapterOptions {
  readonly runtimeOptions?: FirebaseRuntimeOptions;
  readonly sdkLoader?: () => Promise<FirebaseSdkModules>;
}

interface InitializedFirebaseContext {
  readonly sdk: FirebaseSdkModules;
  readonly auth: FirebaseAuthHandle;
  readonly db: unknown;
}

class InternalSyncError extends Error {
  readonly syncError: SyncError;

  constructor(syncError: SyncError) {
    super(syncError.message);
    this.syncError = syncError;
  }
}

const APP_NAME = "casaops-sync";
const DEFAULT_FIRESTORE_EMULATOR_PORT = 8080;
const DEFAULT_AUTH_EMULATOR_PORT = 9099;

const NOT_CONFIGURED_ERROR: SyncError = {
  code: "NOT_CONFIGURED",
  message: "Cloud Sync is not configured.",
};

const POPUP_RECOVERY_MESSAGE =
  "Sign-in window was blocked or closed. Tap Try Again, allow pop-ups for CasaOps, or open CasaOps in your browser to sign in.";

function toSyncUser(user: FirebaseAuthUser | null): SyncUser | null {
  if (user === null) {
    return null;
  }
  return {
    uid: user.uid,
    display_name: user.displayName,
    email: user.email,
  };
}

function extractErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return null;
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = (error as { readonly message?: unknown }).message;
    if (typeof msg === "string" && msg.trim().length > 0) {
      return msg;
    }
  }
  return fallback;
}

function mapFirebaseError(error: unknown, context: "auth" | "firestore"): SyncError {
  if (error instanceof InternalSyncError) {
    return error.syncError;
  }

  const code = extractErrorCode(error);
  switch (code) {
    case "auth/popup-blocked":
      return {
        code: "AUTH_POPUP_BLOCKED",
        message: POPUP_RECOVERY_MESSAGE,
      };
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return {
        code: "AUTH_CANCELLED",
        message: POPUP_RECOVERY_MESSAGE,
      };
    case "auth/network-request-failed":
    case "network-request-failed":
    case "unavailable":
    case "firestore/unavailable":
      return {
        code: "NETWORK_ERROR",
        message: extractErrorMessage(error, "Unable to reach Cloud Sync right now."),
      };
    case "permission-denied":
    case "firestore/permission-denied":
      return {
        code: "PERMISSION_DENIED",
        message: extractErrorMessage(error, "You do not have permission to access this household."),
      };
    case "not-found":
    case "firestore/not-found":
      return {
        code: "HOUSEHOLD_NOT_FOUND",
        message: extractErrorMessage(error, "Household was not found."),
      };
    case "deadline-exceeded":
    case "firestore/deadline-exceeded":
      return {
        code: "TIMEOUT",
        message: extractErrorMessage(error, "Cloud Sync request timed out."),
      };
    default:
      if (context === "auth" || code?.startsWith("auth/")) {
        return {
          code: "AUTH_FAILED",
          message: extractErrorMessage(error, "Google sign-in failed. Please try again."),
        };
      }
      return {
        code: "NETWORK_ERROR",
        message: extractErrorMessage(error, "Cloud Sync encountered a network error."),
      };
  }
}

function parseEmulatorHost(rawHost: string): {
  readonly host: string;
  readonly firestorePort: number;
  readonly authUrl: string;
} {
  const [hostPart, portPart] = rawHost.split(":");
  const host = hostPart && hostPart.trim().length > 0 ? hostPart.trim() : "127.0.0.1";
  const parsedPort = portPart !== undefined ? Number.parseInt(portPart, 10) : Number.NaN;
  const firestorePort =
    Number.isSafeInteger(parsedPort) && parsedPort > 0
      ? parsedPort
      : DEFAULT_FIRESTORE_EMULATOR_PORT;
  return {
    host,
    firestorePort,
    authUrl: `http://${host}:${DEFAULT_AUTH_EMULATOR_PORT}`,
  };
}

function createMissingRemoteDocument(householdId: string): RemoteHouseholdDocument {
  return {
    household_id: householdId,
    exists: false,
    remote_revision: 0,
    schema_version: null,
    exported_at: null,
    payload_checksum: null,
    raw_payload: null,
    updated_at: null,
    updated_by_uid: null,
    updated_by_label: null,
  };
}

function readPositiveSafeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/**
 * Defense-in-depth guard ensuring no top-level `media` property can ever enter
 * Firestore payload byte-budget checks or `households/{id}/state/current`.
 * Copies surviving keys onto a null-prototype object via `Object.defineProperty`
 * so keys like `"__proto__"` cannot trigger prototype pollution.
 */
function stripTopLevelMediaFromPayloadJson(payloadJson: string): {
  readonly payload_json: string;
  readonly stripped: boolean;
} {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.hasOwn(parsed, "media")
    ) {
      const rest = Object.create(null) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        if (key !== "media") {
          Object.defineProperty(rest, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      return {
        payload_json: canonicalStringify(rest),
        stripped: true,
      };
    }
  } catch {
    // Non-JSON payload_json strings pass through unchanged for downstream size/error checks.
  }
  return {
    payload_json: payloadJson,
    stripped: false,
  };
}

async function defaultSdkLoader(): Promise<FirebaseSdkModules> {
  const [appMod, authMod, fsMod] = await Promise.all([
    import("firebase/app"),
    import("firebase/auth"),
    import("firebase/firestore"),
  ]);

  const appMap = new WeakMap<FirebaseAppHandle, FirebaseApp>();
  const authMap = new WeakMap<FirebaseAuthHandle, Auth>();
  const dbMap = new WeakMap<object, Firestore>();
  const refMap = new WeakMap<object, DocumentReference>();

  const requireApp = (handle: FirebaseAppHandle): FirebaseApp => {
    const app = appMap.get(handle);
    if (app === undefined) {
      throw new Error("Unknown FirebaseApp handle.");
    }
    return app;
  };

  const requireAuth = (handle: FirebaseAuthHandle): Auth => {
    const auth = authMap.get(handle);
    if (auth === undefined) {
      throw new Error("Unknown Firebase Auth handle.");
    }
    return auth;
  };

  const requireDb = (handle: unknown): Firestore => {
    if (typeof handle !== "object" || handle === null) {
      throw new Error("Unknown Firestore handle.");
    }
    const db = dbMap.get(handle);
    if (db === undefined) {
      throw new Error("Unknown Firestore handle.");
    }
    return db;
  };

  const requireRef = (handle: unknown): DocumentReference => {
    if (typeof handle !== "object" || handle === null) {
      throw new Error("Unknown Firestore DocumentReference handle.");
    }
    const ref = refMap.get(handle);
    if (ref === undefined) {
      throw new Error("Unknown Firestore DocumentReference handle.");
    }
    return ref;
  };

  return {
    initializeApp(config, name) {
      const app = appMod.initializeApp(config, name);
      appMap.set(app, app);
      return app;
    },
    getApps() {
      const apps = appMod.getApps();
      for (const app of apps) {
        appMap.set(app, app);
      }
      return apps;
    },
    async deleteApp(appHandle) {
      await appMod.deleteApp(requireApp(appHandle));
    },
    getAuth(appHandle) {
      const auth = authMod.getAuth(requireApp(appHandle));
      authMap.set(auth, auth);
      return auth;
    },
    connectAuthEmulator(authHandle, url) {
      authMod.connectAuthEmulator(requireAuth(authHandle), url, { disableWarnings: true });
    },
    onAuthStateChanged(authHandle, callback) {
      return authMod.onAuthStateChanged(requireAuth(authHandle), (user) => {
        callback(user);
      });
    },
    async signInWithGooglePopup(authHandle) {
      const provider = new authMod.GoogleAuthProvider();
      const credential = await authMod.signInWithPopup(requireAuth(authHandle), provider);
      return credential.user;
    },
    async signOut(authHandle) {
      await authMod.signOut(requireAuth(authHandle));
    },
    getFirestore(appHandle) {
      const db = fsMod.getFirestore(requireApp(appHandle));
      dbMap.set(db, db);
      return db;
    },
    connectFirestoreEmulator(dbHandle, host, port) {
      fsMod.connectFirestoreEmulator(requireDb(dbHandle), host, port);
    },
    async listHouseholdDocs(dbHandle, uid) {
      const db = requireDb(dbHandle);
      const q = fsMod.query(
        fsMod.collection(db, "households"),
        fsMod.where("member_uids", "array-contains", uid),
      );
      const querySnapshot = await fsMod.getDocs(q);
      return querySnapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        data: () => docSnap.data(),
      }));
    },
    getHouseholdStateDocRef(dbHandle, householdId) {
      const db = requireDb(dbHandle);
      const ref = fsMod.doc(db, "households", householdId, "state", "current");
      refMap.set(ref, ref);
      return ref;
    },
    async getDoc(refHandle) {
      const snap = await fsMod.getDoc(requireRef(refHandle));
      return {
        exists: () => snap.exists(),
        data: () => snap.data(),
      };
    },
    async runTransaction(dbHandle, updateFunction) {
      const db = requireDb(dbHandle);
      return fsMod.runTransaction(db, async (tx) => {
        const wrappedTx: FirestoreTransaction = {
          async get(refHandle) {
            const snap = await tx.get(requireRef(refHandle));
            return {
              exists: () => snap.exists(),
              data: () => snap.data(),
            };
          },
          set(refHandle, data) {
            tx.set(requireRef(refHandle), data);
          },
        };
        return updateFunction(wrappedTx);
      });
    },
    onSnapshot(refHandle, onNext, onError) {
      return fsMod.onSnapshot(
        requireRef(refHandle),
        (snap) => {
          onNext({
            exists: () => snap.exists(),
            data: () => snap.data(),
          });
        },
        (error) => {
          onError(error);
        },
      );
    },
  };
}

class FirestoreSyncAdapter implements SyncAdapter<CasaOpsGraph> {
  readonly provider_id = "firestore" as const;

  private readonly runtimeOptions: FirebaseRuntimeOptions;
  private readonly sdkLoader: () => Promise<FirebaseSdkModules>;
  private initPromise: Promise<InitializedFirebaseContext> | null = null;
  private cachedContext: InitializedFirebaseContext | null = null;
  private emulatorsConnected = false;
  private readonly activeSubscriptions = new Set<() => void>();

  constructor(options?: FirestoreSyncAdapterOptions) {
    this.runtimeOptions = options?.runtimeOptions ?? readFirebaseRuntimeOptions();
    this.sdkLoader = options?.sdkLoader ?? defaultSdkLoader;
  }

  isConfigured(): boolean {
    return this.runtimeOptions.config !== null;
  }

  subscribeAuth(listener: (user: SyncUser | null) => void): () => void {
    if (!this.isConfigured()) {
      return () => {};
    }

    let cancelled = false;
    let innerUnsubscribe: (() => void) | null = null;

    const cleanup = (): void => {
      cancelled = true;
      if (innerUnsubscribe !== null) {
        innerUnsubscribe();
        innerUnsubscribe = null;
      }
      this.activeSubscriptions.delete(cleanup);
    };
    this.activeSubscriptions.add(cleanup);

    void this.ensureInitialized()
      .then(({ sdk, auth }) => {
        if (cancelled) {
          return;
        }
        innerUnsubscribe = sdk.onAuthStateChanged(auth, (fbUser) => {
          if (!cancelled) {
            listener(toSyncUser(fbUser));
          }
        });
      })
      .catch(() => {
        // SDK load failures surface on explicit user actions (signIn/sync).
      });

    return cleanup;
  }

  async signIn(): Promise<Result<SyncUser, SyncError>> {
    if (!this.isConfigured()) {
      return err(NOT_CONFIGURED_ERROR);
    }
    try {
      const { sdk, auth } =
        this.cachedContext !== null ? this.cachedContext : await this.ensureInitialized();
      const user = await sdk.signInWithGooglePopup(auth);
      const syncUser = toSyncUser(user);
      if (syncUser === null) {
        return err({
          code: "AUTH_FAILED",
          message: "Google sign-in did not return an account.",
        });
      }
      return ok(syncUser);
    } catch (error) {
      return err(mapFirebaseError(error, "auth"));
    }
  }

  async signOut(): Promise<Result<void, SyncError>> {
    if (!this.isConfigured()) {
      return err(NOT_CONFIGURED_ERROR);
    }
    try {
      const { sdk, auth } = await this.ensureInitialized();
      await sdk.signOut(auth);
      return ok(undefined);
    } catch (error) {
      return err(mapFirebaseError(error, "auth"));
    }
  }

  async listAuthorizedHouseholds(
    uid: string,
  ): Promise<Result<readonly HouseholdAccess[], SyncError>> {
    if (!this.isConfigured()) {
      return err(NOT_CONFIGURED_ERROR);
    }
    try {
      const { sdk, db } = await this.ensureInitialized();
      const docs = await sdk.listHouseholdDocs(db, uid);
      const households: HouseholdAccess[] = docs.map((docSnap) => {
        const data = docSnap.data();
        const rawName = typeof data.name === "string" ? data.name.trim() : "";
        const memberCount = Array.isArray(data.member_uids)
          ? data.member_uids.filter((member): member is string => typeof member === "string").length
          : 0;
        return {
          household_id: docSnap.id,
          name: rawName.length > 0 ? rawName : docSnap.id,
          member_count: memberCount,
        };
      });
      return ok(households);
    } catch (error) {
      return err(mapFirebaseError(error, "firestore"));
    }
  }

  async pullRemoteState(householdId: string): Promise<Result<RemoteHouseholdDocument, SyncError>> {
    if (!this.isConfigured()) {
      return err(NOT_CONFIGURED_ERROR);
    }
    try {
      const { sdk, db } = await this.ensureInitialized();
      const ref = sdk.getHouseholdStateDocRef(db, householdId);
      const snap = await sdk.getDoc(ref);

      if (!snap.exists()) {
        return ok(createMissingRemoteDocument(householdId));
      }

      const data = snap.data() ?? {};
      const remoteRevision = readPositiveSafeInt(data.revision);
      const schemaVersion = readPositiveSafeInt(data.schema_version);
      if (remoteRevision === null || schemaVersion === null) {
        return err({
          code: "INVALID_REMOTE_SNAPSHOT",
          message: "Remote household snapshot has a missing or invalid revision or schema_version.",
        });
      }

      if (typeof data.payload_json !== "string") {
        return err({
          code: "INVALID_REMOTE_SNAPSHOT",
          message: "Remote household snapshot is missing payload_json.",
        });
      }

      let rawPayload: unknown;
      try {
        rawPayload = JSON.parse(data.payload_json);
      } catch {
        return err({
          code: "INVALID_REMOTE_SNAPSHOT",
          message: "Remote household snapshot contains malformed JSON.",
        });
      }

      return ok({
        household_id: householdId,
        exists: true,
        remote_revision: remoteRevision,
        schema_version: schemaVersion,
        exported_at: typeof data.exported_at === "string" ? data.exported_at : null,
        payload_checksum: typeof data.payload_checksum === "string" ? data.payload_checksum : null,
        raw_payload: rawPayload,
        updated_at: typeof data.updated_at === "string" ? data.updated_at : null,
        updated_by_uid: typeof data.updated_by_uid === "string" ? data.updated_by_uid : null,
        updated_by_label: typeof data.updated_by_label === "string" ? data.updated_by_label : null,
      });
    } catch (error) {
      return err(mapFirebaseError(error, "firestore"));
    }
  }

  async pushRemoteState(
    input: PushRemoteInput<CasaOpsGraph>,
  ): Promise<Result<PushRemoteResult, SyncError>> {
    if (!this.isConfigured()) {
      return err(NOT_CONFIGURED_ERROR);
    }

    const sanitizedSnapshot = {
      schema_version: input.snapshot.schema_version,
      exported_at: input.snapshot.exported_at,
      payload: input.snapshot.payload,
    };
    const { payload_json: sanitizedPayloadJson, stripped: mediaStripped } =
      stripTopLevelMediaFromPayloadJson(input.payload_json);

    const sizeCheck = classifyCloudSyncPayloadSize(sanitizedPayloadJson);
    if (sizeCheck.status === "too_large") {
      return err({
        code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
        message: `Payload size (${sizeCheck.byte_size} bytes) exceeds Cloud Sync limit (${sizeCheck.max_bytes} bytes).`,
        byte_size: sizeCheck.byte_size,
        max_bytes: sizeCheck.max_bytes,
      });
    }

    const sanitizedPayloadChecksum = mediaStripped
      ? await sha256Hex(sanitizedPayloadJson)
      : input.payload_checksum;
    const sanitizedLabel = sanitizeSyncActorLabel(input.updated_by_label);

    try {
      const { sdk, db } = await this.ensureInitialized();
      const ref = sdk.getHouseholdStateDocRef(db, input.household_id);

      const pushResult = await sdk.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const exists = snap.exists();
        const data = exists ? (snap.data() ?? {}) : undefined;

        let existingRevision = 0;
        let existingSchemaVersion: number | null = null;
        if (exists) {
          const parsedRevision = readPositiveSafeInt(data?.revision);
          const parsedSchemaVersion = readPositiveSafeInt(data?.schema_version);
          if (parsedRevision === null || parsedSchemaVersion === null) {
            throw new InternalSyncError({
              code: "INVALID_REMOTE_SNAPSHOT",
              message:
                "Remote household snapshot has a missing or invalid revision or schema_version.",
            });
          }
          existingRevision = parsedRevision;
          existingSchemaVersion = parsedSchemaVersion;
        }

        if (input.expected_remote_revision === 0) {
          if (exists) {
            throw new InternalSyncError({
              code: "REMOTE_CONFLICT",
              message: "Remote household already has data.",
              remote_revision: existingRevision,
              expected_remote_revision: 0,
            });
          }
        } else if (
          Number.isSafeInteger(input.expected_remote_revision) &&
          input.expected_remote_revision >= 1
        ) {
          if (!exists || existingRevision !== input.expected_remote_revision) {
            throw new InternalSyncError({
              code: "REMOTE_CONFLICT",
              message: "Remote household was updated by another device.",
              remote_revision: existingRevision,
              expected_remote_revision: input.expected_remote_revision,
            });
          }
        } else {
          throw new InternalSyncError({
            code: "REMOTE_CONFLICT",
            message: "Invalid expected remote revision.",
            remote_revision: existingRevision,
            expected_remote_revision: input.expected_remote_revision,
          });
        }

        if (
          exists &&
          existingSchemaVersion !== null &&
          sanitizedSnapshot.schema_version < existingSchemaVersion
        ) {
          throw new InternalSyncError({
            code: "SCHEMA_DOWNGRADE_BLOCKED",
            message: "Cannot overwrite newer remote schema version with an older client schema.",
            found_version: existingSchemaVersion,
            supported_version: sanitizedSnapshot.schema_version,
          });
        }

        const nextRevision = input.expected_remote_revision + 1;
        tx.set(ref, {
          schema_version: sanitizedSnapshot.schema_version,
          revision: nextRevision,
          exported_at: sanitizedSnapshot.exported_at,
          payload_checksum: sanitizedPayloadChecksum,
          payload_json: sanitizedPayloadJson,
          updated_at: input.updated_at,
          updated_by_uid: input.updated_by_uid,
          updated_by_label: sanitizedLabel,
        });

        return {
          remote_revision: nextRevision,
          updated_at: input.updated_at,
        };
      });

      return ok(pushResult);
    } catch (error) {
      return err(mapFirebaseError(error, "firestore"));
    }
  }

  subscribeRemoteState(
    householdId: string,
    listener: (event: RemoteChangeNotification) => void,
  ): () => void {
    if (!this.isConfigured()) {
      return () => {};
    }

    let cancelled = false;
    let innerUnsubscribe: (() => void) | null = null;
    let lastPresence: "unknown" | "exists" | "missing" = "unknown";

    const cleanup = (): void => {
      cancelled = true;
      if (innerUnsubscribe !== null) {
        innerUnsubscribe();
        innerUnsubscribe = null;
      }
      this.activeSubscriptions.delete(cleanup);
    };
    this.activeSubscriptions.add(cleanup);

    void this.ensureInitialized()
      .then(({ sdk, db }) => {
        if (cancelled) {
          return;
        }
        const ref = sdk.getHouseholdStateDocRef(db, householdId);
        innerUnsubscribe = sdk.onSnapshot(
          ref,
          (snap) => {
            if (cancelled) {
              return;
            }
            if (!snap.exists()) {
              if (lastPresence !== "missing") {
                lastPresence = "missing";
                listener({ type: "REMOTE_DELETED" });
              }
              return;
            }
            lastPresence = "exists";
            const data = snap.data() ?? {};
            const remoteRevision = readPositiveSafeInt(data.revision);
            const schemaVersion = readPositiveSafeInt(data.schema_version);
            if (remoteRevision === null || schemaVersion === null) {
              listener({
                type: "SUBSCRIPTION_ERROR",
                error: {
                  code: "INVALID_REMOTE_SNAPSHOT",
                  message:
                    "Remote household snapshot has a missing or invalid revision or schema_version.",
                },
              });
              return;
            }
            const payloadChecksum =
              typeof data.payload_checksum === "string" ? data.payload_checksum : null;
            listener({
              type: "REMOTE_UPDATED",
              remote_revision: remoteRevision,
              payload_checksum: payloadChecksum,
            });
          },
          (error) => {
            if (!cancelled) {
              listener({
                type: "SUBSCRIPTION_ERROR",
                error: mapFirebaseError(error, "firestore"),
              });
            }
          },
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          listener({
            type: "SUBSCRIPTION_ERROR",
            error: mapFirebaseError(error, "firestore"),
          });
        }
      });

    return cleanup;
  }

  dispose(): void {
    for (const cleanup of [...this.activeSubscriptions]) {
      cleanup();
    }
    this.activeSubscriptions.clear();
  }

  private async ensureInitialized(): Promise<InitializedFirebaseContext> {
    if (this.runtimeOptions.config === null) {
      throw new InternalSyncError(NOT_CONFIGURED_ERROR);
    }

    if (this.initPromise === null) {
      const config = this.runtimeOptions.config;
      const emulatorHost = this.runtimeOptions.emulatorHost;
      this.initPromise = this.sdkLoader()
        .then((sdk) => {
          const existingApp = sdk.getApps().find((app) => app.name === APP_NAME);
          const app = existingApp ?? sdk.initializeApp(config, APP_NAME);
          const auth = sdk.getAuth(app);
          const db = sdk.getFirestore(app);

          if (emulatorHost !== null && !this.emulatorsConnected) {
            const parsed = parseEmulatorHost(emulatorHost);
            sdk.connectAuthEmulator(auth, parsed.authUrl);
            sdk.connectFirestoreEmulator(db, parsed.host, parsed.firestorePort);
            this.emulatorsConnected = true;
          }

          const context: InitializedFirebaseContext = { sdk, auth, db };
          this.cachedContext = context;
          return context;
        })
        .catch((error: unknown) => {
          this.initPromise = null;
          this.cachedContext = null;
          throw error;
        });
    }

    return this.initPromise;
  }
}

export function createFirestoreSyncAdapter(
  options?: FirestoreSyncAdapterOptions,
): SyncAdapter<CasaOpsGraph> {
  return new FirestoreSyncAdapter(options);
}
