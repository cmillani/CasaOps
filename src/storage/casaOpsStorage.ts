import { normalizeCasaOpsSeedPayload } from "../domain/seedNormalization";
import { SCHEMA_VERSION } from "../domain/snapshot";
import { CASAOPS_SNAPSHOT_MIGRATIONS } from "../domain/snapshotMigration";
import type { CasaOpsGraph } from "../domain/types";
import { validateGraph } from "../domain/validate";
import {
  IndexedDbStorageAdapter,
  type IndexedDbStorageAdapterOptions,
} from "./indexedDbStorageAdapter";
import { InMemoryStorageAdapter } from "./memoryStorageAdapter";
import type { StorageAdapterConfig } from "./storageAdapter";

export interface CasaOpsPayloadSummary {
  readonly spaces: number;
  readonly gates: number;
  readonly deliverables: number;
  readonly tasks: number;
  readonly bundles: number;
  readonly contacts: number;
  readonly edges: number;
  readonly timeline_entries: number;
  readonly reference_specs: number;
  readonly cancellation_reviews: number;
  readonly referenced_media_ids?: readonly string[];
}

export type CasaOpsIndexedDbOptions = Omit<
  IndexedDbStorageAdapterOptions<CasaOpsGraph, CasaOpsPayloadSummary>,
  "validatePayload" | "normalizePayload" | "migrations" | "summarizePayload"
>;

export type CasaOpsMemoryOptions = Omit<
  StorageAdapterConfig<CasaOpsGraph, CasaOpsPayloadSummary>,
  "validatePayload" | "normalizePayload" | "migrations" | "summarizePayload"
>;

/**
 * Summarizes a CasaOpsGraph into compact entity, aggregate edge, and auxiliary counts
 * suitable for calm import/backup preview UIs.
 */
export function summarizeCasaOpsGraph(graph: CasaOpsGraph): CasaOpsPayloadSummary {
  const edges =
    graph.edges.depends_on.length +
    graph.edges.fulfills.length +
    graph.edges.advances.length +
    graph.edges.in_space.length +
    graph.edges.in_bundle.length +
    graph.edges.has_contact.length +
    graph.edges.targets.length;

  return {
    spaces: Object.keys(graph.spaces).length,
    gates: Object.keys(graph.gates).length,
    deliverables: Object.keys(graph.deliverables).length,
    tasks: Object.keys(graph.tasks).length,
    bundles: Object.keys(graph.bundles).length,
    contacts: Object.keys(graph.contacts).length,
    edges,
    timeline_entries: graph.timeline.length,
    reference_specs: graph.reference_specs.length,
    cancellation_reviews: graph.cancellation_reviews.length,
    ...(graph.floor_plans.length > 0
      ? { referenced_media_ids: graph.floor_plans.map((floor) => floor.media.id) }
      : {}),
  };
}

/**
 * Creates a persistent IndexedDB storage adapter pre-wired with CasaOps domain validation,
 * Day-1 seed normalization, snapshot migrations, and graph summary generation.
 */
export function createCasaOpsIndexedDbStorage(
  options?: CasaOpsIndexedDbOptions,
): IndexedDbStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> {
  return new IndexedDbStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>({
    ...options,
    schemaVersion: options?.schemaVersion ?? SCHEMA_VERSION,
    validatePayload: validateGraph,
    normalizePayload: normalizeCasaOpsSeedPayload,
    migrations: CASAOPS_SNAPSHOT_MIGRATIONS,
    summarizePayload: summarizeCasaOpsGraph,
  });
}

/**
 * Creates a volatile in-memory storage adapter with full behavioral parity pre-wired for CasaOps.
 */
export function createCasaOpsMemoryStorage(
  options?: CasaOpsMemoryOptions,
): InMemoryStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> {
  return new InMemoryStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>({
    ...options,
    schemaVersion: options?.schemaVersion ?? SCHEMA_VERSION,
    validatePayload: validateGraph,
    normalizePayload: normalizeCasaOpsSeedPayload,
    migrations: CASAOPS_SNAPSHOT_MIGRATIONS,
    summarizePayload: summarizeCasaOpsGraph,
  });
}
