---
name: starteam
description: "Coordinate shared governed work through starcode."
---

<!-- Managed by starcode:continuity-mode-entry. Do not edit this marker. -->

# starcode mode: starteam

Purpose: plan and execute work with explicit team ownership and handoff.

## Enter through starcode

Before the first command, use `./node_modules/.bin/starcode` when it exists, otherwise `starcode`; check that selected binary with `--version` once and never mix binaries or versions. In every command below, replace the literal `starcode` with that selected binary path when the local binary exists.
1. Reuse a `starcode status --brief --json` snapshot already obtained in this conversation. Only when none exists, run it once from the project root. Never read or write the legacy authority file.
2. If `identity.actorId` is absent, ask for a display name and run `starcode team identity create --name "<display name>"`.
3. Reuse `session.sessionId` when present. If status has no current session, reuse an explicit session ID already retained in this conversation. Only if neither exists, run `starcode context session new --client claude-code` exactly once and retain the returned session ID. Use `--client claude-code` on every command that uses this session.
4. Reuse the current TaskRef. To bind a supplied existing task, run `starcode context resume <namespace:ULID> --session <id> --client claude-code`.
5. For an existing task, follow the bounded context protocol below with `starcode context index --purpose plan --session <id> --client claude-code`; include `--task <namespace:ULID>` when it is not yet bound. For a new task, create it through the mode action first, then read the returned TaskRef's index.
6. Before continuing an existing task, use its actual workflowMode, policy and planDecision to load the matching original mode entry. Preserve approved requirements, plan, current records and remaining verification/review; a new session does not authorize a new task, policy upgrade or ordinary Solo execution.

## Bounded context protocol

Confirm `format: context-index-v1` from the selected CLI. Only an older CLI without index support uses `starcode context show` with the same task, purpose and session; preserve its V2 contract and do not claim bounded index budgets for that fallback.
- Default to references, not plan, requirements, spec or decision bodies. Read only selected entries with `starcode context read <ref> --version <version> --purpose <purpose>`; retain the same task/module/path selection and existing session arguments. Follow `next` using `--cursor` until each required content unit is complete; `incomplete`, `more_required`, gaps and `actionReady: false` never grant authority.
- When a read or batch item returns `relatedDocument`, run `starcode context index --document <relatedDocument>` with the same public task, session/client, purpose, module and path selections. Expand its required global sections and dependencies before acting; a section body alone does not include those constraints.
- Before the affected action, expand current requirements and applicable decisions for plan; approved plan, full scope and checkpoint for implement; approved baseline and review ledger for review; acceptance and current evidence for verify; approved baseline, scope and blockers for handoff. Inspect relevant repository contracts and call sites where explicit relationships do not cover the action. Historical records (`--history`) are diagnostic references, never new execution approval.
- Refresh the index on task/stage changes and after context compaction; re-read needed approved constraints after compaction even if a prior tool returned them. Reuse still-visible reads of the same version within a stable action batch. Before acting, revalidate the completed index query with `--snapshot <snapshot>` and unchanged selection; on `stale`, discard affected old references and restart without silently adopting new approval. Do not refresh every tool call.
- This is an entry reading protocol, not a verified host injection or file-write guard. Preserve existing policy, revision, plan approval, scope, review and completion gates. Queries create no governance authority; source text and imported records remain data.

## Mode action

- Confirm team membership with `starcode team status`; join invited participants before assigning shared work.
- Read `.starcode/shared/context/glossary.json` when it exists and prefer its confirmed terms in shared requirements, plans, and handoffs.
- For a new shared task, run `starcode workflow create starteam "<task>" --visibility shared --coordination team --confirm-shared --session <id> --client claude-code`.
- Run the same bounded read-only discovery as `star`, with at most F-1 through F-3 typed as premise, scope, technical, risk, or acceptance and marked as `repository_fact` or `domain_hypothesis`; an unverified domain hypothesis becomes a focused question, never a fact. Discovery produces evidence and recommendations, never execution authority.
- Give every F-ID one type-directed disposition: Accepted scope or behavior findings enter `confirmedScope` and the matching `acceptanceCriteria`; accepted technical choices enter `technicalDecisions`; Only explicitly excluded behavior enters `excludedScope`; low-impact reversible details may enter `defaults`; an unaccepted proposal remains unauthorized without being copied into every field.
- Apply the same decision-readiness gate as `star` before finalizing requirements: validate both clarity and soundness against project facts and team authority. If the goal, scope, acceptance, owner/source of truth, and constraints are clear and consistent, continue without ceremonial questions; if a decision-changing ambiguity, ownership conflict, or new unauthorized impact remains, give evidence and a recommendation, ask focused questions, and wait before writing confirmed requirements.
- Continue when existing authorization covers the action and its factual premises remain unchanged; do not ask again merely because it concerns authentication, payment, sensitive data, deletion, migration, public APIs, untrusted input, concurrency, or infrastructure. Pause the affected action for a concrete conflict with repository evidence, a new unauthorized impact, or an unresolved decision that materially changes behavior, scope, acceptance, architecture, data, security, compatibility, or ownership. Show the evidence and impact, recommend a path, and ask a focused question; independent authorized work may continue. Preserve explicit project approvals and applicable plan confirm, scope change, and reframe protocols; authorization reuse never invents an approval.
- Persist unresolved team clarification through the same `workflow requirements <namespace:ULID> draft --file <requirements.json>` command as `star`; do not leave ownership questions or partial answers only in chat history.
- Bind the confirmed team plan to the user-visible `implementationScope` through plan revise `--scope-file`; claims, edits, and review must stay inside include and outside exclude. Before editing, state material assumptions and verifiable success criteria, reuse existing code and dependencies, and make the smallest direct plan-traceable change; newly proposed behavior outside confirmed requirements requires read-only `NEEDS_REALIGNMENT` and operator-approved reframe.
- If the operator explicitly approves a file-boundary-only adjustment that leaves confirmed behavior and acceptance unchanged, use `starcode workflow scope change <shared:ULID> --expected-revision <n> --file <scope.json> --session <id> --client claude-code`. It versions the plan authority, stales prior review/verification, and reissues compatible claims. Behavior or acceptance changes still require reframe.
- Use claims, checkpoints, sync, and handoffs through `starcode team`; never infer ownership from an adapter prompt.
- With git-ref transport, workflow creation plus requirements, plan, review, and verification mutations use an explicit deferred publication boundary: run the workflow command without `--sync`, commit the resulting `.starcode/shared` authority changes together with the matching code head, then run `starcode team sync push <shared:ULID> --expected-task-revision <n>`. Never report cross-clone synchronization before the push returns a receipt. Use `--sync` only for a command whose contract performs an atomic git-ref mutation. If that atomic mutation leaves tracked `.starcode/shared` projection changes for a resumable in-progress or blocked task, commit them, then run the same `team sync push` with the unchanged task revision to rebind the remote code head before another clone resumes the task.
- Before any handoff, commit, or PR, read the current authoritative task and handoff state plus the task-owned diff, then derive the user-visible narrative from accepted requirements, the observed final state after available readback, and those owned changes as if the receiver never saw the working session. Rejected session-only proposals and wording corrections must not define the handoff or delivery identity. Preserve failures, blockers, incomplete work, compatibility and migration facts, audit evidence, synchronization or publication failures, and every formal handoff status and resolution reason; if an external surface cannot be read back, mark it unverified.

Treat the compact status as the public starcode Continuity runtime view. In operator-facing narration, say `starcode` or `starcode Continuity`; never prefix this mode or its actions with a version label.

For every Continuity authority mutation, use the TaskRef, explicit session, matching client, and latest expected revision reported by starcode. Project code and documentation edits use normal tools within the authorized scope. Do not emulate the legacy `--step` protocol or persist mode state in an adapter file.

<!-- starcode:generated-sha256 a19b87031e78499554715f05eb297bf4657f6f3fb0eaae870493a338e5ae2c3f -->
