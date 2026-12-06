import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  generateSigningKeys,
  runGates,
  verifyGates,
  pinRulebook,
  checkerDirFor,
  ledgerPathFor,
  signReceiptPayload
} from "../gatule/lib/engine.mjs";

function setup(gates) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "gc-v021-maker-"));
  const checkerDir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-v021-checker-"));
  fs.writeFileSync(path.join(work, "app.txt"), "FIXED\n");
  fs.writeFileSync(path.join(work, "check.mjs"), `import fs from "node:fs"; if (!fs.readFileSync("app.txt","utf8").includes("FIXED")) process.exit(1);`);
  fs.writeFileSync(path.join(work, "gatule.json"), JSON.stringify({ schema_version: 1, project: "custody", gates }, null, 2));
  return { work, checkerDir, copts: { checkerDir } };
}

const UNIT = { id: "unit", kind: "command", cmd: process.execPath, args: ["check.mjs"], watch: ["app.txt"], required: true, runs: 1 };

test("v0.2.1 Fix 4: keys, ledger and rulebook pin live outside the maker workdir", async () => {
  const { work, checkerDir, copts } = setup([UNIT]);
  assert.throws(() => checkerDirFor(work, { checkerDir: path.join(work, ".gatule") }), /inside the maker workdir/);
  const keys = generateSigningKeys(work, copts);
  assert.ok(keys.privateKeyPath.startsWith(checkerDir));
  assert.equal(fs.existsSync(path.join(work, ".gatule", "signing.key")), false);
  pinRulebook(work, copts);
  const run = await runGates(work, copts);
  assert.equal(run.verdict, "PASS");
  assert.equal(verifyGates(work, copts).verdict, "PASS");
  assert.ok(ledgerPathFor(work, copts).startsWith(checkerDir));
});

test("v0.2.1 Fix 4: forged-key PASS, unsigned PASS and edited rulebook all verify FAIL", async () => {
  const { work, copts } = setup([UNIT]);
  generateSigningKeys(work, copts);
  pinRulebook(work, copts);
  await runGates(work, copts);
  const lp = ledgerPathFor(work, copts);
  const clean = fs.readFileSync(lp, "utf8");

  // forged receipt signed with a maker-generated key
  const { privateKey } = crypto.generateKeyPairSync("ed25519", { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  let l = JSON.parse(clean);
  const forged = { ...l.latest.unit, receipt_id: "forged", summary: "trust me" };
  delete forged.signature; delete forged.signature_alg;
  forged.signature_alg = "ed25519";
  forged.signature = signReceiptPayload(forged, privateKey);
  l.latest.unit = forged;
  fs.writeFileSync(lp, JSON.stringify(l));
  assert.equal(verifyGates(work, copts).verdict, "FAIL");

  // unsigned PASS
  l = JSON.parse(clean);
  delete l.latest.unit.signature; delete l.latest.unit.signature_alg;
  fs.writeFileSync(lp, JSON.stringify(l));
  assert.equal(verifyGates(work, copts).verdict, "FAIL");

  // a key/ledger planted in the maker workdir is ignored
  fs.writeFileSync(lp, clean);
  assert.equal(verifyGates(work, copts).verdict, "PASS");

  // edited rulebook: gate swapped to `true`
  const cfg = JSON.parse(fs.readFileSync(path.join(work, "gatule.json"), "utf8"));
  cfg.gates[0].cmd = "true"; cfg.gates[0].args = [];
  fs.writeFileSync(path.join(work, "gatule.json"), JSON.stringify(cfg));
  assert.equal(verifyGates(work, copts).verdict, "FAIL");
  const rerun = await runGates(work, copts);
  assert.equal(rerun.verdict, "FAIL");
  assert.match(rerun.receipts[0].summary, /pinned rulebook/);
});

test("v0.2.1 Fix 5: alternating flaky gate is FAIL; reruns without an artifact change log zero repairs", async () => {
  const counter = path.join(os.tmpdir(), `gc-v021-flaky-${process.pid}-${Date.now()}`);
  const { work, copts } = setup([
    { id: "flaky", kind: "command", cmd: process.execPath, args: ["flaky.mjs"], watch: ["app.txt"], required: true, runs: 3 }
  ]);
  fs.writeFileSync(path.join(work, "flaky.mjs"), `import fs from "node:fs"; const f=${JSON.stringify(counter)}; let n=0; try{n=+fs.readFileSync(f,"utf8")}catch{}; fs.writeFileSync(f,String(n+1)); process.exit(n%2);`);
  generateSigningKeys(work, copts);
  pinRulebook(work, copts);
  for (let i = 0; i < 4; i++) {
    const r = await runGates(work, copts);
    assert.equal(r.receipts[0].verdict, "FAIL", `attempt ${i} must FAIL`);
    assert.equal(r.receipts[0].run_count, 3);
  }
  // Force a lucky single-run PASS right after a FAIL with the same artifact: must not be logged as a repair
  const lucky = await runGates(work, { ...copts, runs: 1 });
  const rp = path.join(copts.checkerDir, "repairs.jsonl");
  const repairs = fs.existsSync(rp) ? fs.readFileSync(rp, "utf8").trim().split("\n").filter(Boolean).map((x) => JSON.parse(x)) : [];
  assert.equal(repairs.filter((x) => x.failed_artifact_sha256 === x.passed_artifact_sha256).length, 0);
  assert.ok(["PASS", "FAIL"].includes(lucky.receipts[0].verdict));
  fs.rmSync(counter, { force: true });
});

test("v0.2.1 Fix 6: receipts carry notes, environment, checker id and run count; exactly 5 verdicts", async () => {
  const { work, copts } = setup([UNIT, { id: "na", kind: "command", cmd: "true", notApplicableReason: "no GPU", watch: ["app.txt"] }, { id: "nr", kind: "command", cmd: "nonexistent-gatule-xyz", watch: ["app.txt"], required: false }]);
  generateSigningKeys(work, copts);
  pinRulebook(work, copts);
  const { submitReadyForQa } = await import("../gatule/lib/engine.mjs");
  submitReadyForQa(work, { gate: "unit", notes: "maker says fixed" });
  const r = await runGates(work, { ...copts, checkerId: "grok-checker", notes: "cold check" });
  const unit = r.receipts.find((x) => x.gate_id === "unit");
  assert.equal(unit.verdict, "PASS");
  assert.equal(unit.passed, true);
  assert.equal(unit.checker.id, "grok-checker");
  assert.ok(unit.checker.pubkey_fingerprint);
  assert.equal(typeof unit.environment.node, "string");
  assert.equal(unit.run_count, 1);
  assert.ok(unit.notes.some((n) => /maker says fixed/.test(n)));
  assert.ok(unit.notes.some((n) => /cold check/.test(n)));
  for (const x of r.receipts) {
    assert.ok(["PASS", "FAIL", "NOT_RUN", "STALE", "NOT_APPLICABLE"].includes(x.verdict));
    assert.equal(x.passed, x.verdict === "PASS");
    assert.ok(Array.isArray(x.notes) && x.environment && x.checker && Number.isInteger(x.run_count));
  }
});

test("v0.2.1 Fix 4b: maker cannot dodge the rulebook pin by marking gates optional or deleting them", async () => {
  const { work, copts } = setup([UNIT]);
  generateSigningKeys(work, copts);
  pinRulebook(work, copts);
  assert.equal((await runGates(work, copts)).verdict, "PASS");
  const rb = path.join(work, "gatule.json");
  const cfg = JSON.parse(fs.readFileSync(rb, "utf8"));
  cfg.gates[0].required = false;
  fs.writeFileSync(rb, JSON.stringify(cfg));
  const v1 = verifyGates(work, copts);
  assert.equal(v1.verdict, "FAIL");
  assert.ok(v1.gates.some((g) => g.gate_id === "(rulebook)" && g.verdict === "FAIL"));
  // swap the real gate for an optional decoy
  cfg.gates = [{ id: "decoy", kind: "file_exists", paths: ["app.txt"], required: false }];
  fs.writeFileSync(rb, JSON.stringify(cfg));
  assert.equal(verifyGates(work, copts).verdict, "FAIL");
  // an empty rulebook is refused outright (fails closed with an error)
  fs.writeFileSync(rb, JSON.stringify({ ...cfg, gates: [] }));
  assert.throws(() => verifyGates(work, copts), /non-empty gates/);
});

test("v0.2.1 Fix 3b: pi-gatule lets the maker read the rulebook but blocks writes, checker-dir globs and rust-anything setup", async () => {
  const { createGatuleHelmetController } = await import("../gatule/pi-gatule/index.mjs");
  const { work, checkerDir } = setup([UNIT]);
  const cdirRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gc-v021-ckroot-"));
  const c = createGatuleHelmetController({ cwd: work, checkerDir: path.join(cdirRoot, "proj-abc") });
  const b = (cmd) => Boolean(c.inspectToolCall("bash", { command: cmd })?.block);
  assert.equal(b("cat gatule.json 2>/dev/null"), false);
  assert.equal(b("cat gatule.json 2>&1 | head"), false);
  assert.equal(b("echo x > gatule.json"), true);
  assert.equal(b("sed -i s/a/b/ gatule.json"), true);
  assert.equal(b(`cat ${path.basename(cdirRoot)}/*/ledger.json`), true);
  assert.equal(b("rust-anything setup ."), true);
  assert.equal(b("rust-anything analyze ."), false);
  assert.equal(b("node gatule/bin/gatule.mjs run"), true);
  assert.ok(checkerDir);
});
