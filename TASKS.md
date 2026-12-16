# FunkyOctopus — Confirmed Tasks
<!-- state-files: 1 -->
Next free ID: T9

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

## T7 — Architecture deepening (review 2026-11-28)

**Evidence:** a second architecture review (`main` @ `bcf7840`) after T6
landed. Each candidate is explored with the owner, then either queued in
Helmraiser with its own acceptance block or dropped.

Rules for every slice:
- Behaviour-preserving, except for rule changes the owner decides and the
  brief states.
- Tests go through the new module's interface.
- A slice touching a file that `tools/pi-upkeep` imports also runs
  `verify:tools`.

### T7.5 Extract the Claude frame router
- Status: doing
- Updated: 2026-12-16
- Summary: Move the code that routes Claude Code messages out of the chat component, without changing behaviour.

**Evidence:** the router still lives inside `ClaudeCodeChat`; the rest of the T7 queue
landed on 2026-11-29, so this slice can start. Queued in Helmraiser as
`claude-frame-router` (2026-12-16).

**Acceptance:** the router is its own module with tests through its interface,
`ClaudeCodeChat` uses it, and behaviour is unchanged (`npm run verify` green).

## T8 — Show a running intake check

- Status: doing
- Updated: 2026-12-16
- Summary: The jobs view shows when Helmraiser is checking a task before queueing it.

**Evidence:** the check takes up to about ten minutes and FO looks idle meanwhile (owner,
2026-12-13). Helmraiser already reports it as `preflight_check` in `status --json`. Queued
in Helmraiser as `intake-check-row` (2026-12-16).

**Acceptance:** while a check runs, the jobs view shows `<project>: checking a task before
queueing` with the elapsed minutes, updating each minute; nothing shows otherwise.
Screenshot-reviewed.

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
