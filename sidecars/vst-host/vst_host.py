#!/usr/bin/env python3
"""GameCraft Studio VST3 host sidecar (headless).

Reads ONE JSON request on stdin, writes ONE JSON line on stdout.
Uses Spotify's Pedalboard (GPL-3, internal tool use) to load VST3 plugins
with no GUI, render MIDI notes / .mid files through an instrument, or run
an existing WAV through an effect.

Commands:
  {"cmd":"probe"}                                    -> pedalboard/numpy/mido versions
  {"cmd":"scan","pluginsDir":"..."}                  -> loads each *.vst3 and reports type
  {"cmd":"render", ...}                              -> see render() below
  {"cmd":"plugin_names","pluginPath":...,"pluginsDir":...} -> sub-plugin names in a bundle

Render extras (2026-12-01, vst-plugins branch):
  pluginName   pick one plugin inside a multi-plugin VST3 bundle (e.g. LSP)
  channelMode  auto | per_channel | downmix   (mono-only plugins on the stereo path)
  clipGuard    normalize (default) | warn | fail   (hot plugins, e.g. ChowKick)

Exit code 0 = ok:true; 2 = ok:false with {"code": "NOT_RUN"|"BAD_REQUEST"|"FAIL"}.
The Node side validates every path first; this file re-checks containment.
"""
import json
import math
import os
import re
import sys

MAX_DURATION_SEC = 60.0
MAX_NOTES = 4096
ALLOWED_RATES = (22050, 44100, 48000)
CHANNEL_MODES = ("auto", "per_channel", "downmix")
CLIP_GUARD_MODES = ("normalize", "warn", "fail")
CLIP_CEILING_DBFS = -1.0
MAX_PLUGIN_NAME = 120


def emit(obj, code=0):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def fail(code, msg):
    emit({"ok": False, "code": code, "error": msg}, 2)


def inside(child, root):
    child = os.path.realpath(child)
    root = os.path.realpath(root)
    return child == root or child.startswith(root + os.sep)


try:
    import numpy as np
    import pedalboard
    from pedalboard.io import AudioFile
except Exception as exc:  # pragma: no cover - environment dependent
    fail("NOT_RUN", f"pedalboard/numpy not importable in this Python ({exc.__class__.__name__}); create the vst-sidecar venv")


# ---------------------------------------------------------------- parameters
_UNIT_SCALE = {"ms": 1.0, "s": 1000.0}
_NUM_RE = re.compile(r"^\s*(-?inf|-?\d+(?:\.\d+)?)\s*([a-zA-Z%]*)")


def _label_number(label):
    m = _NUM_RE.match(str(label))
    if not m:
        return None
    raw, unit = m.group(1), m.group(2).lower()
    val = float("-inf") if raw == "-inf" else (float("inf") if raw == "inf" else float(raw))
    return val * _UNIT_SCALE.get(unit, 1.0)


def set_param(plugin, key, value):
    if key not in plugin.parameters:
        raise KeyError(f"unknown parameter '{key}'")
    param = plugin.parameters[key]
    valid = None
    try:
        valid = param.valid_values
    except Exception:
        valid = None
    if valid and isinstance(valid[0], str) and not isinstance(value, bool):
        if isinstance(value, str) and value in valid:
            setattr(plugin, key, value)
            return getattr(plugin, key)
        target = _label_number(value) if isinstance(value, str) else float(value)
        if target is None:
            # non-numeric label (e.g. 'LP 24 dB', 'Classic'): case-insensitive exact match
            low = {str(v).lower(): v for v in valid}
            if str(value).lower() in low:
                setattr(plugin, key, low[str(value).lower()])
                return getattr(plugin, key)
            raise ValueError(f"value {value!r} not valid for '{key}'")
        scored = [(abs(n - target), v) for v in valid for n in [_label_number(v)] if n is not None and math.isfinite(n)]
        if not scored:
            raise ValueError(f"value {value!r} not valid for '{key}'")
        best = min(scored, key=lambda t: t[0])[1]
        setattr(plugin, key, best)
        return getattr(plugin, key)
    setattr(plugin, key, value)
    return getattr(plugin, key)


# Surge XT voices built ONLY from parameter settings on Surge's own init patch
# (no factory or third-party .fxp patch files are loaded).
SURGE_PRESETS = {
    "init": {},
    "bass": {
        "a_osc_1_type": "Classic", "a_osc_1_shape": 0.0, "a_osc_1_sub_mix": 55.0,
        "a_filter_1_type": "LP 24 dB", "a_filter_1_cutoff": 420.0, "a_filter_1_resonance": 28.0,
        "a_filter_1_feg_mod_amount": "24 semitones",
        "a_filter_eg_attack": "0 ms", "a_filter_eg_decay": "220 ms", "a_filter_eg_sustain": 0.0, "a_filter_eg_release": "120 ms",
        "a_amp_eg_attack": "0 ms", "a_amp_eg_decay": "450 ms", "a_amp_eg_sustain": 65.0, "a_amp_eg_release": "90 ms",
    },
    "pad": {
        "a_osc_1_type": "Classic", "a_osc_1_shape": 0.0,
        "a_osc_1_unison_voices": "5 voices", "a_osc_1_unison_detune": "18 cents",
        "a_filter_1_type": "LP 12 dB", "a_filter_1_cutoff": 1800.0, "a_filter_1_resonance": 10.0,
        "a_amp_eg_attack": "700 ms", "a_amp_eg_decay": "800 ms", "a_amp_eg_sustain": 80.0, "a_amp_eg_release": "1400 ms",
        "fx_a1_fx_type": "Reverb 2",
    },
    "lead": {
        "a_osc_1_type": "Classic", "a_osc_1_shape": 60.0,
        "a_osc_1_unison_voices": "2 voices", "a_osc_1_unison_detune": "8 cents",
        "a_filter_1_type": "LP 24 dB", "a_filter_1_cutoff": 3200.0, "a_filter_1_resonance": 22.0,
        "a_amp_eg_attack": "5 ms", "a_amp_eg_decay": "300 ms", "a_amp_eg_sustain": 90.0, "a_amp_eg_release": "180 ms",
        "fx_a1_fx_type": "Delay",
    },
    "pluck": {
        "a_osc_1_type": "Classic", "a_osc_1_shape": 0.0,
        "a_filter_1_type": "LP 24 dB", "a_filter_1_cutoff": 500.0, "a_filter_1_resonance": 18.0,
        "a_filter_1_feg_mod_amount": "40 semitones",
        "a_filter_eg_attack": "0 ms", "a_filter_eg_decay": "160 ms", "a_filter_eg_sustain": 0.0, "a_filter_eg_release": "120 ms",
        "a_amp_eg_attack": "0 ms", "a_amp_eg_decay": "380 ms", "a_amp_eg_sustain": 0.0, "a_amp_eg_release": "250 ms",
    },
}


# ---------------------------------------------------------------- helpers
def plugin_names(path):
    try:
        return list(pedalboard.VST3Plugin.get_plugin_names_for_file(path))
    except Exception:
        return []


def load(path, plugin_name=None):
    if not os.path.isdir(path) or not path.endswith(".vst3"):
        fail("BAD_REQUEST", "plugin path is not a .vst3 bundle")
    if plugin_name is not None:
        if not isinstance(plugin_name, str) or not plugin_name.strip() or len(plugin_name) > MAX_PLUGIN_NAME \
                or any(ord(c) < 32 for c in plugin_name):
            fail("BAD_REQUEST", "pluginName must be 1-120 printable characters")
        names = plugin_names(path)
        if names and plugin_name not in names:
            close = [n for n in names if plugin_name.lower() in n.lower()][:10]
            fail("BAD_REQUEST", f"pluginName '{plugin_name}' is not in this bundle ({len(names)} plugins)"
                 + (f"; did you mean: {', '.join(close)}" if close else ""))
        try:
            return pedalboard.load_plugin(path, plugin_name=plugin_name)
        except Exception as exc:
            fail("FAIL", f"plugin failed to load: {str(exc)[:300]}")
    names = plugin_names(path)
    if len(names) > 1:
        fail("BAD_REQUEST", f"bundle contains {len(names)} plugins; pass pluginName (e.g. {', '.join(repr(n) for n in names[:8])} ...)")
    try:
        return pedalboard.load_plugin(path)
    except Exception as exc:
        fail("FAIL", f"plugin failed to load: {str(exc)[:300]}")


def _is_channel_error(exc):
    msg = str(exc).lower()
    return isinstance(exc, ValueError) and ("channel" in msg)


def process_effect(plugin, src, sr, channel_mode="auto"):
    """Run a (channels, frames) float32 buffer through an effect.

    auto: try the stereo path; if the plugin's main bus is mono (pedalboard
    raises ValueError about channels) fall back to per_channel.
    per_channel: each channel through the plugin separately (reset between).
    downmix: average to mono, process once, duplicate to every channel.
    Returns (audio, used_mode)."""
    if channel_mode not in CHANNEL_MODES:
        fail("BAD_REQUEST", f"channelMode must be one of {CHANNEL_MODES}")
    if channel_mode == "auto":
        try:
            return plugin(src, sr), "stereo"
        except Exception as exc:
            if not _is_channel_error(exc):
                raise
            channel_mode = "per_channel"
            auto = True
    else:
        auto = False
    if channel_mode == "per_channel":
        rows = []
        for ch in range(src.shape[0]):
            try:
                plugin.reset()
            except Exception:
                pass
            rows.append(np.asarray(plugin(src[ch:ch + 1], sr), dtype=np.float32)[0])
        return np.vstack(rows), ("auto:per_channel" if auto else "per_channel")
    mono = np.mean(src, axis=0, keepdims=True).astype(np.float32)
    out = np.asarray(plugin(mono, sr), dtype=np.float32)[:1]
    return np.vstack([out[0]] * src.shape[0]), "downmix"


def render_instrument(plugin, events, duration, sr):
    try:
        return plugin(events, duration=duration, sample_rate=sr, num_channels=2), "stereo"
    except Exception as exc:
        if not _is_channel_error(exc):
            raise
    out = np.asarray(plugin(events, duration=duration, sample_rate=sr, num_channels=1), dtype=np.float32)
    return np.vstack([out[0], out[0]]), "mono_duplicated"


def apply_clip_guard(audio, mode="normalize", ceiling_dbfs=CLIP_CEILING_DBFS):
    """Inspect the float render BEFORE the 16-bit write (which hard-clips).

    normalize: if the float peak is over full scale, scale the whole render so
               the peak sits at ceiling_dbfs (default -1 dBFS).
    warn:      leave the audio alone (the write will hard-clip) and warn.
    fail:      refuse to write a clipped file.
    Non-finite samples (NaN/inf) are zeroed and reported in every mode."""
    if mode not in CLIP_GUARD_MODES:
        fail("BAD_REQUEST", f"clipGuard must be one of {CLIP_GUARD_MODES}")
    a = np.asarray(audio, dtype=np.float32)
    warnings = []
    finite = np.isfinite(a)
    if not finite.all():
        bad = int(a.size - int(finite.sum()))
        a = np.where(finite, a, 0.0).astype(np.float32)
        warnings.append(f"{bad} non-finite samples zeroed")
    raw_peak = float(np.max(np.abs(a))) if a.size else 0.0
    db = (20.0 * math.log10(raw_peak)) if raw_peak > 0 else None
    ceiling = 10.0 ** (ceiling_dbfs / 20.0)
    guard = {"mode": mode, "ceilingDbfs": ceiling_dbfs, "rawPeak": round(raw_peak, 6),
             "rawPeakDbfs": None if db is None else round(db, 2), "rawClipped": raw_peak > 1.0,
             "action": "none", "gainDb": 0.0}
    if raw_peak > 1.0:
        if mode == "normalize":
            gain = ceiling / raw_peak
            a = (a * gain).astype(np.float32)
            guard.update(action="normalized", gainDb=round(20.0 * math.log10(gain), 2))
            warnings.append(f"plugin output peaked at {guard['rawPeakDbfs']:+.2f} dBFS; normalized to {ceiling_dbfs:.1f} dBFS")
        elif mode == "warn":
            guard["action"] = "warned"
            warnings.append(f"CLIPPED: plugin output peaked at {guard['rawPeakDbfs']:+.2f} dBFS; the 16-bit WAV is hard-clipped")
        else:
            fail("FAIL", f"clip guard: plugin output peaked at {guard['rawPeakDbfs']:+.2f} dBFS (over full scale); no WAV written")
    elif raw_peak > ceiling:
        guard["action"] = "hot"
        warnings.append(f"hot: peak {guard['rawPeakDbfs']:+.2f} dBFS is above the {ceiling_dbfs:.1f} dBFS ceiling (not clipped)")
    guard["warnings"] = warnings
    return a, guard


def stats(audio, sample_rate):
    a = np.asarray(audio, dtype=np.float32)
    peak = float(np.max(np.abs(a))) if a.size else 0.0
    rms = float(np.sqrt(np.mean(np.square(a, dtype=np.float64)))) if a.size else 0.0
    db = lambda v: (20.0 * math.log10(v)) if v > 0 else None
    return {
        "frames": int(a.shape[-1]),
        "channels": int(a.shape[0]) if a.ndim == 2 else 1,
        "sampleRate": int(sample_rate),
        "durationSec": round(a.shape[-1] / float(sample_rate), 6),
        "peak": round(peak, 6),
        "rms": round(rms, 6),
        "peakDbfs": None if db(peak) is None else round(db(peak), 2),
        "rmsDbfs": None if db(rms) is None else round(db(rms), 2),
        "clipped": peak > 1.0,  # after the clip guard: true only if the WAV is hard-clipped
        "silent": peak < 1e-4,
    }


def notes_to_events(notes):
    if not isinstance(notes, list) or not notes:
        fail("BAD_REQUEST", "notes must be a non-empty list")
    if len(notes) > MAX_NOTES:
        fail("BAD_REQUEST", f"too many notes (max {MAX_NOTES})")
    events, end = [], 0.0
    for n in notes:
        try:
            pitch = int(n.get("note", 60)); vel = int(n.get("velocity", 100))
            start = float(n.get("start", 0.0)); dur = float(n.get("duration", 0.5))
        except Exception:
            fail("BAD_REQUEST", "each note needs numeric note/velocity/start/duration")
        if not (0 <= pitch <= 127 and 1 <= vel <= 127 and start >= 0 and dur > 0):
            fail("BAD_REQUEST", "note out of range (note 0-127, velocity 1-127, start>=0, duration>0)")
        events.append((bytes([0x90, pitch, vel]), start))
        events.append((bytes([0x80, pitch, 0]), start + dur))
        end = max(end, start + dur)
    events.sort(key=lambda e: e[1])
    return events, end


def midi_to_events(path):
    try:
        import mido
    except Exception:
        fail("NOT_RUN", "mido not installed in sidecar venv")
    try:
        mf = mido.MidiFile(path)
    except Exception as exc:
        fail("BAD_REQUEST", f"unreadable MIDI file: {str(exc)[:200]}")
    t, events = 0.0, []
    for msg in mf:  # iteration yields real-time (seconds) deltas
        t += float(msg.time)
        if msg.is_meta:
            continue
        if msg.type in ("note_on", "note_off", "control_change", "pitchwheel", "program_change"):
            events.append((bytes(msg.bytes()), t))
        if len(events) > MAX_NOTES * 2:
            fail("BAD_REQUEST", "MIDI file has too many events")
    if not any(e[0][0] & 0xF0 == 0x90 for e in events):
        fail("BAD_REQUEST", "MIDI file contains no notes")
    return events, t


def write_wav(path, audio, sample_rate):
    a = np.clip(np.asarray(audio, dtype=np.float32), -1.0, 1.0)
    if a.ndim == 1:
        a = a[np.newaxis, :]
    with AudioFile(path, "w", sample_rate, a.shape[0], bit_depth=16) as f:
        f.write(a)


# ---------------------------------------------------------------- commands
def cmd_probe(_req):
    import importlib.metadata as md
    out = {"ok": True, "python": sys.version.split()[0], "pedalboard": md.version("pedalboard"), "numpy": np.__version__}
    try:
        out["mido"] = md.version("mido")
    except Exception:
        out["mido"] = None
    emit(out)


def cmd_scan(req):
    root = req.get("pluginsDir") or ""
    if not os.path.isdir(root):
        fail("NOT_RUN", "plugins folder does not exist")
    found = []
    for name in sorted(os.listdir(root)):
        full = os.path.join(root, name)
        if not name.endswith(".vst3") or not os.path.isdir(full) or not inside(full, root):
            continue
        entry = {"id": name[:-5], "bundle": name}
        names = plugin_names(full)
        if len(names) > 1:
            entry.update({"loaded": None, "multiPlugin": True, "subPluginCount": len(names),
                          "subPlugins": names[:400], "note": "multi-plugin bundle: render with pluginName"})
            found.append(entry)
            continue
        try:
            p = pedalboard.load_plugin(full)
            entry.update({
                "loaded": True,
                "isInstrument": bool(p.is_instrument),
                "isEffect": bool(p.is_effect),
                "parameterCount": len(p.parameters),
                "parameterSample": list(p.parameters.keys())[:24],
            })
        except Exception as exc:
            entry.update({"loaded": False, "error": str(exc)[:200]})
        found.append(entry)
    emit({"ok": True, "plugins": found, "presets": sorted(SURGE_PRESETS)})


def cmd_render(req):
    plugins_dir = req.get("pluginsDir") or ""
    plugin_path = req.get("pluginPath") or ""
    out_path = req.get("outPath") or ""
    out_dir = req.get("outDir") or ""
    if not plugin_path or not inside(plugin_path, plugins_dir):
        fail("BAD_REQUEST", "plugin path outside the plugins folder")
    if not os.path.exists(plugin_path):
        fail("NOT_RUN", "plugin not installed")
    if not out_path.endswith(".wav") or not inside(os.path.dirname(out_path), out_dir):
        fail("BAD_REQUEST", "output path outside the artifacts folder")
    sr = int(req.get("sampleRate") or 48000)
    if sr not in ALLOWED_RATES:
        fail("BAD_REQUEST", f"sampleRate must be one of {ALLOWED_RATES}")
    tail = float(req.get("tailSec", 1.0))
    if not (0 <= tail <= 10):
        fail("BAD_REQUEST", "tailSec must be 0-10")

    plugin_name = req.get("pluginName")
    channel_mode = req.get("channelMode") or "auto"
    guard_mode = req.get("clipGuard") or "normalize"
    if channel_mode not in CHANNEL_MODES:
        fail("BAD_REQUEST", f"channelMode must be one of {CHANNEL_MODES}")
    if guard_mode not in CLIP_GUARD_MODES:
        fail("BAD_REQUEST", f"clipGuard must be one of {CLIP_GUARD_MODES}")
    plugin = load(plugin_path, plugin_name)
    applied = {}
    preset = req.get("preset")
    if preset:
        if preset not in SURGE_PRESETS:
            fail("BAD_REQUEST", f"unknown preset '{preset}' (have: {', '.join(sorted(SURGE_PRESETS))})")
        for k, v in SURGE_PRESETS[preset].items():
            try:
                applied[k] = str(set_param(plugin, k, v))
            except Exception as exc:
                applied[k] = f"SKIPPED: {str(exc)[:80]}"
    for k, v in (req.get("params") or {}).items():
        try:
            applied[k] = str(set_param(plugin, k, v))
        except Exception as exc:
            fail("BAD_REQUEST", f"parameter {k}: {str(exc)[:160]}")

    mode = req.get("mode")
    try:
        plugin.reset()
    except Exception:
        pass
    if mode == "instrument":
        if not plugin.is_instrument:
            fail("BAD_REQUEST", "plugin is not an instrument; use mode 'effect' with inputPath")
        if req.get("midiPath"):
            events, end = midi_to_events(req["midiPath"])
        else:
            events, end = notes_to_events(req.get("notes"))
        duration = float(req.get("durationSec") or (end + tail))
        if not (0 < duration <= MAX_DURATION_SEC):
            fail("BAD_REQUEST", f"render duration must be 0-{MAX_DURATION_SEC} s")
        audio, used_channels = render_instrument(plugin, events, duration, sr)
    elif mode == "effect":
        in_path = req.get("inputPath") or ""
        if not in_path or not os.path.isfile(in_path):
            fail("BAD_REQUEST", "inputPath WAV not found")
        with AudioFile(in_path) as f:
            src = f.read(f.frames)
            sr = int(f.samplerate)
        if src.shape[-1] / sr > MAX_DURATION_SEC:
            fail("BAD_REQUEST", "input WAV longer than limit")
        if src.shape[0] == 1:
            src = np.vstack([src, src])
        src = np.concatenate([src, np.zeros((src.shape[0], int(tail * sr)), dtype=np.float32)], axis=1)
        audio, used_channels = process_effect(plugin, src, sr, channel_mode)
    else:
        fail("BAD_REQUEST", "mode must be 'instrument' or 'effect'")

    audio, guard = apply_clip_guard(audio, guard_mode)
    write_wav(out_path, audio, sr)
    emit({"ok": True, "mode": mode, "preset": preset or None, "applied": applied, "outPath": out_path,
          "pluginName": plugin_name, "channelMode": used_channels, "clipGuard": guard,
          "warnings": guard["warnings"], **stats(audio, sr)})


def cmd_plugin_names(req):
    plugins_dir = req.get("pluginsDir") or ""
    plugin_path = req.get("pluginPath") or ""
    if not plugin_path or not inside(plugin_path, plugins_dir):
        fail("BAD_REQUEST", "plugin path outside the plugins folder")
    if not os.path.isdir(plugin_path):
        fail("NOT_RUN", "plugin not installed")
    emit({"ok": True, "names": plugin_names(plugin_path)})


def main():
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except Exception:
        fail("BAD_REQUEST", "stdin is not JSON")
    cmd = req.get("cmd")
    handlers = {"probe": cmd_probe, "scan": cmd_scan, "render": cmd_render, "plugin_names": cmd_plugin_names}
    if cmd not in handlers:
        fail("BAD_REQUEST", f"unknown cmd '{cmd}'")
    handlers[cmd](req)


if __name__ == "__main__":
    main()
