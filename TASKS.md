# FunkyOctopus — Confirmed Tasks
<!-- state-files: 1 -->
Next free ID: T16

Only current, evidence-backed work belongs here. Remove completed tasks rather
than preserving a progress history. Later tranches are headlines; their slices
are written when the tranche starts.

Rules for all work:

- Every UI slice is screenshot-reviewed (`fo-visual-reviewer`) before it is
  called done; every slice keeps `npm run verify` green and hermetic.
- No dependency beyond the approved set (`AGENTS.md`) without owner approval.
- Friction found while using FO becomes an evidence-backed task here or is
  discarded.

## T4 — Helmraiser loop

**Evidence:** the Helmraiser view covers the happy path (scout, queue,
approve, merge), failed-run retry and merge rework, the queue's hold reasons,
the run log and the dashboard (`CURRENT_STATE.md`, "What is built").

Rules for every slice:
- Helmraiser owns the logic; FO calls its `--json` CLI and renders the result.
- Approvals and hand-backs stay owner clicks behind the existing confirm and
  Vault path.
- Default tests use fixtures from the real output shapes and never touch the
  real `~/.helmraiser`.
- Retry and rework each get one opt-in live check, named in advance, before
  they are called working.
- Visual review applies to each UI slice.

### T4.3 Retry a failed run — live check
- Status: waiting
- Updated: 2026-12-16
- Summary: Retrying a failed Helmraiser run from FO works in tests; one real retry still has to be tried.

**Evidence:** RETRY and RETRY (IMPLEMENT) on failed rows go through the
owner-only, Vault-gated `helmraiser.retry {runId, implement?}` seam
(`src/features/jobs/RetryControls.tsx`); fixture tests cover it, but no real
failed run has been retried from FO.

**Acceptance:** one live check on a real failed run shows the row leaving
`failed`. It waits for the owner.

### T4.4 Rework a run awaiting merge — live check
- Status: waiting
- Updated: 2026-12-16
- Summary: Sending a Helmraiser run back for rework from FO works in tests; one real rework still has to be tried.

**Evidence:** REWORK on awaiting-merge rows goes through the owner-only,
Vault-gated `helmraiser.rework {runId, note?, rebase?}` seam
(`src/features/jobs/ReworkForm.tsx`, `ReworkRounds.tsx`); fixture tests
cover it, but no real rework has been sent from FO.

**Acceptance:** one live check shows the row moving to resuming. It waits
for the owner.

### T4.5 Run lookup (later)
- Status: waiting
- Updated: 2026-12-16
- Summary: Find and open any past Helmraiser run from FO, not only recent failures.

**Evidence:** the dashboard shows recent failed runs with their RunLog, but
there is no way to find an older or landed run from FO.

**Acceptance:** find any past run, then open its timeline, verify, review,
cost and reworks through `show --json` / `log --json` and the existing
RunLog.

## T13 — Make three tests catch the faults they describe
- Status: doing
- Updated: 2026-12-29
- Summary: Three tests pass even when the behaviour they describe is broken.

**Evidence:** one Helmraiser task each, checked against the tests on 29 Dec 2026:

- `test-chatview-attachment-isolation`: the per-tab composer test never attaches a file, so an image
  leaking into another chat tab would pass.
- `test-new-task-refresh-after-queue`: the QUEUE test accepts any refresh, including the one made when
  the panel opens.
- `test-scout-grid-idle-clock-first-minute`: the one-minute clock test also passes with a five-minute clock.

**Acceptance:** all three are merged, and each test fails when its fault is put in on purpose.

## T14 — Create a new project from FO
- Status: next
- Updated: 2026-12-29
- Summary: Start a new project in FO: a folder, a git repo and a Leeboard registration in one step.

**Evidence:** asked for by the owner on 2026-12-29. A project starts in a terminal today, and
Leeboard and Helmraiser only see it after `lb project add`. Helmraiser has no registry of its own:
it takes any git repo with at least one commit, and FO's Helmraiser project list is Leeboard's.

**Acceptance:** a form takes a name and one of the configured project roots. FO creates the folder,
runs `git init`, adds a `.gitignore` (with `.helmraiser/`), a README and starter `TASKS.md`,
`CURRENT_STATE.md` and `AGENTS.md`, makes the first commit, and registers it with `lb project add`,
with no remote. The new project is then selectable. An existing folder or a name Leeboard already
uses is refused before anything is written, and a failure part-way says what was left behind.

## T15 — Find and register unregistered projects
- Status: next
- Updated: 2026-12-29
- Summary: List folders in the project roots that Leeboard does not know, and register the ones ticked.

**Evidence:** asked for by the owner on 2026-12-29. The selector lists such folders, but nothing in
FO registers them, so they are missing from its Helmraiser project list.

**Acceptance:** a scan lists git repos and plain folders that match no registered path (every listed
path counts, not only the first). Nothing is written until the owner ticks and confirms. A repo is
only registered; a plain folder first gets `git init` and a commit of a `.gitignore` alone. A name
already in use must be changed first, because `lb project add` would merge the two projects.

## Later (headlines only)

- Chat fork (pi and Claude tabs).
- Project view: a read-only view of the open folder's `TASKS.md`, `CURRENT_STATE.md` and
  `docs/known-issues.md`. It renders the Markdown as it is, and can use an optional external
  checker's JSON output (tasks, issues, status, private markers) when one is configured;
  private items show, labelled. FO reads the files and stores nothing (non-goal 7).
- "Remember this" from a message or the composer: FO hands the text to the
  session's agent or calls `lb`; FO stores nothing itself (non-goal 7).
- FO release update check.
- Local-client authentication: today any local process, from any user, can
  drive the sidecar (`CURRENT_STATE.md`, Known gaps). Candidates include a
  per-user token for `fo` and other non-browser clients, or a Unix socket
  with owner-only permissions.
- Demo mode and screenshots, in the branded theme, using demo data and never the owner's
  projects (owner deferred UI tweaks 2026-11-23).
- GitHub social preview upload (`docs/brand/funkyoctopus-social.png`, the
  repository's Settings): the owner's manual step.
- Name the approval stage in alerts: two approvals for one Helmraiser run now each alert,
  but the away digest shows two identical "needs approval" lines.
