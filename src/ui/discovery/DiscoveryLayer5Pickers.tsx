import type React from "react";
import type { Bundle, Contact, EntityId, Space } from "../../domain";
import { InlineNewContactForm } from "../capture/InlineNewContactForm";
import type { PendingContactDraft } from "../capture/types";
import { StagedOptionPickerSheet } from "../pickers/StagedOptionPickerSheet";
import { PrecedenceCandidatePicker } from "../precedence/PrecedenceCandidatePicker";
import styles from "./DiscoveryExpansionDrawer.module.css";
import type { DiscoveryDraftRow, DiscoveryPreviewContext } from "./discoveryExpansionLogic";
import type { ActivePickerState, DiscoveryPrecedencePickerData } from "./discoveryPickerBuilders";

export interface DiscoveryLayer5PickersProps {
  readonly activePicker: ActivePickerState | null;
  readonly rows: readonly DiscoveryDraftRow[];
  readonly previewContext: DiscoveryPreviewContext;
  readonly deliversPickerData: DiscoveryPrecedencePickerData | null;
  readonly afterPickerData: DiscoveryPrecedencePickerData | null;
  readonly allContacts: readonly Contact[];
  readonly allSpaces: readonly Space[];
  readonly allBundles: readonly Bundle[];
  readonly pendingContacts: readonly PendingContactDraft[];
  readonly preservedContactStagedIds: readonly EntityId[] | null;
  readonly nextContactTempId: () => string;
  readonly onUpdateRow: (
    tempKey: string,
    updater: (row: DiscoveryDraftRow) => DiscoveryDraftRow,
  ) => void;
  readonly onSetPendingContacts: React.Dispatch<
    React.SetStateAction<readonly PendingContactDraft[]>
  >;
  readonly onSetPreservedContactStagedIds: (ids: readonly EntityId[] | null) => void;
  readonly onSetActivePicker: (picker: ActivePickerState | null) => void;
}

export function DiscoveryLayer5Pickers({
  activePicker,
  rows,
  previewContext,
  deliversPickerData,
  afterPickerData,
  allContacts,
  allSpaces,
  allBundles,
  pendingContacts,
  preservedContactStagedIds,
  nextContactTempId,
  onUpdateRow,
  onSetPendingContacts,
  onSetPreservedContactStagedIds,
  onSetActivePicker,
}: DiscoveryLayer5PickersProps): React.JSX.Element {
  return (
    <>
      {/* Layer 5: Delivers Picker */}
      {activePicker?.kind === "delivers" && deliversPickerData !== null ? (
        <PrecedenceCandidatePicker
          title="Delivers (Deliverable)"
          graph={previewContext.previewGraph}
          options={deliversPickerData.options}
          labelOverrides={previewContext.labelOverrides}
          multiSelect
          helperNote="Choose which deliverable(s) this task helps complete."
          onToggleOption={(selectedId) => {
            const tempKey = deliversPickerData.previewIdToTempKey.get(selectedId);
            onUpdateRow(deliversPickerData.row.tempKey, (r) => {
              if (tempKey !== undefined) {
                const exists = r.fulfillsTempKeys.includes(tempKey);
                return {
                  ...r,
                  fulfillsTempKeys: exists
                    ? r.fulfillsTempKeys.filter((k) => k !== tempKey)
                    : [...r.fulfillsTempKeys, tempKey],
                };
              }
              const exists = r.fulfillsTargetIds.includes(selectedId);
              return {
                ...r,
                fulfillsTargetIds: exists
                  ? r.fulfillsTargetIds.filter((id) => id !== selectedId)
                  : [...r.fulfillsTargetIds, selectedId],
              };
            });
          }}
          onConfirmSelection={(nextIds) => {
            const nextTempKeys: string[] = [];
            const nextTargetIds: EntityId[] = [];
            for (const selectedId of nextIds) {
              const tempKey = deliversPickerData.previewIdToTempKey.get(selectedId);
              if (tempKey !== undefined) {
                nextTempKeys.push(tempKey);
              } else {
                nextTargetIds.push(selectedId);
              }
            }
            onUpdateRow(deliversPickerData.row.tempKey, (r) => ({
              ...r,
              fulfillsTempKeys: nextTempKeys,
              fulfillsTargetIds: nextTargetIds,
            }));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: After / Dependencies Picker */}
      {activePicker?.kind === "after" && afterPickerData !== null ? (
        <PrecedenceCandidatePicker
          title="After (Dependencies)"
          graph={previewContext.previewGraph}
          options={afterPickerData.options}
          labelOverrides={previewContext.labelOverrides}
          multiSelect
          helperNote="Select steps or existing items that must finish before this step."
          onToggleOption={(selectedId) => {
            const tempKey = afterPickerData.previewIdToTempKey.get(selectedId);
            onUpdateRow(afterPickerData.row.tempKey, (r) => {
              if (tempKey !== undefined) {
                const exists = r.dependsOnTempKeys.includes(tempKey);
                return {
                  ...r,
                  dependsOnTempKeys: exists
                    ? r.dependsOnTempKeys.filter((k) => k !== tempKey)
                    : [...r.dependsOnTempKeys, tempKey],
                };
              }
              const exists = r.dependsOnTargetIds.includes(selectedId);
              return {
                ...r,
                dependsOnTargetIds: exists
                  ? r.dependsOnTargetIds.filter((id) => id !== selectedId)
                  : [...r.dependsOnTargetIds, selectedId],
              };
            });
          }}
          onConfirmSelection={(nextIds) => {
            const nextTempKeys: string[] = [];
            const nextTargetIds: EntityId[] = [];
            for (const selectedId of nextIds) {
              const tempKey = afterPickerData.previewIdToTempKey.get(selectedId);
              if (tempKey !== undefined) {
                nextTempKeys.push(tempKey);
              } else {
                nextTargetIds.push(selectedId);
              }
            }
            onUpdateRow(afterPickerData.row.tempKey, (r) => ({
              ...r,
              dependsOnTempKeys: nextTempKeys,
              dependsOnTargetIds: nextTargetIds,
            }));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Contact Picker (list mode via StagedOptionPickerSheet) */}
      {activePicker?.kind === "contact" && activePicker.mode === "list" ? (
        <StagedOptionPickerSheet
          title="Select Contact"
          searchLabel="Search contacts"
          searchPlaceholder="Search contacts..."
          emptyText="No matching contacts."
          options={allContacts.map((contact) => ({
            id: contact.id,
            label: contact.name,
            subtitle: contact.role_or_trade || undefined,
          }))}
          initialSelectedIds={
            rows.find((r) => r.tempKey === activePicker.rowTempKey)?.contactIds ?? []
          }
          initialStagedIds={preservedContactStagedIds ?? undefined}
          leadingAction={({ stagedIds }) => (
            <button
              type="button"
              className={styles.secondaryButton}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                onSetPreservedContactStagedIds(stagedIds);
                onSetActivePicker({
                  kind: "contact",
                  rowTempKey: activePicker.rowTempKey,
                  mode: "new",
                });
              }}
            >
              + New Contact
            </button>
          )}
          onConfirm={(nextIds) => {
            onSetPreservedContactStagedIds(null);
            onUpdateRow(activePicker.rowTempKey, (r) => ({
              ...r,
              contactIds: [...nextIds],
            }));
          }}
          onClose={() => {
            onSetPreservedContactStagedIds(null);
            onSetActivePicker(null);
          }}
        />
      ) : null}

      {/* Layer 5: Staged InlineNewContactForm */}
      {activePicker?.kind === "contact" && activePicker.mode !== "list" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={() => {
              /* InlineNewContactForm owns its own dirty guard */
            }}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Select Contact"
            className={styles.layer5Sheet}
          >
            <InlineNewContactForm
              targetLabel={`Step #${Math.max(
                1,
                rows.findIndex((r) => r.tempKey === activePicker.rowTempKey) + 1,
              )}`}
              existingContacts={allContacts}
              initialDraft={
                activePicker.mode === "edit" && activePicker.editingTempId !== undefined
                  ? (pendingContacts.find((c) => c.tempId === activePicker.editingTempId) ?? null)
                  : null
              }
              nextTempId={nextContactTempId}
              onSaveDraft={(draft) => {
                onSetPendingContacts((prev) => {
                  const exists = prev.some((c) => c.tempId === draft.tempId);
                  if (exists) {
                    return prev.map((c) => (c.tempId === draft.tempId ? draft : c));
                  }
                  return [...prev, draft];
                });
                onUpdateRow(activePicker.rowTempKey, (r) => ({
                  ...r,
                  contactIds:
                    preservedContactStagedIds !== null
                      ? [...preservedContactStagedIds]
                      : r.contactIds,
                  pendingContactTempIds: r.pendingContactTempIds.includes(draft.tempId)
                    ? r.pendingContactTempIds
                    : [...r.pendingContactTempIds, draft.tempId],
                }));
                onSetPreservedContactStagedIds(null);
                onSetActivePicker(null);
              }}
              onSelectExisting={(contactId) => {
                onUpdateRow(activePicker.rowTempKey, (r) => {
                  const baseIds =
                    preservedContactStagedIds !== null
                      ? [...preservedContactStagedIds]
                      : [...r.contactIds];
                  return {
                    ...r,
                    contactIds: baseIds.includes(contactId) ? baseIds : [...baseIds, contactId],
                  };
                });
                onSetPreservedContactStagedIds(null);
                onSetActivePicker(null);
              }}
              onCancel={() => {
                if (activePicker.mode === "edit") {
                  onSetPreservedContactStagedIds(null);
                  onSetActivePicker(null);
                } else {
                  onSetActivePicker({
                    kind: "contact",
                    rowTempKey: activePicker.rowTempKey,
                    mode: "list",
                  });
                }
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Layer 5: Space / Bundle Picker Sheet */}
      {activePicker?.kind === "space" || activePicker?.kind === "bundle" ? (
        <StagedOptionPickerSheet
          title={activePicker.kind === "space" ? "Select Spaces" : "Select Bundles"}
          searchLabel={activePicker.kind === "space" ? "Search spaces" : "Search bundles"}
          searchPlaceholder={
            activePicker.kind === "space" ? "Search spaces..." : "Search bundles..."
          }
          emptyText={activePicker.kind === "space" ? "No matching spaces." : "No matching bundles."}
          options={(activePicker.kind === "space" ? allSpaces : allBundles).map((item) => ({
            id: item.id,
            label: item.title,
          }))}
          initialSelectedIds={
            activePicker.kind === "space"
              ? (rows.find((r) => r.tempKey === activePicker.rowTempKey)?.spaceIds ?? [])
              : (rows.find((r) => r.tempKey === activePicker.rowTempKey)?.bundleIds ?? [])
          }
          onConfirm={(nextIds) => {
            if (activePicker.kind === "space") {
              onUpdateRow(activePicker.rowTempKey, (r) => ({
                ...r,
                spaceIds: [...nextIds],
              }));
            } else {
              onUpdateRow(activePicker.rowTempKey, (r) => ({
                ...r,
                bundleIds: [...nextIds],
              }));
            }
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}
    </>
  );
}
