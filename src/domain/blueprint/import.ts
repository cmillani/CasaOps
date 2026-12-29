import { normalizeLabel, validateNormalizedPolygon } from "../blueprintGeometry";
import { getOwnRecordValue } from "../graph";
import { createFixture, createSpace } from "../mutations";
import { err, ok, type Result } from "../result";
import { validateEntityId } from "../snapshot";
import { validateIsoTimestamp } from "../temporal";
import type {
  CasaOpsGraph,
  DomainError,
  EntityId,
  Fixture,
  FixtureKind,
  FloorPlan,
  MediaRef,
  MutationContext,
  NormalizedPoint,
  Region,
  RegionStatus,
  Space,
} from "../types";
import { validateMediaRef } from "./mutations";
import { resolveFixtureSpace } from "./queries";

export const ROOM_CONFIRM_THRESHOLD = 0.85;
export const COMPONENT_CONFIRM_THRESHOLD = 0.75;

const VALID_FIXTURE_KINDS: ReadonlySet<FixtureKind> = new Set<FixtureKind>([
  "appliance",
  "cabinetry",
  "furniture",
  "plumbing_fixture",
  "lighting",
  "electrical",
  "opening",
  "other",
]);

const ALLOWED_ROOT_KEYS = new Set(["format", "version", "floors"]);
const ALLOWED_FLOOR_KEYS = new Set(["key", "label", "image", "rooms", "components"]);
const ALLOWED_IMAGE_KEYS = new Set(["sha256", "width", "height"]);
const ALLOWED_ROOM_KEYS = new Set(["key", "label", "polygon", "confidence"]);
const ALLOWED_COMPONENT_KEYS = new Set(["key", "label", "kind", "polygon", "confidence"]);

export interface BlueprintImportImageMeta {
  readonly sha256?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface BlueprintImportRoomItem {
  readonly key: string;
  readonly label: string;
  readonly polygon: readonly NormalizedPoint[];
  readonly confidence?: number;
}

export interface BlueprintImportComponentItem {
  readonly key: string;
  readonly label: string;
  readonly kind?: string;
  readonly polygon: readonly NormalizedPoint[];
  readonly confidence?: number;
}

export interface BlueprintImportFloor {
  readonly key: string;
  readonly label: string;
  readonly image?: BlueprintImportImageMeta;
  readonly rooms: readonly BlueprintImportRoomItem[];
  readonly components: readonly BlueprintImportComponentItem[];
}

export interface BlueprintImportDocument {
  readonly format: "casaops.blueprint_import";
  readonly version: 1;
  readonly floors: readonly BlueprintImportFloor[];
}

export interface BlueprintImportDiagnostic {
  readonly code:
    | "INVALID_BLUEPRINT_IMPORT"
    | "UNSUPPORTED_BLUEPRINT_VERSION"
    | "IMAGE_HASH_MISMATCH"
    | "UNKNOWN_FIXTURE_KIND"
    | "INVALID_POLYGON"
    | "INVALID_FIELD";
  readonly severity: "error" | "warning";
  readonly path: string;
  readonly message: string;
}

export type RoomBindingChoice =
  | { readonly mode: "bind_existing"; readonly space_id: EntityId }
  | { readonly mode: "create_space"; readonly title: string }
  | { readonly mode: "unbound" };

export type UmbrellaSpaceChoice =
  | { readonly mode: "none" }
  | { readonly mode: "bind_existing"; readonly space_id: EntityId }
  | { readonly mode: "create_space"; readonly title: string };

export interface BlueprintImportFloorChoice {
  readonly floor_key: string;
  readonly label?: string;
  readonly order?: number;
  readonly umbrella_space?: UmbrellaSpaceChoice;
  readonly room_choices?: Readonly<Record<string, RoomBindingChoice>>;
  readonly media?: MediaRef;
}

export interface BlueprintImportChoices {
  readonly floorId?: EntityId;
  readonly floors?: Readonly<Record<string, BlueprintImportFloorChoice>>;
}

export type PlannedSpaceSource =
  { readonly kind: "umbrella" } | { readonly kind: "room"; readonly room_key: string };

export interface PlannedBlueprintRoom {
  readonly key: string;
  readonly label: string;
  readonly polygon: readonly NormalizedPoint[];
  readonly confidence?: number;
  readonly status: RegionStatus;
  readonly binding: RoomBindingChoice;
  readonly reason?: string;
  readonly matched_existing_region_id?: EntityId;
}

export interface PlannedBlueprintComponent {
  readonly key: string;
  readonly label: string;
  readonly kind: FixtureKind;
  readonly polygon: readonly NormalizedPoint[];
  readonly confidence?: number;
  readonly status: RegionStatus;
  readonly resolved_space_id?: EntityId;
  readonly resolved_new_space_source?: PlannedSpaceSource;
  readonly needs_space: boolean;
  readonly reason?: string;
  readonly matched_existing_region_id?: EntityId;
  readonly matched_unbound_fixture_id?: EntityId;
}

export interface PlannedBlueprintFloor {
  readonly floor_key: string;
  readonly existing_floor_id?: EntityId;
  readonly label: string;
  readonly order: number;
  readonly umbrella_space: UmbrellaSpaceChoice;
  readonly media?: MediaRef;
  readonly rooms: readonly PlannedBlueprintRoom[];
  readonly components: readonly PlannedBlueprintComponent[];
  readonly unmatched_existing_region_ids: readonly EntityId[];
}

export interface PlannedBlueprintImport {
  readonly mode: "new_floors" | "reapply_floor";
  readonly can_commit: boolean;
  readonly blocking_errors: readonly string[];
  readonly summary: {
    readonly rooms: number;
    readonly rooms_need_review: number;
    readonly components: number;
    readonly components_need_space: number;
    readonly matched_existing: number;
    readonly unmatched_existing_region_ids: readonly EntityId[];
  };
  readonly floors: readonly PlannedBlueprintFloor[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  errors: BlueprintImportDiagnostic[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push({
        code: "INVALID_BLUEPRINT_IMPORT",
        severity: "error",
        path: `${basePath}.${key}`,
        message: `Unknown key "${key}" at "${basePath}".`,
      });
    }
  }
}

function isFixtureKind(value: string): value is FixtureKind {
  return VALID_FIXTURE_KINDS.has(value as FixtureKind);
}

export function validateBlueprintImport(
  input: unknown,
  options?: {
    readonly expectedImageSha256ByFloorKey?: Readonly<Record<string, string>>;
    readonly allowHashMismatchOverride?: boolean;
  },
): Result<
  {
    readonly document: BlueprintImportDocument;
    readonly warnings: readonly BlueprintImportDiagnostic[];
  },
  readonly BlueprintImportDiagnostic[]
> {
  if (!isPlainRecord(input)) {
    return err([
      {
        code: "INVALID_BLUEPRINT_IMPORT",
        severity: "error",
        path: "$",
        message: "Blueprint import document must be a JSON object.",
      },
    ]);
  }

  const errors: BlueprintImportDiagnostic[] = [];
  const warnings: BlueprintImportDiagnostic[] = [];

  checkUnknownKeys(input, ALLOWED_ROOT_KEYS, "$", errors);

  if (input.format !== "casaops.blueprint_import") {
    errors.push({
      code: "INVALID_BLUEPRINT_IMPORT",
      severity: "error",
      path: "$.format",
      message: 'Document format must be "casaops.blueprint_import".',
    });
  }

  if (
    typeof input.version !== "number" ||
    !Number.isSafeInteger(input.version) ||
    input.version < 1
  ) {
    errors.push({
      code: "INVALID_BLUEPRINT_IMPORT",
      severity: "error",
      path: "$.version",
      message: "Document version must be a positive integer.",
    });
  } else if (input.version > 1) {
    errors.push({
      code: "UNSUPPORTED_BLUEPRINT_VERSION",
      severity: "error",
      path: "$.version",
      message: `Unsupported blueprint import version ${input.version}; version 1 is supported.`,
    });
  }

  if (!Array.isArray(input.floors)) {
    errors.push({
      code: "INVALID_BLUEPRINT_IMPORT",
      severity: "error",
      path: "$.floors",
      message: "Document must contain a floors array.",
    });
  } else if (input.floors.length === 0) {
    errors.push({
      code: "INVALID_FIELD",
      severity: "error",
      path: "$.floors",
      message: "Document must contain at least one floor.",
    });
  }

  const normalizedFloors: BlueprintImportFloor[] = [];
  const seenFloorKeys = new Set<string>();

  if (Array.isArray(input.floors)) {
    for (const [fi, rawFloor] of input.floors.entries()) {
      const floorPath = `$.floors[${fi}]`;
      if (!isPlainRecord(rawFloor)) {
        errors.push({
          code: "INVALID_BLUEPRINT_IMPORT",
          severity: "error",
          path: floorPath,
          message: `Floor at "${floorPath}" must be an object.`,
        });
        continue;
      }

      checkUnknownKeys(rawFloor, ALLOWED_FLOOR_KEYS, floorPath, errors);

      let floorKey = "";
      if (typeof rawFloor.key !== "string" || rawFloor.key.trim().length === 0) {
        errors.push({
          code: "INVALID_FIELD",
          severity: "error",
          path: `${floorPath}.key`,
          message: "Floor key must be a non-empty string.",
        });
      } else {
        floorKey = rawFloor.key.trim();
        if (seenFloorKeys.has(floorKey)) {
          errors.push({
            code: "INVALID_FIELD",
            severity: "error",
            path: `${floorPath}.key`,
            message: `Duplicate floor key "${floorKey}".`,
          });
        } else {
          seenFloorKeys.add(floorKey);
        }
      }

      let floorLabel = "";
      if (typeof rawFloor.label !== "string" || rawFloor.label.trim().length === 0) {
        errors.push({
          code: "INVALID_FIELD",
          severity: "error",
          path: `${floorPath}.label`,
          message: "Floor label must be a non-empty string.",
        });
      } else {
        floorLabel = rawFloor.label.trim();
      }

      let imageMeta: BlueprintImportImageMeta | undefined;
      if (rawFloor.image !== undefined) {
        const imagePath = `${floorPath}.image`;
        if (!isPlainRecord(rawFloor.image)) {
          errors.push({
            code: "INVALID_FIELD",
            severity: "error",
            path: imagePath,
            message: "Floor image metadata must be an object.",
          });
        } else {
          checkUnknownKeys(rawFloor.image, ALLOWED_IMAGE_KEYS, imagePath, errors);
          let sha256: string | undefined;
          let width: number | undefined;
          let height: number | undefined;

          if (rawFloor.image.sha256 !== undefined) {
            if (
              typeof rawFloor.image.sha256 !== "string" ||
              rawFloor.image.sha256.trim().length === 0
            ) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${imagePath}.sha256`,
                message: "Image sha256 must be a non-empty string.",
              });
            } else {
              sha256 = rawFloor.image.sha256.trim();
              const expectedSha =
                floorKey.length > 0
                  ? options?.expectedImageSha256ByFloorKey?.[floorKey]
                  : undefined;
              if (expectedSha !== undefined && sha256.toLowerCase() !== expectedSha.toLowerCase()) {
                const diag: BlueprintImportDiagnostic = {
                  code: "IMAGE_HASH_MISMATCH",
                  severity: options?.allowHashMismatchOverride === true ? "warning" : "error",
                  path: `${imagePath}.sha256`,
                  message: `Floor "${floorKey}" image sha256 does not match the selected image file.`,
                };
                if (diag.severity === "warning") {
                  warnings.push(diag);
                } else {
                  errors.push(diag);
                }
              }
            }
          }

          if (rawFloor.image.width !== undefined) {
            if (
              typeof rawFloor.image.width !== "number" ||
              !Number.isFinite(rawFloor.image.width) ||
              rawFloor.image.width <= 0
            ) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${imagePath}.width`,
                message: "Image width must be a positive number.",
              });
            } else {
              width = rawFloor.image.width;
            }
          }

          if (rawFloor.image.height !== undefined) {
            if (
              typeof rawFloor.image.height !== "number" ||
              !Number.isFinite(rawFloor.image.height) ||
              rawFloor.image.height <= 0
            ) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${imagePath}.height`,
                message: "Image height must be a positive number.",
              });
            } else {
              height = rawFloor.image.height;
            }
          }

          imageMeta = {
            ...(sha256 !== undefined ? { sha256 } : {}),
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {}),
          };
        }
      }

      const seenItemKeys = new Set<string>();
      const normalizedRooms: BlueprintImportRoomItem[] = [];
      if (!Array.isArray(rawFloor.rooms)) {
        errors.push({
          code: "INVALID_FIELD",
          severity: "error",
          path: `${floorPath}.rooms`,
          message: "Floor rooms must be an array.",
        });
      } else {
        for (const [ri, rawRoom] of rawFloor.rooms.entries()) {
          const roomPath = `${floorPath}.rooms[${ri}]`;
          if (!isPlainRecord(rawRoom)) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: roomPath,
              message: `Room at "${roomPath}" must be an object.`,
            });
            continue;
          }
          checkUnknownKeys(rawRoom, ALLOWED_ROOM_KEYS, roomPath, errors);

          let roomKey = "";
          if (typeof rawRoom.key !== "string" || rawRoom.key.trim().length === 0) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: `${roomPath}.key`,
              message: "Room key must be a non-empty string.",
            });
          } else {
            roomKey = rawRoom.key.trim();
            if (seenItemKeys.has(roomKey)) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${roomPath}.key`,
                message: `Duplicate region key "${roomKey}" on floor "${floorKey}".`,
              });
            } else {
              seenItemKeys.add(roomKey);
            }
          }

          let roomLabel = "";
          if (typeof rawRoom.label !== "string" || rawRoom.label.trim().length === 0) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: `${roomPath}.label`,
              message: "Room label must be a non-empty string.",
            });
          } else {
            roomLabel = rawRoom.label.trim();
          }

          const polyRes = validateNormalizedPolygon(rawRoom.polygon, `${roomPath}.polygon`);
          let polygon: readonly NormalizedPoint[] = [];
          if (!polyRes.ok) {
            for (const issue of polyRes.error) {
              errors.push({
                code: "INVALID_POLYGON",
                severity: "error",
                path: issue.path,
                message: issue.message,
              });
            }
          } else {
            polygon = polyRes.value;
          }

          let confidence: number | undefined;
          if (rawRoom.confidence !== undefined) {
            if (
              typeof rawRoom.confidence !== "number" ||
              !Number.isFinite(rawRoom.confidence) ||
              rawRoom.confidence < 0 ||
              rawRoom.confidence > 1
            ) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${roomPath}.confidence`,
                message: "Confidence must be a finite number in [0, 1].",
              });
            } else {
              confidence = rawRoom.confidence;
            }
          }

          normalizedRooms.push({
            key: roomKey,
            label: roomLabel,
            polygon,
            ...(confidence !== undefined ? { confidence } : {}),
          });
        }
      }

      const normalizedComponents: BlueprintImportComponentItem[] = [];
      if (!Array.isArray(rawFloor.components)) {
        errors.push({
          code: "INVALID_FIELD",
          severity: "error",
          path: `${floorPath}.components`,
          message: "Floor components must be an array.",
        });
      } else {
        for (const [ci, rawComp] of rawFloor.components.entries()) {
          const compPath = `${floorPath}.components[${ci}]`;
          if (!isPlainRecord(rawComp)) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: compPath,
              message: `Component at "${compPath}" must be an object.`,
            });
            continue;
          }
          checkUnknownKeys(rawComp, ALLOWED_COMPONENT_KEYS, compPath, errors);

          let compKey = "";
          if (typeof rawComp.key !== "string" || rawComp.key.trim().length === 0) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: `${compPath}.key`,
              message: "Component key must be a non-empty string.",
            });
          } else {
            compKey = rawComp.key.trim();
            if (seenItemKeys.has(compKey)) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${compPath}.key`,
                message: `Duplicate region key "${compKey}" on floor "${floorKey}".`,
              });
            } else {
              seenItemKeys.add(compKey);
            }
          }

          let compLabel = "";
          if (typeof rawComp.label !== "string" || rawComp.label.trim().length === 0) {
            errors.push({
              code: "INVALID_FIELD",
              severity: "error",
              path: `${compPath}.label`,
              message: "Component label must be a non-empty string.",
            });
          } else {
            compLabel = rawComp.label.trim();
          }

          let kind: FixtureKind = "other";
          if (rawComp.kind !== undefined) {
            if (typeof rawComp.kind !== "string") {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${compPath}.kind`,
                message: "Component kind must be a string.",
              });
            } else if (isFixtureKind(rawComp.kind)) {
              kind = rawComp.kind;
            } else {
              kind = "other";
              warnings.push({
                code: "UNKNOWN_FIXTURE_KIND",
                severity: "warning",
                path: `${compPath}.kind`,
                message: `Unknown fixture kind "${rawComp.kind}" defaulted to "other".`,
              });
            }
          }

          const polyRes = validateNormalizedPolygon(rawComp.polygon, `${compPath}.polygon`);
          let polygon: readonly NormalizedPoint[] = [];
          if (!polyRes.ok) {
            for (const issue of polyRes.error) {
              errors.push({
                code: "INVALID_POLYGON",
                severity: "error",
                path: issue.path,
                message: issue.message,
              });
            }
          } else {
            polygon = polyRes.value;
          }

          let confidence: number | undefined;
          if (rawComp.confidence !== undefined) {
            if (
              typeof rawComp.confidence !== "number" ||
              !Number.isFinite(rawComp.confidence) ||
              rawComp.confidence < 0 ||
              rawComp.confidence > 1
            ) {
              errors.push({
                code: "INVALID_FIELD",
                severity: "error",
                path: `${compPath}.confidence`,
                message: "Confidence must be a finite number in [0, 1].",
              });
            } else {
              confidence = rawComp.confidence;
            }
          }

          normalizedComponents.push({
            key: compKey,
            label: compLabel,
            kind,
            polygon,
            ...(confidence !== undefined ? { confidence } : {}),
          });
        }
      }

      normalizedFloors.push({
        key: floorKey,
        label: floorLabel,
        ...(imageMeta !== undefined ? { image: imageMeta } : {}),
        rooms: normalizedRooms,
        components: normalizedComponents,
      });
    }
  }

  if (errors.length > 0) {
    return err(errors);
  }

  return ok({
    document: {
      format: "casaops.blueprint_import",
      version: 1,
      floors: normalizedFloors,
    },
    warnings,
  });
}

function getSpaceDescendants(graph: CasaOpsGraph, rootSpaceId: EntityId): readonly Space[] {
  const childrenByParent = new Map<EntityId, Space[]>();
  for (const space of Object.values(graph.spaces)) {
    if (space.parent_id !== null) {
      const list = childrenByParent.get(space.parent_id) ?? [];
      list.push(space);
      childrenByParent.set(space.parent_id, list);
    }
  }

  const descendants: Space[] = [];
  const visited = new Set<EntityId>([rootSpaceId]);
  const queue: EntityId[] = [rootSpaceId];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    const children = childrenByParent.get(current) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) {
        continue;
      }
      visited.add(child.id);
      descendants.push(child);
      queue.push(child.id);
    }
  }

  return descendants;
}

function getCandidateSpaces(graph: CasaOpsGraph, umbrella: UmbrellaSpaceChoice): readonly Space[] {
  if (umbrella.mode === "bind_existing") {
    return getSpaceDescendants(graph, umbrella.space_id);
  }
  if (umbrella.mode === "create_space") {
    return [];
  }
  return Object.values(graph.spaces);
}

function normalizeFixtureKind(kind: string | undefined): FixtureKind {
  if (kind !== undefined && isFixtureKind(kind)) {
    return kind;
  }
  return "other";
}

function buildUniqueLabelMap<T>(
  items: readonly T[],
  getLabel: (item: T) => string,
): Map<string, T> {
  const counts = new Map<string, number>();
  const single = new Map<string, T>();
  for (const item of items) {
    const norm = normalizeLabel(getLabel(item));
    if (norm.length === 0) {
      continue;
    }
    const nextCount = (counts.get(norm) ?? 0) + 1;
    counts.set(norm, nextCount);
    if (nextCount === 1) {
      single.set(norm, item);
    } else {
      single.delete(norm);
    }
  }
  return single;
}

function makePlaceholderSpace(id: EntityId, title: string): Space {
  return {
    id,
    title,
    description: "",
    parent_id: null,
    created_at: "1970-01-01T00:00:00Z",
    updated_at: "1970-01-01T00:00:00Z",
  };
}

export function planBlueprintImport(
  graph: CasaOpsGraph,
  doc: BlueprintImportDocument,
  choices?: BlueprintImportChoices,
): PlannedBlueprintImport {
  const isReapply = choices?.floorId !== undefined;
  const mode: "new_floors" | "reapply_floor" = isReapply ? "reapply_floor" : "new_floors";
  const blockingErrors: string[] = [];
  const plannedFloors: PlannedBlueprintFloor[] = [];

  if (isReapply && choices?.floorId !== undefined) {
    const existingFloor = graph.floor_plans.find((f) => f.id === choices.floorId);
    if (existingFloor === undefined) {
      blockingErrors.push(`Floor plan "${choices.floorId}" was not found.`);
      return {
        mode,
        can_commit: false,
        blocking_errors: blockingErrors,
        summary: {
          rooms: 0,
          rooms_need_review: 0,
          components: 0,
          components_need_space: 0,
          matched_existing: 0,
          unmatched_existing_region_ids: [],
        },
        floors: [],
      };
    }

    if (doc.floors.length !== 1) {
      blockingErrors.push(
        "Re-applying a detection file to a floor requires exactly one floor in the file.",
      );
      return {
        mode,
        can_commit: false,
        blocking_errors: blockingErrors,
        summary: {
          rooms: 0,
          rooms_need_review: 0,
          components: 0,
          components_need_space: 0,
          matched_existing: 0,
          unmatched_existing_region_ids: [],
        },
        floors: [],
      };
    }

    const importFloor = doc.floors[0];
    if (importFloor !== undefined) {
      const floorChoice = choices.floors?.[importFloor.key];
      const umbrellaSpace: UmbrellaSpaceChoice =
        floorChoice?.umbrella_space ??
        (existingFloor.space_id !== undefined
          ? { mode: "bind_existing", space_id: existingFloor.space_id }
          : { mode: "none" });
      const targetOrder = floorChoice?.order ?? existingFloor.order;
      const otherOrders = new Set<number>(
        graph.floor_plans.filter((f) => f.id !== existingFloor.id).map((f) => f.order),
      );
      if (!Number.isSafeInteger(targetOrder) || targetOrder < 0) {
        blockingErrors.push(
          `Invalid order ${targetOrder} for floor "${floorChoice?.label?.trim() || existingFloor.label}": must be a non-negative integer.`,
        );
      } else if (otherOrders.has(targetOrder)) {
        blockingErrors.push(
          `Duplicate order ${targetOrder} for floor "${floorChoice?.label?.trim() || existingFloor.label}": already used by another floor.`,
        );
      }

      const plannedFloor = planSingleFloor(
        graph,
        importFloor,
        floorChoice,
        umbrellaSpace,
        targetOrder,
        existingFloor,
        blockingErrors,
      );
      plannedFloors.push(plannedFloor);
    }
  } else {
    const usedOrders = new Set<number>(graph.floor_plans.map((f) => f.order));
    let nextAutoOrder =
      graph.floor_plans.length === 0 ? 0 : Math.max(...graph.floor_plans.map((f) => f.order)) + 1;

    for (const importFloor of doc.floors) {
      const floorChoice = choices?.floors?.[importFloor.key];
      const umbrellaSpace: UmbrellaSpaceChoice = floorChoice?.umbrella_space ?? { mode: "none" };
      let order: number;
      if (floorChoice?.order !== undefined) {
        order = floorChoice.order;
      } else {
        while (usedOrders.has(nextAutoOrder)) {
          nextAutoOrder += 1;
        }
        order = nextAutoOrder;
        nextAutoOrder += 1;
      }

      const displayLabel = floorChoice?.label?.trim() || importFloor.label;
      if (!Number.isSafeInteger(order) || order < 0) {
        blockingErrors.push(
          `Invalid order ${order} for floor "${displayLabel}": must be a non-negative integer.`,
        );
      } else if (usedOrders.has(order)) {
        blockingErrors.push(
          `Duplicate order ${order} for floor "${displayLabel}": already used by another floor.`,
        );
      } else {
        usedOrders.add(order);
      }

      const plannedFloor = planSingleFloor(
        graph,
        importFloor,
        floorChoice,
        umbrellaSpace,
        order,
        undefined,
        blockingErrors,
      );
      plannedFloors.push(plannedFloor);
    }
  }

  let rooms = 0;
  let roomsNeedReview = 0;
  let components = 0;
  let componentsNeedSpace = 0;
  let matchedExisting = 0;
  const allUnmatchedExisting: EntityId[] = [];

  for (const floor of plannedFloors) {
    rooms += floor.rooms.length;
    for (const room of floor.rooms) {
      if (room.status === "suggested") {
        roomsNeedReview += 1;
      }
      if (room.matched_existing_region_id !== undefined) {
        matchedExisting += 1;
      }
    }
    components += floor.components.length;
    for (const comp of floor.components) {
      if (comp.needs_space) {
        componentsNeedSpace += 1;
      }
      if (comp.matched_existing_region_id !== undefined) {
        matchedExisting += 1;
      }
    }
    allUnmatchedExisting.push(...floor.unmatched_existing_region_ids);
  }

  return {
    mode,
    can_commit: blockingErrors.length === 0,
    blocking_errors: blockingErrors,
    summary: {
      rooms,
      rooms_need_review: roomsNeedReview,
      components,
      components_need_space: componentsNeedSpace,
      matched_existing: matchedExisting,
      unmatched_existing_region_ids: allUnmatchedExisting,
    },
    floors: plannedFloors,
  };
}

function planSingleFloor(
  graph: CasaOpsGraph,
  importFloor: BlueprintImportFloor,
  floorChoice: BlueprintImportFloorChoice | undefined,
  umbrellaSpace: UmbrellaSpaceChoice,
  order: number,
  existingFloor: FloorPlan | undefined,
  blockingErrors: string[],
): PlannedBlueprintFloor {
  const floorLabel = floorChoice?.label?.trim() || existingFloor?.label || importFloor.label;

  // Validate umbrella space choice
  if (umbrellaSpace.mode === "bind_existing") {
    if (getOwnRecordValue(graph.spaces, umbrellaSpace.space_id) === undefined) {
      blockingErrors.push(`Umbrella space "${umbrellaSpace.space_id}" does not exist.`);
    }
  } else if (umbrellaSpace.mode === "create_space") {
    if (umbrellaSpace.title.trim().length === 0) {
      blockingErrors.push(`Umbrella space title for floor "${floorLabel}" cannot be empty.`);
    }
  }

  const existingRegions =
    existingFloor !== undefined ? graph.regions.filter((r) => r.floor_id === existingFloor.id) : [];
  const existingRooms = existingRegions.filter((r) => r.kind === "room");
  const existingComponents = existingRegions.filter((r) => r.kind === "component");

  // §3.4 deterministic unique label matching on both sides
  const uniqueExistingRooms = buildUniqueLabelMap(existingRooms, (r) => r.label);
  const uniqueImportRooms = buildUniqueLabelMap(importFloor.rooms, (r) => r.label);
  const uniqueExistingComponents = buildUniqueLabelMap(existingComponents, (c) => c.label);
  const uniqueImportComponents = buildUniqueLabelMap(importFloor.components, (c) => c.label);

  const matchedExistingIds = new Set<EntityId>();
  const candidateSpaces = getCandidateSpaces(graph, umbrellaSpace);
  const umbrellaTitle =
    umbrellaSpace.mode === "bind_existing"
      ? (getOwnRecordValue(graph.spaces, umbrellaSpace.space_id)?.title ?? umbrellaSpace.space_id)
      : umbrellaSpace.mode === "create_space"
        ? umbrellaSpace.title
        : undefined;

  const plannedRooms: PlannedBlueprintRoom[] = [];
  const usedSpaceIds = new Set<EntityId>();

  for (const room of importFloor.rooms) {
    const norm = normalizeLabel(room.label);
    const matchedExisting =
      existingFloor !== undefined && uniqueImportRooms.get(norm) === room
        ? uniqueExistingRooms.get(norm)
        : undefined;

    if (matchedExisting !== undefined) {
      matchedExistingIds.add(matchedExisting.id);
    }

    const manualChoice = floorChoice?.room_choices?.[room.key];
    let binding: RoomBindingChoice;
    let reason: string | undefined;

    if (manualChoice !== undefined) {
      binding = manualChoice;
      if (manualChoice.mode === "bind_existing") {
        if (getOwnRecordValue(graph.spaces, manualChoice.space_id) === undefined) {
          blockingErrors.push(
            `Room "${room.label}" binds to missing Space "${manualChoice.space_id}".`,
          );
        }
      } else if (manualChoice.mode === "create_space") {
        if (manualChoice.title.trim().length === 0) {
          blockingErrors.push(`New Space title for room "${room.label}" cannot be empty.`);
        }
      }
    } else if (matchedExisting !== undefined) {
      binding =
        matchedExisting.bound_entity_id !== undefined
          ? { mode: "bind_existing", space_id: matchedExisting.bound_entity_id }
          : { mode: "unbound" };
    } else {
      const exactMatches = candidateSpaces.filter((s) => normalizeLabel(s.title) === norm);
      if (exactMatches.length === 1 && exactMatches[0] !== undefined) {
        binding = { mode: "bind_existing", space_id: exactMatches[0].id };
      } else {
        binding = { mode: "unbound" };
        reason =
          umbrellaTitle !== undefined
            ? `No unique room named "${room.label}" under ${umbrellaTitle}`
            : `No unique room named "${room.label}"`;
      }
    }

    if (binding.mode === "bind_existing") {
      if (usedSpaceIds.has(binding.space_id)) {
        const spaceName =
          getOwnRecordValue(graph.spaces, binding.space_id)?.title ?? binding.space_id;
        blockingErrors.push(
          `Duplicate Space binding on floor "${floorLabel}": multiple rooms bind to "${spaceName}".`,
        );
      } else {
        usedSpaceIds.add(binding.space_id);
      }
    }

    const status: RegionStatus =
      matchedExisting !== undefined
        ? matchedExisting.status
        : room.confidence !== undefined && room.confidence >= ROOM_CONFIRM_THRESHOLD
          ? "confirmed"
          : "suggested";

    plannedRooms.push({
      key: room.key,
      label: room.label,
      polygon: room.polygon,
      ...(room.confidence !== undefined ? { confidence: room.confidence } : {}),
      status,
      binding,
      ...(reason !== undefined ? { reason } : {}),
      ...(matchedExisting !== undefined ? { matched_existing_region_id: matchedExisting.id } : {}),
    });
  }

  // Check duplicate Space bindings against unmatched existing rooms kept on this floor
  const unmatchedExistingRooms = existingRooms.filter((r) => !matchedExistingIds.has(r.id));
  for (const keptRoom of unmatchedExistingRooms) {
    if (keptRoom.bound_entity_id !== undefined && usedSpaceIds.has(keptRoom.bound_entity_id)) {
      const spaceName =
        getOwnRecordValue(graph.spaces, keptRoom.bound_entity_id)?.title ??
        keptRoom.bound_entity_id;
      blockingErrors.push(
        `Duplicate Space binding on floor "${floorLabel}": imported room conflicts with existing room "${keptRoom.label}" bound to "${spaceName}".`,
      );
    }
  }

  // Build virtual graph with final room bindings & planned umbrella Space so resolveFixtureSpace
  // runs against the exact final geometry and bindings!
  const virtualFloorId: EntityId = existingFloor?.id ?? `__planned_floor__:${importFloor.key}`;
  const virtualSpaces: Record<EntityId, Space> = { ...graph.spaces };
  const placeholderToSource = new Map<EntityId, PlannedSpaceSource>();

  let virtualUmbrellaSpaceId: EntityId | undefined;
  if (umbrellaSpace.mode === "bind_existing") {
    virtualUmbrellaSpaceId = umbrellaSpace.space_id;
  } else if (umbrellaSpace.mode === "create_space") {
    const phId = `__planned_space__:${importFloor.key}:umbrella`;
    virtualSpaces[phId] = makePlaceholderSpace(phId, umbrellaSpace.title);
    placeholderToSource.set(phId, { kind: "umbrella" });
    virtualUmbrellaSpaceId = phId;
  }

  const virtualRoomRegions: Region[] = [...unmatchedExistingRooms];
  for (const plannedRoom of plannedRooms) {
    let boundId: EntityId | undefined;
    if (plannedRoom.binding.mode === "bind_existing") {
      boundId = plannedRoom.binding.space_id;
    } else if (plannedRoom.binding.mode === "create_space") {
      const phId = `__planned_space__:${importFloor.key}:room:${plannedRoom.key}`;
      virtualSpaces[phId] = makePlaceholderSpace(phId, plannedRoom.binding.title);
      placeholderToSource.set(phId, { kind: "room", room_key: plannedRoom.key });
      boundId = phId;
    }
    virtualRoomRegions.push({
      id: plannedRoom.matched_existing_region_id ?? `__planned_room__:${plannedRoom.key}`,
      floor_id: virtualFloorId,
      kind: "room",
      polygon: plannedRoom.polygon,
      label: plannedRoom.label,
      status: plannedRoom.status,
      ...(boundId !== undefined ? { bound_entity_id: boundId } : {}),
    });
  }

  const virtualFloor: FloorPlan = {
    id: virtualFloorId,
    label: floorLabel,
    order,
    ...(virtualUmbrellaSpaceId !== undefined ? { space_id: virtualUmbrellaSpaceId } : {}),
    media: floorChoice?.media ??
      existingFloor?.media ?? {
        id: "__planned_media__",
        sha256: "planned",
        mime: "image/png",
        width: 1,
        height: 1,
        byte_size: 1,
      },
  };

  const virtualGraph: CasaOpsGraph = {
    ...graph,
    spaces: virtualSpaces,
    floor_plans: [...graph.floor_plans.filter((f) => f.id !== virtualFloorId), virtualFloor],
    regions: [...graph.regions.filter((r) => r.floor_id !== virtualFloorId), ...virtualRoomRegions],
  };

  // Precompute bound fixture IDs across entire graph so §3.4 unbound fixture lookup never violates §2.4 rule 3
  const alreadyBoundFixtureIds = new Set<EntityId>();
  for (const region of graph.regions) {
    if (region.kind === "component" && region.bound_entity_id !== undefined) {
      alreadyBoundFixtureIds.add(region.bound_entity_id);
    }
  }
  const unboundFixturesBySpace = new Map<EntityId, Fixture[]>();
  for (const fixture of Object.values(graph.fixtures)) {
    if (!alreadyBoundFixtureIds.has(fixture.id)) {
      const list = unboundFixturesBySpace.get(fixture.space_id) ?? [];
      list.push(fixture);
      unboundFixturesBySpace.set(fixture.space_id, list);
    }
  }

  // First pass: resolve space and initial status for each component
  interface ProvisionalComponent {
    readonly raw: BlueprintImportComponentItem;
    readonly kind: FixtureKind;
    readonly matchedExisting: Region | undefined;
    readonly resolvedSpaceId: EntityId | undefined;
    readonly resolvedNewSpaceSource: PlannedSpaceSource | undefined;
    readonly needsSpace: boolean;
    readonly status: RegionStatus;
    readonly reason: string | undefined;
  }

  const provisional: ProvisionalComponent[] = [];
  const unmatchedPairCounts = new Map<string, number>();

  for (const comp of importFloor.components) {
    const norm = normalizeLabel(comp.label);
    const matchedExisting =
      existingFloor !== undefined && uniqueImportComponents.get(norm) === comp
        ? uniqueExistingComponents.get(norm)
        : undefined;

    if (matchedExisting !== undefined) {
      matchedExistingIds.add(matchedExisting.id);
    }

    const resolution = resolveFixtureSpace(virtualGraph, {
      floor_id: virtualFloorId,
      polygon: comp.polygon,
    });

    let resolvedSpaceId: EntityId | undefined;
    let resolvedNewSpaceSource: PlannedSpaceSource | undefined;
    let needsSpace = false;

    if ("needs_space" in resolution) {
      needsSpace = true;
    } else {
      const source = placeholderToSource.get(resolution.space_id);
      if (source !== undefined) {
        resolvedNewSpaceSource = source;
      } else {
        resolvedSpaceId = resolution.space_id;
      }
    }

    let status: RegionStatus;
    let reason: string | undefined;
    if (matchedExisting !== undefined) {
      status = matchedExisting.status;
      // Matched component keeps its existing bound fixture; never needs_space if already bound
      if (matchedExisting.bound_entity_id !== undefined) {
        needsSpace = false;
        const boundFixture = getOwnRecordValue(graph.fixtures, matchedExisting.bound_entity_id);
        if (boundFixture !== undefined) {
          resolvedSpaceId = boundFixture.space_id;
          resolvedNewSpaceSource = undefined;
        }
      }
    } else {
      const initialConfirmed =
        comp.confidence !== undefined && comp.confidence >= COMPONENT_CONFIRM_THRESHOLD;
      if (initialConfirmed && needsSpace) {
        status = "suggested";
        reason = "Pick a room";
      } else {
        status = initialConfirmed ? "confirmed" : "suggested";
        if (needsSpace) {
          reason = "Pick a room";
        }
      }
    }

    if (
      existingFloor !== undefined &&
      matchedExisting === undefined &&
      status === "confirmed" &&
      resolvedSpaceId !== undefined
    ) {
      const pairKey = `${resolvedSpaceId}::${norm}`;
      unmatchedPairCounts.set(pairKey, (unmatchedPairCounts.get(pairKey) ?? 0) + 1);
    }

    provisional.push({
      raw: comp,
      kind: normalizeFixtureKind(comp.kind),
      matchedExisting,
      resolvedSpaceId,
      resolvedNewSpaceSource,
      needsSpace,
      status,
      reason,
    });
  }

  // Second pass: bind unmatched confirmed components on re-apply to unique unbound Fixtures
  const plannedComponents: PlannedBlueprintComponent[] = provisional.map((item) => {
    let matchedUnboundFixtureId: EntityId | undefined;
    if (
      existingFloor !== undefined &&
      item.matchedExisting === undefined &&
      item.status === "confirmed" &&
      item.resolvedSpaceId !== undefined
    ) {
      const norm = normalizeLabel(item.raw.label);
      const pairKey = `${item.resolvedSpaceId}::${norm}`;
      if (unmatchedPairCounts.get(pairKey) === 1) {
        const candidates = (unboundFixturesBySpace.get(item.resolvedSpaceId) ?? []).filter(
          (f) => normalizeLabel(f.title) === norm,
        );
        if (candidates.length === 1 && candidates[0] !== undefined) {
          matchedUnboundFixtureId = candidates[0].id;
        }
      }
    }

    return {
      key: item.raw.key,
      label: item.raw.label,
      kind: item.kind,
      polygon: item.raw.polygon,
      ...(item.raw.confidence !== undefined ? { confidence: item.raw.confidence } : {}),
      status: item.status,
      ...(item.resolvedSpaceId !== undefined ? { resolved_space_id: item.resolvedSpaceId } : {}),
      ...(item.resolvedNewSpaceSource !== undefined
        ? { resolved_new_space_source: item.resolvedNewSpaceSource }
        : {}),
      needs_space: item.needsSpace,
      ...(item.reason !== undefined ? { reason: item.reason } : {}),
      ...(item.matchedExisting !== undefined
        ? { matched_existing_region_id: item.matchedExisting.id }
        : {}),
      ...(matchedUnboundFixtureId !== undefined
        ? { matched_unbound_fixture_id: matchedUnboundFixtureId }
        : {}),
    };
  });

  const unmatchedExistingRegionIds = existingRegions
    .filter((r) => !matchedExistingIds.has(r.id))
    .map((r) => r.id);

  return {
    floor_key: importFloor.key,
    ...(existingFloor !== undefined ? { existing_floor_id: existingFloor.id } : {}),
    label: floorLabel,
    order,
    umbrella_space: umbrellaSpace,
    ...(floorChoice?.media !== undefined
      ? { media: floorChoice.media }
      : existingFloor !== undefined
        ? { media: existingFloor.media }
        : {}),
    rooms: plannedRooms,
    components: plannedComponents,
    unmatched_existing_region_ids: unmatchedExistingRegionIds,
  };
}

function allocateId(
  existingIds: ReadonlySet<EntityId>,
  ctx: MutationContext,
  label: string,
): Result<EntityId, DomainError> {
  if (ctx.nextId === undefined) {
    return err({
      code: "MISSING_ID_GENERATOR",
      message: `Cannot allocate ${label} ID because MutationContext.nextId is not provided.`,
    });
  }
  const id = ctx.nextId();
  const idCheck = validateEntityId(id);
  if (!idCheck.ok) {
    return err({
      code: "INVALID_ENTITY_ID",
      message: idCheck.error.message,
    });
  }
  if (existingIds.has(id)) {
    return err({
      code: "DUPLICATE_ENTITY_ID",
      message: `Generated ${label} ID "${id}" already exists.`,
      entity_id: id,
    });
  }
  return ok(id);
}

export function commitBlueprintImport(
  graph: CasaOpsGraph,
  plan: PlannedBlueprintImport,
  ctx: MutationContext,
): Result<
  {
    readonly graph: CasaOpsGraph;
    readonly created_floor_ids: readonly EntityId[];
    readonly created_region_ids: readonly EntityId[];
  },
  DomainError
> {
  if (!plan.can_commit) {
    const joined = plan.blocking_errors.join(" ");
    const code = plan.blocking_errors.some((msg) => msg.includes("Duplicate Space binding"))
      ? "DUPLICATE_SPACE_REGION_BINDING"
      : plan.blocking_errors.some((msg) => msg.includes("was not found"))
        ? "FLOOR_PLAN_NOT_FOUND"
        : "INVALID_FIELD";
    return err({ code, message: joined || "Blueprint import plan cannot be committed." });
  }

  const tsCheck = validateIsoTimestamp(ctx.now);
  if (!tsCheck.ok) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Invalid MutationContext.now timestamp "${ctx.now}".`,
    });
  }

  let nextGraph = graph;
  const createdFloorIds: EntityId[] = [];
  const createdRegionIds: EntityId[] = [];
  const floorIds = new Set<EntityId>(nextGraph.floor_plans.map((f) => f.id));
  const regionIds = new Set<EntityId>(nextGraph.regions.map((r) => r.id));

  for (const plannedFloor of plan.floors) {
    // 1. Resolve or create umbrella Space
    let umbrellaSpaceId: EntityId | undefined;
    if (plannedFloor.umbrella_space.mode === "create_space") {
      const spaceRes = createSpace(nextGraph, { title: plannedFloor.umbrella_space.title }, ctx);
      if (!spaceRes.ok) {
        return spaceRes;
      }
      nextGraph = spaceRes.value.graph;
      umbrellaSpaceId = spaceRes.value.entity.id;
    } else if (plannedFloor.umbrella_space.mode === "bind_existing") {
      if (getOwnRecordValue(nextGraph.spaces, plannedFloor.umbrella_space.space_id) === undefined) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Umbrella space "${plannedFloor.umbrella_space.space_id}" does not exist.`,
          entity_id: plannedFloor.umbrella_space.space_id,
        });
      }
      umbrellaSpaceId = plannedFloor.umbrella_space.space_id;
    }

    // 2. Create or update FloorPlan
    if (!Number.isSafeInteger(plannedFloor.order) || plannedFloor.order < 0) {
      return err({
        code: "INVALID_FIELD",
        message: `Floor "${plannedFloor.label}" order must be a non-negative integer.`,
      });
    }

    let floorId: EntityId;
    if (plan.mode === "new_floors") {
      if (plannedFloor.media === undefined) {
        return err({
          code: "INVALID_FIELD",
          message: `Floor "${plannedFloor.label}" requires a MediaRef before committing.`,
        });
      }
      const mediaRes = validateMediaRef(plannedFloor.media);
      if (!mediaRes.ok) {
        return mediaRes;
      }
      if (nextGraph.floor_plans.some((f) => f.order === plannedFloor.order)) {
        return err({
          code: "INVALID_FIELD",
          message: `Floor plan order ${plannedFloor.order} is already in use.`,
        });
      }
      const idRes = allocateId(floorIds, ctx, "floor plan");
      if (!idRes.ok) {
        return idRes;
      }
      floorId = idRes.value;
      floorIds.add(floorId);
      const newFloor: FloorPlan = {
        id: floorId,
        label: plannedFloor.label,
        order: plannedFloor.order,
        ...(umbrellaSpaceId !== undefined ? { space_id: umbrellaSpaceId } : {}),
        media: plannedFloor.media,
      };
      nextGraph = {
        ...nextGraph,
        floor_plans: [...nextGraph.floor_plans, newFloor],
      };
      createdFloorIds.push(floorId);
    } else {
      const targetId = plannedFloor.existing_floor_id;
      const existing =
        targetId !== undefined ? nextGraph.floor_plans.find((f) => f.id === targetId) : undefined;
      if (existing === undefined) {
        return err({
          code: "FLOOR_PLAN_NOT_FOUND",
          message: `Floor plan "${targetId ?? ""}" was not found.`,
        });
      }
      if (
        nextGraph.floor_plans.some((f) => f.id !== existing.id && f.order === plannedFloor.order)
      ) {
        return err({
          code: "INVALID_FIELD",
          message: `Floor plan order ${plannedFloor.order} is already in use.`,
        });
      }
      floorId = existing.id;
      nextGraph = {
        ...nextGraph,
        floor_plans: nextGraph.floor_plans.map((f) =>
          f.id === floorId
            ? {
                id: f.id,
                label: plannedFloor.label,
                order: plannedFloor.order,
                ...(umbrellaSpaceId !== undefined ? { space_id: umbrellaSpaceId } : {}),
                media: f.media,
                ...(f.replaced_at !== undefined ? { replaced_at: f.replaced_at } : {}),
              }
            : f,
        ),
      };
    }

    // 3. Process planned rooms
    const roomKeyToSpaceId = new Map<string, EntityId>();
    for (const room of plannedFloor.rooms) {
      let boundSpaceId: EntityId | undefined;
      if (room.binding.mode === "create_space") {
        const createdSpace = createSpace(
          nextGraph,
          { title: room.binding.title, parent_id: umbrellaSpaceId ?? null },
          ctx,
        );
        if (!createdSpace.ok) {
          return createdSpace;
        }
        nextGraph = createdSpace.value.graph;
        boundSpaceId = createdSpace.value.entity.id;
      } else if (room.binding.mode === "bind_existing") {
        if (getOwnRecordValue(nextGraph.spaces, room.binding.space_id) === undefined) {
          return err({
            code: "ENTITY_NOT_FOUND",
            message: `Space "${room.binding.space_id}" does not exist.`,
            entity_id: room.binding.space_id,
          });
        }
        boundSpaceId = room.binding.space_id;
      }

      if (boundSpaceId !== undefined) {
        roomKeyToSpaceId.set(room.key, boundSpaceId);
      }

      if (room.matched_existing_region_id !== undefined) {
        const matchId = room.matched_existing_region_id;
        nextGraph = {
          ...nextGraph,
          regions: nextGraph.regions.map((existing) => {
            if (existing.id !== matchId) {
              return existing;
            }
            const nextBound = boundSpaceId;
            return {
              id: existing.id,
              floor_id: existing.floor_id,
              kind: existing.kind,
              polygon: room.polygon,
              label: existing.label,
              ...(room.confidence !== undefined ? { confidence: room.confidence } : {}),
              status: existing.status,
              ...(nextBound !== undefined ? { bound_entity_id: nextBound } : {}),
            };
          }),
        };
      } else {
        const regIdRes = allocateId(regionIds, ctx, "region");
        if (!regIdRes.ok) {
          return regIdRes;
        }
        const regId = regIdRes.value;
        regionIds.add(regId);
        const newRegion: Region = {
          id: regId,
          floor_id: floorId,
          kind: "room",
          polygon: room.polygon,
          label: room.label,
          ...(room.confidence !== undefined ? { confidence: room.confidence } : {}),
          status: room.status,
          ...(boundSpaceId !== undefined ? { bound_entity_id: boundSpaceId } : {}),
        };
        nextGraph = {
          ...nextGraph,
          regions: [...nextGraph.regions, newRegion],
        };
        createdRegionIds.push(regId);
      }
    }

    // Enforce §2.4 rule 3 on floor rooms (defensive against stale plans)
    const floorRoomSpaceIds = new Set<EntityId>();
    for (const r of nextGraph.regions) {
      if (r.floor_id === floorId && r.kind === "room" && r.bound_entity_id !== undefined) {
        if (floorRoomSpaceIds.has(r.bound_entity_id)) {
          return err({
            code: "DUPLICATE_SPACE_REGION_BINDING",
            message: `Space "${r.bound_entity_id}" is bound by multiple room regions on floor "${floorId}".`,
            entity_id: r.bound_entity_id,
          });
        }
        floorRoomSpaceIds.add(r.bound_entity_id);
      }
    }

    // 4. Process planned components
    const boundFixtureIds = new Set<EntityId>();
    for (const r of nextGraph.regions) {
      if (r.kind === "component" && r.bound_entity_id !== undefined) {
        boundFixtureIds.add(r.bound_entity_id);
      }
    }

    for (const comp of plannedFloor.components) {
      if (comp.matched_existing_region_id !== undefined) {
        const matchId = comp.matched_existing_region_id;
        nextGraph = {
          ...nextGraph,
          regions: nextGraph.regions.map((existing) => {
            if (existing.id !== matchId) {
              return existing;
            }
            return {
              id: existing.id,
              floor_id: existing.floor_id,
              kind: existing.kind,
              polygon: comp.polygon,
              label: existing.label,
              ...(comp.confidence !== undefined ? { confidence: comp.confidence } : {}),
              status: existing.status,
              ...(existing.bound_entity_id !== undefined
                ? { bound_entity_id: existing.bound_entity_id }
                : {}),
            };
          }),
        };
        continue;
      }

      let finalStatus: RegionStatus = comp.status;
      let boundFixtureId: EntityId | undefined;

      if (finalStatus === "confirmed") {
        if (
          comp.matched_unbound_fixture_id !== undefined &&
          getOwnRecordValue(nextGraph.fixtures, comp.matched_unbound_fixture_id) !== undefined &&
          !boundFixtureIds.has(comp.matched_unbound_fixture_id)
        ) {
          boundFixtureId = comp.matched_unbound_fixture_id;
          boundFixtureIds.add(boundFixtureId);
        } else {
          let resolvedSpaceId: EntityId | undefined = comp.resolved_space_id;
          if (resolvedSpaceId === undefined && comp.resolved_new_space_source !== undefined) {
            resolvedSpaceId =
              comp.resolved_new_space_source.kind === "umbrella"
                ? umbrellaSpaceId
                : roomKeyToSpaceId.get(comp.resolved_new_space_source.room_key);
          }
          if (resolvedSpaceId === undefined) {
            const fallback = resolveFixtureSpace(nextGraph, {
              floor_id: floorId,
              polygon: comp.polygon,
            });
            if ("space_id" in fallback) {
              resolvedSpaceId = fallback.space_id;
            }
          }

          if (resolvedSpaceId === undefined) {
            finalStatus = "suggested";
          } else {
            const fixtureRes = createFixture(
              nextGraph,
              { title: comp.label, kind: comp.kind, space_id: resolvedSpaceId },
              ctx,
            );
            if (!fixtureRes.ok) {
              return fixtureRes;
            }
            nextGraph = fixtureRes.value.graph;
            boundFixtureId = fixtureRes.value.entity.id;
            boundFixtureIds.add(boundFixtureId);
          }
        }
      }

      const regIdRes = allocateId(regionIds, ctx, "region");
      if (!regIdRes.ok) {
        return regIdRes;
      }
      const regId = regIdRes.value;
      regionIds.add(regId);

      const newRegion: Region = {
        id: regId,
        floor_id: floorId,
        kind: "component",
        polygon: comp.polygon,
        label: comp.label,
        ...(comp.confidence !== undefined ? { confidence: comp.confidence } : {}),
        status: finalStatus,
        ...(boundFixtureId !== undefined ? { bound_entity_id: boundFixtureId } : {}),
      };
      nextGraph = {
        ...nextGraph,
        regions: [...nextGraph.regions, newRegion],
      };
      createdRegionIds.push(regId);
    }
  }

  return ok({
    graph: nextGraph,
    created_floor_ids: createdFloorIds,
    created_region_ids: createdRegionIds,
  });
}
