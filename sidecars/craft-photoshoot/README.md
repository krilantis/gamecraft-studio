# GameCraft Photoshoot Sidecar (`storytold/craft-libs`)

Optional post-installed CPU PBR 3D → 2D turntable photoshoot binary for GameCraft Studio.

- **Never required to run GameCraft Studio** (Studio includes a zero-dependency Node 22 CPU rasterizer for `.stl`/`.obj` out of the box).
- **Zero `unsafe` Rust**, dual-licensed **`MIT OR Apache-2.0`**, powered by `storytold/craft-libs` (`craft-mesh`, `craft-raster3d`, `craft-png`).
- Adds headless CPU supersampled PBR turntable rendering for **STL, OBJ, PLY, glTF/GLB, 3MF, FBX, and DAE** without needing a GPU, Blender, or Chrome.

## Post-Install Build (User's Machine)

Requires Rust `1.95+`:

```bash
npm run install-suite -- --build-photoshoot
```

This compiles the sidecar locally and installs it into `.gamecraft-tools/bin/gamecraft-photoshoot`. Studio auto-detects it on startup and upgrades `photoshoot_render` automatically.
