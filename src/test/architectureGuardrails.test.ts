import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const SRC_DIR = resolve(REPO_ROOT, "src");
const UI_DIR = resolve(SRC_DIR, "ui");

const DEFAULT_MAX_PRODUCTION_LINES = 800;

/**
 * Shrinking line-count ratchet for existing production files above DEFAULT_MAX_PRODUCTION_LINES.
 * New production files must stay at or below 800 lines. Existing files may only shrink; once a
 * file drops to <= 800 lines, remove its entry from this map.
 */
const LARGE_FILE_RATCHET_LIMITS: Readonly<Record<string, number>> = {
  "src/domain/blueprint/import.ts": 1657,
  "src/domain/blueprint/mutations.ts": 983,
  "src/domain/blueprint/queries.ts": 826,
  "src/domain/calendar.ts": 1021,
  "src/domain/derive/core.ts": 1064,
  "src/domain/mutations/entities.ts": 1232,
  "src/domain/types.ts": 1039,
  "src/domain/validate.ts": 2294,
  "src/domain/workflows/discovery.ts": 807,
  "src/storage/blueprintMediaStore.ts": 933,
  "src/storage/firestoreSyncAdapter.ts": 875,
  "src/storage/storageEngine.ts": 2087,
  "src/storage/syncCoordinator.ts": 2841,
  "src/ui/blueprint/BlueprintCanvas.tsx": 1583,
  "src/ui/blueprint/BlueprintEditOverlay.tsx": 957,
  "src/ui/blueprint/BlueprintImportModal.tsx": 966,
  "src/ui/blueprint/BlueprintMapView.tsx": 1073,
  "src/ui/blueprint/BlueprintRegionPanel.tsx": 1088,
  "src/ui/calendar/CalendarView.tsx": 1173,
  "src/ui/capture/QuickCaptureDrawer.tsx": 954,
  "src/ui/capture/quickCaptureLogic.ts": 989,
  "src/ui/discovery/DiscoveryDraftRowCard.tsx": 974,
  "src/ui/discovery/DiscoveryExpansionDrawer.tsx": 1057,
  "src/ui/discovery/discoveryExpansionLogic.ts": 1442,
  "src/ui/explore/DeliverableExplorerView.tsx": 1476,
  "src/ui/explore/GateExplorerView.tsx": 807,
  "src/ui/explore/TaskExplorerView.tsx": 1687,
  "src/ui/focus/DoNowSegment.tsx": 824,
  "src/ui/graph/GraphCanvas.tsx": 1323,
  "src/ui/graph/LineageView.tsx": 2234,
  "src/ui/graph/focus.ts": 1084,
  "src/ui/graph/projection.ts": 1335,
  "src/ui/overlays/BulkWireGateModal.tsx": 1059,
  "src/ui/overlays/EntityInspectionDrawer.tsx": 1039,
  "src/ui/overlays/RelationshipPicker.tsx": 1082,
  "src/ui/overlays/inspector/InspectorDetailsSection.tsx": 811,
  "src/ui/overlays/inspector/InspectorHeaderAndBanners.tsx": 1051,
  "src/ui/overlays/inspector/InspectorRelationshipsSection.tsx": 1077,
  "src/ui/routing/hashRouter.ts": 1427,
  "src/ui/shell/AppShell.tsx": 1005,
  "src/ui/shell/DataBackupMenu.tsx": 1255,
  "src/ui/shell/ImportBackupModal.tsx": 1146,
  "src/ui/shell/SyncModal.tsx": 1259,
  "src/ui/state/CasaOpsAppProvider.tsx": 1584,
  "src/ui/state/sampleHousehold.ts": 849,
  "src/ui/state/useBackupAndStorageActions.ts": 862,
  "src/ui/state/useBlueprintActions.ts": 923,
  "src/ui/state/useEntityCrudActions.ts": 1157,
  "src/ui/state/useWorkflowActions.ts": 1030,
};

/**
 * Pure non-React `.ts` modules under `src/ui/` that legitimately belong in the UI layer
 * (display formatters, view-model projectors, camera math, and UI draft state reducers).
 * Any new pure domain algorithm, simulator, or batch mutator importing `src/domain/` must live in
 * `src/domain/` rather than `src/ui/`.
 */
const ALLOWED_PURE_UI_DOMAIN_MODULES = new Set<string>([
  "src/ui/blueprint/fixtureAddWork.ts",
  "src/ui/blueprint/viewportEngine.ts",
  "src/ui/capture/quickCaptureLogic.ts",
  "src/ui/capture/types.ts",
  "src/ui/discovery/discoveryExpansionLogic.ts",
  "src/ui/discovery/discoveryPickerBuilders.ts",
  "src/ui/format/contacts.ts",
  "src/ui/format/dates.ts",
  "src/ui/format/labels.ts",
  "src/ui/format/status.ts",
  "src/ui/graph/focus.ts",
  "src/ui/graph/projection.ts",
  "src/ui/graph/types.ts",
  "src/ui/pickers/blockingImpactPreview.ts",
  "src/ui/precedence/cycleFormatting.ts",
  "src/ui/state/sampleHouseholdRoutines.ts",
  "src/ui/timeline/timelineFormatting.ts",
]);

function normalizePath(filePath: string): string {
  return relative(REPO_ROOT, filePath).replaceAll("\\", "/");
}

function collectProductionSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (normalizePath(fullPath) === "src/test") {
        continue;
      }
      results.push(...collectProductionSourceFiles(fullPath));
    } else if (
      entry.isFile() &&
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.test\.(?:ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("CasaOps architectural guardrails", () => {
  it("forbids ad-hoc modal focus-trap helpers outside src/ui/hooks/useModalDialogTrap.ts", () => {
    const uiFiles = collectProductionSourceFiles(UI_DIR);
    const forbiddenPattern = /\b(?:FOCUSABLE_SELECTOR|handleTrapTab|getFocusableElements)\b/;
    const violations: string[] = [];

    for (const filePath of uiFiles) {
      const rel = normalizePath(filePath);
      if (rel === "src/ui/hooks/useModalDialogTrap.ts") {
        continue;
      }
      const content = readFileSync(filePath, "utf8");
      if (forbiddenPattern.test(content)) {
        violations.push(rel);
      }
    }

    expect(
      violations,
      `Ad-hoc dialog focus trap detected outside src/ui/hooks/useModalDialogTrap.ts: ${violations.join(", ")}`,
    ).toEqual([]);
  });

  it("forbids duplicate FIPS 180-4 SHA-256 constants outside src/storage/checksum.ts", () => {
    const srcFiles = collectProductionSourceFiles(SRC_DIR);
    const sha256ConstantPattern = /\b(?:0x428a2f98|0x6a09e667)\b/i;
    const violations: string[] = [];

    for (const filePath of srcFiles) {
      const rel = normalizePath(filePath);
      if (rel === "src/storage/checksum.ts") {
        continue;
      }
      const content = readFileSync(filePath, "utf8");
      if (sha256ConstantPattern.test(content)) {
        violations.push(rel);
      }
    }

    expect(
      violations,
      `Duplicate SHA-256 implementation constants detected outside src/storage/checksum.ts: ${violations.join(", ")}`,
    ).toEqual([]);
  });

  it("prevents pure non-React domain modules from creeping into src/ui/", () => {
    const uiTsFiles = collectProductionSourceFiles(UI_DIR).filter((filePath) =>
      filePath.endsWith(".ts"),
    );
    const detectedPureUiDomainModules = new Set<string>();

    for (const filePath of uiTsFiles) {
      const rel = normalizePath(filePath);
      const content = readFileSync(filePath, "utf8");
      const imports = [...content.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1] ?? "");

      const importsDomain = imports.some((spec) => spec.includes("domain"));
      if (!importsDomain) {
        continue;
      }

      const importsNonDomainExternal = imports.some(
        (spec) => !spec.includes("domain") && !spec.startsWith("."),
      );
      const usesBrowserOrStorageOrStyles =
        /\b(?:window|document|navigator|localStorage|sessionStorage|Blob|File|Image|Canvas|HTML\w+Element|URL\.createObjectURL)\b/.test(
          content,
        ) ||
        imports.some(
          (spec) => spec.includes("storage") || spec.includes("react") || spec.endsWith(".css"),
        );

      if (!importsNonDomainExternal && !usesBrowserOrStorageOrStyles) {
        detectedPureUiDomainModules.add(rel);
      }
    }

    const unexpected = [...detectedPureUiDomainModules]
      .filter((rel) => !ALLOWED_PURE_UI_DOMAIN_MODULES.has(rel))
      .sort();
    expect(
      unexpected,
      `Pure non-React domain module(s) added under src/ui/. Move pure logic to src/domain/ or justify and register UI-only view-model helpers explicitly: ${unexpected.join(", ")}`,
    ).toEqual([]);

    const staleAllowlist = [...ALLOWED_PURE_UI_DOMAIN_MODULES]
      .filter((rel) => !detectedPureUiDomainModules.has(rel))
      .sort();
    expect(
      staleAllowlist,
      `Remove stale entries from ALLOWED_PURE_UI_DOMAIN_MODULES: ${staleAllowlist.join(", ")}`,
    ).toEqual([]);
  });

  it("enforces the pragmatic 800-line ceiling for new files and shrinking ratchet for existing large files", () => {
    const srcFiles = collectProductionSourceFiles(SRC_DIR);
    const overCeiling: string[] = [];
    const seenFiles = new Set<string>();

    for (const filePath of srcFiles) {
      const rel = normalizePath(filePath);
      seenFiles.add(rel);
      const lineCount = readFileSync(filePath, "utf8").split("\n").length;
      const limit = LARGE_FILE_RATCHET_LIMITS[rel] ?? DEFAULT_MAX_PRODUCTION_LINES;
      if (lineCount > limit) {
        overCeiling.push(`${rel} (${lineCount} lines > limit ${limit})`);
      }
    }

    expect(
      overCeiling,
      `Production files exceeded line-count ratchet:\n${overCeiling.join("\n")}`,
    ).toEqual([]);

    const staleRatchetEntries: string[] = [];
    for (const [rel, cap] of Object.entries(LARGE_FILE_RATCHET_LIMITS)) {
      const abs = resolve(REPO_ROOT, rel);
      if (!existsSync(abs) || !seenFiles.has(rel)) {
        staleRatchetEntries.push(`${rel} (file removed — delete from LARGE_FILE_RATCHET_LIMITS)`);
        continue;
      }
      const actualLines = readFileSync(abs, "utf8").split("\n").length;
      if (actualLines <= DEFAULT_MAX_PRODUCTION_LINES) {
        staleRatchetEntries.push(
          `${rel} (${actualLines} lines <= ${DEFAULT_MAX_PRODUCTION_LINES} — delete from LARGE_FILE_RATCHET_LIMITS)`,
        );
      } else if (cap - actualLines >= 50) {
        staleRatchetEntries.push(
          `${rel} shrunk to ${actualLines} lines (cap ${cap}) — tighten ratchet cap`,
        );
      }
    }

    expect(
      staleRatchetEntries,
      `Stale or loose entries in LARGE_FILE_RATCHET_LIMITS:\n${staleRatchetEntries.join("\n")}`,
    ).toEqual([]);
  });
});
