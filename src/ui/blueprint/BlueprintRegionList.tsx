import type React from "react";
import { useMemo } from "react";
import {
  type EntityId,
  type Fixture,
  type FloorPlan,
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
  readonly onSelectRegion: (regionId: EntityId) => void;
  readonly onMoveFixtureToRoom: (fixtureId: EntityId, spaceId: EntityId) => void;
  readonly onClose: () => void;
}

function formatCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function buildRowAccessibleName(region: Region, rollup: RegionRollup | undefined): string {
  if (region.status === "suggested") {
    return `${region.label}, suggested`;
  }
  const parts: string[] = [region.label];
  if (rollup !== undefined && rollup.open > 0) {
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

export function BlueprintRegionList({
  floor,
  regions,
  rollupsByRegionId,
  unroomedFixtures,
  spaces,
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

  const renderRegionRow = (region: Region) => {
    const isSuggested = region.status === "suggested";
    const rollup = isSuggested ? undefined : rollupsByRegionId[region.id];

    return (
      <li key={region.id}>
        <button
          type="button"
          className={styles.regionRowButton}
          aria-label={buildRowAccessibleName(region, rollup)}
          onClick={() => onSelectRegion(region.id)}
        >
          <span className={styles.regionLabel} title={region.label}>
            {region.label}
          </span>
          <span className={styles.badges}>
            {isSuggested && <span className={styles.statusTag}>Suggested</span>}
            {!isSuggested && region.needs_review === true && (
              <span className={styles.statusTag}>Needs review</span>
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
