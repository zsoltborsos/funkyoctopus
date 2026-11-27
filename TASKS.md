# FunkyOctopus — Confirmed Tasks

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

**Evidence:** RETRY and RETRY (IMPLEMENT) on failed rows go through the
owner-only, Vault-gated `helmraiser.retry {runId, implement?}` seam
(`src/features/jobs/RetryControls.tsx`); fixture tests cover it, but no real
failed run has been retried from FO.

**Acceptance:** one live check on a real failed run shows the row leaving
`failed`. It waits for the owner.

### T4.4 Rework a run awaiting merge — live check

**Evidence:** REWORK on awaiting-merge rows goes through the owner-only,
Vault-gated `helmraiser.rework {runId, note?, rebase?}` seam
(`src/features/jobs/ReworkForm.tsx`, `ReworkRounds.tsx`); fixture tests
cover it, but no real rework has been sent from FO.

**Acceptance:** one live check shows the row moving to resuming. It waits
for the owner.

### T4.5 Run lookup (later)

**Evidence:** the dashboard shows recent failed runs with their RunLog, but
there is no way to find an older or landed run from FO.

**Acceptance:** find any past run, then open its timeline, verify, review,
cost and reworks through `show --json` / `log --json` and the existing
RunLog.

## T5 — Open source (owner decisions 2026-11-23)

**Evidence:** the coordinator's request
`request-brainstorm-with-the-owner-what-funkyocto-b6a9` (MIT, single-user,
local-only, shared as-is, one tool family with Helmraiser and Leeboard). On
2026-11-23 gitleaks found no secrets in 413 commits or the tree, but the
history carries the owner's email on every commit, private work and project
names, a LAN address and real home-directory paths in 23 tracked files.
GitHub PRs #1 and #2 keep old commits reachable, so a clean history needs a
new repo.

Owner decisions:
- FO is the tool that ties Helmraiser and Leeboard together and shows what
  they do under the hood. It drives any agent, and it can be the main driver.
  HR and Leeboard stay usable without it, and FO works without them.
- Description agreed (reply on the request). Tagline: "Your agents and tools,
  all within a tentacle's reach." The alternate is "There's a tentacle for
  all your agent needs."
- Clean history. Rename this repo to a private archive that keeps the full
  history and recreate `funkyoctopus` with one fresh commit. The owner made
  it public on 2026-11-24, without waiting for the coordinator's brief.
- Linux only, stated in the README. No installer: setup scripts or skills.
- Screenshots use demo data, never the owner's projects, and wait for the
  owner's UI tweaks.

The tree was cleaned (T5.1–T5.5, T5.7), then lifted into a fresh repo as
one commit (T5.6, 2026-11-23). What remains is under Later.

## T6 — Architecture deepening (review 2026-11-25)

**Evidence:** a whole-codebase architecture review on 2026-11-25 (`main` @
`31dd0ff`) found six places where a shallow or duplicated module could be
replaced by one deep module. T6.1–T6.3 landed on 2026-11-25, and T6.7 (two
transcript-reload races) on 2026-11-26. T6.4–T6.6 are candidates: each is
explored with the owner first, and is either given acceptance criteria or
dropped.

Rules for every slice:
- Behaviour-preserving unless a bug is reproduced first with a regression test.
- Tests go through the new module's interface, not its internals.
- No decision in force changes. Any slice touching a file that
  `tools/pi-upkeep` imports also runs `verify:tools`.

### T6.4 One external-CLI runner

**Evidence:** four bounded spawn/timeout/ENOENT runners exist:
- `upkeep/run-command.ts` (`runCommand`): SIGTERM → SIGKILL escalation,
  abort signal, per-stream tails; used by upkeep, `claude-code/cli.ts`,
  `scripts/promote-claude-sdk.ts` and `tools/pi-upkeep`.
- `helmraiser/cli.ts` (`runHelmraiserJson`): SIGTERM only, and it rejects on
  timeout or oversize before the child closes, so a child that outlived
  SIGTERM would go unseen.
- `leeboard/cli.ts` (`createLbRunner`, over `execFile`): SIGTERM only.
- `upkeep/upkeep.ts` (`runPiCommand`): SIGTERM on abort, no escalation.

No hang has been observed: `helmraiser` and `lb` exit on SIGTERM today. The
case is one tested process contract instead of four.

Owner decisions (2026-11-27): the full fold, not a per-runner patch.
`helmraiser/factory.ts` stays out (a fire-and-forget launcher that resolves on
spawn, a different contract). `runCommand` moves to `server/src/util/`. The
`lb` runner keeps its resolve-only contract.

**Acceptance:**
- `runCommand` and `TailBuffer` live in `server/src/util/`; every importer
  (sidecar, `scripts/`, `tools/pi-upkeep`) and the `verify:tools` trigger list
  in `AGENTS.md` point there. No file under `server/src/upkeep/` re-exports
  them.
- `runCommand` gains one optional stdout hook that sees each chunk and can end
  the run as failed; no Helmraiser-specific option is added to it.
- `runHelmraiserJson`, the `lb` runner and `runPiCommand` spawn only through
  `runCommand`. Each keeps its current public result and error shapes
  (`helmraiser_unavailable` / `helmraiser_cli_error` /
  `helmraiser_bad_output` and their messages; `lb`'s resolved
  `{code, stdout, stderr}` with `LB_NOT_FOUND` / `LB_TIMED_OUT` and the
  once-per-process missing warning; `MissingBinaryError` for `pi`), and their
  existing tests pass, changed only in how the fake spawn is injected and
  in settling on close rather than at the timeout.
- A Helmraiser timeout, and its 4 MiB stdout overflow, escalate to SIGKILL and
  settle only once the child has closed; a regression test shows a child that
  ignores SIGTERM is killed. The same holds for `lb` on timeout and `pi` on
  abort.
- Apart from `helmraiser/factory.ts`, `helmraiser/desktop-notifier.ts` and
  the runtime-test helper `test/runtime-env.ts`, no file under `server/src/`
  imports `node:child_process` other than `util/run-command.ts`.
- `npm run verify` and `npm run verify:tools` pass.

Queued in Helmraiser on 2026-11-27 as `one-external-cli-runner`.

### T6.5 Wire methods declared once, with their parser (explore)

**Evidence:**
- Every method's params exist as a type in `WireCalls` and again as one of
  37 hand-written parsers in `server/src/seams/`, and the parsers handle bad
  input inconsistently (`parseSendParams`).
- `registry.stream` is not typed against `WireStreams`.
- `seams/chat.ts` also hosts `projects.*` and `vault.resolve`.

### T6.6 Transport-level test fake instead of pass-through clients (explore)

**Evidence:**
- Most per-seam browser clients are one-line `transport.call` pass-throughs.
- 14 test files hand-build `WorkflowClient` fakes.
- The reconnect loop for a stream is written three times
  (`ChatSession.stopFollowingTransport`, `chat-sessions.service.ts:166`,
  `helmraiser-notifications.service.ts:58`).
- This cuts against the "thin transport clients" design, so it pairs with
  T6.5 or is dropped.

## Later (headlines only)

- Chat fork (pi and Claude tabs).
- "Remember this" from a message or the composer: FO hands the text to the
  session's agent or calls `lb`; FO stores nothing itself (non-goal 7).
- FO release update check.
- Local-client authentication: today any local process, from any user, can
  drive the sidecar (`CURRENT_STATE.md`, Known gaps). Candidates include a
  per-user token for `fo` and other non-browser clients, or a Unix socket
  with owner-only permissions.
- Demo mode and screenshots, in the branded theme (owner deferred UI tweaks
  2026-11-23).
- GitHub social preview upload (`docs/brand/funkyoctopus-social.png`, the
  repository's Settings): the owner's manual step.
