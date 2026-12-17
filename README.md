# SplitCraft STL — Model Slicer & Dovetail Joint Builder

A 100% client-side 3D CAD utility built for **TinkerCAD** and 3D printing users who need to split oversized `.stl` models into printable pieces and automatically add interlocking **Dovetails**, **Alignment Pegs**, or **Tenon / Biscuit Keys** with customizable blade kerf and printer fit clearance.

Built as a sibling app to [EdgeCraft STL](https://github.com/necrolingus/chamfer_edge) with the same studio Light/Dark UI and WebAssembly CSG engine.

## Features
- **100% Client-Side**: Runs completely in your browser using **Three.js** and **`manifold-3d`** WebAssembly CSG. No models are ever uploaded to a server.
- **Flexible Multi-Cut Slicing**:
  - Quick **X / Y / Z** cut presets plus interactive 3D **Move & Rotate** gizmo and exact numeric plane positioning/tilt.
  - **Per-Cut Targeting**: Slice the whole model or target an individual part for staggered T-junction joints.
  - **Printer Build Volume & Auto-Grid**: Visualize your printer bed (`180³`, `220×220×250`, `256³`, or custom) and auto-generate grid cuts so every piece fits.
- **Blade Thickness (Saw Kerf)**:
  - Set blade thickness from `0.00 mm` up to any user-configured maximum (`mm`).
  - Choose between **Flush Seat** (halves meet tightly) or **Bridge Gap** (preserves overall assembled outer dimensions).
- **Interlocking Connector Types**:
  - **Dovetail** (Through or Blind/Stopped, adjustable width, depth, flare angle, slide angle, and male/female flip — automatically trimmed to the model's outer profile).
  - **Separate Dowel / Alignment Pegs** (Cylinder, Hexagon, or Teardrop sockets on both halves + printable pegs plate).
  - **Integrated Pegs / Pins** (Cylinder, Hexagon, or Teardrop pins on one side, sockets on the other).
  - **Rectangular Tenon / Biscuit Key** (Integrated Tab or Separate Biscuit).
  - **Plain Flat Cut** option per cut.
- **Smart Auto-Layout & Manual Placement**: Automatically places connectors inside the cut cross-section, or switch to **Manual** to click/drag markers directly on the cut face.
- **3D Printer Fit Clearance**: Enable tolerance with quick FDM presets plus an **Advanced Fit** drawer for separate Wall (XY) clearance, Depth (Z) clearance, and Lead-in Chamfer.
- **Inspection & Export**: Exploded View slider, part color coding, hide/isolate controls, and one-click **Export All (ZIP)** or individual Binary STL downloads with `Keep Original`, `Drop to Z=0`, or `Lay Flat on Cut Face` orientation.

## Running Locally
Because SplitCraft STL uses modular ES imports, serve the folder with any static HTTP server:

```bash
# Using Python
python -m http.server 8080

# Or using Node.js
npx serve .
```

Then open `http://localhost:8080` in your browser.

## License & Third-Party Credits
This project is licensed under the **MIT License** — see [LICENSE](./LICENSE) for details.

It uses the following open-source libraries (see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)):
- **[Three.js](https://threejs.org/)** (`v0.169.0`) — MIT License
- **[Manifold-3D](https://github.com/elalish/manifold)** (`v3.0.0`) — Apache License 2.0

