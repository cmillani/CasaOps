import type React from "react";
import { useMemo, useRef, useState } from "react";
import type { EntityId, FloorPlan } from "../../domain";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import type { BlueprintLayerVisibility, BlueprintMapMode } from "./BlueprintCanvas";
import styles from "./BlueprintToolbar.module.css";

export interface BlueprintToolbarProps {
  readonly floors: readonly FloorPlan[];
  readonly activeFloorId: EntityId;
  readonly mode: BlueprintMapMode;
  readonly layers: BlueprintLayerVisibility;
  readonly reviewCount: number;
  readonly legendOpen: boolean;
  readonly regionListOpen: boolean;
  readonly hasFocus: boolean;
  readonly otherFloorFocusCounts?: readonly {
    readonly floorId: EntityId;
    readonly label: string;
    readonly count: number;
  }[];
  readonly onSelectFloor: (floorId: EntityId) => void;
  readonly onFloorAction: (
    action: "add" | "replace_image" | "apply_detection" | "rename" | "reorder" | "delete",
  ) => void;
  readonly onChangeMode: (mode: BlueprintMapMode) => void;
  readonly onChangeLayers: (layers: BlueprintLayerVisibility) => void;
  readonly onOpenReviewQueue: () => void;
  readonly onToggleLegend: () => void;
  readonly onToggleRegionList: () => void;
  readonly onOverview: () => void;
}

const FLOOR_MENU_ACTIONS: readonly {
  readonly action: "add" | "replace_image" | "apply_detection" | "rename" | "reorder" | "delete";
  readonly label: string;
  readonly danger?: boolean;
}[] = [
  { action: "add", label: "Add floor" },
  { action: "replace_image", label: "Replace plan image…" },
  { action: "apply_detection", label: "Apply detection file…" },
  { action: "rename", label: "Rename" },
  { action: "reorder", label: "Reorder" },
  { action: "delete", label: "Delete floor", danger: true },
];

const LAYER_OPTIONS: readonly {
  readonly key: keyof BlueprintLayerVisibility;
  readonly label: string;
}[] = [
  { key: "rooms", label: "Rooms" },
  { key: "components", label: "Components" },
  { key: "priorityTint", label: "Priority tint" },
  { key: "openWorkBadges", label: "Open-work badges" },
];

export function BlueprintToolbar({
  floors,
  activeFloorId,
  mode,
  layers,
  reviewCount,
  legendOpen,
  regionListOpen,
  hasFocus,
  otherFloorFocusCounts,
  onSelectFloor,
  onFloorAction,
  onChangeMode,
  onChangeLayers,
  onOpenReviewQueue,
  onToggleLegend,
  onToggleRegionList,
  onOverview,
}: BlueprintToolbarProps): React.JSX.Element {
  const [floorMenuOpen, setFloorMenuOpen] = useState(false);
  const [layersMenuOpen, setLayersMenuOpen] = useState(false);
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);

  const floorMenuRef = useRef<HTMLDivElement | null>(null);
  const floorTriggerRef = useRef<HTMLButtonElement | null>(null);
  const layersMenuRef = useRef<HTMLDivElement | null>(null);
  const layersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);

  useDismissiblePopover({
    isOpen: floorMenuOpen,
    containerRef: floorMenuRef,
    onDismiss: () => setFloorMenuOpen(false),
    returnFocusOnEscapeRef: floorTriggerRef,
  });

  useDismissiblePopover({
    isOpen: layersMenuOpen,
    containerRef: layersMenuRef,
    onDismiss: () => setLayersMenuOpen(false),
    returnFocusOnEscapeRef: layersTriggerRef,
  });

  useDismissiblePopover({
    isOpen: overflowMenuOpen,
    containerRef: overflowMenuRef,
    onDismiss: () => setOverflowMenuOpen(false),
    returnFocusOnEscapeRef: overflowTriggerRef,
  });

  const sortedFloors = useMemo(
    () =>
      [...floors].sort((a, b) => {
        if (a.order !== b.order) {
          return a.order - b.order;
        }
        return a.id.localeCompare(b.id);
      }),
    [floors],
  );

  const activeFloor = useMemo(
    () => sortedFloors.find((floor) => floor.id === activeFloorId) ?? sortedFloors[0],
    [sortedFloors, activeFloorId],
  );

  const toggleLayer = (key: keyof BlueprintLayerVisibility) => {
    onChangeLayers({
      ...layers,
      [key]: !layers[key],
    });
  };

  return (
    <div className={styles.toolbar} role="toolbar" aria-label="Blueprint map controls">
      <div className={styles.primaryRow}>
        <div ref={floorMenuRef} className={styles.floorTriggerAnchor}>
          <button
            ref={floorTriggerRef}
            type="button"
            className={`${styles.toolbarButton} ${styles.floorTriggerButton}`}
            aria-haspopup="menu"
            aria-expanded={floorMenuOpen}
            onClick={() => {
              setFloorMenuOpen((prev) => !prev);
              setLayersMenuOpen(false);
              setOverflowMenuOpen(false);
            }}
          >
            <span className={styles.truncatedText} title={activeFloor?.label ?? "Floors"}>
              {activeFloor?.label ?? "Floors"}
            </span>
            <span className={styles.chevron} aria-hidden="true">
              ▾
            </span>
          </button>

          {floorMenuOpen && (
            <div role="menu" aria-label="Floors" className={styles.dropdownMenu}>
              <div className={styles.menuSectionLabel}>Floors</div>
              {sortedFloors.map((floor) => {
                const isSelected = floor.id === activeFloorId;
                return (
                  <button
                    key={floor.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className={`${styles.menuItem} ${isSelected ? styles.menuItemActive : ""}`}
                    onClick={() => {
                      onSelectFloor(floor.id);
                      setFloorMenuOpen(false);
                    }}
                  >
                    <span className={styles.truncatedText} title={floor.label}>
                      {floor.label}
                    </span>
                  </button>
                );
              })}

              <hr className={styles.menuDivider} />

              {FLOOR_MENU_ACTIONS.map(({ action, label, danger }) => (
                <button
                  key={action}
                  type="button"
                  role="menuitem"
                  className={`${styles.menuItem} ${danger ? styles.menuItemDanger : ""}`}
                  onClick={() => {
                    setFloorMenuOpen(false);
                    onFloorAction(action);
                  }}
                >
                  <span className={styles.truncatedText}>{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div role="tablist" aria-label="Map mode" className={styles.modeTablist}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "explore"}
            className={`${styles.modeTab} ${mode === "explore" ? styles.modeTabSelected : ""}`}
            onClick={() => onChangeMode("explore")}
          >
            Explore
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "edit"}
            className={`${styles.modeTab} ${mode === "edit" ? styles.modeTabSelected : ""}`}
            onClick={() => onChangeMode("edit")}
          >
            Edit
          </button>
        </div>

        {reviewCount > 0 && (
          <button
            type="button"
            className={`${styles.toolbarButton} ${styles.reviewButton} ${styles.desktopOnlyAction}`}
            onClick={onOpenReviewQueue}
            aria-label={`Review queue, ${reviewCount} pending`}
          >
            <span>Review ({reviewCount})</span>
          </button>
        )}

        {hasFocus && (
          <button
            type="button"
            className={`${styles.toolbarButton} ${styles.overviewButton} ${styles.desktopOnlyAction}`}
            onClick={onOverview}
          >
            Overview
          </button>
        )}

        <div className={styles.desktopSecondary}>
          <div ref={layersMenuRef} className={styles.popoverAnchor}>
            <button
              ref={layersTriggerRef}
              type="button"
              className={`${styles.toolbarButton} ${layersMenuOpen ? styles.toolbarButtonActive : ""}`}
              aria-haspopup="true"
              aria-expanded={layersMenuOpen}
              onClick={() => {
                setLayersMenuOpen((prev) => !prev);
                setFloorMenuOpen(false);
              }}
            >
              Layers
            </button>

            {layersMenuOpen && (
              <fieldset
                className={`${styles.dropdownMenu} ${styles.dropdownMenuRight}`}
                aria-label="Map layers"
              >
                <div className={styles.menuSectionLabel}>Layers</div>
                {LAYER_OPTIONS.map(({ key, label }) => (
                  <label key={key} className={styles.layerOption}>
                    <input
                      type="checkbox"
                      checked={layers[key]}
                      onChange={() => toggleLayer(key)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>

          <button
            type="button"
            className={`${styles.toolbarButton} ${regionListOpen ? styles.toolbarButtonActive : ""}`}
            aria-expanded={regionListOpen}
            aria-label="Region list"
            onClick={onToggleRegionList}
          >
            Regions
          </button>

          <button
            type="button"
            className={`${styles.toolbarButton} ${legendOpen ? styles.toolbarButtonActive : ""}`}
            aria-expanded={legendOpen}
            aria-label="Toggle map legend"
            onClick={onToggleLegend}
          >
            ?
          </button>
        </div>

        <div ref={overflowMenuRef} className={styles.mobileOverflowWrap}>
          <button
            ref={overflowTriggerRef}
            type="button"
            className={styles.toolbarButton}
            aria-label={
              reviewCount > 0
                ? `More map controls, ${reviewCount} pending review`
                : "More map controls"
            }
            aria-haspopup="true"
            aria-expanded={overflowMenuOpen}
            onClick={() => {
              setOverflowMenuOpen((prev) => !prev);
              setFloorMenuOpen(false);
            }}
          >
            <span>⋯</span>
            {reviewCount > 0 && (
              <span className={styles.overflowBadge} aria-hidden="true">
                {reviewCount > 99 ? "99+" : reviewCount}
              </span>
            )}
          </button>

          {overflowMenuOpen && (
            <fieldset
              className={`${styles.dropdownMenu} ${styles.dropdownMenuRight}`}
              aria-label="More map controls"
            >
              {(reviewCount > 0 || hasFocus) && (
                <>
                  {hasFocus && (
                    <button
                      type="button"
                      className={styles.menuItem}
                      onClick={() => {
                        setOverflowMenuOpen(false);
                        onOverview();
                      }}
                    >
                      <span>Overview</span>
                    </button>
                  )}
                  {reviewCount > 0 && (
                    <button
                      type="button"
                      className={styles.menuItem}
                      onClick={() => {
                        setOverflowMenuOpen(false);
                        onOpenReviewQueue();
                      }}
                    >
                      <span>Review ({reviewCount})</span>
                    </button>
                  )}
                  <hr className={styles.menuDivider} />
                </>
              )}
              <div className={styles.menuSectionLabel}>Layers</div>
              {LAYER_OPTIONS.map(({ key, label }) => (
                <label key={key} className={styles.layerOption}>
                  <input type="checkbox" checked={layers[key]} onChange={() => toggleLayer(key)} />
                  <span>{label}</span>
                </label>
              ))}
              <hr className={styles.menuDivider} />
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setOverflowMenuOpen(false);
                  onToggleRegionList();
                }}
              >
                <span>{regionListOpen ? "Hide region list" : "Region list"}</span>
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setOverflowMenuOpen(false);
                  onToggleLegend();
                }}
              >
                <span>{legendOpen ? "Hide legend" : "Show legend"}</span>
              </button>
            </fieldset>
          )}
        </div>
      </div>

      {otherFloorFocusCounts !== undefined && otherFloorFocusCounts.length > 0 && (
        <section className={styles.otherFloorStrip} aria-label="Focused item on other floors">
          {otherFloorFocusCounts.map((entry) => (
            <button
              key={entry.floorId}
              type="button"
              className={styles.otherFloorChip}
              onClick={() => onSelectFloor(entry.floorId)}
            >
              <span className={styles.truncatedText}>
                {entry.count} on {entry.label}
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
