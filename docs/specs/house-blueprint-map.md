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
3. Phase 1 import of a plan image (PNG/JPEG/WebP, or single-page PDF rasterized client-side) plus a `blueprint_import.v1` JSON document.
4. Map view with floor switcher, Explore / Edit modes, Layers menu, focus visuals, region panel, link-on-map mode, "Not on the map yet" list, detection review, and region editor.
5. Plan replacement for a floor, preserving regions.
6. Storage: image `Blob`s in a dedicated IndexedDB store; JSON export/import `media` section; schema migration `v1 → v2`.
7. Phase 2 contract (segmentation job and Storage reference shape) — specified here, implemented only after the AGENTS.md amendment lands.

### Out of Scope & Clean Boundaries
- **No in-browser ML segmentation** in Phase 1 (detection arrives only via import).
- **No recurring maintenance scheduling on `Fixture`** (future hook, Issue `#19`).
- **No 3D, measurements, scale calibration, or CAD/DWG parsing.**
- **No multiple concurrent plan versions per floor** (exactly one current plan per floor; history is out of scope).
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
- Deleting a `Space` that still contains `Fixture`s is rejected with `SPACE_HAS_FIXTURES` (user must move or delete them first), mirroring existing delete-guard patterns.
- Deleting a `Space` without fixtures **unbinds** (but keeps) any room region bound to it, which becomes an *unbound room region*, and clears `FloorPlan.space_id` on any floor that referenced it.
- Deleting a `Fixture` removes its `TARGETS` edges and unbinds (but keeps) its region, which becomes an *unbound component region*.

### 2.2 `TARGETS` Edge (`Deliverable → Fixture`, `N:N`)

- Meaning: *"this physical outcome installs, replaces, repairs, or modifies this fixture."*
- **Never propagates blocking** and is excluded from `G_prec`.
- A `Deliverable` targeting a `Fixture` gains **derived** spatial context from `fixture.space_id`; views display it as a read-only chip without duplicating `IN_SPACE` (consistent with `docs/domain-model.md` §6.6).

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
  readonly confidence?: number;                   // [0, 1], absent for user-drawn regions
  readonly status: RegionStatus;
  readonly needs_review?: boolean;                // set by plan replacement (§5.4)
  readonly bound_entity_id?: EntityId;            // Space (room) or Fixture (component)
}
```

### 2.4 Region Invariants (validated by `validateGraph`)
1. `polygon.length >= 3`; every coordinate is a finite number in `[0, 1]`; polygon is simple and has non-zero area (`> 1e-6`).
2. `kind === "room"` ⇒ `bound_entity_id` (when set) references a `Space`; `kind === "component"` ⇒ references a `Fixture`.
3. A `Space` is bound by **at most one room region per floor**; a `Fixture` is bound by **at most one component region overall**.
4. `confidence`, when present, is in `[0, 1]`.
5. `status === "suggested"` regions never contribute to rollups or focus visuals for linked work until confirmed (they render only in their own review styling, §6.5).
6. A bound component region's `Fixture.space_id` must equal the `Space` bound to the room region containing the component's centroid **when such a room region exists**; otherwise validation emits a non-blocking `FIXTURE_ROOM_MISMATCH` review warning (never an error, so imports never fail on imperfect geometry).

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
- **Room auto-binding:** a room region binds to an existing `Space` whose title matches the label case-/accent-insensitively and uniquely; otherwise it stays unbound and the preview offers *Bind to existing Space* / *Create Space*.
- **Component binding:** confirmed component regions create a `Fixture` (title = label, kind, `space_id` from `resolveFixtureSpace`, §2.5). A confirmed component whose resolution returns `needs_space` is downgraded to `suggested` with reason *"Pick a room"* so the import never creates a `Fixture` without a `Space`. Suggested component regions create no `Fixture` until confirmed.
- The preview screen lists counts (*"9 rooms · 4 need review · 23 components"*) and requires explicit **Import**; commit is a single atomic graph mutation.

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
1. User picks an image (PNG/JPEG/WebP ≤ 15 MB) or a single-page PDF (rasterized client-side to the longest side `<= 4096px`; multi-page PDFs prompt for a page).
2. Optionally picks a `blueprint_import.v1` file; without it the floor starts with zero regions (manual drawing via Edit mode).
3. Image bytes go to `BlueprintMediaStore`; the graph receives `FloorPlan.media`.

### 5.2 Floor Switcher
Ordered by `FloorPlan.order`; rename, reorder, and delete (delete removes its regions and media after confirmation; bound `Space`s/`Fixture`s are kept).

### 5.3 One Current Plan per Floor
Each floor references exactly one current image. Replacing it overwrites `media` and sets `replaced_at`.

### 5.4 Replacing a Plan Image
- All regions are **kept** (normalized coordinates).
- If the new image's aspect ratio differs by more than 2%, every region on the floor is flagged `needs_review`; otherwise only regions whose bounding box extends outside `[0, 1]` after optional alignment are flagged (alignment is out of scope in Phase 1, so this set is empty unless aspect ratio changes).
- The map shows a dismissible review banner (*"Plan replaced — review 12 regions"*) that opens the review queue (§6.5).

---

## 6. Interaction Rules (`src/ui/blueprint/`)

### 6.1 Modes & Layers
- **Explore mode** (default): select, focus, link.
- **Edit regions mode**: no focus veil; region handles and drawing tools visible.
- **Layers menu** (persisted per device): `Rooms`, `Components`, `Priority tint`, `Open-work badges` (all on by default).

### 6.2 Overview
- Rooms are tinted by `highest_priority` of open items using priority tokens (`P0`–`P3`); rooms with no open work stay neutral.
- Each room with open work shows a badge `N` (open count) plus a blocked marker when `blocked > 0`.
- **Small-room labels** are hidden until their on-screen polygon bounding box is at least `56×24px`; badges remain visible at every zoom level.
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
1. Header: room label, bound `Space` chip (or *Bind to Space*), stats `Actionable · Blocked · Waiting`.
2. **Items here** (direct `IN_SPACE`) and **Via deliverables** (tasks fulfilling deliverables in this space), each row with status pill and priority.
3. **Components** list (tap = focus component).
4. Actions: **Link existing** (relationship picker creating `IN_SPACE`), **New** (Quick Capture prefilled with this `Space`).

For a **component**: `Fixture` title/kind, parent room, **Targeted by** deliverables (with their fulfilling tasks), actions **Link deliverable** (creates `TARGETS`) and **New deliverable**. Unbound component regions show **Create fixture**.

Every entity row opens `EntityInspectionDrawer` (existing contract).

### 6.5 Detection Review
- `suggested` regions render with a dashed outline and a *Suggested* tag; they are excluded from rollups (§2.4 rule 5).
- Selecting one shows **Confirm**, **Reject** (deletes the region), and **Edit** (enters Edit mode on it). Confirming a component creates its `Fixture`; when `resolveFixtureSpace` returns `needs_space`, **Confirm** first opens a `Space` picker and only creates the `Fixture` after a choice. **Accept all** skips such regions and reports them (*"3 need a room"*).
- A review chip (*"4 to review"*) opens a sequential queue (next/previous) covering `suggested` and `needs_review` regions; **Accept all** confirms every remaining suggestion after a confirmation dialog stating the count.

### 6.6 Link on Map
1. From a `Task`/`Deliverable` row (region panel, "Not on the map yet" list, or Entity Detail **Link on map**), the user enters **pick mode**: a banner names the item; regions highlight on hover.
2. Tapping a region creates the edge by these rules:
   | Picked item | Tapped region | Result |
   | :--- | :--- | :--- |
   | `Deliverable` | Room | `IN_SPACE` to the bound `Space` |
   | `Deliverable` | Component | `TARGETS` to the `Fixture` |
   | `Task` | Room | `IN_SPACE` to the bound `Space` |
   | `Task` | Component **with** targeting deliverable(s) | `FULFILLS` that deliverable (picker if several) |
   | `Task` | Component **without** targeting deliverable | `IN_SPACE` to the component's room **plus** inline warning *"Tasks link to fixtures through a deliverable — linked to <Room> instead"* with **Create deliverable** shortcut |
3. Unbound or `suggested` regions cannot be picked (explained inline). Existing edges are no-ops with a notice. Every link shows the standard undo notice.
4. `Esc` / **Cancel** exits pick mode without changes.

### 6.7 "Not on the map yet"
A list (desktop panel tab / mobile sheet segment) of `getUnmappedOpenItems`, sorted by effective priority then title, each row offering **Link on map**.

### 6.8 Edit Regions Mode
- Drag corner handles to reshape; drag the body to move; geometry clamped to `[0, 1]`.
- **Draw room** / **Draw component**: click/tap vertices; finish by clicking the first vertex or pressing `Enter`; `Esc` cancels; fewer than 3 vertices or invalid polygons are rejected inline.
- New component regions auto-assign their `Fixture.space_id` via `resolveFixtureSpace` (§2.5); on `needs_space` the drawing flow ends in a `Space` picker; the user can always override.
- Rename, change kind, bind/unbind entity, delete region. Every geometry edit is a single undoable mutation committed on pointer-up (no per-pixel persistence).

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
   - Import validates every hash; a missing or mismatching media entry imports the graph but marks the floor *Image missing* with a re-upload CTA.
   - Relationship to `#14`: the planned `.zip` full backup (`docs/domain-model.md` §8.1) may later carry the same media as binary files; when it lands, the `.zip` format becomes the recommended full backup and the JSON `media` section stays supported for import compatibility.
4. **Orphan cleanup:** media without a referencing `FloorPlan` is deleted after successful commit of the mutation that orphaned it.
5. **Client-side sync (`#15`):** `FloorPlan`, `Region`, and `Fixture` records sync as graph data; the `media` section and `Blob`s are **never** written to the Firestore graph document (keeps `MAX_CLOUD_SYNC_BYTES` budget). Until Phase 2, another device receiving a `FloorPlan` without local media shows *Image not on this device* with import/re-upload CTA.

---

## 8. UI & Visual Invariants

- **Tokens & Themes:** New tokens in `src/ui/styles/tokens.css` (`:root` + dark media query): `--color-map-plan-filter` (dark-theme plan inversion/dim), `--color-map-wash`, `--color-map-focus-ring`, `--color-map-suggested`, `--color-map-region-stroke`, `--color-map-badge-bg`, `--color-map-badge-fg`; priority tint reuses existing priority tokens at a token-defined alpha (`--map-tint-alpha`). Zero hardcoded colors; plan imagery in dark mode is dimmed via the token filter so contrast with overlays holds. Badges and labels meet WCAG AA against both the plan and the wash.
- **Elevation & Fixed Chrome:** The map canvas is in-flow (no fixed positioning). Map toolbar and floor switcher are `position: sticky` at `--z-sticky`. Mobile region panel is a bottom sheet at `--z-sheet` anchored above `AppShell.bottomNav` using `--mobile-bottom-clearance` and never covering `AppShell.fab`; pick-mode banner at `--z-toast` with the same clearance; review confirmation and import preview dialogs at `--z-modal`; Layers menu at `--z-dropdown`. Desktop side panel is in-flow.
- **Responsive Geometry & Stress States:** At `360×800`, toolbar controls (floor switcher, mode toggle, Layers, review chip, Overview) fit in one row with overflow menu, zero horizontal scroll; bottom sheet has a collapsed peek height `<= 40%` of viewport so the focused region remains visible above it (camera fit accounts for sheet height); long room labels truncate with ellipsis; badge `99+` cap.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):** Add `blueprint-map-overview`, `blueprint-map-room-focus`, `blueprint-map-component-focus`, `blueprint-map-link-pick-mode`, `blueprint-map-review-queue`, and `blueprint-map-edit-mode`, each loading a synthetic Sample Household extended with a synthetic floor plan, regions, and fixtures, in `light`/`dark` × `mobile`/`desktop`.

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

- **Domain (Vitest, ≥ 90%):** region invariants (§2.4), geometry helpers (degenerate, concave, self-intersecting polygons), centroid room assignment ties, rollups (direct vs. via deliverables, dedupe, suggested exclusion), `getEntityRegions` via `FULFILLS`, link rules table (§6.6) as a pure `resolveMapLink(graph, itemId, regionId)` function, `validateBlueprintImport` error matrix, thresholds, `v1 → v2` migration, delete guards.
- **Storage:** media store round-trip and hash verification, export/import with and without `media`, missing media degradation, orphan cleanup.
- **UI (RTL):** panel content, pick-mode flows, review queue, edit-mode commit-on-pointer-up, keyboard navigation, region list alternative.
- **E2E (Playwright):** audit scenarios (§8), fly-to focus visibility (selected region inside viewport and above bottom sheet on mobile), import flow with a synthetic plan fixture, performance probe (§6.9).

---

## 11. Acceptance Criteria

1. **AC-1 (Schema & Migration):** Loading a v1 snapshot migrates to v2 with empty `fixtures`, `targets`, `floor_plans`, `regions`; re-running is a no-op; invalid region geometry is rejected with structured issues.
2. **AC-2 (Fixture Semantics):** A `Fixture` has exactly one `Space`, no status, never blocks, survives completion/cancellation of targeting deliverables, and blocks `Space` deletion with `SPACE_HAS_FIXTURES`.
3. **AC-3 (Import Validation):** `validateBlueprintImport` accepts the synthetic sample, rejects unknown format/version/keys, duplicate keys, out-of-range or degenerate polygons, and reports all issues at once; nothing persists on failure.
4. **AC-4 (Thresholds & Binding):** Regions at/above threshold import `confirmed`, below as `suggested`; rooms auto-bind on unique case-/accent-insensitive title match; confirmed components create `Fixture`s in the `Space` returned by `resolveFixtureSpace`, and components resolving to `needs_space` import as `suggested` (never creating a `Fixture` without a `Space`).
5. **AC-5 (Overview):** Rooms show priority tint and open/blocked badges from `getRegionRollup`; suggested regions never contribute; small-room labels hide below `56×24px` on screen while badges stay.
6. **AC-6 (Room Focus):** Selecting a room flies to it, blurs and washes everything outside, shows only its components, and opens the panel with direct and via-deliverable items.
7. **AC-7 (Component Focus):** Selecting a component washes the outside without blur, pulses its outline, pins its label, dashes its parent room, and lists targeting deliverables with their tasks.
8. **AC-8 (Item Focus):** Selecting a task/deliverable highlights every mapped region on the floor (including regions inherited via `FULFILLS`) and shows per-floor counts for other floors.
9. **AC-9 (Link on Map):** All five rows of the §6.6 table produce exactly the specified edge (or warning + fallback), with undo; unbound/suggested regions are not pickable.
10. **AC-10 (Not on the Map Yet):** The list equals `getUnmappedOpenItems` and items disappear from it immediately after linking.
11. **AC-11 (Detection Review):** Confirm/Reject/Edit and Accept all behave per §6.5, including `Fixture` creation on component confirmation, the `Space` picker for `needs_space` components, and **Accept all** skipping and reporting them.
12. **AC-12 (Edit Mode):** Drawing, reshaping, moving, renaming, retyping, binding, and deleting regions work with mouse, touch, and keyboard finish/cancel, each committed as one undoable mutation.
13. **AC-13 (Plan Replacement):** Replacing an image keeps all regions; aspect-ratio change > 2% flags all floor regions `needs_review` and shows the review banner.
14. **AC-14 (Storage & Backup):** Plan images persist as `Blob`s outside the graph; JSON export includes a hash-verified optional `media` section (v2 envelope allowlist) with size warning/limit; import without media degrades to *Image missing*; sync never writes media into the Firestore graph document.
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

- `docs/specs/domain-engine.md` — `CasaOpsGraph` v2 types, validation codes (`SPACE_HAS_FIXTURES`, `FIXTURE_ROOM_MISMATCH`), derived queries (§2.5).
- `docs/specs/local-storage-and-backup.md` — `SCHEMA_VERSION = 2`, migration, `media` object store, and the v2 envelope allowlist accepting the optional top-level `media` key (§7.3).
- `docs/specs/client-side-sync.md` — entity map diffing includes `fixtures`; media exclusion restated.
- `docs/ux-views.md` / `docs/specs/entity-explorer-ui.md` — `List | Map` toggle, `TARGETS` UI intent row (*"Fixtures this delivers"*), Fixture section in `Space` Detail. `Fixture` is **not** a seventh Explore perspective in Phase 1; it is reachable from `Space` Detail, the map, and Quick Search.
