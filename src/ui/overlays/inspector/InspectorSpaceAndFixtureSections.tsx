import { Plus } from "lucide-react";
import type React from "react";
import {
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type Fixture,
  type FixtureKind,
  getFixtureRoomMismatchWarnings,
  getOwnRecordValue,
  type Space,
} from "../../../domain";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import { ReferenceSpecsCard } from "../ReferenceSpecsCard";
import { RelationshipPicker, type RelationshipPickerMode } from "../RelationshipPicker";
import { InspectorRecurringMaintenanceList } from "./InspectorRecurringMaintenanceList";
import type { EntityChipRenderer } from "./inspectorHelpers";

export interface InspectorSpaceSectionProps {
  readonly space: Space;
  readonly entityId: EntityId;
  readonly activePicker: RelationshipPickerMode | null;
  readonly onTogglePicker: (mode: RelationshipPickerMode) => void;
  readonly onClosePicker: () => void;
  readonly onSpecsDirtyChange: (dirty: boolean) => void;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorSpaceSection({
  space,
  entityId,
  activePicker,
  onTogglePicker,
  onClosePicker,
  onSpecsDirtyChange,
  renderEntityChip,
}: InspectorSpaceSectionProps): React.JSX.Element {
  const { graph, setEntityParent, openCreateModal } = useCasaOpsApp();

  const spaceDeliverableIds = graph.edges.in_space
    .filter(
      (edge) => edge.space_id === entityId && Object.hasOwn(graph.deliverables, edge.entity_id),
    )
    .map((edge) => edge.entity_id);
  const spaceTaskIds = graph.edges.in_space
    .filter(
      (edge) =>
        edge.space_id === entityId &&
        Object.hasOwn(graph.tasks, edge.entity_id) &&
        graph.tasks[edge.entity_id]?.recurrence === null,
    )
    .map((edge) => edge.entity_id);
  const subSpaceIds = Object.values(graph.spaces)
    .filter((s) => s.parent_id === entityId)
    .map((s) => s.id);
  const spaceFixtures = Object.values(graph.fixtures)
    .filter((fixture) => fixture.space_id === entityId)
    .sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title, b.title);
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });

  return (
    <>
      <ReferenceSpecsCard spaceId={space.id} onDirtyChange={onSpecsDirtyChange} />

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h3 className={styles.sectionTitle}>Part of</h3>
          <button
            type="button"
            className={styles.compactButton}
            onClick={() => onTogglePicker("parent_of")}
          >
            {space.parent_id !== null ? "Change" : "Set Parent"}
          </button>
        </div>
        {space.parent_id !== null ? (
          <div className={styles.chipList}>
            {renderEntityChip(space.parent_id, undefined, "parent-space")}
          </div>
        ) : (
          <p className={styles.mutedText}>Top-level space</p>
        )}
        {activePicker === "parent_of" && (
          <RelationshipPicker
            entityId={entityId}
            mode="parent_of"
            onSelectCandidate={async (candId) => {
              const ok = await setEntityParent(entityId, candId);
              if (ok) onClosePicker();
              return ok;
            }}
            onClose={onClosePicker}
          />
        )}
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Deliverables in this Space</h3>
        {spaceDeliverableIds.length > 0 ? (
          <div className={styles.chipList}>
            {spaceDeliverableIds.map((id) => renderEntityChip(id, undefined, "space-deliv"))}
          </div>
        ) : (
          <p className={styles.mutedText}>No deliverables linked to this space.</p>
        )}
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Standalone Tasks</h3>
        {spaceTaskIds.length > 0 ? (
          <div className={styles.chipList}>
            {spaceTaskIds.map((id) => renderEntityChip(id, undefined, "space-task"))}
          </div>
        ) : (
          <p className={styles.mutedText}>No standalone tasks linked to this space.</p>
        )}
      </section>

      <InspectorRecurringMaintenanceList scopeKind="space" scopeId={entityId} showRetiredToggle />

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h3 className={styles.sectionTitle}>Sub-spaces</h3>
          <button
            type="button"
            className={styles.compactButton}
            onClick={() => openCreateModal({ kind: "space", parentSpaceId: entityId })}
          >
            <Plus size={14} aria-hidden="true" />
            <span>+ Add Sub-space</span>
          </button>
        </div>
        {subSpaceIds.length > 0 ? (
          <div className={styles.chipList}>
            {subSpaceIds.map((id) => renderEntityChip(id, undefined, "sub-space"))}
          </div>
        ) : (
          <p className={styles.mutedText}>No sub-spaces yet.</p>
        )}
      </section>

      <section className={styles.section} aria-label="Fixtures in this Space">
        <h3 className={styles.sectionTitle}>Fixtures</h3>
        {spaceFixtures.length > 0 ? (
          <div className={styles.chipList}>
            {spaceFixtures.map((fixture) =>
              renderEntityChip(fixture.id, fixture.kind.replace(/_/g, " "), "space-fixture"),
            )}
          </div>
        ) : (
          <p className={styles.mutedText}>No fixtures in this space yet.</p>
        )}
      </section>
    </>
  );
}

const FIXTURE_KIND_OPTIONS: readonly {
  readonly value: FixtureKind;
  readonly label: string;
}[] = [
  { value: "appliance", label: "Appliance" },
  { value: "cabinetry", label: "Cabinetry" },
  { value: "furniture", label: "Furniture" },
  { value: "plumbing_fixture", label: "Plumbing fixture" },
  { value: "lighting", label: "Lighting" },
  { value: "electrical", label: "Electrical" },
  { value: "opening", label: "Opening" },
  { value: "other", label: "Other" },
];

export interface InspectorFixtureSectionProps {
  readonly fixture: Fixture;
  readonly isBusy: boolean;
  readonly isFixtureTargetPickerOpen: boolean;
  readonly setIsFixtureTargetPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly fixtureNotesDraft: string;
  readonly fixtureNotesEntityId: EntityId | null;
  readonly onChangeFixtureNotes: (entityId: EntityId | null, draft: string) => void;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorFixtureSection({
  fixture,
  isBusy,
  isFixtureTargetPickerOpen,
  setIsFixtureTargetPickerOpen,
  fixtureNotesDraft,
  fixtureNotesEntityId,
  onChangeFixtureNotes,
  renderEntityChip,
}: InspectorFixtureSectionProps): React.JSX.Element {
  const {
    graph,
    updateFixtureFields,
    moveBlueprintFixtureToSpace,
    addTargetsEdge,
    removeTargetsEdge,
  } = useCasaOpsApp();

  const sortedSpaces = Object.values(graph.spaces).sort((a, b) => {
    const cmp = compareStringsDeterministic(a.title, b.title);
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });
  const mismatch = getFixtureRoomMismatchWarnings(graph).find((w) => w.fixture_id === fixture.id);
  const expectedRoomTitle =
    mismatch !== undefined
      ? (getOwnRecordValue(graph.spaces, mismatch.expected_space_id)?.title ??
        mismatch.expected_space_id)
      : null;
  const targetingDeliverableIds = graph.edges.targets
    .filter(
      (e) =>
        e.fixture_id === fixture.id &&
        getOwnRecordValue(graph.deliverables, e.entity_id) !== undefined,
    )
    .map((e) => e.entity_id);
  const notesValue =
    fixtureNotesEntityId === fixture.id ? fixtureNotesDraft : (fixture.notes ?? "");

  return (
    <>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Fixture Details</h3>
        <div className={styles.metaGrid}>
          <div className={styles.metaItem}>
            <label className={styles.metaLabel}>
              <span>Fixture kind</span>
              <select
                aria-label="Fixture kind"
                className={styles.select}
                value={fixture.kind}
                disabled={isBusy}
                onChange={(event) => {
                  void updateFixtureFields(fixture.id, {
                    kind: event.target.value as FixtureKind,
                  });
                }}
              >
                {FIXTURE_KIND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={styles.metaItem}>
            <label className={styles.metaLabel}>
              <span>Room / Space</span>
              <select
                aria-label="Fixture space"
                className={styles.select}
                value={fixture.space_id}
                disabled={isBusy}
                onChange={(event) => {
                  void updateFixtureFields(fixture.id, {
                    space_id: event.target.value,
                  });
                }}
              >
                {sortedSpaces.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {mismatch !== undefined && expectedRoomTitle !== null && (
          <div className={styles.actionBar}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                void moveBlueprintFixtureToSpace(fixture.id, mismatch.expected_space_id);
              }}
            >
              Move to {expectedRoomTitle}
            </button>
          </div>
        )}
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Notes</h3>
        <textarea
          aria-label="Fixture notes"
          className={styles.textarea}
          rows={3}
          value={notesValue}
          onChange={(event) => {
            onChangeFixtureNotes(fixture.id, event.target.value);
          }}
        />
        {fixtureNotesEntityId === fixture.id && fixtureNotesDraft !== (fixture.notes ?? "") && (
          <div className={styles.actionBar}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={isBusy}
              onClick={() => {
                void updateFixtureFields(fixture.id, {
                  notes: fixtureNotesDraft,
                }).then((okRes) => {
                  if (okRes) onChangeFixtureNotes(null, "");
                });
              }}
            >
              Save Notes
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                onChangeFixtureNotes(null, "");
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h3 className={styles.sectionTitle}>Deliverables targeting this fixture</h3>
          <button
            type="button"
            className={styles.compactButton}
            disabled={isBusy}
            onClick={() => setIsFixtureTargetPickerOpen((prev) => !prev)}
          >
            {isFixtureTargetPickerOpen ? "Close" : "+ Link"}
          </button>
        </div>
        {isFixtureTargetPickerOpen &&
          (() => {
            const linkedSet = new Set(targetingDeliverableIds);
            const availableDeliverables = Object.values(graph.deliverables)
              .filter((d) => !linkedSet.has(d.id) && d.status !== "done" && d.status !== "canceled")
              .sort((a, b) => a.title.localeCompare(b.title));
            return availableDeliverables.length > 0 ? (
              <div className={styles.actionBar}>
                <select
                  aria-label="Link deliverable to fixture"
                  className={styles.select}
                  defaultValue=""
                  disabled={isBusy}
                  onChange={(event) => {
                    const delivId = event.target.value;
                    if (delivId !== "") {
                      void addTargetsEdge(delivId, fixture.id).then((okRes) => {
                        if (okRes) setIsFixtureTargetPickerOpen(false);
                      });
                    }
                  }}
                >
                  <option value="">Choose deliverable to link…</option>
                  {availableDeliverables.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className={styles.mutedText}>
                All open deliverables are already linked to this fixture.
              </p>
            );
          })()}
        {targetingDeliverableIds.length > 0 ? (
          <div className={styles.chipList}>
            {targetingDeliverableIds.map((delivId) =>
              renderEntityChip(delivId, undefined, "fixture-target-deliv", () => {
                void removeTargetsEdge(delivId, fixture.id);
              }),
            )}
          </div>
        ) : (
          <p className={styles.mutedText}>No deliverables target this fixture yet.</p>
        )}
      </section>

      <InspectorRecurringMaintenanceList
        scopeKind="fixture"
        scopeId={fixture.id}
        showRetiredToggle
      />
    </>
  );
}
