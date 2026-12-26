/**
 * Frozen legacy CSS design-system debt baseline tracked for full remediation in Issue #77.
 *
 * Rules:
 * - Zero new files may be added to this manifest.
 * - No existing count may ever increase.
 * - Issue #77 removes every violation and deletes this file so `designSystemBoundary.test.ts`
 *   enforces zero exemptions across the entire `src/ui/` tree.
 */
export interface CssFileDebtBudget {
  readonly undefinedVars: number;
  readonly literalColors: number;
  readonly fixedWithoutZIndex: number;
  readonly magicZIndex: number;
}

export const LEGACY_CONTRAST_PAIR_ALLOWLIST: ReadonlySet<string> = new Set([
  // Pre-existing light-mode `--color-accent` (#0284c7) vs `--color-accent-ink` (#ffffff) = 4.10:1.
  // Tracked for remediation to >= 4.5:1 in Issue #77.
  "light:--color-accent/--color-accent-ink",
]);

export const LEGACY_CSS_DEBT_BUDGET: Readonly<Record<string, CssFileDebtBudget>> = {
  "src/ui/App.module.css": {
    undefinedVars: 3,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/capture/QuickCaptureDrawer.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 1,
    magicZIndex: 2,
  },
  "src/ui/components/PwaUpdateBanner.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 1,
    magicZIndex: 0,
  },
  "src/ui/discovery/DiscoveryExpansionDrawer.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 2,
  },
  "src/ui/explore/DeliverableExplorerView.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/explore/ExploreFilterSheet.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/explore/TaskExplorerView.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/focus/BlockedSegment.module.css": {
    undefinedVars: 16,
    literalColors: 38,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/focus/DoNowSegment.module.css": {
    undefinedVars: 22,
    literalColors: 33,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/focus/FilterBar.module.css": {
    undefinedVars: 11,
    literalColors: 22,
    fixedWithoutZIndex: 0,
    magicZIndex: 2,
  },
  "src/ui/focus/FocusView.module.css": {
    undefinedVars: 16,
    literalColors: 30,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/focus/QueueRow.module.css": {
    undefinedVars: 12,
    literalColors: 41,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/focus/QuickContactSheet.module.css": {
    undefinedVars: 19,
    literalColors: 25,
    fixedWithoutZIndex: 0,
    magicZIndex: 2,
  },
  "src/ui/focus/WaitingSegment.module.css": {
    undefinedVars: 16,
    literalColors: 36,
    fixedWithoutZIndex: 0,
    magicZIndex: 0,
  },
  "src/ui/graph/GraphCanvas.module.css": {
    undefinedVars: 0,
    literalColors: 150,
    fixedWithoutZIndex: 0,
    magicZIndex: 12,
  },
  "src/ui/graph/GraphView.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/graph/LineageView.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 2,
  },
  "src/ui/overlays/BulkWireGateModal.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/overlays/DeleteEntityDialog.module.css": {
    undefinedVars: 0,
    literalColors: 1,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
  "src/ui/overlays/EntityCreateModals.module.css": {
    undefinedVars: 0,
    literalColors: 1,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
  "src/ui/overlays/EntityInspectionDrawer.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 1,
    magicZIndex: 2,
  },
  "src/ui/overlays/ImpactConfirmDialogs.module.css": {
    undefinedVars: 0,
    literalColors: 1,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
  "src/ui/overlays/QuickCaptureFallbackModal.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
  "src/ui/overlays/ReferenceSpecsCard.module.css": {
    undefinedVars: 0,
    literalColors: 1,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/overlays/RefinementBar.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/overlays/RoomSpecsPreviewSheet.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/precedence/PrecedencePicker.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/shell/AppShell.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 4,
  },
  "src/ui/shell/DataBackupMenu.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 0,
    magicZIndex: 1,
  },
  "src/ui/shell/ImportBackupModal.module.css": {
    undefinedVars: 0,
    literalColors: 1,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
  "src/ui/shell/QuickSearchModal.module.css": {
    undefinedVars: 0,
    literalColors: 0,
    fixedWithoutZIndex: 1,
    magicZIndex: 1,
  },
};
