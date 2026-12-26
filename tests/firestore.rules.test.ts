import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

const PROJECT_ID = "casaops-rules-test";
const HOUSEHOLD_ID = "home";
const MEMBER_1_UID = "uid_member_1";
const MEMBER_2_UID = "uid_member_2";
const OUTSIDER_UID = "uid_outsider_1";

const VALID_CHECKSUM = "a".repeat(64);
const TIMESTAMP_1 = "2026-10-12T18:30:00Z";
const TIMESTAMP_2 = "2026-10-12T19:00:00Z";

function createValidStateDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    revision: 1,
    exported_at: TIMESTAMP_1,
    payload_checksum: VALID_CHECKSUM,
    payload_json: "{}",
    updated_at: TIMESTAMP_1,
    updated_by_uid: MEMBER_1_UID,
    updated_by_label: "Alex",
    ...overrides,
  };
}

function parseFirestoreEmulatorHost(): { readonly host: string; readonly port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
  const [hostPart, portPart] = raw.split(":");
  const port = Number.parseInt(portPart ?? "8080", 10);
  return {
    host: hostPart && hostPart.length > 0 ? hostPart : "127.0.0.1",
    port: Number.isFinite(port) ? port : 8080,
  };
}

describe("firestore.rules security invariants", () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rules = readFileSync(resolve(process.cwd(), "firestore.rules"), "utf8");
    const { host, port } = parseFirestoreEmulatorHost();
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules,
        host,
        port,
      },
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "households", HOUSEHOLD_ID), {
        name: "North House",
        member_uids: [MEMBER_1_UID, MEMBER_2_UID],
        created_at: TIMESTAMP_1,
      });
    });
  });

  it("allows allowlisted members to get/list their household, create rev 1, and update rev+1", async () => {
    const memberDb = testEnv.authenticatedContext(MEMBER_1_UID).firestore();
    const householdRef = doc(memberDb, "households", HOUSEHOLD_ID);
    const stateRef = doc(memberDb, "households", HOUSEHOLD_ID, "state", "current");

    await assertSucceeds(getDoc(householdRef));
    await assertSucceeds(
      getDocs(
        query(
          collection(memberDb, "households"),
          where("member_uids", "array-contains", MEMBER_1_UID),
        ),
      ),
    );
    await assertSucceeds(getDoc(stateRef));

    await assertSucceeds(setDoc(stateRef, createValidStateDoc()));
    await assertSucceeds(getDoc(stateRef));

    // Update revision 1 -> 2 with same schema_version
    await assertSucceeds(
      setDoc(
        stateRef,
        createValidStateDoc({
          revision: 2,
          updated_at: TIMESTAMP_2,
        }),
      ),
    );

    // Second allowlisted member can update revision 2 -> 3 and bump schema_version 1 -> 2
    const member2Db = testEnv.authenticatedContext(MEMBER_2_UID).firestore();
    const member2StateRef = doc(member2Db, "households", HOUSEHOLD_ID, "state", "current");
    await assertSucceeds(
      setDoc(
        member2StateRef,
        createValidStateDoc({
          schema_version: 2,
          revision: 3,
          updated_by_uid: MEMBER_2_UID,
          updated_by_label: "Sam",
          updated_at: TIMESTAMP_2,
        }),
      ),
    );
  });

  it("denies unauthenticated and non-member reads/writes and default-denies unknown collections", async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

    await assertFails(getDoc(doc(anonDb, "households", HOUSEHOLD_ID)));
    await assertFails(
      getDocs(
        query(
          collection(anonDb, "households"),
          where("member_uids", "array-contains", MEMBER_1_UID),
        ),
      ),
    );
    await assertFails(getDoc(doc(anonDb, "households", HOUSEHOLD_ID, "state", "current")));
    await assertFails(
      setDoc(doc(anonDb, "households", HOUSEHOLD_ID, "state", "current"), createValidStateDoc()),
    );

    await assertFails(getDoc(doc(outsiderDb, "households", HOUSEHOLD_ID)));
    await assertFails(
      getDocs(
        query(
          collection(outsiderDb, "households"),
          where("member_uids", "array-contains", MEMBER_1_UID),
        ),
      ),
    );
    await assertFails(getDoc(doc(outsiderDb, "households", HOUSEHOLD_ID, "state", "current")));
    await assertFails(
      setDoc(
        doc(outsiderDb, "households", HOUSEHOLD_ID, "state", "current"),
        createValidStateDoc({ updated_by_uid: OUTSIDER_UID }),
      ),
    );

    // Default deny on arbitrary root path
    const memberDb = testEnv.authenticatedContext(MEMBER_1_UID).firestore();
    await assertFails(getDoc(doc(memberDb, "other_collection", "doc1")));
    await assertFails(setDoc(doc(memberDb, "other_collection", "doc1"), { ok: true }));
  });

  it("denies UID spoofing, invalid create revision, revision skip/regression, and schema downgrade", async () => {
    const memberDb = testEnv.authenticatedContext(MEMBER_1_UID).firestore();
    const stateRef = doc(memberDb, "households", HOUSEHOLD_ID, "state", "current");

    // UID spoofing on create
    await assertFails(setDoc(stateRef, createValidStateDoc({ updated_by_uid: MEMBER_2_UID })));

    // Create with revision != 1
    await assertFails(setDoc(stateRef, createValidStateDoc({ revision: 0 })));
    await assertFails(setDoc(stateRef, createValidStateDoc({ revision: 2 })));

    // Seed valid rev 1 at schema_version 2
    await assertSucceeds(setDoc(stateRef, createValidStateDoc({ schema_version: 2, revision: 1 })));

    // UID spoofing on update
    await assertFails(
      setDoc(
        stateRef,
        createValidStateDoc({
          schema_version: 2,
          revision: 2,
          updated_by_uid: MEMBER_2_UID,
        }),
      ),
    );

    // Revision skip (1 -> 3)
    await assertFails(setDoc(stateRef, createValidStateDoc({ schema_version: 2, revision: 3 })));

    // Same revision overwrite (1 -> 1)
    await assertFails(setDoc(stateRef, createValidStateDoc({ schema_version: 2, revision: 1 })));

    // Schema version downgrade (2 -> 1)
    await assertFails(setDoc(stateRef, createValidStateDoc({ schema_version: 1, revision: 2 })));

    // Advance cleanly to revision 2, then verify regression (2 -> 1) is denied
    await assertSucceeds(setDoc(stateRef, createValidStateDoc({ schema_version: 2, revision: 2 })));
    await assertFails(setDoc(stateRef, createValidStateDoc({ schema_version: 2, revision: 1 })));
  });

  it("denies state/current delete, state collection list, and household metadata mutations", async () => {
    const memberDb = testEnv.authenticatedContext(MEMBER_1_UID).firestore();
    const householdRef = doc(memberDb, "households", HOUSEHOLD_ID);
    const stateRef = doc(memberDb, "households", HOUSEHOLD_ID, "state", "current");

    await assertSucceeds(setDoc(stateRef, createValidStateDoc()));

    // State delete and collection list denied
    await assertFails(deleteDoc(stateRef));
    await assertFails(getDocs(collection(memberDb, "households", HOUSEHOLD_ID, "state")));

    // Household metadata create/update/delete denied
    await assertFails(
      setDoc(doc(memberDb, "households", "new_home"), {
        name: "Unauthorized",
        member_uids: [MEMBER_1_UID],
        created_at: TIMESTAMP_1,
      }),
    );
    await assertFails(updateDoc(householdRef, { name: "Renamed" }));
    await assertFails(deleteDoc(householdRef));
  });

  it("denies extra fields, invalid checksum/label lengths, and >900,000 UTF-8 byte payloads including multi-byte chars", async () => {
    const memberDb = testEnv.authenticatedContext(MEMBER_1_UID).firestore();
    const stateRef = doc(memberDb, "households", HOUSEHOLD_ID, "state", "current");

    // Extra unknown field
    await assertFails(setDoc(stateRef, createValidStateDoc({ extra_field: "nope" })));

    // Invalid checksum length
    await assertFails(setDoc(stateRef, createValidStateDoc({ payload_checksum: "a".repeat(63) })));
    await assertFails(setDoc(stateRef, createValidStateDoc({ payload_checksum: "a".repeat(65) })));

    // Invalid updated_by_label length
    await assertFails(setDoc(stateRef, createValidStateDoc({ updated_by_label: "" })));
    await assertFails(setDoc(stateRef, createValidStateDoc({ updated_by_label: "x".repeat(61) })));

    // Oversized ASCII payload (900,001 bytes)
    await assertFails(setDoc(stateRef, createValidStateDoc({ payload_json: "a".repeat(900_001) })));

    // Multi-byte UTF-8 payload: 450,001 "é" characters = 450,001 chars (< 900,000), 900,002 UTF-8 bytes (> 900,000)
    await assertFails(setDoc(stateRef, createValidStateDoc({ payload_json: "é".repeat(450_001) })));

    // Exact UTF-8 boundary (450,000 "é" = 900,000 UTF-8 bytes) succeeds
    await assertSucceeds(
      setDoc(stateRef, createValidStateDoc({ payload_json: "é".repeat(450_000) })),
    );
  });
});
