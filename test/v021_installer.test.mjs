import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { extractArchiveSafe, linkStaysInside, resolveMaxExtractedBytes, SuiteInstaller, DEFAULT_ARCHIVE_LIMITS } from "../server/suite-installer.mjs";

test("v0.2.1 Fix 7: in-folder relative tar symlinks extract; escaping/absolute links are refused", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gc-v021-inst-"));
  const src = path.join(tmp, "src", "app-1.0", "bin");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "app"), "#!/bin/sh\necho ok\n", { mode: 0o755 });
  fs.symlinkSync("app", path.join(src, "app-cli"));
  const good = path.join(tmp, "good.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", good, "-C", path.join(tmp, "src"), "app-1.0"]).status, 0);
  const dest = path.join(tmp, "dest");
  extractArchiveSafe(good, dest);
  const link = path.join(dest, "app-1.0", "bin", "app-cli");
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readlinkSync(link), "app");
  assert.equal(fs.readFileSync(link, "utf8"), "#!/bin/sh\necho ok\n");

  const evilSrc = path.join(tmp, "evil", "app-1.0");
  fs.mkdirSync(evilSrc, { recursive: true });
  fs.symlinkSync("../../../../etc/passwd", path.join(evilSrc, "escape"));
  const evil = path.join(tmp, "evil.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", evil, "-C", path.join(tmp, "evil"), "app-1.0"]).status, 0);
  assert.throws(() => extractArchiveSafe(evil, path.join(tmp, "dest2")), /symlink|hardlink/i);

  assert.equal(linkStaysInside("a/bin/x", "y"), true);
  assert.equal(linkStaysInside("a/bin/x", "../lib/y"), true);
  assert.equal(linkStaysInside("a/x", "../../y"), false);
  assert.equal(linkStaysInside("a/x", "/etc/passwd"), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("v0.2.1 Fix 7: extraction size cap is a setting (default unchanged)", () => {
  const prev = process.env.GAMECRAFT_MAX_EXTRACT_MB;
  delete process.env.GAMECRAFT_MAX_EXTRACT_MB;
  assert.equal(resolveMaxExtractedBytes(), DEFAULT_ARCHIVE_LIMITS.maxExtractedBytes);
  assert.equal(DEFAULT_ARCHIVE_LIMITS.maxExtractedBytes, 512 * 1024 * 1024);
  process.env.GAMECRAFT_MAX_EXTRACT_MB = "2048";
  assert.equal(resolveMaxExtractedBytes(), 2048 * 1024 * 1024);
  assert.equal(new SuiteInstaller({ toolsDir: os.tmpdir() }).maxExtractedBytes, 2048 * 1024 * 1024);
  assert.equal(new SuiteInstaller({ toolsDir: os.tmpdir(), maxExtractedBytes: 1234 }).maxExtractedBytes, 1234);
  if (prev === undefined) delete process.env.GAMECRAFT_MAX_EXTRACT_MB; else process.env.GAMECRAFT_MAX_EXTRACT_MB = prev;
});
