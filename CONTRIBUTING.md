# Contributing to GameCraft Studio

Thank you for wanting to help. This project is pre-alpha (about a three-week build), so small, careful changes are more useful than large rewrites.

## How to work

1. Fork or branch from `main`. Open a pull request into `main`. Do not push to `main`, do not add git tags, and do not rewrite published history.
2. You need **Node.js v22+**. There is no `npm install` and no build step for the studio itself.
3. Run the test suite before you open a PR:

   ```bash
   xvfb-run -a npm test
   ```

   On macOS or Windows, `npx --yes xvfb-maybe npm test` (or run `npm test` if a display is already available) is enough for most tests. Browser tests need Chrome or Chromium. OS-isolation tests need Linux `unshare` or Docker; if neither is available they should come back `NOT_RUN`, not a false pass.
4. Optional VST tests need a sidecar virtualenv and plugins:

   ```bash
   python3 -m venv "$GAMECRAFT_VST_SIDECAR_DIR/venv"
   "$GAMECRAFT_VST_SIDECAR_DIR/venv/bin/pip" install --require-hashes -r sidecars/vst-host/requirements.lock
   GAMECRAFT_VST_SIDECAR_DIR=... xvfb-run -a npm test
   ```

   Plugin binaries are not in this repository. Install them with `sidecars/vst-host/install_plugins.py` and keep the folder outside the repo.
5. Keep changes focused. Do not delete, skip, or weaken tests to make a suite look green. Adding tests is welcome.

## Project rules

- **Gatule:** the person or model that made a change does not grade it. Mark your own work `ready_for_qa`. An independent reviewer or the gate suite issues the verdict.
- **AI-made work:** if you used an AI assistant, say so in the PR and keep the README disclosure (`AI-led, human-reviewed`).
- **Secrets and private paths:** never commit tokens, keys, passwords, absolute home-directory paths, internal hostnames, tailnet names, or private IPs. Use `$GAMECRAFT_VST_SIDECAR_DIR` and other environment variables in docs and notes.
- **License:** contributions are under the MIT License in `LICENSE`.

## First tasks

See [GOOD_FIRST_ISSUES.md](GOOD_FIRST_ISSUES.md) for a short list of work that is useful and bounded.
