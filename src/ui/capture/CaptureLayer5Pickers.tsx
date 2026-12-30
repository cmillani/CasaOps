import { Plus } from "lucide-react";
import type React from "react";
import type {
  Bundle,
  CasaOpsGraph,
  Contact,
  EntityId,
  IsoDate,
  SpaceTreeOption,
} from "../../domain";
import { StagedOptionPickerSheet } from "../pickers/StagedOptionPickerSheet";
import {
  type PrecedenceCandidateOption,
  PrecedenceCandidatePicker,
} from "../precedence/PrecedenceCandidatePicker";
import type { ActiveLayer5Picker } from "./captureViewHelpers";
import { InlineNewContactForm } from "./InlineNewContactForm";
import styles from "./QuickCaptureDrawer.module.css";
import { type CaptureDraft, setDraftBlockedByIds } from "./quickCaptureLogic";
import type { PendingContactDraft } from "./types";

export interface CaptureFixtureOption {
  readonly id: EntityId;
  readonly title: string;
  readonly spaceTitle: string | null;
}

export interface CaptureLayer5PickersProps {
  readonly activePicker: ActiveLayer5Picker;
  readonly graph: CasaOpsGraph;
  readonly today: IsoDate;
  readonly draft: CaptureDraft;
  readonly setDraft: React.Dispatch<React.SetStateAction<CaptureDraft>>;
  readonly previewGraph: CasaOpsGraph;
  readonly previewLabelOverrides: Readonly<Record<EntityId, string>>;
  readonly blockedByOptions: readonly PrecedenceCandidateOption[];
  readonly sortedContacts: readonly Contact[];
  readonly indentedSpaces: readonly SpaceTreeOption[];
  readonly sortedFixtures: readonly CaptureFixtureOption[];
  readonly sortedBundles: readonly Bundle[];
  readonly showInlineNewContact: boolean;
  readonly editingPendingContact: PendingContactDraft | null;
  readonly preservedContactStagedIds: readonly EntityId[] | null;
  readonly layer5BackdropGuard: boolean;
  readonly nextPendingContactTempId: () => string;
  readonly onSaveStagedContact: (staged: PendingContactDraft) => void;
  readonly onCloseLayer5: () => void;
  readonly onSetActivePicker: (picker: ActiveLayer5Picker) => void;
  readonly onSetShowInlineNewContact: (open: boolean) => void;
  readonly onSetEditingPendingContact: (contact: PendingContactDraft | null) => void;
  readonly onSetPreservedContactStagedIds: (ids: readonly EntityId[] | null) => void;
  readonly onSetInlineContactDirty: (dirty: boolean) => void;
  readonly onSetLayer5BackdropGuard: (open: boolean) => void;
}

export function CaptureLayer5Pickers({
  activePicker,
  graph,
  today,
  draft,
  setDraft,
  previewGraph,
  previewLabelOverrides,
  blockedByOptions,
  sortedContacts,
  indentedSpaces,
  sortedFixtures,
  sortedBundles,
  showInlineNewContact,
  editingPendingContact,
  preservedContactStagedIds,
  layer5BackdropGuard,
  nextPendingContactTempId,
  onSaveStagedContact,
  onCloseLayer5,
  onSetActivePicker,
  onSetShowInlineNewContact,
  onSetEditingPendingContact,
  onSetPreservedContactStagedIds,
  onSetInlineContactDirty,
  onSetLayer5BackdropGuard,
}: CaptureLayer5PickersProps): React.JSX.Element {
  return (
    <>
      {/* Layer 5: Blocked By (PrecedenceCandidatePicker) */}
      {activePicker === "blocked_by" ? (
        <PrecedenceCandidatePicker
          title="Blocked By"
          graph={previewGraph}
          options={blockedByOptions}
          labelOverrides={previewLabelOverrides}
          multiSelect
          helperNote="Select items that must finish before this item can start."
          onToggleOption={(id) => {
            setDraft((prev) => {
              const nextIds = prev.blockedByIds.includes(id)
                ? prev.blockedByIds.filter((existing) => existing !== id)
                : [...prev.blockedByIds, id];
              return setDraftBlockedByIds(prev, nextIds, graph, today);
            });
          }}
          onConfirmSelection={(nextIds) => {
            setDraft((prev) => setDraftBlockedByIds(prev, nextIds, graph, today));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Contact Picker + Inline + New Contact */}
      {activePicker === "contact" && showInlineNewContact ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={onCloseLayer5}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingPendingContact !== null ? "Edit Contact" : "New Contact"}
            className={styles.layer5Sheet}
          >
            <div className={styles.layer5Body}>
              {layer5BackdropGuard ? (
                <div className={styles.discardBar} role="alertdialog" aria-label="Discard contact">
                  <p className={styles.discardText}>Discard unsaved contact?</p>
                  <div className={styles.bannerActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => onSetLayer5BackdropGuard(false)}
                    >
                      Keep Editing
                    </button>
                    <button
                      type="button"
                      className={styles.dangerButton}
                      onClick={() => {
                        onSetLayer5BackdropGuard(false);
                        onSetShowInlineNewContact(false);
                        onSetEditingPendingContact(null);
                        onSetInlineContactDirty(false);
                        if (preservedContactStagedIds === null) {
                          onSetActivePicker(null);
                        }
                      }}
                    >
                      Discard Contact
                    </button>
                  </div>
                </div>
              ) : null}
              <InlineNewContactForm
                targetLabel={draft.entityType === "gate" ? "Gate" : "Task"}
                existingContacts={sortedContacts}
                initialDraft={editingPendingContact}
                nextTempId={nextPendingContactTempId}
                onSaveDraft={onSaveStagedContact}
                onSelectExisting={(contactId) => {
                  setDraft((prev) => {
                    const baseIds =
                      preservedContactStagedIds !== null
                        ? [...preservedContactStagedIds]
                        : [...prev.contactIds];
                    return {
                      ...prev,
                      contactIds: baseIds.includes(contactId) ? baseIds : [...baseIds, contactId],
                    };
                  });
                  onSetPreservedContactStagedIds(null);
                  onSetShowInlineNewContact(false);
                  onSetEditingPendingContact(null);
                  onSetInlineContactDirty(false);
                  onSetActivePicker(null);
                }}
                onCancel={() => {
                  const wasEditing = editingPendingContact !== null;
                  onSetShowInlineNewContact(false);
                  onSetEditingPendingContact(null);
                  onSetInlineContactDirty(false);
                  onSetLayer5BackdropGuard(false);
                  if (wasEditing) {
                    onSetPreservedContactStagedIds(null);
                    onSetActivePicker(null);
                  }
                }}
                onDirtyChange={onSetInlineContactDirty}
              />
            </div>
          </div>
        </div>
      ) : null}

      {activePicker === "contact" && !showInlineNewContact ? (
        <StagedOptionPickerSheet
          title="Select Contacts"
          searchLabel="Search contacts"
          searchPlaceholder="Search contacts..."
          emptyText="No matching contacts."
          options={sortedContacts.map((contact) => ({
            id: contact.id,
            label: contact.name,
            subtitle: contact.role_or_trade || undefined,
          }))}
          initialSelectedIds={draft.contactIds}
          initialStagedIds={preservedContactStagedIds ?? undefined}
          leadingAction={({ stagedIds }) => (
            <button
              type="button"
              className={styles.secondaryButton}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                onSetPreservedContactStagedIds(stagedIds);
                onSetEditingPendingContact(null);
                onSetShowInlineNewContact(true);
              }}
            >
              <Plus size={15} aria-hidden="true" /> + New Contact
            </button>
          )}
          onConfirm={(nextIds) => {
            onSetPreservedContactStagedIds(null);
            setDraft((prev) => ({
              ...prev,
              contactIds: [...nextIds],
            }));
          }}
          onClose={() => {
            onSetPreservedContactStagedIds(null);
            onSetActivePicker(null);
          }}
        />
      ) : null}

      {/* Layer 5: Space Picker (tree-indented multi-select) */}
      {activePicker === "space" ? (
        <StagedOptionPickerSheet
          title="Select Spaces"
          searchLabel="Search spaces"
          searchPlaceholder="Search spaces..."
          emptyText="No matching spaces."
          options={indentedSpaces.map((space) => ({
            id: space.id,
            label: space.title,
            depth: space.depth,
          }))}
          initialSelectedIds={draft.spaceIds}
          onConfirm={(nextIds) => {
            setDraft((prev) => ({
              ...prev,
              spaceIds: [...nextIds],
            }));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Fixture Picker (Fixture title · Space title) */}
      {activePicker === "fixture" ? (
        <StagedOptionPickerSheet
          title="Select Fixtures"
          searchLabel="Search fixtures"
          searchPlaceholder="Search fixtures..."
          emptyText="No matching fixtures."
          options={sortedFixtures.map((fixture) => ({
            id: fixture.id,
            label:
              fixture.spaceTitle !== null
                ? `${fixture.title} · ${fixture.spaceTitle}`
                : fixture.title,
          }))}
          initialSelectedIds={draft.fixtureIds}
          onConfirm={(nextIds) => {
            setDraft((prev) => ({
              ...prev,
              fixtureIds: [...nextIds],
            }));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Bundle Picker */}
      {activePicker === "bundle" ? (
        <StagedOptionPickerSheet
          title="Select Bundles"
          searchLabel="Search bundles"
          searchPlaceholder="Search bundles..."
          emptyText="No matching bundles."
          options={sortedBundles.map((bundle) => ({
            id: bundle.id,
            label: bundle.title,
          }))}
          initialSelectedIds={draft.bundleIds}
          onConfirm={(nextIds) => {
            setDraft((prev) => ({
              ...prev,
              bundleIds: [...nextIds],
            }));
          }}
          onClose={() => onSetActivePicker(null)}
        />
      ) : null}
    </>
  );
}
