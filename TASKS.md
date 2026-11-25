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
replaced by one deep module. T6.1 and T6.2 are confirmed, and work on them
has started. T6.3–T6.6 are candidates: each is explored with the owner first,
and is either given acceptance criteria or dropped.

Rules for every slice:
- Behaviour-preserving unless a bug is reproduced first with a regression test.
- Tests go through the new module's interface, not its internals.
- No decision in force changes. Any slice touching a file that
  `tools/pi-upkeep` imports also runs `verify:tools`.

### T6.1 Slot channel shared by both chat engines

**Evidence:** `PiChat` and `ClaudeCodeChat` each have their own copy of the
shared-slot protocol: the turn gate (`clientTurnInFlight`,
`TURN_IN_PROGRESS`), turn-origin tagging, observer fan-out,
`reportIdentity`, and their own `ApprovalBroker` and `VaultGuard` wiring
(`server/src/pi/pi-chat.ts:311,344,411-416,454,841-896,1205-1218`;
`server/src/claude-code/chat.ts:489-492,581,935,1107-1118,1306-1326`).
`server/src/test/fake-chat-engine.ts` is a third copy. The engine contract
leaks:
- `chat-engine.ts:9` imports `ChatTurnOptions` from `pi/pi-chat.ts`.
- `chat-registry.ts:350` checks `kind === 'pi'`.
- Tests cast into the private `approvals` field.

**Acceptance:**
- One module owns the turn gate and origin, observe fan-out, identity
  reports and the approval bridge. Both engines and the fake use it; none
  re-implement it.
- `chat-engine.ts` no longer imports from `pi/`.
- The channel's ordering, busy-gate and dispose behaviour is tested once,
  through its interface.
- No test casts into an engine's private fields for approvals.
- `verify` and `verify:tools` pass.

### T6.2 ChatSession turn-state reducer

**Evidence:**
- `src/features/chat/chat-session.service.ts` tracks the turn lifecycle in 8
  separate fields.
- It stores `busy` rather than deriving it, writing it at 10 sites with
  different formulas (lines 319–937).
- The `onDone` and `onError` tails duplicate each other.
- `cancel()` (line 498) sets `busy: false` without checking `foreignTurns`,
  a suspected bug.

**Acceptance:**
- A pure reducer, `(state, event) → state + effects`, owns the local,
  foreign, compaction and cancel lifecycle and the queue (decision 10).
- `busy` and `turnNotice` are derived from the reducer's state in one place.
- `ChatSession` keeps only the wiring to transport, timers and reloads.
- A test that sequences events shows whether the `cancel()` case is a bug,
  and fixes it if so.
- `verify` passes.

### T6.3 Tab identity from the server's slot record (explore)

**Evidence:**
- A tab's folder is held in four copies: `slot.root`, `TabFolders`
  (`PICK_HOLD_MS`), `ChatSession.root`/`followRoot`, and the
  reconciliation logic in `ProjectSelector.tsx:104-190`.
- The tab's engine is inferred from model providers at 5 sites, although
  `slot.kind` is authoritative.

### T6.4 One external-CLI runner (explore)

**Evidence:** five spawn/timeout/ENOENT implementations exist:
- `upkeep/run-command.ts`
- `helmraiser/cli.ts:150-262`
- `leeboard/cli.ts:44-75`
- `upkeep.ts:122-155`
- `helmraiser/factory.ts:11-21`

The Helmraiser runner only ever sends SIGTERM (`helmraiser/cli.ts:166,184,194`);
`run-command` escalates to SIGKILL.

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
  (`chat-session.service.ts:217`, `chat-sessions.service.ts:166`,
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
