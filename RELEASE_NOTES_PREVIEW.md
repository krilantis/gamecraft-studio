# GameCraft Studio 0.2.2-preview.1

## Changes

- Restricted `vst_render` to `admin` and updated the security documentation. The existing `vst_list` and `vst_scan` roles are unchanged. Builder/viewer/gatekeeper HTTP 403 tests exercise authorization before plugin validation; the admin token is used for functional renders.
- Added exact top-level `pedalboard`, `numpy`, and `mido` pins and a lock containing their transitive `packaging` dependency. The lock has SHA-256 hashes for all 107 wheels and sdists published for the four pinned releases, including CPython 3.12/3.13 Linux x86_64 artifacts.
- Added shared Chrome/CDP transport for the responsive-browser QA runner, recorder, and live Chrome test. It requires DevTools/page readiness, waits for loaded documents and relevant UI elements, bounds target attachment attempts and individual commands/event waits, and cleans up browsers, profiles, and servers in `finally`.
- Added the AI-led/human-reviewed disclosure to the top of `README.md`. No in-app About/help surface was found. Existing credits are retained.
- Set the package and CLI version to `0.2.2-preview.1`, updated the release-hygiene expectation, and added the `0.2.2-preview.1 (first public preview)` changelog section. No tags were created.
- The VST host and licensed plugin catalog, including mono/stereo rendering and clip guards, are included from the supplied base branch and described in `CHANGELOG.md`.

## Environment and dependency installation

Commands were run from this repository unless another directory is shown. Environment: Node `v24.22.3`, npm `11.19.1`, Python `3.12.3`, Linux x86_64, `/usr/bin/xvfb-run`, `/usr/bin/google-chrome`.

The sidecar virtual environment was created at `$GAMECRAFT_VST_SIDECAR_DIR/venv` with Python `3.12.3`. Its `plugins` and `plugins-lab` symlinks point to the assigned shared VST directories. Dependency installation:

```bash
$GAMECRAFT_VST_SIDECAR_DIR/venv/bin/python -m pip install --require-hashes -r sidecars/vst-host/requirements.lock
$GAMECRAFT_VST_SIDECAR_DIR/venv/bin/python --version
$GAMECRAFT_VST_SIDECAR_DIR/venv/bin/python -m pip freeze --all
```

Raw installation result: `Successfully installed mido-1.3.3 numpy-2.5.5 packaging-26.4 pedalboard-0.9.26`. Python reported `Python 3.12.3`; pip `24.0` reported all four locked package versions.

The lock was generated from PyPI JSON release metadata by selecting every published wheel and sdist for each pinned version and emitting its reported SHA-256 digest. Compatible CPython 3.12/3.13 Linux x86_64 wheels were checked in that metadata during generation.

## Commands and results

### Focused checks

```bash
node --check server/cdp-transport.mjs
node --check server/cdp-browser.mjs
node --check server/studio-recorder.mjs
node --check test/v010_release_polish.test.mjs
node bin/gamecraft.mjs --help
GAMECRAFT_VST_SIDECAR_DIR=$GAMECRAFT_VST_SIDECAR_DIR node --test test/vst_host.test.mjs test/vst_plugins.test.mjs
```

The syntax and CLI checks exited `0`; CLI help displayed `GameCraft Studio v0.2.2-preview.1`. The final focused VST run exited `0` and reported:

```text
ℹ tests 21
ℹ suites 0
ℹ pass 21
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 50424.606833
```

Earlier focused Chrome development runs did not establish a passing focused result: they ended with syntax/readiness failures and an opaque-sandbox iframe `contentDocument` timeout. The replacement waits for the iframe's real `load` event and retains the direct-page canvas, UI, CSP, JavaScript-error, and overflow assertions. The live Chrome E2E test subsequently passed in all three complete full-suite runs (durations `3273.916879 ms`, `2882.130354 ms`, and `3720.279978 ms`); a separate passing focused rerun is `NOT_RUN`.

```bash
GAMECRAFT_VST_SIDECAR_DIR=$GAMECRAFT_VST_SIDECAR_DIR node --test test/recorder.test.mjs test/security_and_gates.test.mjs
```

This focused command exercised the recorder and 360/720/1280-pixel browser overflow cases. Raw result: `tests 7`, `pass 6`, `fail 1`, `skipped 0` (`duration_ms 11091.75817`). The failure is the unchanged `Stage 5 NC-10..11` assertion at `test/security_and_gates.test.mjs:508`: actual `NOT_RUN`, expected `FAIL`, because this host denies `unshare` isolation. Recorder and responsive-browser checks completed.

### Three complete full-suite runs

Each run used this exact command from the repository root:

```bash
GAMECRAFT_VST_SIDECAR_DIR=$GAMECRAFT_VST_SIDECAR_DIR xvfb-run -a npm test
```

Each command ran to completion with Node's test concurrency set to `4` by `package.json`. Each exit code was `1`; the raw results are retained below rather than presented as a passing suite.

#### Run 1 — 2026-12-05

```text
ℹ tests 100
ℹ suites 7
ℹ pass 93
ℹ fail 7
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 66823.819163
```

#### Run 2 — 2026-12-05

```text
ℹ tests 100
ℹ suites 7
ℹ pass 93
ℹ fail 7
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 85968.259111
```

#### Run 3 — 2026-12-05

```text
ℹ tests 100
ℹ suites 7
ℹ pass 93
ℹ fail 7
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 59189.255749
```

### Failures and known issues

The first full run failed the following seven tests. Subsequent run results are recorded verbatim above.

1. `Agent Control API executes named actions end-to-end and broadcasts SSE events`: `503 !== 200` at `test/agent_api.test.mjs:121` for `step`.
2. `Scripted fake brain round-trips spawn_entity, step, and get_state through BrainProxy`: the `step` result is `false` while the two other actions are `true`.
3. `Lap 1: Hardened distinct QA gates`: `NOT_RUN !== FAIL` at `test/lap1_lap2_data_factory.test.mjs:241`.
4. `Lap 5 P1 Fixes: Server reset restores pre-play snapshot & Paste Bridge exposes Lap 3-5 builder actions`: `503 !== 200` at `test/lap5_security_engines.test.mjs:94`.
5. `Stage 3 Unified QA Gate Suite`: `false !== true` at `test/qa_suite.test.mjs:155`.
6. `Stage 5 NC-10..11`: `NOT_RUN !== FAIL` at `test/security_and_gates.test.mjs:508`.
7. `v0.2.0 Voxel Forge`: `96 !== 83` at `test/v020_voxels_gatule_brain.test.mjs:143`.

For the six `503`/`NOT_RUN`/playtest-related failures, the common host blocker is the OS isolation boundary:

```bash
unshare --user --net --map-root-user true
```

Raw result: `unshare: write failed /proc/self/uid_map: Operation not permitted`, exit `1`. `server/sandbox-sim.mjs` therefore returns the intended fail-closed `NOT_RUN` and refuses unsandboxed execution. No tests or assertions were deleted, skipped, or weakened. The touched browser, VST, and action-role files do not edit the VM sandbox, QA playtest code, or `server/voxel-forge.mjs` (its hash matches the supplied base).

The Voxel Forge failure is an existing count expectation in the base: the test expects 83 actions and the loaded base registry provides 96. The three VST actions retain the same count as supplied. This assertion is retained and reported as a known issue for independent triage. No UI browser automation tool was available; Chrome/CDP tests, HTTP integration tests, and CLI checks were the available browser substitute.

Development corrections recorded for reproducibility:

- Initial focused VST runs lacked a ready sidecar. After hash-based installation, a functional render still used a builder token and received the new 403; it was changed to the admin token. Final focused result: 21/21 tests completed, zero skipped.
- Initial CDP refactoring produced syntax/readiness issues and an iframe `contentDocument` timeout. These were corrected before the final runs. The browser target helper is re-exported for existing consumers.
- The isolation-dependent failures predate these target-area changes on this host and remain visible. No source/test changes were made to conceal them.

## NOT_RUN

- **CPython 3.13 sidecar installation:** `NOT_RUN`; Python 3.13 is unavailable on this machine. CPython 3.12.3 completed the hash-enforced installation. The lock contains supported CPython 3.13 artifacts and every other published wheel/sdist hash.
- **Full Studio suite success:** `NOT_RUN` as a successful result; the three raw summaries and all seven known failures are preserved above.
- **Sandboxed scene execution:** `NOT_RUN` when this host denies `unshare`; related tests report the failures detailed above.
- **Passing standalone Chrome focused rerun:** `NOT_RUN`; the Chrome E2E check passed in each complete suite.
- **In-app disclosure edit:** not applicable; no About/help text exists in the searched application. The required root README disclosure is present.
- No tests were manually skipped or marked todo; the environmental `NOT_RUN` results above failed their existing assertions as designed.

ready_for_qa (maker: Kimi K3.1 Pro)
