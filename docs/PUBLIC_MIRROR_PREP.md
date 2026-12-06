# Public GitHub mirror prep

This file is a checklist for a public copy of GameCraft Studio. It is not permission to publish. The public GitHub repository should be created only after a human review.

## What is already in this branch

- Pre-alpha banner and the existing `AI-led, human-reviewed` label in `README.md`.
- Absolute builder-workstation paths removed from `RELEASE_NOTES_PREVIEW.md` at HEAD (replaced with `$GAMECRAFT_VST_SIDECAR_DIR` and "the repository root").
- `docs/SPEC.md` version strings brought up to `0.2.2-preview.1`.
- MIT `LICENSE` (already present; not changed).
- `CONTRIBUTING.md` and `GOOD_FIRST_ISSUES.md`.

## Secrets and PII scan (2026-12-06)

Scanner: [gitleaks](https://github.com/gitleaks/gitleaks) v8.30.1, `gitleaks detect --source . --log-opts=--all` (all 44 commits, about 1.75 MB). A second pass grepped history for emails, private IPs, internal hostnames, tailnet names, and home-directory paths. Finding *values* are not recorded here.

| Check | Count | Paths / notes |
| --- | --- | --- |
| Gitleaks leaks | **0** | No tokens, keys, or credential rules matched. |
| Email addresses in file content | **0** | — |
| Commit author email domains | 3 domains, all local placeholders | `localhost` (10 commits), `local` (28), `ai-conglomerate.local` (8). No personal or employer domains. |
| Absolute home-directory paths in history | 2 files | `RELEASE_NOTES_PREVIEW.md` (still on `main` until this branch is merged; also on the private `release-0.1-*` branches); `REVIEW_INKLING_ON_KIMI.md` (only on `review/inkling-on-kimi`). This branch removes those paths from the current tree. They remain in git history until a fresh export. |
| Internal or tailnet hostnames in **files** | **0** | None in file content. |
| Internal or tailnet hostnames in **commit messages** | 2 merge commits on `main` | Gitea “Reviewed-on:” URLs in the merge messages for pull requests #1 and #2 point at the private Gitea host. |
| Loopback addresses (`127.0.0.1`, `127.0.0.2`) | many, expected | README, CLI help, server bind defaults, and tests. These are localhost studio/preview binds, not a leak. |
| RFC1918 example IPs in the current tree | 2 files | `bin/gamecraft.mjs` (example `--preview-public-origin` in `--help`); `test/v010_release_polish.test.mjs` (the same example URL in the flag test). Documentation and test fixtures, not a live host. |

## Recommendation for the public copy

Do **not** rewrite history on the private Gitea repo.

History is otherwise clean of secrets, but it still contains builder-workstation paths in older `RELEASE_NOTES_PREVIEW.md` revisions and the private Gitea URL in two merge commit messages. For the public GitHub copy, export a **fresh history** from the cleaned `main` tip after this pull request is merged:

```bash
git checkout --orphan public-main <cleaned-main-tip>
git add -A
git commit -m "GameCraft Studio 0.2.2-preview.1 (public snapshot)"
# create the GitHub repo by hand, then push only this branch as GitHub main
```

Do not push the private Gitea working branches (`release-0.1-*`, `review/*`, `vst-host`, `vst-plugins`, `vst-plugins-adhd`) to GitHub. Some of them still have machine-local paths.

## Human steps still required

1. Merge this pull request into Gitea `main` (human only).
2. Read the README banner, license, and this file.
3. Create the public GitHub repository yourself (or give an explicit go-ahead).
4. Push only the fresh-history `main` snapshot. Do not mirror Gitea remotes wholesale.
5. Decide the public description, topics, and whether Issues should start from `GOOD_FIRST_ISSUES.md`.
