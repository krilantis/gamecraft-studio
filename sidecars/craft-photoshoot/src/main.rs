#![forbid(unsafe_code)]
//! GameCraft Studio — Optional Post-Installed Headless CPU PBR 3D -> 2D Photoshoot Sidecar.
//!
//! Powered by `storytold/craft-libs` (`craft-mesh`, `craft-raster3d`, `craft-png`, MIT OR Apache-2.0).
//! Reads STL, OBJ, PLY, glTF/GLB, 3MF, FBX, or DAE and renders studio-lit supersampled
//! transparent-background RGBA PNG turntable frames without needing a GPU or browser.
//!
//! Build on user's machine into `.gamecraft-tools/bin/gamecraft-photoshoot`:
//!   npm run install-suite -- --build-photoshoot

use std::env;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use craft_mesh::{Limits as MeshLimits, Scene as MeshScene, no_external};
use craft_png::{Layout, write_8bit};
use craft_raster3d::{Light, Limits as RenderLimits, Material, Scene as RenderScene, Vertex, try_encode, try_render_cpu};

struct Config {
    input: PathBuf,
    out_dir: PathBuf,
    angles: u32,
    width: u32,
    height: u32,
    pitch_deg: f32,
}

fn parse_args() -> Result<Config, String> {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut input: Option<PathBuf> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut angles: u32 = 8;
    let mut width: u32 = 256;
    let mut height: u32 = 256;
    let mut pitch_deg: f32 = 22.0;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--input" if i + 1 < args.len() => { i += 1; input = Some(PathBuf::from(&args[i])); }
            "--out-dir" if i + 1 < args.len() => { i += 1; out_dir = Some(PathBuf::from(&args[i])); }
            "--angles" if i + 1 < args.len() => { i += 1; angles = args[i].parse().unwrap_or(8).clamp(1, 36); }
            "--width" if i + 1 < args.len() => { i += 1; width = args[i].parse().unwrap_or(256).clamp(32, 1024); }
            "--height" if i + 1 < args.len() => { i += 1; height = args[i].parse().unwrap_or(256).clamp(32, 1024); }
            "--pitch" if i + 1 < args.len() => { i += 1; pitch_deg = args[i].parse().unwrap_or(22.0).clamp(-85.0, 85.0); }
            other => return Err(format!("Unknown argument: {other}")),
        }
        i += 1;
    }

    Ok(Config {
        input: input.ok_or("Missing --input <model>")?,
        out_dir: out_dir.ok_or("Missing --out-dir <dir>")?,
        angles,
        width,
        height,
        pitch_deg,
    })
}

fn load_mesh(path: &Path) -> Result<MeshScene, String> {
    let bytes = fs::read(path).map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
    let limits = MeshLimits::default();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "stl" => craft_mesh::stl::read(&bytes, &limits).map_err(|e| format!("STL read: {e}")),
        "obj" => craft_mesh::obj::read(&bytes, &limits, no_external).map_err(|e| format!("OBJ read: {e}")),
        "ply" => craft_mesh::ply::read(&bytes, &limits).map_err(|e| format!("PLY read: {e}")),
        "glb" | "gltf" => craft_mesh::gltf::read(&bytes, &limits, no_external).map_err(|e| format!("glTF read: {e}")),
        "3mf" => craft_mesh::threemf::read(&bytes, &limits).map_err(|e| format!("3MF read: {e}")),
        "fbx" => craft_mesh::fbx::read(&bytes, &limits).map_err(|e| format!("FBX read: {e}")),
        "dae" => craft_mesh::dae::read(&bytes, &limits).map_err(|e| format!("DAE read: {e}")),
        _ => Err(format!("Unsupported 3D mesh extension: .{ext}")),
    }
}

fn normalize_unit_vec(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-6 { [v[0] / len, v[1] / len, v[2] / len] } else { [0.0, 1.0, 0.0] }
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn mul4(a: [[f32; 4]; 4], b: [[f32; 4]; 4]) -> [[f32; 4]; 4] {
    let mut out = [[0.0f32; 4]; 4];
    for r in 0..4 {
        for c in 0..4 {
            out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c];
        }
    }
    out
}

fn build_camera(eye: [f32; 3], target: [f32; 3], aspect: f32) -> ([[f32; 4]; 4], [[f32; 4]; 4], [f32; 3]) {
    // Forward (+Z in camera space for craft-raster3d)
    let fwd = normalize_unit_vec([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    let right = normalize_unit_vec(cross([0.0, 1.0, 0.0], fwd));
    let up = cross(fwd, right);
    let view = [
        [right[0], right[1], right[2], -dot(right, eye)],
        [-up[0], -up[1], -up[2], dot(up, eye)],
        [fwd[0], fwd[1], fwd[2], -dot(fwd, eye)],
        [0.0, 0.0, 0.0, 1.0],
    ];
    let near = 0.05f32;
    let f = 1.0 / (22.0f32.to_radians()).tan();
    // Reversed-Z projection: ndc z = near / cam_z
    let proj = [
        [f / aspect.max(0.1), 0.0, 0.0, 0.0],
        [0.0, f, 0.0, 0.0],
        [0.0, 0.0, 0.0, near],
        [0.0, 0.0, 1.0, 0.0],
    ];
    (mul4(proj, view), view, fwd)
}

fn run() -> Result<(), String> {
    let cfg = parse_args()?;
    let scene_in = load_mesh(&cfg.input)?;
    fs::create_dir_all(&cfg.out_dir).map_err(|e| format!("mkdir failed: {e}"))?;

    let mut raw_verts: Vec<Vertex> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut min_p = [f32::INFINITY; 3];
    let mut max_p = [f32::NEG_INFINITY; 3];

    for mesh in &scene_in.meshes {
        let u = mesh.unified();
        let base_idx = raw_verts.len() as u32;
        for (i, pos) in u.positions.iter().enumerate() {
            let p = [pos[0] as f32, pos[1] as f32, pos[2] as f32];
            for k in 0..3 {
                min_p[k] = min_p[k].min(p[k]);
                max_p[k] = max_p[k].max(p[k]);
            }
            let n = u.normals.get(i).map(|v| [v[0] as f32, v[1] as f32, v[2] as f32]).unwrap_or([0.0, 1.0, 0.0]);
            let uv = u.uvs.get(i).copied().unwrap_or([0.0, 0.0]);
            raw_verts.push(Vertex { pos: p, normal: normalize_unit_vec(n), uv, tangent: [1.0, 0.0, 0.0, 1.0], material: 0 });
        }
        for idx in &u.indices {
            indices.push(base_idx + *idx);
        }
    }
    if indices.len() < 3 {
        return Err("Loaded 3D model has zero triangles".to_string());
    }

    // Center & scale model into unit radius
    let center = [(min_p[0] + max_p[0]) * 0.5, (min_p[1] + max_p[1]) * 0.5, (min_p[2] + max_p[2]) * 0.5];
    let span = [max_p[0] - min_p[0], max_p[1] - min_p[1], max_p[2] - min_p[2]];
    let radius = (span[0] * span[0] + span[1] * span[1] + span[2] * span[2]).sqrt().max(1e-5) * 0.5;
    for v in &mut raw_verts {
        v.pos = [(v.pos[0] - center[0]) / radius, (v.pos[1] - center[1]) / radius, (v.pos[2] - center[2]) / radius];
    }

    let mut materials: Vec<Material> = scene_in
        .materials
        .iter()
        .map(|m| Material {
            base: m.base_color,
            metallic: m.metallic.clamp(0.0, 1.0),
            roughness: m.roughness.clamp(0.04, 1.0),
            emissive: m.emissive,
            double_sided: true,
            ..Material::default()
        })
        .collect();
    if materials.is_empty() {
        materials.push(Material {
            base: [0.16, 0.68, 0.45, 1.0],
            metallic: 0.15,
            roughness: 0.42,
            double_sided: true,
            ..Material::default()
        });
    }
    let key_light = Light {
        kind: 0,
        pos: [0.0; 3],
        dir: normalize_unit_vec([-0.45, -0.75, -0.48]),
        color: [2.4, 2.35, 2.25],
        cos_inner: 1.0,
        cos_outer: 1.0,
        falloff: 0,
        radius: 0.0,
        falloff_distance: 0.0,
        shadow: -1,
        shadow_darkness: 0.0,
        shadow_diffusion: 0.0,
    };
    let rim_light = Light {
        kind: 0,
        pos: [0.0; 3],
        dir: normalize_unit_vec([0.6, -0.3, 0.74]),
        color: [0.45, 0.9, 1.35],
        cos_inner: 1.0,
        cos_outer: 1.0,
        falloff: 0,
        radius: 0.0,
        falloff_distance: 0.0,
        shadow: -1,
        shadow_darkness: 0.0,
        shadow_diffusion: 0.0,
    };

    let ssaa = 2u32;
    let dist = 3.1f32;
    let pitch = cfg.pitch_deg.to_radians();
    let aspect = (cfg.width as f32) / (cfg.height as f32);
    let render_limits = RenderLimits::default();

    for i in 0..cfg.angles {
        let yaw = ((i as f32) / (cfg.angles as f32)) * std::f32::consts::TAU;
        let eye = [dist * pitch.cos() * yaw.sin(), dist * pitch.sin(), dist * pitch.cos() * yaw.cos()];
        let (clip, view, cam_fwd) = build_camera(eye, [0.0, 0.0, 0.0], aspect);

        let scene = RenderScene {
            width: cfg.width * ssaa,
            height: cfg.height * ssaa,
            ssaa,
            clip,
            view,
            eye,
            cam_fwd,
            ortho: false,
            vertices: raw_verts.clone(),
            indices: indices.clone(),
            opaque_count: indices.len() as u32,
            materials: materials.clone(),
            lights: vec![key_light, rim_light],
            ambient: [0.14, 0.18, 0.16],
            ..RenderScene::default()
        };

        let (mut img, _depth) = try_render_cpu(&scene, &render_limits).map_err(|e| format!("render angle {i}: {e:?}"))?;
        try_encode(&mut img).map_err(|e| format!("sRGB encode angle {i}: {e:?}"))?;

        let mut bytes = Vec::with_capacity((cfg.width * cfg.height * 4) as usize);
        for px in &img.pixels {
            for c in px {
                bytes.push((c.clamp(0.0, 1.0) * 255.0).round() as u8);
            }
        }
        let out_path = cfg.out_dir.join(format!("{:04}.png", i + 1));
        let file = File::create(&out_path).map_err(|e| format!("create {}: {e}", out_path.display()))?;
        write_8bit(BufWriter::new(file), cfg.width, cfg.height, Layout::Rgba, &bytes)
            .map_err(|e| format!("write png: {e}"))?;
    }

    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("gamecraft-photoshoot error: {msg}");
            ExitCode::FAILURE
        }
    }
}
