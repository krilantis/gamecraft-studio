#!/usr/bin/env node
/**
 * GameCraft Studio — Headless Synthetic Data Factory CLI.
 *
 * Drives a teacher model (e.g., NVIDIA Nemotron via OpenAI-compatible NIM API)
 * through isolated Studio workspaces with independent QA gate verification &
 * FAIL -> repair -> PASS capture, then packages a clean SHA-256 verified bundle:
 *   sft_pass.jsonl, dpo_repairs.jsonl, skills/, manifest.json, SHA256SUMS.txt
 */
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../server/app.mjs";
import { DEFAULT_TASK_SEEDS, DataFactory } from "../server/data-factory.mjs";

function parseArgs(argv) {
  const opts = {
    projectsDir: path.resolve(".gamecraft-projects"),
    tasksFile: null,
    outDir: null,
    bundleName: null,
    brainUrl: process.env.GAMECRAFT_BRAIN_URL || "",
    brainKey: process.env.GAMECRAFT_BRAIN_KEY || process.env.NVIDIA_API_KEY || "",
    brainModel: process.env.GAMECRAFT_BRAIN_MODEL || "nvidia/nemotron-3-nano",
    brainFormat: process.env.GAMECRAFT_BRAIN_FORMAT || "openai",
    teacherLicense: process.env.GAMECRAFT_TEACHER_LICENSE || "NVIDIA-Nemotron-Open-Model-License",
    maxSteps: 8,
    maxRepairs: 2,
    limit: 0,
    dryRun: false,
    packageOnly: false,
    listSeeds: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--projects-dir" && argv[i + 1]) opts.projectsDir = path.resolve(argv[++i]);
    else if (a === "--tasks" && argv[i + 1]) opts.tasksFile = path.resolve(argv[++i]);
    else if (a === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === "--bundle-name" && argv[i + 1]) opts.bundleName = argv[++i];
    else if (a === "--brain-url" && argv[i + 1]) opts.brainUrl = argv[++i];
    else if (a === "--brain-key" && argv[i + 1]) opts.brainKey = argv[++i];
    else if (a === "--brain-model" && argv[i + 1]) opts.brainModel = argv[++i];
    else if (a === "--brain-format" && argv[i + 1]) opts.brainFormat = argv[++i];
    else if (a === "--teacher-license" && argv[i + 1]) opts.teacherLicense = argv[++i];
    else if (a === "--max-steps" && argv[i + 1]) opts.maxSteps = Math.max(1, Number(argv[++i]) || 8);
    else if (a === "--max-repairs" && argv[i + 1]) opts.maxRepairs = Math.max(0, Number(argv[++i]) || 2);
    else if (a === "--limit" && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--package-only") opts.packageOnly = true;
    else if (a === "--list-seeds") opts.listSeeds = true;
  }
  return opts;
}

function loadTasks(tasksFile, limit) {
  let tasks = [...DEFAULT_TASK_SEEDS];
  if (tasksFile) {
    const raw = fs.readFileSync(tasksFile, "utf8").trim();
    if (tasksFile.endsWith(".jsonl")) {
      tasks = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    } else {
      const parsed = JSON.parse(raw);
      tasks = Array.isArray(parsed) ? parsed : (parsed.tasks || []);
    }
  }
  return limit > 0 ? tasks.slice(0, limit) : tasks;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.listSeeds) {
    console.log(JSON.stringify({ count: DEFAULT_TASK_SEEDS.length, seeds: DEFAULT_TASK_SEEDS }, null, 2));
    return;
  }

  const factory = new DataFactory({
    projectsDir: opts.projectsDir,
    createIsolatedServer: (srvOpts) => createServer(srvOpts)
  });

  if (opts.packageOnly) {
    const bundle = factory.packageBundle({
      bundleName: opts.bundleName,
      outDir: opts.outDir,
      includeSkills: true,
      requirePass: true
    });
    console.log(JSON.stringify(bundle, null, 2));
    return;
  }

  const tasks = loadTasks(opts.tasksFile, opts.limit);
  const result = await factory.runTeacherBatch({
    tasks,
    brainUrl: opts.brainUrl,
    brainKey: opts.brainKey,
    brainModel: opts.brainModel,
    brainFormat: opts.brainFormat,
    teacherLicense: opts.teacherLicense,
    maxSteps: opts.maxSteps,
    maxRepairs: opts.maxRepairs,
    dryRun: opts.dryRun,
    autoPackage: !opts.dryRun,
    bundleName: opts.bundleName
  });

  if (opts.outDir && !opts.dryRun) {
    result.bundle = factory.packageBundle({
      bundleName: opts.bundleName,
      outDir: opts.outDir,
      includeSkills: true,
      requirePass: true
    });
  }

  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(`generate-data failed: ${err.message}`);
  process.exit(1);
});
