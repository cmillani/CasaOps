import type React from "react";
import { useMemo } from "react";
import {
  type EntityId,
  type Fixture,
  type FloorPlan,
  getOwnRecordValue,
  type Priority,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
  type Region,
  type RegionRollup,
  type Space,
  sortRegionsReadingOrder,
} from "../../domain";
import styles from "./BlueprintRegionList.module.css";

export interface BlueprintRegionListProps {
  readonly floor: FloorPlan;
  readonly regions: readonly Region[];
  readonly rollupsByRegionId: Readonly<Record<EntityId, RegionRollup>>;
  readonly unroomedFixtures: readonly Fixture[];
  readonly spaces: Readonly<Record<EntityId, Space>>;
  readonly fixtures?: Readonly<Record<EntityId, Fixture>>;
  readonly onSelectRegion: (regionId: EntityId) => void;
  readonly onMoveFixtureToRoom: (fixtureId: EntityId, spaceId: EntityId) => void;
  readonly onClose: () => void;
}

function formatCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function priorityBadgeClass(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

function buildRowAccessibleName(
  region: Region,
  rollup: RegionRollup | undefined,
  parentRoomName: string | undefined,
): string {
  const parts: string[] = [region.label];
  if (parentRoomName !== undefined) {
    parts.push(`in ${parentRoomName}`);
  }
  if (region.status === "suggested") {
    parts.push("suggested");
    return parts.join(", ");
  }
  if (rollup !== undefined && rollup.open > 0) {
    if (rollup.highest_priority !== undefined) {
      parts.push(rollup.highest_priority);
    }
    parts.push(`${rollup.open} open`);
    if (rollup.blocked > 0) {
      parts.push(`${rollup.blocked} blocked`);
    }
  } else {
    parts.push("no open items");
  }
  if (region.needs_review === true) {
    parts.push("needs review");
  }
  return parts.join(", ");
}

function findContainingRoomLabel(
  component: Region,
  roomRegions: readonly Region[],
): string | undefined {
  const centroid = polygonCentroid(component.polygon);
  if (centroid === null) {
    return undefined;
  }
  const matches = roomRegions
    .filter((room) => pointInPolygon(centroid, room.polygon))
    .map((room) => ({ room, area: polygonArea(room.polygon) }))
    .sort((a, b) => {
      const diff = a.area - b.area;
      return Math.abs(diff) > 1e-12 ? diff : a.room.id.localeCompare(b.room.id);
    });
  return matches[0]?.room.label;
}

export function BlueprintRegionList({
  floor,
  regions,
  rollupsByRegionId,
  unroomedFixtures,
  spaces,
  fixtures,
  onSelectRegion,
  onMoveFixtureToRoom,
  onClose,
}: BlueprintRegionListProps): React.JSX.Element {
  const orderedFloorRegions = useMemo(
    () => sortRegionsReadingOrder(regions.filter((region) => region.floor_id === floor.id)),
    [regions, floor.id],
  );

  const roomRegions = useMemo(
    () => orderedFloorRegions.filter((region) => region.kind === "room"),
    [orderedFloorRegions],
  );

  const componentRegions = useMemo(
    () => orderedFloorRegions.filter((region) => region.kind === "component"),
    [orderedFloorRegions],
  );

  const sortedSpaces = useMemo(
    () =>
      Object.values(spaces).sort((a, b) => {
        const titleCmp = a.title.localeCompare(b.title);
        return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id);
      }),
    [spaces],
  );

  const resolveParentRoomName = (region: Region): string | undefined => {
    if (region.kind !== "component") {
      return undefined;
    }
    if (fixtures !== undefined && region.bound_entity_id !== undefined) {
      const fixture = getOwnRecordValue(fixtures, region.bound_entity_id);
      if (fixture !== undefined) {
        const sp = getOwnRecordValue(spaces, fixture.space_id);
        if (sp !== undefined) {
          return sp.title;
        }
      }
    }
    return findContainingRoomLabel(region, roomRegions);
  };

  const renderRegionRow = (region: Region) => {
    const isSuggested = region.status === "suggested";
    const rollup = isSuggested ? undefined : rollupsByRegionId[region.id];
    const parentRoomName = resolveParentRoomName(region);

    return (
      <li key={region.id}>
        <button
          type="button"
          className={styles.regionRowButton}
          aria-label={buildRowAccessibleName(region, rollup, parentRoomName)}
          onClick={() => onSelectRegion(region.id)}
        >
          <span className={styles.labelBlock}>
            <span className={styles.regionLabel} title={region.label}>
              {region.label}
            </span>
            {parentRoomName !== undefined && (
              <span className={styles.parentRoomLabel} title={parentRoomName}>
                {parentRoomName}
              </span>
            )}
          </span>
          <span className={styles.badges}>
            {isSuggested && <span className={styles.statusTag}>Suggested</span>}
            {!isSuggested && region.needs_review === true && (
              <span className={styles.statusTag}>Needs review</span>
            )}
            {!isSuggested &&
              rollup !== undefined &&
              rollup.open > 0 &&
              rollup.highest_priority !== undefined && (
                <span className={priorityBadgeClass(rollup.highest_priority)}>
                  {rollup.highest_priority}
                </span>
              )}
            {!isSuggested && rollup !== undefined && rollup.open > 0 && (
              <span className={styles.openBadge}>{formatCount(rollup.open)}</span>
            )}
            {!isSuggested && rollup !== undefined && rollup.blocked > 0 && (
              <span className={styles.blockedBadge}>{rollup.blocked} blocked</span>
            )}
          </span>
        </button>
      </li>
    );
  };

  return (
    <section className={styles.panel} aria-label={`${floor.label} region list`}>
      <div className={styles.header}>
        <h2 className={styles.heading}>{floor.label} — Regions</h2>
        <button
          type="button"
          className={styles.closeButton}
          aria-label="Close region list"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className={styles.section}>
        <h3 className={styles.sectionHeading}>Rooms ({roomRegions.length})</h3>
        {roomRegions.length === 0 ? (
          <p className={styles.emptyText}>No rooms mapped on this floor yet.</p>
        ) : (
          <ul className={styles.list}>{roomRegions.map(renderRegionRow)}</ul>
        )}
      </div>

      <div className={styles.section}>
        <h3 className={styles.sectionHeading}>Components ({componentRegions.length})</h3>
        {componentRegions.length === 0 ? (
          <p className={styles.emptyText}>No components mapped on this floor yet.</p>
        ) : (
          <ul className={styles.list}>{componentRegions.map(renderRegionRow)}</ul>
        )}
      </div>

      {unroomedFixtures.length > 0 && (
        <div className={styles.section}>
          <h3 className={styles.sectionHeading}>No room</h3>
          <ul className={styles.list}>
            {unroomedFixtures.map((fixture) => (
              <li key={fixture.id} className={styles.unroomedRow}>
                <span className={styles.fixtureTitle} title={fixture.title}>
                  {fixture.title}
                </span>
                <select
                  className={styles.moveSelect}
                  aria-label={`Move ${fixture.title} to room`}
                  defaultValue=""
                  onChange={(event) => {
                    const nextSpaceId = event.target.value;
                    if (nextSpaceId.length > 0) {
                      onMoveFixtureToRoom(fixture.id, nextSpaceId);
                    }
                  }}
                >
                  <option value="" disabled>
                    Move to room…
                  </option>
                  {sortedSpaces.map((space) => (
                    <option key={space.id} value={space.id}>
                      {space.title}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
