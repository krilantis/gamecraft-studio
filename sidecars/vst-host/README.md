# vst-host sidecar (headless VST3 rendering)

`vst_host.py` is called by `server/vst-host.mjs` (actions `vst_list`, `vst_scan`,
`vst_render`). It reads one JSON request on stdin and prints one JSON line.
It loads VST3 plugins with **no GUI** via Spotify's
[Pedalboard](https://github.com/spotify/pedalboard) (GPL-3; internal tool use),
renders notes / a `.mid` through an instrument, or runs a project `.wav`
through an effect, and writes a 16-bit PCM WAV into the project artifacts folder.

## Layout (default: sibling of the app folder)

```
../vst-sidecar/
  venv/        python3 -m venv venv && venv/bin/pip install --require-hashes -r /path/to/studio/sidecars/vst-host/requirements.lock
  plugins/     *.vst3 bundles (admin-controlled; e.g. "Surge XT.vst3")
  home/        HOME for the sidecar process (plugins write their user data here)
```

Override with `createServer({ vstSidecarDir, vstPython, vstPluginsDir, vstHomeDir })`
or env `GAMECRAFT_VST_SIDECAR_DIR`, `GAMECRAFT_VST_PYTHON`, `GAMECRAFT_VST_PLUGINS_DIR`.

## Surge XT (first plugin)

Official release `surge-xt-linux-<ver>-pluginsonly.tar.gz` from
https://github.com/surge-synthesizer/releases-xt/releases, verified against that
release's `md5sum.txt`, extracted into `plugins/` (no system install, no sudo).
Voices `bass`, `pad`, `lead`, `pluck` are parameter settings applied on Surge's
own init patch; no factory or third-party patch files are loaded.

## Roles

- `vst_list` — everyone (reads the folder; loads no plugin code)
- `vst_render` — admin (plugin chosen by id from the plugins folder only)
- `vst_scan` — admin (loads every bundle)

Missing venv / Pedalboard / plugin -> HTTP 503 `NOT_RUN: ...`; no WAV is faked.

## More plugins: catalog + installer (branch `vst-plugins`)

`plugin-catalog.json` lists every plugin the studio knows: name, version,
official download URL, archive sha256 (and where that hash came from),
licence, kind (synth/fx), stereo/mono, notes, `ship_ok` and `status`.

**No plugin binary is ever in this repo or a release zip.** `ship_ok: true`
only means the studio may offer the plugin as a post-install download from
its official URL, verified by sha256. GPL/LGPL plugins are internal tools;
rendered WAVs are the user's.

| status | meaning |
|---|---|
| `enabled` | default install set (Surge XT, Dexed, Odin 2, Dragonfly Hall/Plate, CHOWTapeModel, ChowCentaur, Airwindows Consolidated) |
| `lab` | installed only with `--lab`; used to test host features (LSP multi-plugin bundle, mono ZamComp/ZamEQ2, hot ChowKick) |
| `user_install` | proprietary freeware (TAL-NoiseMaker, TAL-Reverb-4): the user installs it with `--accept-vendor-terms`; never redistributed |
| `held` | disabled (OB-Xd: licence conflict). The installer refuses it and `vst_render` returns 403 `HELD:` even if the bundle is present |

```
python3 sidecars/vst-host/install_plugins.py --list
python3 sidecars/vst-host/install_plugins.py all            # enabled set -> ../vst-sidecar/plugins
python3 sidecars/vst-host/install_plugins.py Dexed Odin2
python3 sidecars/vst-host/install_plugins.py --lab --dest ../vst-sidecar/plugins-lab lsp-plugins ZamComp ZamEQ2 ChowKick
```

Standard library only. It downloads to `../vst-sidecar/downloads/`, checks the
sha256 (a mismatch deletes the file and installs nothing), extracts only the
named `.vst3` bundle (zip / tar / `.deb` via `dpkg-deb --fsys-tarfile` / 7z via
`7zz`), and writes `.gamecraft-installed.json` with md5/sha256 of each `.so`.
It never runs sudo or apt: a missing `dpkg-deb` or 7-Zip prints the command
to run and exits 4. Destinations inside the repo are refused.

## Render options added on `vst-plugins`

- `pluginName` (alias `plugin_name`): pick one plugin inside a multi-plugin
  bundle (LSP has 198). A bundle with several plugins and no name is refused
  with the first names listed, unless the catalog gives a `default_plugin_name`.
  `vst_scan` lists sub-plugins of such bundles instead of loading them.
- `channelMode`: `auto` (default) tries stereo and, if the plugin's main bus is
  mono (ZamComp, ZamEQ2), processes each channel separately; `per_channel` and
  `downmix` force a mode. Mono-output instruments are duplicated to stereo.
- `clipGuard`: the float render is checked before the 16-bit write.
  `normalize` (default) scales a render whose peak is over full scale to
  -1 dBFS; `warn` keeps the old hard-clip but reports it; `fail` writes no WAV.
  The result carries `clipGuard` (raw peak, action, gain) and `warnings`.
