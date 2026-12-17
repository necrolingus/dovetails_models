# SplitCraft STL — Requirements Specification

> **App Name**: SplitCraft STL — Model Slicer & Dovetail Joint Builder  
> **Tech Stack**: 100% Client-Side HTML5 / CSS3 / Modular ES Modules + Three.js (`v0.169.0`) + Manifold-3D WASM (`v3.0.0`)  
> **Visual Style**: Studio Light & Dark themes matching [EdgeCraft STL](https://github.com/necrolingus/chamfer_edge) (top toolbar + dual sidebars + center 3D viewport with HUD pills)

---

## 1. Core Purpose & User Problem
3D printing and TinkerCAD users frequently design or download STL models that exceed their printer's build volume. Manually splitting an STL and adding interlocking dovetails or alignment connectors in TinkerCAD is tedious and error-prone. **SplitCraft STL** lets users upload any STL (or try built-in oversized sample models), slice it with one or more cut planes, automatically or manually add 3D-printable interlocking joints with printer clearance, inspect the separated parts, and export ready-to-print binary STLs.

---

## 2. Model Input & Coordinate System
- **STL Upload**: Drag-and-drop or file picker supporting both **Binary** and **ASCII** `.stl` files.
- **Built-in Oversized Samples**: Four TinkerCAD-style watertight manifold sample models:
  - `Desk_Organizer_Tray_280mm.stl` (`280 × 110 × 35 mm`)
  - `Prop_Blade_320mm.stl` (`320 × 48 × 14 mm`)
  - `Wall_Mount_Bracket_260mm.stl` (`260 × 90 × 60 mm`)
  - `Modular_Cover_Plate_260x260.stl` (`260 × 260 × 18 mm`)
- **3D Printing Coordinate System**: Z-up (`+Z` vertical). Uploaded models are centered in X/Y at origin with `min Z = 0` on the virtual print bed.
- **Mesh Healing**: Unindexed STL vertices are welded with spatial quantization and checked for manifoldness before CSG slicing.

---

## 3. Slicing Planes & Multi-Cut Workflow
- **Axis-Aligned & Arbitrary Angles**:
  - Quick axis presets (`X`, `Y`, `Z` cut planes).
  - Arbitrary 3D tilt/rotation via interactive 3D `TransformControls` gizmo (`Move` / `Rotate` modes) plus exact numeric Position (`X`, `Y`, `Z` mm) and Rotation (`RX`, `RY`, `RZ` deg) inputs.
- **Interactive Cut List & Per-Cut Targeting**:
  - Users can add, toggle enable/disable, duplicate, reorder/select, and delete multiple cut planes.
  - Each cut defaults to targeting **Whole Model** (`all`), or can target a **specific already-sliced part** (enabling staggered T-junction cuts without slicing neighboring parts).
- **Printer Build Volume & Auto-Grid**:
  - Optional wireframe build-volume box with presets (`180×180×180`, `220×220×250`, `250×210×220`, `256×256×256`, `Custom`).
  - **Auto-Grid Cuts** button automatically calculates and generates X/Y/Z cuts so every resulting part fits inside the selected printer bed minus margin.
- **History**: Full **Undo / Redo** (`Ctrl+Z` / `Ctrl+Y`) and **Reset Cuts / Model**.

---

## 4. Blade Thickness (Kerf)
- **Range**: `0.00 mm` up to a **user-configurable maximum** (`maxBladeMm` input, e.g., `10 mm`, `25 mm`, `50 mm`, etc.).
- **Saw-Kerf Material Removal**: When `bladeThickness > 0`, a centered slab of thickness `T` (`[-T/2, +T/2]` along the cut normal) is removed from the model.
- **Connector Interaction Toggle**:
  - **Flush Seat** *(default)*: Connectors attach flush to each cut face so the printed halves meet tightly (overall assembled length shortens by `T`).
  - **Bridge Gap**: Connectors extend across the `T mm` kerf gap so overall outer assembled dimensions are preserved with a `T mm` reveal gap.

---

## 5. Connector Types (Per Cut)
1. **Dovetail Joint**:
   - Trapezoidal sliding lock wider inside the socket so parts resist pulling apart perpendicular to the cut.
   - Supports **Through Dovetail** *(default — spans full cross-section thickness for support-free sliding, cleanly clipped to the model's outer silhouette)* and **Blind / Stopped Dovetail** *(customizable blind length hidden from outer faces)*.
   - Customizable Width (`mm`), Depth (`mm`), Flare Angle (`deg`), Slide Direction (`deg` in cut plane), and Male/Female Side Flip.
2. **Separate Dowel / Alignment Pegs**:
   - Cuts matching sockets into **both** Side A and Side B, and generates separate printable alignment pegs so both main halves can lie flat on their cut faces.
   - Profiles: **Cylinder**, **Hexagon** (support-free horizontal print), and **Teardrop** (45° top peak for vertical holes without supports).
3. **Integrated Pegs / Pins**:
   - Male pins directly on Side A with matching sockets on Side B; supports Cylinder, Hexagon, and Teardrop profiles plus Side Flip.
4. **Rectangular Tenon / Biscuit Key**:
   - Chamfered rectangular tab & slot; toggleable between **Integrated Tab** and **Separate Biscuit**.
5. **None (Plain Flat Cut)**:
   - Leaves an individual cut flat with no connectors (blade kerf only).

---

## 6. Connector Placement (Smart Auto-Layout + Manual Override)
- **Smart Auto-Layout** *(default)*:
  - Extracts the exact 2D solid cross-section polygons at the cut plane.
  - Evenly distributes `Count` connectors inside valid solid material respecting Edge Margin and Shift Offset, recentering each connector within its local solid interval so connectors stay centered in thin walls/frames.
- **Fit Validation & Auto-Fit Feedback**:
  - Validates connector dimensions (e.g., dovetail flare width, peg diameter, tenon size, joint depth) against the local solid cross-section width and thickness.
  - Prevents oversized connectors from erasing thin walls; displays an inline error/warning banner with an **Auto-Fit Size** button when a smaller size fits, or explains why the cut face is too thin.
- **Manual Override**:
  - Clicking directly on the highlighted cut cross-section in 3D adds a connector at that `(u, v)` location (validating that it lies inside solid material).
  - Clicking/dragging an existing marker repositions or removes it; users can switch back or seed Manual positions from Auto-Layout.

---

## 7. Clearance / Tolerance Controls
- **Enable Toggle + Clearance Slider**: Master toggle (`Tolerance Enabled`) + uniform Clearance (`0.00` to `0.50+ mm`) with FDM quick presets (`0.00`, `0.15`, `0.20`, `0.30 mm`).
- **Direction of Tolerance**: Female sockets stay at exact nominal dimensions; male plugs/pegs shrink inward so they fit despite printer extrusion variances.
- **Collapsible Advanced Fit Drawer**:
  - Separate **Wall (XY) Clearance** (`mm`) — exact perpendicular wall offset on dovetail flanks and peg radii.
  - **Depth (Z) Clearance** (`mm`) — shortens male plug/peg length so tips don't bottom out.
  - **Lead-in Chamfer** (`mm`) — bevels male plug/peg tips for easy assembly start.

---

## 8. Viewport Inspection & Export
- **Inspection Controls**:
  - **Exploded View** slider separating parts along cut normals (and floating separate pegs in between).
  - Toggleable **Part Color Coding** (pastel palette per part) vs uniform CAD material.
  - **Parts List**: Shows each resulting part's name, dimensions (`X × Y × Z mm`), green `Fits Bed ✓` / red `Exceeds ⚠` badge, visibility toggle, Solo/Isolate toggle, and single-part STL download.
  - **Printable Connectors Plate**: Automatically arranges all separate pegs/biscuits flat on `Z = 0` in a dedicated exportable STL (`<name>_pegs.stl`).
- **Export**:
  - **Export All (ZIP)**: One-click pure-JS Binary STL ZIP containing `<name>_part_1.stl`, ..., plus `<name>_pegs.stl` when separate connectors are present.
  - **Export Orientation**: `Keep Original`, `Drop to Z = 0`, or `Lay Flat on Cut Face`.
