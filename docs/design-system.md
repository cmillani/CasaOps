# CasaOps — Visual Design System & UI Invariants Contract

This document is the canonical visual design specification for **CasaOps** (`src/ui/`). It complements [docs/domain-model.md](./domain-model.md) (domain semantics) and [docs/ux-views.md](./ux-views.md) (information architecture and flows) by defining the machine-checkable visual tokens, theme parity rules, elevation/chrome architecture, and real-browser layout invariants that every human contributor and AI agent must satisfy.

---

## 1. Design Tokens Single Source of Truth

All visual tokens live exclusively in [`src/ui/styles/tokens.css`](../src/ui/styles/tokens.css).

### 1.1 Canonical Token Prefixes

| Prefix | Domain | Example |
| :--- | :--- | :--- |
| `--color-*` | Semantic canvas, surface, ink, border, accent, priority, status, graph, and blueprint map colors | `--color-bg`, `--color-surface`, `--color-ink`, `--color-status-overdue-ink`, `--color-map-focus-ring` |
| `--space-*` | Spacing scale (`--space-1` through `--space-8`) | `--space-3` (`0.75rem`) |
| `--radius-*` | Border radius scale (`--radius-sm`, `--radius-md`, `--radius-lg`) | `--radius-md` (`10px`) |
| `--shadow-*` | Elevation shadows (`--shadow-sm`, `--shadow-md`, `--shadow-lg`) | `--shadow-md` |
| `--font-*` | Typography stacks (`--font-sans`, `--font-mono`) | `--font-sans` |
| `--z-*` | Official z-index elevation layers (see Section 3) | `--z-bottom-nav`, `--z-toast`, `--z-modal` |
| Layout & map chrome tokens | Fixed shell geometry (`--nav-rail-width`, `--drawer-width`, `--bottom-nav-height`, `--header-height-mobile`, `--header-height-desktop`, `--touch-target-min`, `--mobile-bottom-clearance`) and blueprint tint opacity (`--map-tint-alpha`) | `--mobile-bottom-clearance`, `--map-tint-alpha` |

### 1.2 Hard CSS Token Rules (Enforced by `src/test/designSystemBoundary.test.ts`)

1. **Zero undefined CSS custom properties:** Every `var(--...)` referenced in `src/ui/**/*.css` must be defined in `src/ui/styles/tokens.css` (or listed in the explicit dynamic-inline allowlist, currently `--depth` for indented explorer trees). Never invent ad-hoc prefixes such as `--co-*`.
2. **Zero hardcoded literal colors outside `tokens.css`:** Never write literal `#hex`, `rgb(...)`, `rgba(...)`, `hsl(...)`, or `hsla(...)` color values in component CSS Modules (`src/ui/**/*.module.css`). Always consume a semantic `--color-*` token (or CSS keywords `transparent`, `currentColor`, `inherit`).
3. **Never mask missing tokens with light-mode hex fallbacks:** Avoid `var(--missing-token, #0f172a)` patterns—they silently break dark mode when a token name drifts.

---

## 2. Theme Parity & WCAG AA Contrast Invariants

CasaOps automatically honors the user's OS color scheme (`light` default in `:root` and `dark` in `@media (prefers-color-scheme: dark)`).

1. **Mandatory Light/Dark Parity:** Every `--color-*` custom property declared in `:root` **must** also be declared inside `@media (prefers-color-scheme: dark)` in `src/ui/styles/tokens.css`. Adding a new light-mode color without a dark-mode counterpart fails `src/test/designSystemBoundary.test.ts`.
2. **WCAG AA Contrast Floor (≥ 4.5:1):**
   - Primary text pairs (`--color-ink` on `--color-bg`, `--color-surface`, `--color-surface-subtle`, `--color-surface-elevated`) and muted text (`--color-ink-muted` on `--color-bg` and `--color-surface`) must achieve **≥ 4.5:1** contrast in **both** light and dark themes.
   - Accent button ink (`--color-accent-ink` on `--color-accent` and `--color-accent-strong`) and every semantic `*-bg` / `*-ink` pair (priority badges, status pills) must achieve **≥ 4.5:1** contrast in **both** light and dark themes.
   - Blueprint map tokens (`--color-map-plan-filter`, `--color-map-wash`, `--color-map-focus-ring`, `--color-map-suggested`, `--color-map-region-stroke`, `--color-map-badge-bg` / `--color-map-badge-fg`, `--color-map-placeholder-bg`, `--color-map-handle-bg` / `--color-map-handle-stroke`, and `--map-tint-alpha`) maintain light/dark parity and ≥ 4.5:1 badge/label contrast over both light plans and dark-inverted plans.
   - Contrast is verified both statically on token pairs (`src/test/designSystemBoundary.test.ts`) and dynamically on rendered views via `@axe-core/playwright` (`color-contrast` rule) in `e2e/ui-invariants.spec.ts`.

---

## 3. Elevation Scale (`--z-*`) & Fixed Chrome Ownership

### 3.1 Official `--z-*` Elevation Scale

All global stacking contexts in `src/ui/` must use the canonical `--z-*` tokens defined in `src/ui/styles/tokens.css`. Local stacking within an isolated component (`z-index: 0`, `1`, or `2` inside a local stacking context) is allowed; arbitrary global magic numbers are forbidden.

| Token | Value | Layer / Owning Components |
| :--- | :---: | :--- |
| `--z-sticky` | `20` | Sticky section headers, in-view graph canvas controls |
| `--z-header` | `30` | Sticky app top headers (`.headerDesktop`, `.headerMobile`) and explorer sticky toolbars |
| `--z-bottom-nav` | `40` | Mobile bottom navigation bar (`AppShell.bottomNav`) |
| `--z-fab` | `45` | Mobile floating action button (`AppShell.fab`) |
| `--z-dropdown` | `50` | Anchored popovers and header menus (`DataBackupMenu`, lineage pickers) |
| `--z-sheet` | `60` | Contextual filter sheets, quick contact sheets, quick search modal |
| `--z-drawer` | `75` | Entity inspection drawer, backup import modal |
| `--z-toast` | `80` | Non-modal transient feedback (`RefinementBar`, `PwaUpdateBanner`, room specs sheet, bulk-wire modal) |
| `--z-modal` | `90` | Layer 4 dialogs and full-screen overlays (`QuickCaptureDrawer`, `DiscoveryExpansionDrawer`, `ImpactConfirmDialogs`, `DeleteEntityDialog`, `EntityCreateModals`) |
| `--z-picker` | `100` | Layer 5 nested picker sheets rendered above Layer 4 overlays (`PrecedenceCandidatePicker`, nested capture pickers) |

### 3.2 Fixed Chrome & Overlay Slot Architecture

`AppShell` is the sole owner of the viewport perimeter (`header`, desktop `rail`, mobile `bottomNav`, and mobile `fab`).

1. **Mandatory `z-index` on `position: fixed`:** Every CSS rule declaring `position: fixed` must also declare an explicit `z-index` using a canonical `--z-*` token (or `1` only for a backdrop child inside an already layered fixed container).
2. **Mobile Bottom Chrome Clearance:** No non-modal fixed banner, toast, or floating bar (such as `PwaUpdateBanner` or `RefinementBar`) may anchor to `bottom: var(--space-*)` on mobile viewports (`< 768px`) where `AppShell.bottomNav` occupies the bottom edge. Such components must either:
   - Render inside an `AppShell`-managed overlay slot, **or**
   - Anchor above the bottom chrome using `bottom: var(--mobile-bottom-clearance)` (`calc(var(--bottom-nav-height) + env(safe-area-inset-bottom, 0px) + var(--space-3))`) with explicit `--z-toast` elevation and horizontal/vertical clearance from `AppShell.fab`.
3. **Zero Overlap Between Concurrent Fixed Overlays:** Any simultaneously visible fixed surfaces (for example, `PwaUpdateBanner` + `bottomNav` + `fab`) must have non-overlapping bounding boxes, and every interactive button inside them must remain fully inside the viewport and pass real-browser hit-testing.
4. **Error Notice Visibility in High-Elevation Overlays:** High-elevation full-screen overlays (such as `EntityInspectionDrawer` at `--z-drawer` or modals at `--z-modal`) that occlude `AppShell` must visibly surface global and local operational error notices (`errorNotice`) with dismiss controls rather than leaving them trapped behind the overlay.

---

## 4. Component Geometry & Layout Invariants

All UI views must uphold these deterministic geometric invariants at **mobile (`360×800`)** and **desktop (`1280×800`)** viewports with realistic populated data (not just empty states):

1. **Uniform Tab & Segmented Control Height:** All sibling `[role="tab"]` buttons inside a `[role="tablist"]` must share equal height (`|height_i - height_j| <= 1px`), even when narrow mobile viewports wrap one tab label onto multiple lines or display alert badges on some tabs and not others. Use `align-items: stretch` (Flexbox) or equal-height Grid tracks—never `align-items: center` on the tablist container.
2. **Zero Horizontal Overflow:** `document.documentElement.scrollWidth <= document.documentElement.clientWidth` across all primary views and segments.
3. **Interactive Non-Occlusion & Viewport Containment:** Every visible interactive control (`button`, `a[href]`, `[role="tab"]`) within the visible viewport must:
   - Have its entire bounding box inside `[0, innerWidth] × [0, innerHeight]` (no clipping behind browser edges or bottom chrome), and
   - Pass hit-testing (`document.elementFromPoint(cx, cy)` resolves to the control or one of its descendants—never an obscuring navigation bar, FAB, or unrelated overlay).
4. **Mobile Touch Targets:** Primary interactive buttons, tabs, and navigation items maintain at least `44px` height (`--touch-target-min`).
5. **Safe Text Truncation & Chip Width Budget (Zero Hard Clipping / Zero Sibling Overlap):**
   - Never combine `display: flex` or `display: inline-flex` with `text-overflow: ellipsis` on the same CSS rule (CSS ignores `text-overflow` on flex containers, causing mid-letter hard clipping). Instead, place `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` on the inner text `<span>` child, and expose the full text via `title` or tooltip.
   - Inside fixed-width card headers (such as `GraphNodeCard` `.nodeRowHeader`), sibling chips/pills must shrink or truncate gracefully within the card width budget and must have **zero bounding-box overlap**.
6. **Canonical Popover Light-Dismiss (`useDismissiblePopover`):**
   - Never hand-roll ad-hoc `document.addEventListener("mousedown", ...)` handlers inside individual views or scope outside-click refs to an entire filter toolbar row.
   - All desktop filter dropdowns and floating popovers must use the shared [`src/ui/hooks/useDismissiblePopover.ts`](../src/ui/hooks/useDismissiblePopover.ts) hook, which listens to `pointerdown` in the **capture phase** (`true`) so clicks inside canvas/pan-zoom surfaces (such as React Flow) or empty space in the same toolbar row always close the active popover cleanly, alongside `Escape`.
7. **Deterministic PWA Update Reload Lifecycle:**
   - When `PwaUpdateBanner` renders `needRefresh` (`"A new version of CasaOps is available."`), clicking `Later` dismisses the banner without reloading, while clicking `Reload` must deterministically activate the waiting service worker (`SKIP_WAITING`) and reload the page (listening to `navigator.serviceWorker` `controllerchange` with a safe reload fallback so `Reload` never silently no-ops).
8. **Mobile Soft-Keyboard Tap Preservation (`onPointerDown`):**
   - In drawers, modals, and nested candidate pickers containing search/filter inputs, candidate item selection buttons must intercept `onPointerDown` with `event.preventDefault()` to prevent virtual soft-keyboard dismissal and dynamic viewport geometry shifts (`100dvh` resize) between `touchstart` and `touchend`, ensuring tap/click events fire deterministically on mobile touchscreens.

---

## 5. Mandatory UI Spec & Verification Protocol

### 5.1 Required Section in Every UI Feature Spec (`docs/specs/<feature>.md`)

Every new or substantially updated specification under `docs/specs/` that creates or modifies UI under `src/ui/` **must** include a `## UI & Visual Invariants` section explicitly stating:

```markdown
## UI & Visual Invariants
- **Tokens & Themes:** Lists any new `--color-*` tokens added to `src/ui/styles/tokens.css` (both `:root` and dark media query) and confirms zero hardcoded colors.
- **Elevation & Fixed Chrome:** Lists every `position: fixed` / `sticky` surface, its `--z-*` token, and how it clears `AppShell` header, `bottomNav`, `fab`, and `safe-area-inset-bottom` on `360px` mobile.
- **Responsive Geometry & Stress States:** Identifies narrow-viewport (`360×800`) wrapping/badge states (e.g., segmented tabs, action bars, drawers) and guarantees uniform alignment and zero horizontal overflow.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):** Names the scenario ID(s) added or updated to cover this feature's populated state and overlays in `light` and `dark` themes.
```

### 5.2 Automated Real-Browser Audit Matrix (`e2e/ui-invariants.spec.ts`)

1. **Declarative Scenario Registry (`e2e/ui-audit-scenarios.ts`):** Every new primary view, segment, or fixed overlay must register a scenario in `UI_AUDIT_SCENARIOS` using synthetic populated stress data (such as the Sample Household fixture with overdue/conflict badges).
2. **Required Execution Matrix:** Every registered scenario runs in headless Chromium against the production preview build across:
   - Viewports: `mobile` (`360×800`) and `desktop` (`1280×800`)
   - Themes: `light` (`prefers-color-scheme: light`) and `dark` (`prefers-color-scheme: dark`)
   - Concurrent overlays: active `PwaUpdateBanner` mounted simultaneously with `AppShell.bottomNav` and `AppShell.fab`.
3. **Visual Evidence for `feature-validation-loop`:** Before `casaops-designer` signs off on any significant UI delivery, run:
   ```bash
   CAPTURE_EVIDENCE_DIR="<artifact_dir>/scratch/ui-evidence" npm run test:e2e
   ```
   and supply the generated PNG screenshots (`360×800` + `1280×800`, `light` + `dark`, populated data + overlays) to `casaops-designer` for visual inspection via `view_file`.
