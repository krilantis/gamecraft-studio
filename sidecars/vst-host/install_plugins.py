#!/usr/bin/env python3
"""Download + sha256-verify + extract VST3 plugins listed in plugin-catalog.json
into the studio's VST sidecar plugins folder.

Standard library only. Never runs sudo/apt: if a system tool is missing it
prints the command to run and exits 4. No plugin binary is ever written
inside the repo; the default destination is ../vst-sidecar/plugins.

  python3 install_plugins.py --list
  python3 install_plugins.py all                       # every "enabled" plugin
  python3 install_plugins.py Dexed Odin2               # named plugins
  python3 install_plugins.py --lab all                 # enabled + lab plugins
  python3 install_plugins.py --accept-vendor-terms TAL-NoiseMaker
  python3 install_plugins.py --dest DIR --downloads DIR --force --dry-run ...

Exit codes: 0 ok, 2 usage, 3 refused (held / terms not accepted / unknown),
4 missing system tool, 5 checksum mismatch or download failure, 6 extract failure.
"""
import argparse
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
CATALOG = os.path.join(HERE, "plugin-catalog.json")
DEFAULT_SIDECAR = os.environ.get("GAMECRAFT_VST_SIDECAR_DIR") or os.path.abspath(os.path.join(REPO_ROOT, "..", "vst-sidecar"))
UA = "gamecraft-studio-vst-installer/1"


def die(code, msg):
    print(msg, file=sys.stderr)
    sys.exit(code)


def load_catalog(path=CATALOG):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def find_7z():
    for cand in [os.environ.get("SEVENZIP"), shutil.which("7zz"), shutil.which("7z"), shutil.which("7za")]:
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def preflight(entries):
    """Return a list of (tool, install command) that are missing. Never installs anything."""
    missing = []
    kinds = {e["extract"]["type"] for e in entries}
    if "deb" in kinds and not shutil.which("dpkg-deb"):
        missing.append(("dpkg-deb", "sudo apt-get install -y dpkg"))
    if "7z" in kinds and not find_7z():
        missing.append(("7zz/7z (BCJ2-capable 7-Zip)", "sudo apt-get install -y 7zip   # or set SEVENZIP=/path/to/7zz"))
    return missing


def is_inside(child, root):
    child = os.path.realpath(child)
    root = os.path.realpath(root)
    return child == root or child.startswith(root + os.sep)


def download(entry, downloads_dir, dry_run=False):
    os.makedirs(downloads_dir, exist_ok=True)
    target = os.path.join(downloads_dir, entry["archive"])
    want = (entry.get("sha256") or "").lower()
    if not want or len(want) != 64:
        die(5, f"⛔ {entry['id']}: catalog has no sha256; refusing to install unverified")
    if os.path.exists(target):
        got = sha256_file(target)
        if got == want:
            print(f"  cached {entry['archive']} sha256 OK")
            return target
        print(f"  cached {entry['archive']} sha256 mismatch ({got[:12]}...); re-downloading")
        os.remove(target)
    if dry_run:
        print(f"  [dry-run] would download {entry['download_url']}")
        return None
    part = target + ".part"
    h = hashlib.sha256()
    print(f"  downloading {entry['download_url']}")
    try:
        req = urllib.request.Request(entry["download_url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=120) as r, open(part, "wb") as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                h.update(chunk)
                f.write(chunk)
    except Exception as exc:
        if os.path.exists(part):
            os.remove(part)
        die(5, f"⛔ {entry['id']}: download failed: {exc}")
    got = h.hexdigest()
    if got != want:
        os.remove(part)
        die(5, f"⛔ {entry['id']}: sha256 MISMATCH for {entry['archive']}\n  want {want}\n  got  {got}\n  (file deleted; nothing installed)")
    os.replace(part, target)
    print(f"  sha256 OK {got}")
    return target


def _safe_tar_extract(tf, member_prefix, dest):
    prefix = member_prefix.rstrip("/")
    norm = lambda n: n[2:] if n.startswith("./") else n
    want = norm(prefix)
    picked = [m for m in tf.getmembers() if norm(m.name) == want or norm(m.name).startswith(want + "/")]
    if not picked:
        raise RuntimeError(f"member {member_prefix!r} not found in archive")
    tf.extractall(dest, members=picked, filter="data")
    return os.path.join(dest, want)


def extract(entry, archive, staging):
    ex = entry["extract"]
    kind, member = ex["type"], ex["member"]
    if kind == "zip":
        with zipfile.ZipFile(archive) as zf:
            prefix = member.rstrip("/") + "/"
            names = [n for n in zf.namelist() if n.startswith(prefix)]
            if not names:
                raise RuntimeError(f"member {member!r} not found in zip")
            for info in zf.infolist():
                if not info.filename.startswith(prefix):
                    continue
                out = os.path.join(staging, info.filename)
                if not is_inside(out, staging) or os.path.isabs(info.filename):
                    raise RuntimeError(f"unsafe path in zip: {info.filename}")
                if (info.external_attr >> 16) & 0o170000 == 0o120000:
                    raise RuntimeError(f"symlink in zip refused: {info.filename}")
                zf.extract(info, staging)
                mode = (info.external_attr >> 16) & 0o777
                if mode and not info.is_dir():
                    os.chmod(out, mode)
        return os.path.join(staging, member.rstrip("/"))
    if kind == "tar":
        with tarfile.open(archive) as tf:
            return _safe_tar_extract(tf, member, staging)
    if kind == "deb":
        fs_tar = os.path.join(staging, "_data.tar")
        with open(fs_tar, "wb") as out:
            p = subprocess.run(["dpkg-deb", "--fsys-tarfile", archive], stdout=out, stderr=subprocess.PIPE)
        if p.returncode != 0:
            raise RuntimeError(f"dpkg-deb failed: {p.stderr.decode(errors='replace')[:300]}")
        root = os.path.join(staging, "_deb")
        os.makedirs(root)
        with tarfile.open(fs_tar) as tf:
            path = _safe_tar_extract(tf, member, root)
        os.remove(fs_tar)
        return path
    if kind == "7z":
        seven = find_7z()
        root = os.path.join(staging, "_7z")
        os.makedirs(root)
        p = subprocess.run([seven, "x", "-y", "-snl-", f"-o{root}", archive, member.rstrip("/") + "/*"],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if p.returncode != 0:
            raise RuntimeError(f"7-Zip failed (exit {p.returncode}): {p.stderr.decode(errors='replace')[:300]}")
        path = os.path.join(root, member.rstrip("/"))
        for dp, dns, fns in os.walk(root):
            for n in dns + fns:
                full = os.path.join(dp, n)
                if os.path.islink(full) and not is_inside(full, root):
                    raise RuntimeError(f"symlink escape in 7z refused: {full}")
        return path
    raise RuntimeError(f"unknown extract type {kind!r}")


def bundle_hashes(bundle_dir):
    out = []
    for dp, _dns, fns in os.walk(bundle_dir):
        for n in sorted(fns):
            if n.endswith(".so"):
                full = os.path.join(dp, n)
                h5, h2 = hashlib.md5(), hashlib.sha256()
                with open(full, "rb") as f:
                    for chunk in iter(lambda: f.read(1 << 20), b""):
                        h5.update(chunk); h2.update(chunk)
                out.append({"file": os.path.relpath(full, os.path.dirname(bundle_dir)), "md5": h5.hexdigest(), "sha256": h2.hexdigest(), "bytes": os.path.getsize(full)})
    return out


def install(entry, dest, downloads_dir, force=False, dry_run=False):
    target = os.path.join(dest, entry["bundle"])
    if os.path.exists(target) and not force:
        print(f"  already installed: {target} (use --force to reinstall)")
        return "skipped"
    archive = download(entry, downloads_dir, dry_run=dry_run)
    if dry_run:
        return "dry-run"
    os.makedirs(dest, exist_ok=True)
    staging = tempfile.mkdtemp(prefix=".staging-", dir=dest)
    try:
        try:
            bundle = extract(entry, archive, staging)
        except Exception as exc:
            die(6, f"⛔ {entry['id']}: extract failed: {exc}")
        if not os.path.isdir(bundle) or not is_inside(bundle, staging):
            die(6, f"⛔ {entry['id']}: extracted bundle missing or outside staging")
        if os.path.exists(target):
            shutil.rmtree(target)
        shutil.move(bundle, target)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    rec_path = os.path.join(dest, ".gamecraft-installed.json")
    try:
        rec = json.load(open(rec_path))
    except Exception:
        rec = {}
    rec[entry["id"]] = {"version": entry["version"], "archive": entry["archive"], "archive_sha256": entry["sha256"],
                        "status": entry["status"], "installed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "binaries": bundle_hashes(target)}
    with open(rec_path, "w") as f:
        json.dump(rec, f, indent=2)
    print(f"  installed {target}")
    return "installed"


def select(catalog, names, lab=False, accept_terms=False):
    by_id = {p["id"]: p for p in catalog["plugins"]}
    by_lower = {k.lower(): v for k, v in by_id.items()}
    chosen = []
    if not names:
        die(2, "name plugins to install, or 'all' (see --list)")
    for n in names:
        if n == "all":
            chosen += [p for p in catalog["plugins"] if p["status"] == "enabled" or (lab and p["status"] == "lab")]
            continue
        p = by_id.get(n) or by_lower.get(n.lower())
        if not p:
            die(3, f"unknown plugin {n!r} (see --list)")
        if p["status"] == "held":
            die(3, f"⛔ REFUSED {p['id']}: HELD — {p.get('held_reason') or 'licence not cleared'}")
        if p["status"] == "user_install" and not accept_terms:
            die(3, f"REFUSED {p['id']}: proprietary freeware, user install only. Read {p['homepage']} and re-run with --accept-vendor-terms if you accept the vendor's terms. Never redistribute it.")
        if p["status"] == "lab" and not lab:
            die(3, f"REFUSED {p['id']}: lab plugin; re-run with --lab")
        chosen.append(p)
    seen, out = set(), []
    for p in chosen:
        if p["id"] not in seen:
            seen.add(p["id"]); out.append(p)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("plugins", nargs="*")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--dest", default=os.environ.get("GAMECRAFT_VST_PLUGINS_DIR") or os.path.join(DEFAULT_SIDECAR, "plugins"))
    ap.add_argument("--downloads", default=os.path.join(DEFAULT_SIDECAR, "downloads"))
    ap.add_argument("--catalog", default=CATALOG)
    ap.add_argument("--lab", action="store_true")
    ap.add_argument("--accept-vendor-terms", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    catalog = load_catalog(a.catalog)
    if a.list:
        for p in catalog["plugins"]:
            print(f"{p['id']:<26} {p['version']:<20} {p['kind']:<5} {p['channels']:<6} {p['status']:<12} ship_ok={str(p['ship_ok']).lower():<5} {p['licence']}")
        return 0
    dest = os.path.abspath(a.dest)
    if is_inside(dest, REPO_ROOT) or is_inside(os.path.abspath(a.downloads), REPO_ROOT):
        die(3, f"⛔ REFUSED: --dest/--downloads must be outside the repo ({REPO_ROOT}); plugin binaries never go in the repo")
    entries = select(catalog, a.plugins, lab=a.lab, accept_terms=a.accept_vendor_terms)
    missing = preflight(entries)
    if missing:
        print("Missing system tools (this script never runs sudo/apt). Run:", file=sys.stderr)
        for tool, cmd in missing:
            print(f"  {cmd}    # provides {tool}", file=sys.stderr)
        return 4
    results = {}
    for e in entries:
        print(f"[{e['id']}] {e['version']} ({e['licence']})")
        results[e["id"]] = install(e, dest, os.path.abspath(a.downloads), force=a.force, dry_run=a.dry_run)
    print(json.dumps({"dest": dest, "results": results}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
