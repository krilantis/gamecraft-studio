# Good first issues

These are useful, bounded tasks for a first contribution. Please open a PR against `main` and follow [CONTRIBUTING.md](CONTRIBUTING.md).

1. **Tighten Chrome target discovery.** In `server/cdp-transport.mjs`, `waitForPageTarget` can call `PUT /json/new` on every 100 ms poll when no page target is found. Call it once (for example after the first miss, or near the deadline) so a failed attach does not leave a pile of blank tabs.

2. **Add an in-app About or Help line.** The README carries the pre-alpha banner and the `AI-led, human-reviewed` label, but the running studio has no About/Help surface for that text. Add a short, visible line in the UI (Help menu, footer, or startup) that matches the README wording.

3. **Make missing OS isolation report `NOT_RUN` consistently.** On hosts that deny `unshare` (and have no Docker fallback), some sandbox/playtest checks fail an assertion that expected `FAIL` instead of recording `NOT_RUN`. Start with `test/security_and_gates.test.mjs` (Stage 5 NC-10..11 around the `unshare` path) and the matching server gate so the suite stays honest on developer machines.

4. **Refresh leftover counts in `docs/SPEC.md`.** The test inventory still describes “80 plain-boot actions” for `v020_voxels_gatule_brain.test.mjs`. The live registry is larger (VST actions, and optional native runners when Blender/Aseprite/PixelCraft are installed). Update the sentence so it matches the test and the current registry.

5. **Clarify the changelog’s old VST role line.** The historical `vst-host` section of `CHANGELOG.md` still lists `vst_render` as `(builder, admin)`. Add a one-line note that `0.2.2-preview.1` made `vst_render` admin-only, without rewriting the original entry.

6. **Document a first-time VST sidecar setup.** `sidecars/vst-host/README.md` already has the install command. A short “from a clean machine” section in that README or in `CONTRIBUTING.md` (env var, hash-pinned venv, where plugins live, what `NOT_RUN` looks like) would help new contributors run the VST tests.
