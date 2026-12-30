# CasaOps — Interactive House Blueprint Map Specification (`src/ui/blueprint/`)

- **Originating Issue:** `#84` (`feat(ui): add interactive house blueprint / floor-plan visual map linked to Spaces`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md) (§3.1 `Space`, §3.7 `Fixture`, §4 `IN_SPACE` / `TARGETS`), [`docs/ux-views.md`](../ux-views.md) (§2, §3.2, §5.1, §5.2, §8), [`docs/design-system.md`](../design-system.md) (§3, §5), [`docs/specs/domain-engine.md`](./domain-engine.md) (`CasaOpsGraph`, validation, derived queries), [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md) (`SnapshotEnvelope`, `SCHEMA_VERSION`, reserved `attachments` store), [`docs/specs/client-side-sync.md`](./client-side-sync.md) (cloud payload budget, media exclusion), [`docs/specs/entity-explorer-ui.md`](./entity-explorer-ui.md) (`Space` Explorer & Detail)
- **Target Module Boundary:**
  - `src/domain/` — `Fixture` entity, `TARGETS` edge, blueprint geometry types (`FloorPlan`, `Region`), pure geometry helpers (point-in-polygon, centroid, bounding box), `blueprint_import.v1` validation, region-to-entity rollups, schema migration `v1 → v2`.
  - `src/storage/` — `BlueprintMediaStore` (plan image `Blob`s in IndexedDB), JSON export/import `media` section.
  - `src/ui/blueprint/` — map canvas, layers, focus visuals, region panel, link-on-map mode, detection review, region editor, plan import flow.

> **Privacy note:** Every example, fixture, screenshot, and floor plan referenced by this spec is synthetic. Real household floor plans, room names tied to a real address, architect/vendor identities, and real segmentation outputs must never be committed. Plan images live only in local IndexedDB (Phase 1) or private user-owned storage (Phase 2).

---

## 1. Purpose, Scope & Architectural Boundaries

CasaOps already models *where* work happens (`Space`) but only as a tree of names. Homeowners think spatially: *"what is still open in the kitchen?"*, *"which deliverable is that wardrobe?"*. This feature adds an interactive, zoomable floor-plan map where:

- **Rooms** (plan regions) are bound to `Space` entities and tinted/badged by their open work.
- **Components** (fridge, wardrobe, sink, built-in cabinet…) are bound to a new persistent **`Fixture`** entity that can be linked to `Deliverable`s.
- Selecting a room, component, task, or deliverable **focuses** the map so the selection is unmistakable.
- Users can **link existing work on the map** (pick a task/deliverable, then tap a region) and **review/edit** automatically detected regions.

The feature ships in **two phases inside this single spec**:

| Phase | Segmentation source | Plan image storage | Backend |
| :--- | :--- | :--- | :--- |
| **Phase 1** | User imports a `blueprint_import.v1` JSON file produced offline (e.g., by an AI agent or manual tooling) together with the plan image | Local IndexedDB `Blob` + JSON export `media` section | None (static PWA) |
| **Phase 2** | Server-side segmentation job returns the same `blueprint_import.v1` document | Private Firebase Storage object referenced by id/hash | Firebase (requires AGENTS.md amendment, §9) |

### In Scope (`#84`)
1. `Fixture` domain entity + `TARGETS` (`Deliverable → Fixture`) edge + `Fixture IN_SPACE Space` (exactly one).
2. `FloorPlan` + `Region` geometry model (normalized polygon coordinates), persisted in `CasaOpsGraph`.
3. Phase 1 import of a plan image (PNG/JPEG/WebP, or one page of a PDF rasterized client-side) plus an optional `blueprint_import.v1` JSON document, including re-applying an import to an existing floor (§3.4).
4. Map view with floor switcher, Explore / Edit modes, Layers menu, focus visuals, region panel, link-on-map mode, "Not on the map yet" list, detection review, and region editor.
5. Plan replacement for a floor, preserving regions.
6. Storage: image `Blob`s in a dedicated IndexedDB store; JSON export/import `media` section; schema migration `v1 → v2`.
7. Phase 2 contract (segmentation job and Storage reference shape) — specified here, implemented only after the AGENTS.md amendment lands.

### Out of Scope & Clean Boundaries
- **No in-browser ML segmentation** in Phase 1 (detection arrives only via import).
- **No 3D, measurements, scale calibration, or CAD/DWG parsing.**
- **No multiple concurrent plan versions per floor** (exactly one current plan per floor; history is out of scope).
- **No room merge/split flow, no automatic plan alignment or polygon reshaping after replacement** (deferred backlog).
- **Non-recurring `Task → Fixture` work still routes through `Deliverable`:** one-off renovation tasks reach fixtures through `FULFILLS` on a targeting `Deliverable` (§6.4 *Add work* makes that one step), while standalone recurring maintenance tasks link directly via `TARGETS` (`{ entity_id, fixture_id }`, see [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md)).
- **No media inside the Firestore graph document** (`docs/specs/client-side-sync.md` keeps media excluded; Phase 2 uses Storage references only).
- **No new top-level navigation pillar:** the map lives inside `Explore → Space` (§4.1), preserving the 3-pillar cap of `docs/ux-views.md` §2.

### Non-Negotiable Architecture Rules
1. `src/domain/` stays pure: geometry, validation, migrations, and rollups use no DOM, canvas, IndexedDB, or network APIs.
2. Region coordinates are **normalized to `[0, 1]`** relative to the plan image width/height, so replacing or re-rasterizing an image never rescales stored geometry.
3. Image bytes never enter `CasaOpsGraph`; the graph stores only a `media_ref` (`{ id, sha256, mime, width, height, byte_size }`).
4. Zoom/pan must not trigger React re-renders of region shapes: the canvas applies a single transform per animation frame (§6.9).
5. All colors come from `src/ui/styles/tokens.css`; the prototype's hardcoded palette is non-normative.

---

## 2. Domain Model Additions (`src/domain/`)

> Authoritative entity semantics live in [`docs/domain-model.md`](../domain-model.md) §3.7 and §4. This section defines the TypeScript-level contract.

### 2.1 `Fixture`

```ts
export type FixtureKind =
  | "appliance" | "cabinetry" | "furniture" | "plumbing_fixture"
  | "lighting" | "electrical" | "opening" | "other";

export interface Fixture {
  readonly id: EntityId;
  readonly title: string;            // e.g., "Fridge", "Wardrobe" (synthetic)
  readonly kind: FixtureKind;
  readonly space_id: EntityId;       // canonical persisted form of the single Fixture IN_SPACE edge
  readonly notes?: string;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}
```

- **Canonical representation:** the `Fixture → Space` `IN_SPACE` relationship of `docs/domain-model.md` §4 is persisted **only** as the required `space_id` field (never as an entry in the `IN_SPACE` edge array), which structurally enforces "exactly one". Domain queries expose it as an `IN_SPACE` relationship so views treat it uniformly.
- A `Fixture` has **no status** and **never propagates blocking**. It survives the completion, deferral, or cancellation of any `Deliverable` that targets it.
- **Deleting a `Space`** extends the existing `deleteEntity` / `simulateDeleteImpact` contract (`docs/specs/domain-engine.md` §6.5 `simulateDeleteImpact` and §7.5 `deleteEntity` with `children_policy`) instead of adding a parallel API. New optional `Space`-only options: `fixtures_policy?: "reject" | "move" | "delete"` (default `"reject"`), `move_fixtures_to?: EntityId`, `move_items_to?: EntityId`. The operation stays one atomic, undoable mutation:
  - The affected set is the `Space` plus every descendant in `deleted_ids` (so `children_policy: "cascade"` includes fixtures of child `Space`s).
  - `fixtures_policy: "reject"` with ≥ 1 fixture in the affected set → `SPACE_HAS_FIXTURES` (listing sorted `fixture_ids`).
  - `"move"` reassigns every affected fixture's `space_id` to `move_fixtures_to` (must exist and must not be in `deleted_ids`); `"delete"` deletes those fixtures (their `TARGETS` edges removed, regions unbound).
  - Linked items: `move_items_to` re-points `IN_SPACE` edges from `Deliverable`s/`Task`s on affected `Space`s to that `Space` (deduplicated); without it, those edges are removed and the items themselves are kept. `DeleteEntityDialog` defaults the item target to the fixture target when one is chosen (e.g., merging *Dining* into *Kitchen*).
  - `simulateDeleteImpact` additionally reports `affected_fixture_ids`, `unbound_region_ids`, and `cleared_floor_ids`, and the dialog states the counts (*"3 items will lose this room · 2 fixtures will move to Kitchen"*).
  - On **every** `Space` deletion, room regions bound to an affected `Space` are **unbound** (kept as *unbound room regions*) and `FloorPlan.space_id` referencing it is cleared.
- Deleting a `Fixture` removes its `TARGETS` edges, materializes `IN_SPACE(taskId, fixture.space_id)` for targeting `Task`s lacking another link to that space (preserving room context for maintenance routines), and unbinds (but keeps) its region, which becomes an *unbound component region*.

### 2.2 `TARGETS` Edge (`Deliverable | standalone Task → Fixture`, `N:N`)

- Persisted shape (migrated `v3 → v4` in [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md)): `{ readonly entity_id: EntityId; readonly fixture_id: EntityId }` supporting both `Deliverable → Fixture` and standalone `Task → Fixture` (mutually exclusive with `FULFILLS`).
- Meaning: *"this physical outcome or ongoing maintenance task installs, replaces, repairs, or maintains this fixture."*
- **Never propagates blocking** and is excluded from `G_prec`.
- A `Deliverable` or `Task` targeting a `Fixture` gains **derived** spatial context from `fixture.space_id`; views display it as a read-only chip without duplicating `IN_SPACE` (consistent with `docs/domain-model.md` §6.6).
- **Direct recurring `Task → Fixture` map linking & maintenance counters:** `resolveMapLink` / `applyMapLink` links recurring `Task`s directly onto confirmed Component `Fixture` regions via `add_targets` without prompting to create a `Deliverable`. `RegionRollup` computes deduplicated `recurring_total`, `recurring_due_count`, and `recurring_overdue_count` (excluding recurring tasks from renovation open/actionable/blocked/waiting counts), and `BlueprintRegionPanel` displays a calm maintenance badge (`overdue` vs. `due` tone) on component regions when `recurring_due_count > 0`.

### 2.3 Floor Plans & Regions

```ts
export interface MediaRef {
  readonly id: EntityId;
  readonly sha256: string;           // lowercase hex of image bytes
  readonly mime: "image/png" | "image/jpeg" | "image/webp";
  readonly width: number;            // intrinsic pixels, > 0
  readonly height: number;           // intrinsic pixels, > 0
  readonly byte_size: number;
}

export interface FloorPlan {
  readonly id: EntityId;
  readonly label: string;            // e.g., "Ground floor"
  readonly order: number;            // floor switcher order, unique
  readonly space_id?: EntityId;      // optional umbrella Space (e.g., "Ground Floor")
  readonly media: MediaRef;
  readonly replaced_at?: IsoTimestamp;
}

export type RegionKind = "room" | "component";
export type RegionStatus = "suggested" | "confirmed";
export type NormalizedPoint = readonly [x: number, y: number]; // each in [0, 1]

export interface Region {
  readonly id: EntityId;
  readonly floor_id: EntityId;
  readonly kind: RegionKind;
  readonly polygon: readonly NormalizedPoint[]; // >= 3 points, simple (non self-intersecting)
  readonly label: string;                         // detected or user-edited label
  readonly confidence?: number;                   // [0, 1], absent for user-drawn regions (always confirmed)
  readonly status: RegionStatus;
  readonly needs_review?: true;                   // set by plan replacement (§5.4); persisted only when true
  readonly bound_entity_id?: EntityId;            // Space (room) or Fixture (component)
}
```

### 2.4 Region Invariants (validated by `validateGraph`)
1. `polygon.length >= 3`; every coordinate is a finite number in `[0, 1]`; polygon is simple and has non-zero area (`> 1e-6`).
2. `kind === "room"` ⇒ `bound_entity_id` (when set) references a `Space`; `kind === "component"` ⇒ references a `Fixture`.
3. A `Space` is bound by **at most one room region per floor**; a `Fixture` is bound by **at most one component region overall**.
4. `confidence`, when present, is in `[0, 1]`.
5. `status === "suggested"` regions never contribute to rollups or focus visuals for linked work and cannot be picked in link mode until confirmed (they render only in their own review styling, §6.5). `needs_review` is **orthogonal** to `status`: a confirmed region flagged for review keeps contributing to rollups and stays pickable.
6. A bound component region's `Fixture.space_id` must equal the `Space` bound to the room region containing the component's centroid **when such a room region exists**; otherwise validation emits a non-blocking `FIXTURE_ROOM_MISMATCH` review warning (never an error, so imports never fail on imperfect geometry). The component panel surfaces it with a one-tap **Move to <Room>** action that sets `space_id` to the `resolveFixtureSpace` result.

### 2.5 Derived Queries (pure)
- `getRegionRollup(graph, derived, regionId)` → `{ open: number; actionable: number; blocked: number; waiting: number; deferred: number; highest_priority?: Priority }`.
  - **Room regions** aggregate, deduplicated: (a) `Deliverable`s/`Task`s with `IN_SPACE` to the bound `Space`; (b) `Deliverable`s that `TARGETS` any `Fixture` whose `space_id` is the bound `Space` (derived spatial context, §2.2); (c) `Task`s that `FULFILLS` any deliverable from (a) or (b).
  - **Component regions** aggregate `Deliverable`s `TARGETS`-linked to the bound `Fixture` plus their fulfilling `Task`s.
  - `open`, `actionable`, `blocked`, `waiting`, and `highest_priority` exclude `done`, `canceled`, and `deferred` items; `deferred` counts directly or effectively deferred items separately.
- `getEntityRegions(graph, entityId)` → all confirmed regions (any floor) a `Task`/`Deliverable` maps to: via `IN_SPACE` rooms, via `TARGETS` components, and via `FULFILLS` (a task inherits its deliverables' regions).
- `getUnmappedOpenItems(graph, derived)` → open `Task`/`Deliverable`s with zero mapped regions ("Not on the map yet").
- `resolveFixtureSpace(graph, componentRegion)` → `{ space_id } | { needs_space: true }`, evaluated in order:
  1. the bound room region (same floor) containing the polygon centroid (ties: smallest area);
  2. otherwise the bound room region with the largest polygon overlap (`> 0`);
  3. otherwise the floor's `FloorPlan.space_id` when set;
  4. otherwise `needs_space: true` — the UI must ask the user to pick a `Space` before the `Fixture` can be created (§3.3, §6.5, §6.8).
- `getFloorUnroomedFixtures(graph, floorId)` → fixtures whose component region is on the floor but not inside any bound room region (e.g., fallback to the umbrella `Space`); shown as a floor-level **"No room"** group in the region list and Overview panel.
- `normalizeLabel(text)` → shared pure helper: Unicode NFKD, strip diacritics, lowercase, trim, collapse internal whitespace. Used by every label/title match in this spec.
- `referencedMediaIds(graph)` → set of `MediaRef.id`s referenced by current `FloorPlan`s (input to orphan cleanup, §7.4).

---

## 3. Import Format — `blueprint_import.v1`

### 3.1 Document Shape

```json
{
  "format": "casaops.blueprint_import",
  "version": 1,
  "floors": [
    {
      "key": "ground",
      "label": "Ground floor",
      "image": { "sha256": "3f5a…", "width": 2550, "height": 1650 },
      "rooms": [
        { "key": "r-kitchen", "label": "Kitchen", "polygon": [[0.10,0.12],[0.38,0.12],[0.38,0.45],[0.10,0.45]], "confidence": 0.93 }
      ],
      "components": [
        { "key": "c-fridge", "label": "Fridge", "kind": "appliance", "polygon": [[0.11,0.13],[0.15,0.13],[0.15,0.19],[0.11,0.19]], "confidence": 0.71 }
      ]
    }
  ]
}
```

(Synthetic example; values illustrative.)

### 3.2 Validation Rules (`validateBlueprintImport`, pure)
1. `format` must equal `"casaops.blueprint_import"`; `version` must be a positive safe integer. `version > 1` → `UNSUPPORTED_BLUEPRINT_VERSION`; unknown top-level keys → `INVALID_BLUEPRINT_IMPORT`.
2. `floors` non-empty; `key`s unique within the document (floor keys globally; room/component keys per floor).
3. Each polygon satisfies §2.4 rule 1; `confidence` optional in `[0, 1]`; `kind` must be a `FixtureKind` (unknown → `"other"` with a warning, not an error).
4. If `image.sha256` is present it must match the selected image file; mismatch → `IMAGE_HASH_MISMATCH` (user may override explicitly, recorded as a warning).
5. Validation returns structured multi-issue diagnostics (`path`, `code`, `message`) compatible with `GraphValidationIssue`; nothing is persisted unless the whole document validates.

### 3.3 Applying an Import (`planBlueprintImport` → preview → commit)
- **Confidence thresholds** (domain constants, user-adjustable later): `ROOM_CONFIRM_THRESHOLD = 0.85`, `COMPONENT_CONFIRM_THRESHOLD = 0.75`. A region with `confidence >= threshold` imports as `confirmed`; below threshold or missing confidence from an automated source imports as `suggested`.
- **Floor setup in the preview:** each imported floor shows editable `label` (prefilled from the document), `order`, and an optional umbrella `Space` (*Bind existing* / *Create Space* / *None*), which sets `FloorPlan.space_id`.
- **Room auto-binding:** a room region binds to an existing `Space` when `normalizeLabel(label) === normalizeLabel(space.title)` for **exactly one** candidate. Candidates are the descendants of the floor's umbrella `Space` when one is set, otherwise all `Space`s. No prefix or fuzzy matching (*"Bath"* never matches *"Bath 1"*). Otherwise the room stays unbound and the preview offers *Bind to existing Space* / *Create Space* (created under the umbrella `Space` when set), with a reason line (*"No unique room named 'Bath' under Ground Floor"*).
- **Component binding:** confirmed component regions create a `Fixture` (title = label, kind, `space_id` from `resolveFixtureSpace`, §2.5). A confirmed component whose resolution returns `needs_space` is downgraded to `suggested` with reason *"Pick a room"* so the import never creates a `Fixture` without a `Space`. Suggested component regions create no `Fixture` until confirmed.
- **Deterministic planning:** `planBlueprintImport(graph, doc, choices)` is pure. Every manual choice in the preview (binding a room, creating a `Space`, setting the umbrella `Space`) re-runs the planner, so `resolveFixtureSpace` is always evaluated against the **final** room bindings before commit.
- **Commit guard:** commit is blocked with an inline error while two room regions of the same floor bind the same `Space` (§2.4 rule 3).
- The preview screen lists counts (*"9 rooms · 4 need review · 23 components · 2 need a room"*) and requires explicit **Import**; commit is a single atomic, undoable graph mutation.

### 3.4 Re-applying an Import to an Existing Floor
- Floor menu → **Apply detection file…** runs `planBlueprintImport(graph, doc, { floorId })` with a preview.
- **Matching (minimal, deterministic):** an imported region matches an existing region on the floor when `kind` is equal and `normalizeLabel(label)` is equal and unique on both sides. No geometry/IoU matching.
  - **Matched:** keep region id, binding, and status; replace polygon and confidence; clear `needs_review`.
  - **Unmatched imported:** added per thresholds (§3.3). Components resolve to an existing **unbound** `Fixture` (not bound to any component region) with the same normalized title in the resolved `Space` (unique) before creating a new one, avoiding duplicates without violating §2.4 rule 3.
  - **Unmatched existing:** kept and listed as *"Not in this file"*; never auto-deleted.

---

## 4. Navigation, Routing & Placement

### 4.1 Placement
- `Explore → Space` gains a segmented **`List | Map`** toggle (default `List`; remembered per device). `Map` is disabled with an empty-state CTA (*"Add a floor plan"*) when no `FloorPlan` exists.
- `Space` Detail shows a compact **"Show on map"** action when its `Space` is bound to a region; `Deliverable`/`Task` Detail shows it when `getEntityRegions` is non-empty.

### 4.2 Hash Routes
- `#/explore/space/map` — map, first floor by `order`.
- `#/explore/space/map?floor=<floorId>&focus=<entityId|regionId>` — deep link restoring floor and focus. Invalid ids normalize to the bare route (`replace`, not `push`).

---

## 5. Plan Lifecycle

### 5.1 Adding a Floor (Phase 1)
1. **Add floor** is available from the empty-state CTA and from the floor switcher menu at any time.
2. User picks an image (PNG/JPEG/WebP) or a PDF (each file `<= 15 MB`). A multi-page PDF shows a page picker; the chosen page is rasterized client-side to the longest side `<= 4096px` and stored as an image (`MediaRef.mime` is always `image/*`; PDFs are never stored). Adding the next floor from the same PDF reopens the picker on the next unused page.
3. User sets the floor `label` (prefilled *"Floor N"*), and optionally an umbrella `Space` (*Bind existing* / *Create Space* / *None*) → `FloorPlan.space_id`. `order` defaults to last.
4. Optionally picks a `blueprint_import.v1` file (preview per §3.3); without it the floor starts with zero regions and the map offers **Draw rooms** as the next step.
5. Image bytes go to `BlueprintMediaStore`; the graph receives `FloorPlan.media`.

### 5.2 Floor Switcher Menu
Ordered by `FloorPlan.order`. Menu actions: **Add floor**, **Replace plan image…**, **Apply detection file…** (§3.4), **Rename**, **Reorder**, **Delete floor** (removes its regions and media after confirmation; bound `Space`s/`Fixture`s are kept).

### 5.3 One Current Plan per Floor
Each floor references exactly one current image. Replacing it overwrites `media` and sets `replaced_at`.

### 5.4 Replacing a Plan Image
- Before replacing, a confirmation states the consequence (*"Regions are kept. If the new plan's proportions differ, all regions will need review."*).
- All regions are **kept** (normalized coordinates).
- If the new image's aspect ratio differs by more than 2%, every region on the floor is flagged `needs_review` (the map shows them in place; no automatic reshaping). Otherwise nothing is flagged.
- The replacement is **one undoable mutation**: the undo entry holds the inverse patch (previous `MediaRef` and previous `needs_review` flags). The previous image `Blob` is retained while that undo entry is live (§7.4), so **Undo** restores the old plan exactly.
- The map shows a dismissible review banner (*"Plan replaced — review 12 regions"*) that opens the review queue (§6.5) and suggests **Apply detection file…** (§3.4) to refresh geometry in one step.
- **Same image re-uploaded** (identical `sha256`, e.g., restoring a missing image): storage-only operation, no graph mutation, nothing flagged.

### 5.5 Missing Plan Image
A floor whose `media` Blob is not in local storage (another synced device, or a backup exported without floor plans) still renders its regions, badges, focus visuals, panel, and region list over a neutral token-colored placeholder sized to `media.width × media.height`. A single label **"Plan image missing"** shows a reason line (*"Not on this device"* / *"Not included in backup"*) and two actions: **Re-upload image** (same hash → storage-only; different hash → §5.4 replacement after confirmation) and **Import images from backup** (§7.3, media-only).

---

## 6. Interaction Rules (`src/ui/blueprint/`)

### 6.1 Modes & Layers
- **Explore mode** (default): select, focus, link.
- **Edit regions mode**: no focus veil; region handles and drawing tools visible.
- **Layers menu** (persisted per device): `Rooms`, `Components`, `Priority tint`, `Open-work badges` (all on by default).

### 6.2 Overview
- Rooms are tinted by `highest_priority` of open items using priority tokens (`P0`–`P3`); rooms with no open work stay neutral.
- A compact **legend** (toolbar *?* toggle, open by default on first visit) explains the tint scale (*"Most urgent open item: P0 … P3"*), the open-count badge, the blocked marker, and the *Suggested* / *Needs review* styles.
- While suggested rooms remain, the Overview shows a notice *"N rooms not counted until reviewed"* linking to the review queue, so totals never silently undercount.
- Each room with open work shows a badge `N` (open count) plus a blocked marker when `blocked > 0`.
- **Small-room labels** are hidden until their on-screen polygon bounding box is at least `56×24px`; room badges remain visible at every zoom level.
- **Component label semantic zoom (LOD) & visual hierarchy (`#145`):**
  - Component text labels and `Suggested` tags are **hidden when zoomed out in Overview** (`zoom < 1.65×` floor fit) so mobile overview maps stay clean and legible; component polygons and open-work badges remain visible and tappable.
  - Component labels reveal as **compact secondary pills** (`10px` font, visually subordinate to `12px` room pills) when the parent room is focused (guarded by collision culling), when zoomed in `>= 1.65×` fit (bounding box `>= 44×22px`), or when directly focused (pinned label).
  - Deterministic screen-space **collision culling** prevents non-focused component labels from overlapping room labels or higher-priority component labels (priority: focused > room > higher open-work count > larger polygon area > id).
- Labels render at a constant on-screen size (`>= 10px`) regardless of zoom.

### 6.3 Focus Visuals (selection must be unmistakable)
| Selection | Camera | Inside selection | Outside selection |
| :--- | :--- | :--- | :--- |
| **Room** | Fly-to fit room (max zoom `2×` fit) | Sharp; only this room's components shown | **Blurred + washed** (dimmed overlay) |
| **Component** | Fly-to fit component with context (max zoom `2.6×` fit) | Pulsing glow outline, label pinned above; parent room dashed outline | Washed (no blur) |
| **Task / Deliverable** | Fit union of all mapped regions on the current floor | All mapped regions sharp + glowing | Washed |

- Changing floors while a task/deliverable is focused keeps the focus and shows a per-floor count chip (*"2 on Upper floor"*).
- `prefers-reduced-motion: reduce` disables fly-to animation and pulsing (instant jump, static outline).
- Click/tap on empty plan area, `Esc`, or **Overview** clears focus and fits the floor.

### 6.4 Region Panel
Desktop: side panel; mobile: bottom sheet (§8). Content for a **room**:
1. Header: room label, bound `Space` chip (or *Bind to Space*), stats `Actionable · Blocked · Waiting` followed by a muted *"· N deferred"* when `deferred > 0`.
2. **Items here** (direct `IN_SPACE`) and **Via deliverables** (tasks fulfilling deliverables in this space, including deliverables targeting this room's fixtures), each row with status pill, priority, and an overflow **Unlink from this room** action (removes that `IN_SPACE` edge; undoable).
3. **Components** list (tap = focus component).
4. Actions: **Link existing** (relationship picker creating `IN_SPACE`), **New** (Quick Capture prefilled with this `Space`).

For a **component**:
1. Header: `Fixture` title, parent room chip; a **Move to <Room>** action when `FIXTURE_ROOM_MISMATCH` applies. `FixtureKind` is never asked on capture forms; it defaults from the detected kind or the region label and is editable only in the fixture's detail.
2. **Work on this** list: deliverables targeting the fixture, each with its fulfilling tasks; rows offer **Unlink from this fixture** (removes `TARGETS`; undoable).
3. Primary action **+ Add work** opens Quick Capture (reused, no parallel form) with a single required field, the task title (e.g., *"Fix door seal"*), and one visible line beneath it: *"Tracked under: <deliverable> ▾"*:
   - Fixture has **0 open** targeting deliverables → the line shows a **new** deliverable titled from the task title, targeting this fixture.
   - Exactly **1 open** → the line defaults to that deliverable.
   - **2 or more open** → the line is a dropdown (most recently updated first, plus *New…*).
   - Saving performs **one atomic, undoable mutation** (create deliverable if new → `TARGETS` → create task → `FULFILLS`); badges and rollups update immediately; a single undo notice reverts everything created.
   - The deliverable is always visible on the form — never silently created.
4. Secondary action **Link existing deliverable** (creates `TARGETS`).
Unbound component regions show **Create fixture** (title prefilled from the label; space via `resolveFixtureSpace`). Suggested components show the tag hint *"Confirm to add work"* and a **Confirm** button inline, so confirmation and *Add work* happen in the same sheet.

Every entity row opens `EntityInspectionDrawer` (existing contract).

### 6.5 Detection Review
- `suggested` regions render with a dashed outline and a *Suggested* tag (no raw confidence number shown); they are excluded from rollups and picking (§2.4 rule 5).
- **Suggested** region actions: **Confirm**, **Reject** (deletes the region), **Edit** (enters Edit mode on it). Confirming a component creates its `Fixture`; when `resolveFixtureSpace` returns `needs_space`, **Confirm** first opens a `Space` picker and only creates the `Fixture` after a choice.
- **Needs-review** (confirmed) region actions: **Keep** (clears the flag), **Edit** (the geometry commit clears the flag), **Delete region** (unbinds and deletes the region; the bound `Space`/`Fixture` is kept).
- Every review action, including **Reject** and **Delete region**, is undoable.
- Each queue item carries a one-line plain explanation: *Suggested* → *"Detected automatically — confirm it's right"*; *Needs review* → *"Plan changed — check this shape still fits."*
- A review chip (*"4 to review"*) opens a sequential queue (next/previous) covering `suggested` and `needs_review` regions. **Accept all** (after a confirmation dialog stating the count) confirms remaining suggestions and keeps remaining needs-review regions; suggestions resolving to `needs_space` are skipped and reported (*"3 need a room"*).

### 6.6 Link on Map
1. From a `Task`/`Deliverable` row (region panel, "Not on the map yet" list, or Entity Detail **Link on map**), the user enters **pick mode**: a banner names the item; regions highlight on hover/press.
2. Tapping a region creates the edge by these rules (`resolveMapLink(graph, itemId, regionId)`, pure):
   | Picked item | Tapped region | Result |
   | :--- | :--- | :--- |
   | `Deliverable` | Room | `IN_SPACE` to the bound `Space` |
   | `Deliverable` | Component | `TARGETS` to the `Fixture` |
   | `Task` | Room | `IN_SPACE` to the bound `Space` |
   | `Task` | Component **with** open targeting deliverable(s) | `FULFILLS` the deliverable; with several, a **multi-select** picker starting with nothing selected (one undoable mutation for N edges) |
   | `Task` | Component **without** open targeting deliverable | Prompt *"Track as work on <Fixture>?"* → **Create & link** (new deliverable titled from the task, `TARGETS` the fixture, task `FULFILLS` it; one undoable mutation) or **Link to <Room> instead** (`IN_SPACE`) |
3. Any `FULFILLS` created on the map shows the disclosure *"<Deliverable> stays open until this task is done"*, runs the `G_prec` cycle check (rejecting with the plain-language cycle explanation of `docs/ux-views.md` §6.5), and respects completion guards (linking an open task to a `done` deliverable is rejected with a reason, never a silent reopen).
4. Unbound or `suggested` regions cannot be picked (explained inline). Existing edges are no-ops with a notice. Every link shows the standard undo notice; after the notice expires, links remain removable via the panel **Unlink** actions (§6.4).
5. `Esc` / **Cancel** exits pick mode without changes.

### 6.7 "Not on the map yet"
A list (desktop panel tab / mobile sheet segment) of `getUnmappedOpenItems`, sorted by effective priority then title, each row offering **Link on map**. Fixtures from `getFloorUnroomedFixtures` appear in a separate **"No room"** group with **Move to room**.

### 6.8 Edit Regions Mode
- **Reshaping & moving:** drag corner handles to reshape; drag the body to move; geometry clamped to `[0, 1]`. Vertex and edge drags use **relative pointer deltas** from the initial touch point so touching anywhere inside the `44×44px` hit target never causes an initial jump.
- **Orthogonal & neighbor snapping + Smart Guides (`#146`):** a **Snap** toggle in the edit toolbar (on by default, styled with semantic ready pill tokens when active) snaps dragged vertices, dragged edges, and newly placed draft points within `~9px` on screen independently along X and Y to: (a) sibling vertices of the active polygon (0°/90° straight walls) and (b) vertices/edges of neighboring regions on the same floor (shared walls without gaps or overlaps). Active alignments render dashed **smart-guide lines** (`--color-map-guide`) across the floor plan.
- **Touch precision magnifier loupe (`#146`):** during touch vertex/edge dragging or touch point placement, a circular magnifier loupe (`2.5×` vector zoom of the floor plan, active polygon, smart guides, and centered crosshair) anchors inside the canvas in the top corner opposite the finger so the fingertip never hides the point being aligned. While the loupe is active, canvas `+ / − / Fit` zoom controls hide temporarily so the loupe never overlaps chrome.
- **Edge dragging & vertex editing (`#146`):** each edge of the selected region exposes a midpoint handle:
  - **Drag** the edge handle to slide the entire wall parallel to itself (with neighbor snapping and `[0, 1]` clamping).
  - **Tap** the edge handle to insert a new vertex at the midpoint (e.g., turning a rectangle into an L-shape).
  - **Tap** a corner handle to select that vertex and open a compact **vertex bar** with fine directional **Nudge (`← ↑ ↓ →`)** buttons and **Remove point** (visible but disabled with an inline *"Min 3 corners"* explanation when `<= 3` vertices or when removal would create an invalid polygon).
- **Draw room / Draw component (Polygon & Rectangle, `#100` / `#146`):** idle **Draw room** and **Draw component** buttons stay visually neutral so neither looks armed until tapped; a segmented **Polygon | Rectangle** toggle selects the shape (default `Polygon`), and on mobile (`< 768px`) the idle edit toolbar packs into two compact `>= 44px` rows while the global `+` Capture FAB hides so bottom-right geometry stays unobstructed:
  - **Polygon:** tap/click (or touch-press-drag with live loupe preview, stamping on release) to place vertices; **Undo point** removes the last placed draft vertex; finish by tapping the first vertex, tapping **Finish**, or pressing `Enter`; cancel via the visible **Cancel** button or `Esc`; fewer than 3 vertices or invalid polygons are rejected inline.
  - **Rectangle (`#100`):** drag diagonally from one corner to the opposite corner, or tap two opposite corners, to create a standard 4-vertex normalized polygon editable with all corner/edge handles; cancel at any point via the visible **Cancel** button or `Esc`.
  - On touch, **one finger draws/places points and two fingers pan/zoom** while drawing.
- Hand-drawn regions are always `confirmed` (no confidence).
- Finishing a **room** opens the same chooser as the import preview: *Bind to existing Space* (searchable, normalized-title matches first) / *Create Space* (title prefilled from the label; parent = floor umbrella `Space` when set). Skipping leaves it unbound with a persistent *"Bind to Space"* prompt.
- Finishing a **component** asks only for its title (prefilled from the label if any) and creates the `Fixture` with `space_id` from `resolveFixtureSpace` (§2.5); on `needs_space` the flow ends in a `Space` picker; the user can always override.
- Rename, change kind, bind/unbind entity, delete region. Every geometry edit is a single undoable mutation committed on pointer-up or button action (no per-pixel persistence).
- **Touch targets:** every region exposes a hit area of at least `44×44px` on screen (expanded invisibly around small polygons); when hit areas overlap at the tap point, a small chooser lists the candidates smallest-first.
- **Edit-mode label decluttering (`#145`):** while dragging geometry or drawing a new shape, region labels hide so the floor plan remains unobstructed; otherwise only the selected region, sufficiently large unselected rooms (`>= 56×24px`), and sufficiently large unselected components (`>= 44×22px` at zoomed-in scale) display labels.

### 6.9 Performance Contract
- The plan image is decoded and drawn once per floor; regions render as one SVG (or canvas) layer.
- Zoom (wheel, pinch, buttons) and pan update a single transform via `requestAnimationFrame`; at most one style/transform write per frame; no React state updates during the gesture (commit view state on gesture end).
- Blur for focus uses a pre-computed blurred plan raster (or GPU `filter` on a single layer), never per-region filters.
- Target: sustained interaction frame time `<= 16ms` on the populated synthetic fixture at `360×800` (measured in an E2E performance probe with a generous CI threshold).

### 6.10 Accessibility
- Every region is focusable (`role="button"`, accessible name = label + open count + review state); `Tab` order follows floor reading order (top-left to bottom-right by centroid).
- Keyboard: arrow keys pan, `+`/`-` zoom, `0` fit, `Enter` select, `Esc` clear/cancel.
- A non-visual **region list** alternative (same data as the map) is reachable from the toolbar.
- Focus visuals never rely on color alone (outline + glow + blur/wash).

---

## 7. Storage, Backup & Migration (`src/storage/`)

1. **Schema bump:** `SCHEMA_VERSION` `1 → 2`. The `v1 → v2` migration adds empty `fixtures`, `targets` edge array, `floor_plans`, and `regions` collections; it is pure, idempotent, and covered by migration tests.
2. **`BlueprintMediaStore`:** plan image `Blob`s are stored in a dedicated IndexedDB object store `media` keyed by `MediaRef.id` (added via `dbVersion` upgrade; the reserved `attachments` store stays reserved for `#14`). Writes verify `sha256`.
3. **JSON export (envelope allowlist change):** `SnapshotEnvelope` v2 widens the strict top-level key allowlist of `docs/specs/local-storage-and-backup.md` from `schema_version`, `exported_at`, `payload` to also accept an **optional** `media` key — valid only when `schema_version >= 2` (a v1 envelope with `media` is still rejected as an unknown key). Shape: `{ [mediaId]: { mime, sha256, data_base64 } }`, validated strictly (unknown keys rejected, `sha256` recomputed on import).
   - Export offers *Include floor plans* (default on) and shows the estimated file size; base64 adds ~33%, so the export warns above `25 MB` total media and refuses above `100 MB` (suggesting export without floor plans).
   - When some floors' images are not on this device, export shows *"2 floor images are not on this device and will be skipped"* and exports the rest (never a silent partial backup).
   - Full import on a device with sync enabled warns that it replaces the shared household data (per the existing import contract) and offers **Import images only** instead.
   - Phase 1 note on the export screen: *"Floor images are included only from devices that have them."*
   - Full import validates every hash; a missing or mismatching media entry imports the graph but marks the floor *"Plan image missing"* (§5.5).
   - **Import images from backup (media-only):** a storage-only operation that reads a backup file, ignores `payload`, and writes only `media` entries whose `sha256` matches a current `FloorPlan.media`; unmatched entries are skipped and reported. It **never mutates the graph**, so it is safe on a synced device and produces no sync write.
   - Relationship to `#14`: the planned `.zip` full backup (`docs/domain-model.md` §8.1) may later carry the same media as binary files; when it lands, the `.zip` format becomes the recommended full backup and the JSON `media` section stays supported for import compatibility.
4. **Orphan cleanup:** a media `Blob` is deleted only when it is neither in `referencedMediaIds(graph)` nor held by a live undo entry (§5.4). The sweep runs when an undo entry expires and at app start.
5. **Client-side sync (`#15`):** `FloorPlan`, `Region`, and `Fixture` records sync as graph data; the `media` section and `Blob`s are **never** written to the Firestore graph document (keeps `MAX_CLOUD_SYNC_BYTES` budget). Until Phase 2, another device receiving a `FloorPlan` without local media renders it per §5.5 (*"Plan image missing — Not on this device"*). `needs_review` is persisted only when `true` to avoid sync diff noise.

---

## 8. UI & Visual Invariants

- **Tokens & Themes:** New tokens in `src/ui/styles/tokens.css` (`:root` + dark media query): `--color-map-plan-filter` (dark-theme plan inversion/dim), `--color-map-wash`, `--color-map-focus-ring`, `--color-map-suggested`, `--color-map-region-stroke`, `--color-map-badge-bg`, `--color-map-badge-fg`, `--color-map-guide` (smart-guide alignment lines & loupe crosshair), `--color-map-edge-handle-bg`, and `--color-map-edge-handle-stroke`; priority tint reuses existing priority tokens at a token-defined alpha (`--map-tint-alpha`). Zero hardcoded colors; plan imagery in dark mode is dimmed via the token filter so contrast with overlays holds. Badges and labels meet WCAG AA against both the plan and the wash.
- **Elevation & Fixed Chrome:** The map canvas is in-flow (no fixed positioning). Map toolbar and floor switcher are `position: sticky` at `--z-sticky`. Mobile region panel is a bottom sheet at `--z-sheet` anchored above `AppShell.bottomNav` using `--mobile-bottom-clearance` and never covering `AppShell.fab`; pick-mode banner at `--z-toast` with the same clearance; review confirmation, import preview, `DeleteEntityDialog` extension, and the *Track as work* prompt at `--z-modal`; the *Add work* Quick Capture sheet keeps the existing Quick Capture elevation (`--z-modal`), and `Space` pickers / room *Bind or Create* chooser opened from it or from Edit mode are nested pickers at `--z-picker`; Layers menu, legend popover, tap-overlap chooser, and Edit-mode touch magnifier loupe at `--z-dropdown`, anchored inside the map canvas bounds. Desktop side panel is in-flow.
  - **Legend placement:** the legend is a collapsible card anchored to the toolbar (top of the canvas), never overlapping the mobile bottom sheet; on `360×800` it auto-collapses to its *?* toggle as soon as any region is focused, and the camera fit accounts for its height while open.
- **Responsive Geometry & Stress States:** At `360×800`, toolbar controls (floor switcher, mode toggle, Layers, review chip, Overview) fit in one row with overflow menu, zero horizontal scroll; bottom sheet has a collapsed peek height `<= 40%` of viewport so the focused region remains visible above it (camera fit accounts for sheet height); long room labels truncate with ellipsis; badge `99+` cap.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):** Add `blueprint-map-overview`, `blueprint-map-room-focus`, `blueprint-map-component-focus`, `blueprint-map-link-pick-mode`, `blueprint-map-review-queue`, `blueprint-map-edit-mode`, `blueprint-map-add-work-sheet`, and `blueprint-map-image-missing`, each loading a synthetic Sample Household extended with a synthetic floor plan, regions, and fixtures, in `light`/`dark` × `mobile`/`desktop`.

---

## 9. Phase 2 — Firebase Segmentation & Storage (Gated)

> [!IMPORTANT]
> Phase 2 introduces server-side compute. AGENTS.md §4 currently defines CasaOps as a zero-backend static PWA. **Phase 2 implementation must not start until a separate `docs:` PR amends AGENTS.md §4** (scope of allowed Firebase services, privacy guarantees, cost ceiling) and that amendment is approved.

1. **Upload:** the plan image is uploaded to a private Firebase Storage path scoped to the household used by client-side sync (`households/{householdId}/media/{sha256}`, matching `docs/specs/client-side-sync.md`), readable and writable only by that household's authorized members per Storage security rules with emulator tests (mirroring `tests/firestore.rules.test.ts`).
2. **Segmentation job:** a server-side function receives the Storage path and returns a `blueprint_import.v1` document (identical schema → identical client review flow, §3.3). The client never trusts server output without running `validateBlueprintImport`.
3. **Graph reference:** `MediaRef` gains optional `remote: { provider: "firebase_storage"; path: string }`; the Firestore graph document stores only the reference.
4. **Open risks to verify before amendment:** Firebase plan requirements (Cloud Functions and Storage may require the pay-as-you-go *Blaze* plan — unverified), model/provider choice and per-image cost, data-retention policy for uploaded plans, and offline behavior (Phase 1 import path must remain available).

---

## 10. Testing Strategy

- **Domain (Vitest, ≥ 90%):** region invariants (§2.4), geometry helpers (degenerate, concave, self-intersecting polygons), centroid room assignment ties, rollups (direct vs. via deliverables, dedupe, suggested exclusion), `getEntityRegions` via `FULFILLS`, link rules table (§6.6) as a pure `resolveMapLink(graph, itemId, regionId)` function, `validateBlueprintImport` error matrix, thresholds, `normalizeLabel` and unique-match scoping, `planBlueprintImport` re-planning after manual bindings and commit guard, re-apply matching (§3.4), `deleteEntity` `Space` fixture/item options (incl. cascade), `needs_review` vs. `suggested` rollup/picking semantics, *Add work* atomic mutation and undo, `FULFILLS` cycle/completion guards on the map, `referencedMediaIds` + undo-retained media, `v1 → v2` migration.
- **Storage:** media store round-trip and hash verification, export/import with and without `media`, missing media degradation, orphan cleanup.
- **UI (RTL):** panel content, pick-mode flows, review queue, edit-mode commit-on-pointer-up, keyboard navigation, region list alternative.
- **E2E (Playwright):** audit scenarios (§8), fly-to focus visibility (selected region inside viewport and above bottom sheet on mobile), import flow with a synthetic plan fixture, performance probe (§6.9).

---

## 11. Acceptance Criteria

1. **AC-1 (Schema & Migration):** Loading a v1 snapshot migrates to v2 with empty `fixtures`, `targets`, `floor_plans`, `regions`; re-running is a no-op; invalid region geometry is rejected with structured issues.
2. **AC-2 (Fixture & Space Deletion):** A `Fixture` has exactly one `Space` (persisted as `space_id`), no status, never blocks, and survives completion/cancellation of targeting deliverables. Deleting a `Space` (including `cascade` descendants) with fixtures and default `fixtures_policy` fails with `SPACE_HAS_FIXTURES`; `move`/`delete` options run as one undoable mutation through `deleteEntity`, removing `IN_SPACE` edges to the deleted `Space` while keeping the items, and the dialog states the counts.
3. **AC-3 (Import Validation):** `validateBlueprintImport` accepts the synthetic sample, rejects unknown format/version/keys, duplicate keys, out-of-range or degenerate polygons, and reports all issues at once; nothing persists on failure.
4. **AC-4 (Thresholds, Binding & Preview Planning):** Regions at/above threshold import `confirmed`, below as `suggested`. Rooms auto-bind only on a unique `normalizeLabel` exact match scoped to the umbrella `Space` (no prefix matching). Every manual preview choice re-plans so components resolve against final bindings; commit is blocked while two rooms on a floor bind the same `Space`; components resolving to `needs_space` import as `suggested`.
5. **AC-5 (Overview):** Rooms show priority tint and open/blocked badges from `getRegionRollup` (including deliverables reaching the room via fixtures); suggested regions never contribute; needs-review regions still do; small-room labels hide below `56×24px` on screen while badges stay.
6. **AC-6 (Room Focus):** Selecting a room flies to it, blurs and washes everything outside, shows only its components, and opens the panel with direct and via-deliverable items, deferred count, and Unlink actions.
7. **AC-7 (Component Focus & Add Work):** Selecting a component washes the outside without blur, pulses its outline, pins its label, dashes its parent room, and lists *Work on this*. **+ Add work** with only a task title creates/reuses the deliverable shown on the *"Tracked under"* line (0 → new, 1 → that one, 2+ → dropdown) in one atomic mutation reverted by a single undo; badges update immediately.
8. **AC-8 (Item Focus):** Selecting a task/deliverable highlights every mapped region on the floor (including regions inherited via `FULFILLS`) and shows per-floor counts for other floors.
9. **AC-9 (Link on Map):** All five rows of the §6.6 table produce exactly the specified result (multi-select `FULFILLS`; *Create & link* or *Link to <Room> instead*), with undo; map-created `FULFILLS` shows the disclosure and is rejected on cycles or `done` deliverables; unbound/suggested regions are not pickable; links stay removable via Unlink after the undo notice expires.
10. **AC-10 (Not on the Map Yet & No Room):** The list equals `getUnmappedOpenItems` and items disappear from it immediately after linking; un-roomed fixtures appear in the "No room" group with **Move to room**.
11. **AC-11 (Detection Review):** Suggested (Confirm/Reject/Edit) and needs-review (Keep/Edit/Delete region) actions behave per §6.5, all undoable, including the `Space` picker for `needs_space` components and **Accept all** skipping and reporting them.
12. **AC-12 (Edit Mode & Drawing):** Drawing, reshaping, moving, renaming, retyping, binding, and deleting regions work with mouse, touch (one-finger vertices, two-finger pan), and keyboard finish/cancel, each one undoable mutation. Drawn regions are `confirmed`; a drawn room ends in *Bind existing / Create Space*; a drawn component asks only for a title. Hit areas are `>= 44×44px` with an overlap chooser.
13. **AC-13 (Floors & Plan Replacement):** **Add floor** works from the empty state and the floor menu, including a second page of the same PDF. Replacing an image keeps all regions, flags all of them `needs_review` only on aspect-ratio change > 2%, and **Undo** restores the previous image and flags exactly. **Apply detection file…** re-applies an import to an existing floor per §3.4 without deleting unmatched regions.
14. **AC-14 (Storage, Backup & Missing Images):** Plan images persist as `Blob`s outside the graph; orphan cleanup never deletes undo-retained media. JSON export includes a hash-verified optional `media` section (v2 envelope allowlist) with size warning/limit and an explicit notice for skipped non-local images. A floor without a local image still renders regions, badges, panel, and region list with *"Plan image missing"*. **Import images from backup** writes only hash-matching media and never mutates the graph. Sync never writes media into the Firestore graph document.
15. **AC-15 (Performance):** Zoom/pan on the populated synthetic fixture performs no React re-render of regions during the gesture and meets the §6.9 frame budget probe.
16. **AC-16 (Accessibility & Motion):** Regions are keyboard-focusable with descriptive names; the region list alternative exposes identical data; `prefers-reduced-motion` disables fly-to and pulse.
17. **AC-17 (Visual Invariants):** All §8 scenarios pass `npm run test:e2e` contrast, geometry, and non-occlusion checks in light/dark × mobile/desktop.
18. **AC-18 (Phase 2 Gate):** No Firebase Storage/Functions code merges before the AGENTS.md §4 amendment PR is approved; when implemented, server output passes through `validateBlueprintImport` and the Firestore graph document holds only `MediaRef.remote`.

---

## 12. Reference Prototype Screenshots (Illustrative, Non-Normative)

> [!NOTE]
> These screenshots come from a throwaway HTML prototype rendered on a **fully synthetic** floor plan. They illustrate intent only. **The text of this spec wins** over any image; colors, spacing, and copy in the screenshots are not token-compliant and must not be copied.

| State | Desktop (1280×800) | Mobile (360×800) |
| :--- | :--- | :--- |
| Overview with priority tint & badges | ![Overview desktop](./house-blueprint-map/01-overview--desktop-light.webp) | ![Overview mobile](./house-blueprint-map/01-overview--mobile-light.webp) |
| Room focus (outside blurred) | ![Room focus desktop](./house-blueprint-map/02-room-focus--desktop-light.webp) | ![Room focus mobile](./house-blueprint-map/02-room-focus--mobile-light.webp) |
| Component focus (linked fixture) | ![Component desktop](./house-blueprint-map/03-component-linked--desktop-light.webp) | ![Component mobile](./house-blueprint-map/03-component-linked--mobile-light.webp) |
| Unlinked suggested component | ![Suggested desktop](./house-blueprint-map/04-component-unlinked-suggested--desktop-light.webp) | ![Suggested mobile](./house-blueprint-map/04-component-unlinked-suggested--mobile-light.webp) |
| Task spanning multiple regions | ![Multi-region desktop](./house-blueprint-map/05-item-multi-region--desktop-light.webp) | ![Multi-region mobile](./house-blueprint-map/05-item-multi-region--mobile-light.webp) |
| Link on map (pick mode) | ![Pick mode desktop](./house-blueprint-map/06-link-on-map--desktop-light.webp) | ![Pick mode mobile](./house-blueprint-map/06-link-on-map--mobile-light.webp) |
| Edit regions mode | ![Edit desktop](./house-blueprint-map/07-edit-regions--desktop-light.webp) | ![Edit mobile](./house-blueprint-map/07-edit-regions--mobile-light.webp) |

---

## 13. Companion Spec Updates Required at Implementation Time

Adding `Fixture` and `TARGETS` changes several "6 entities / 7 edges" statements. Each implementation slice must update the affected spec in the same PR:

- `docs/specs/domain-engine.md` — `CasaOpsGraph` v2 types, validation codes (`SPACE_HAS_FIXTURES`, `FIXTURE_ROOM_MISMATCH`), derived queries (§2.5), and the `deleteEntity` / `simulateDeleteImpact` `Space` options (§2.1).
- `docs/specs/entity-explorer-ui.md` — `DeleteEntityDialog` fixture/item move options for `Space`.
- `docs/specs/local-storage-and-backup.md` — `SCHEMA_VERSION = 2`, migration, `media` object store, and the v2 envelope allowlist accepting the optional top-level `media` key (§7.3).
- `docs/specs/client-side-sync.md` — entity map diffing includes `fixtures`; media exclusion restated.
- `docs/ux-views.md` / `docs/specs/entity-explorer-ui.md` — `List | Map` toggle, `TARGETS` UI intent row (*"Fixtures this delivers"*), Fixture section in `Space` Detail. `Fixture` is **not** a seventh Explore perspective in Phase 1; it is reachable from `Space` Detail, the map, and Quick Search.
