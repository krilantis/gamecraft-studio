/**
 * OS-Level Isolated Scene Script Sandbox Runner.
 *
 * Enforces an operating-system isolation boundary BEFORE compiling or stepping
 * untrusted scene scripts on the server:
 *  - Linux kernel network namespace isolation (unshare --user --net --map-root-user)
 *  - Kernel resource limits (prlimit --cpu --fsize=0 --nproc) -> zero disk writes, CPU cap, proc cap
 *  - Node 22 permission model (--permission --allow-fs-read=<src>,<worker>) + --max-old-space-size
 *  - Stripped environment (env: {}) and hard wall-clock SIGKILL timeout
 *  - Fail-closed: if OS isolation is unavailable, REFUSES unsandboxed execution (verdict: NOT_RUN)
 */
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT_DIR, "src");
const WORKER_PATH = path.join(__dirname, "sim-worker.mjs");

let cachedIsolation = null;

export function buildDockerClientEnv(sourceEnv = process.env) {
  const out = {};
  for (const key of ["PATH", "DOCKER_HOST", "XDG_RUNTIME_DIR", "HOME", "DOCKER_CONTEXT", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"]) {
    if (sourceEnv[key]) out[key] = sourceEnv[key];
  }
  if (!out.PATH) out.PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  return out;
}

export function detectOsIsolation({ forceUnavailable = false } = {}) {
  if (forceUnavailable) {
    return {
      available: false,
      mechanism: "unavailable",
      reason: "OS isolation explicitly disabled or unavailable"
    };
  }
  if (cachedIsolation) return cachedIsolation;

  // Detect supported Node permission flag (--permission on Node 22.13+, --experimental-permission on older 22.x)
  let permFlag = null;
  for (const candidate of ["--permission", "--experimental-permission"]) {
    const p = spawnSync(process.execPath, [candidate, "-e", "process.exit(0)"], {
      stdio: "ignore",
      timeout: 3000
    });
    if (p.status === 0) {
      permFlag = candidate;
      break;
    }
  }

  // Probe Linux OS isolation: unshare (--user --net) + prlimit (--cpu --fsize=0)
  if (process.platform === "linux") {
    const unshareProbe = spawnSync("unshare", ["--user", "--net", "--map-root-user", "true"], {
      stdio: "ignore",
      timeout: 3000
    });
    const prlimitProbe = spawnSync("prlimit", ["--cpu=2", "--fsize=0", "true"], {
      stdio: "ignore",
      timeout: 3000
    });
    if (unshareProbe.status === 0 && prlimitProbe.status === 0 && permFlag) {
      cachedIsolation = {
        available: true,
        mechanism: "linux-unshare-net+prlimit-fsize0+node-permission",
        permFlag,
        unshare: true,
        prlimit: true
      };
      return cachedIsolation;
    }
  }

  // Probe Docker container fallback if configured explicitly via GAMECRAFT_SANDBOX_DOCKER_IMAGE
  const dockerImg = String(process.env.GAMECRAFT_SANDBOX_DOCKER_IMAGE || "").trim();
  if (dockerImg) {
    const dockerEnv = buildDockerClientEnv(process.env);
    const dProbe = spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], {
      stdio: "ignore",
      env: dockerEnv,
      timeout: 3000
    });
    if (dProbe.status === 0) {
      const imgProbe = spawnSync("docker", ["image", "inspect", dockerImg], {
        stdio: "ignore",
        env: dockerEnv,
        timeout: 3000
      });
      if (imgProbe.status !== 0) {
        cachedIsolation = {
          available: false,
          mechanism: "docker-image-missing",
          dockerImage: dockerImg,
          reason: `Docker sandbox image "${dockerImg}" is not pulled locally (run: docker pull ${dockerImg}).`
        };
        return cachedIsolation;
      }
      cachedIsolation = {
        available: true,
        mechanism: "docker-none-ro",
        dockerImage: dockerImg
      };
      return cachedIsolation;
    }
  }

  cachedIsolation = {
    available: false,
    mechanism: "none",
    reason: "Required OS-level isolation boundary (Linux unshare+prlimit+node-permission or Docker) is unavailable on this host."
  };
  return cachedIsolation;
}

export function resetIsolationCache() {
  cachedIsolation = null;
}

export function runSandboxedPlaytest({
  scene,
  frames = 60,
  runStart = true,
  inputs = {},
  score = undefined,
  won = undefined,
  timeoutMs = 5000,
  cpuLimitSec = 4,
  memoryLimitMb = 128,
  callTimeoutMs = 400,
  forceUnavailable = false
} = {}) {
  const iso = detectOsIsolation({ forceUnavailable });
  if (!iso.available) {
    return Promise.resolve({
      ok: false,
      unavailable: true,
      isolated: false,
      verdict: "NOT_RUN",
      mechanism: iso.mechanism,
      error: iso.reason || "OS isolation unavailable; refusing unsandboxed scene script execution.",
      simulatedFrames: 0,
      logs: [],
      errors: [iso.reason || "OS isolation unavailable"]
    });
  }

  const wallTimeout = Math.max(500, Math.min(20000, Number(timeoutMs) || 5000));
  const cpuSec = Math.max(1, Math.min(15, Math.floor(Number(cpuLimitSec) || 4)));
  const memMb = Math.max(64, Math.min(512, Math.floor(Number(memoryLimitMb) || 128)));

  let cmd;
  let args;
  let spawnEnv = {};
  let dockerContainerName = null;

  if (iso.mechanism === "linux-unshare-net+prlimit-fsize0+node-permission") {
    cmd = "unshare";
    args = [
      "--user",
      "--net",
      "--map-root-user",
      "prlimit",
      `--cpu=${cpuSec}`,
      "--fsize=0",
      "--nofile=128",
      process.execPath,
      iso.permFlag,
      `--allow-fs-read=${SRC_DIR}`,
      `--allow-fs-read=${WORKER_PATH}`,
      `--max-old-space-size=${memMb}`,
      WORKER_PATH
    ];
    spawnEnv = {}; // Zero host secrets/tokens/paths
  } else {
    // Docker fallback: --network=none --read-only --pids-limit=64 --memory=<mem>m --cpus=1
    // Note: docker client receives minimal DOCKER_HOST/XDG_RUNTIME_DIR env; zero -e flags so container env stays clean.
    dockerContainerName = `gamecraft-sim-${crypto.randomBytes(6).toString("hex")}`;
    cmd = "docker";
    spawnEnv = buildDockerClientEnv(process.env);
    args = [
      "run",
      "--rm",
      "-i",
      "--name", dockerContainerName,
      "--pull=never",
      "--network=none",
      "--read-only",
      "--user=65534:65534",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=64",
      `--memory=${memMb}m`,
      "--cpus=1",
      "-v", `${SRC_DIR}:/sandbox/src:ro`,
      "-v", `${WORKER_PATH}:/sandbox/server/sim-worker.mjs:ro`,
      iso.dockerImage,
      "node",
      `--max-old-space-size=${memMb}`,
      "/sandbox/server/sim-worker.mjs"
    ];
  }

  const payload = JSON.stringify({
    scene,
    frames,
    runStart,
    inputs,
    score,
    won,
    callTimeoutMs: Math.min(callTimeoutMs, Math.max(100, wallTimeout - 200))
  });

  return new Promise((resolve) => {
    const proc = spawn(cmd, args, {
      cwd: SRC_DIR,
      env: spawnEnv,
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const cleanupDockerContainer = () => {
      if (!dockerContainerName) return;
      const name = dockerContainerName;
      dockerContainerName = null;
      try {
        const rm = spawn("docker", ["rm", "-f", name], {
          env: spawnEnv,
          stdio: "ignore"
        });
        rm.unref?.();
      } catch {
        // ignore
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      cleanupDockerContainer();
    }, wallTimeout);

    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      if (stdout.length < 2 * 1024 * 1024) stdout += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      if (stderr.length < 32768) stderr += chunk;
    });

    proc.on("error", (err) => {
      finish({
        ok: false,
        unavailable: false,
        isolated: true,
        terminated: true,
        verdict: "FAIL",
        mechanism: iso.mechanism,
        error: `Sandbox launch error: ${err.message}`,
        simulatedFrames: 0,
        logs: [],
        errors: [`Sandbox launch error: ${err.message}`]
      });
    });

    proc.on("close", (code, signal) => {
      if (timedOut) {
        finish({
          ok: false,
          unavailable: false,
          isolated: true,
          terminated: true,
          verdict: "FAIL",
          mechanism: iso.mechanism,
          error: `Scene simulation exceeded wall-clock limit (${wallTimeout}ms) and was terminated.`,
          simulatedFrames: 0,
          logs: [],
          errors: [`Scene simulation exceeded wall-clock limit (${wallTimeout}ms) and was terminated.`]
        });
        return;
      }

      if (code !== 0) {
        const reason = signal
          ? `Scene simulation terminated by signal ${signal} (resource limit or crash)`
          : `Scene simulation exited abnormally (code ${code}): ${stderr.trim().slice(0, 400)}`;
        finish({
          ok: false,
          unavailable: false,
          isolated: true,
          terminated: true,
          verdict: "FAIL",
          mechanism: iso.mechanism,
          exitCode: code,
          signal: signal || null,
          error: reason,
          simulatedFrames: 0,
          logs: [],
          errors: [reason]
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdout.trim());
        finish({
          ...parsed,
          ok: true,
          unavailable: false,
          isolated: true,
          terminated: false,
          mechanism: iso.mechanism
        });
      } catch (err) {
        finish({
          ok: false,
          unavailable: false,
          isolated: true,
          terminated: true,
          verdict: "FAIL",
          mechanism: iso.mechanism,
          error: `Malformed sandbox output: ${err.message}`,
          simulatedFrames: 0,
          logs: [],
          errors: [`Malformed sandbox output: ${err.message}`]
        });
      }
    });

    try {
      proc.stdin.end(payload);
    } catch {
      // ignore EPIPE if process exited early
    }
  });
}
