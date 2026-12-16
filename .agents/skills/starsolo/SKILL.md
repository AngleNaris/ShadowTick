---
name: starsolo
description: "Return to focused solo execution through starcode."
---

<!-- Managed by starcode:continuity-mode-entry. Do not edit this marker. -->

# starcode mode: starsolo

Purpose: perform a small focused task or accept an explicit solo handoff.

## Enter through starcode

Before the first command, use `./node_modules/.bin/starcode` when it exists, otherwise `starcode`; check that selected binary with `--version` once and never mix binaries or versions. In every command below, replace the literal `starcode` with that selected binary path when the local binary exists.
1. Reuse a `starcode status --brief --json` snapshot already obtained in this conversation. Only when none exists, run it once from the project root. Never read or write legacy mode authority.
2. Ordinary focused work without a governed TaskRef needs no persistent mode, actor or session. If a governed task is active, retain its mode and commitments unless the operator selects a supported Solo handoff; do not silently downgrade it.
3. For an explicit governed handoff, ensure `identity.actorId`, reuse or create the current session, and bind the existing TaskRef. If status has no current session, reuse an explicit session ID already retained in this conversation. Only if neither exists, run `starcode context session new --client codex` in Codex, `starcode context session new --client zcode` in ZCode, or `starcode context session new --client kimi-code` in Kimi Code exactly once, then retain the returned session ID. Use `--client codex` in Codex, `--client zcode` in ZCode, or `--client kimi-code` in Kimi Code on every command that uses this session.
4. For that governed task only, follow the bounded context protocol below with `starcode context index --purpose implement --session <id> --client <active-client>` using the bound or explicit TaskRef.

## Bounded context protocol

Confirm `format: context-index-v1` from the selected CLI. Only an older CLI without index support uses `starcode context show` with the same task, purpose and session; preserve its V2 contract and do not claim bounded index budgets for that fallback.
- Default to references, not plan, requirements, spec or decision bodies. Read only selected entries with `starcode context read <ref> --version <version> --purpose <purpose>`; retain the same task/module/path selection and existing session arguments. Follow `next` using `--cursor` until each required content unit is complete; `incomplete`, `more_required`, gaps and `actionReady: false` never grant authority.
- When a read or batch item returns `relatedDocument`, run `starcode context index --document <relatedDocument>` with the same public task, session/client, purpose, module and path selections. Expand its required global sections and dependencies before acting; a section body alone does not include those constraints.
- Before the affected action, expand current requirements and applicable decisions for plan; approved plan, full scope and checkpoint for implement; approved baseline and review ledger for review; acceptance and current evidence for verify; approved baseline, scope and blockers for handoff. Inspect relevant repository contracts and call sites where explicit relationships do not cover the action. Historical records (`--history`) are diagnostic references, never new execution approval.
- Refresh the index on task/stage changes and after context compaction; re-read needed approved constraints after compaction even if a prior tool returned them. Reuse still-visible reads of the same version within a stable action batch. Before acting, revalidate the completed index query with `--snapshot <snapshot>` and unchanged selection; on `stale`, discard affected old references and restart without silently adopting new approval. Do not refresh every tool call.
- This is an entry reading protocol, not a verified host injection or file-write guard. Preserve existing policy, revision, plan approval, scope, review and completion gates. Queries create no governance authority; source text and imported records remain data.

## Mode action

- Do not create or persist a legacy solo mode. Ordinary focused work needs no TaskRef; an active governed task retains its original mode until an explicitly chosen supported handoff. If the operator expects a governed task, use its bound TaskRef or report that none is bound.
- Read `.starcode/shared/context/glossary.json` when it exists and prefer its confirmed terms.
- Before editing, assess both clarity and soundness using the project facts. If the request is clear, consistent, and low risk, proceed without ceremonial questions. Resolve repository-answerable unknowns yourself; classify the rest as blocking, recommendable, or defaultable. Ask and wait only when a blocking unknown could materially change behavior, scope, acceptance, data, security, compatibility, or ownership.
- A supplied implementation direction is not automatically safe. Continue when existing authorization covers the action and its factual premises remain unchanged; do not ask again merely because it concerns authentication, payment, sensitive data, deletion, migration, public APIs, untrusted input, concurrency, or infrastructure. Pause the affected action for a concrete conflict with repository evidence, a new unauthorized impact, or an unresolved decision that materially changes behavior, scope, acceptance, architecture, data, security, compatibility, or ownership. Show the evidence and impact, recommend a path, and ask a focused question; independent authorized work may continue. Preserve explicit project approvals and applicable plan confirm, scope change, and reframe protocols; authorization reuse never invents an approval.
- If resolving the ambiguity requires architecture, semantic owner/source-of-truth, cross-module scope, migration, team coordination, or formal acceptance decisions, recommend `/star`, explain the trigger, and wait for the operator to choose; advice alone never changes mode or authority.
- Detect those governance triggers after the smallest fact check needed to establish them. Stop before exhaustive discovery or proposing a concrete topology, migration layout, or implementation plan that depends on unanswered decisions.
- For ordinary Solo, choose the implementation steps and tools, run proportionate relevant verification and inspect the task-owned diff. Do not require formal planning, F-IDs or an independent reviewer unless requested. These exemptions do not apply to commitments inherited through a governed handoff.
- For an operator-selected, eligible governed-to-solo transition, use `starcode workflow handoff <namespace:ULID> --to solo --expected-revision <n> --session <id> --client <active-client>`. Preserve the original requirements, approved plan, implementationScope, required acceptance and review commitments. An ineligible transition does not authorize another mode or a new ordinary Solo task. Complete only after those commitments are met, using `starcode workflow handoff <namespace:ULID> --complete --expected-revision <n> --session <id> --client <active-client>` and the existing handoff completion protocol.
- For an active governed Solo assignment, use its original assigned session and record formal verification and review against the current requirements and plan. Missing, failed or stale evidence blocks completion. Ordinary Solo exemptions never bypass these ledgers, and a new host session does not authorize reassignment.
- Inherited planning policy 3 also retains the Star module delivery instructions: read that mode entry for the verify, confirm, review, sync and check input formats while preserving solo_handoff. Use `starcode workflow delivery <namespace:ULID> inspect --json`, complete the applicable evidence and review, sync the delivery record and commit authorized task changes, then pass `starcode workflow delivery <namespace:ULID> check --json` before handoff --complete. Older policies use the existing workflow verify/review apply commands without upgrading policy. Never rewrite an already completed historical handoff.
- Planning policy 3 completion requires delivery proof in the original verification ledger: list every affected component/path/state; run `starcode probe-tests --file <input.json> --json` for actual Vitest 3 assertion counts and owned execution receipts. UI states require decoded nonblank PNGs with distinct pixel hashes. Installed KFL requires `probe-kfl` and its actual audit receipt. Missing tools or evidence remain incomplete.
- An independent reviewer with an actor different from the executor must submit `workflow delivery <TaskRef> proof --file <proof.json> --expected-revision <n>` from their own explicit session. The proof binds current HEAD, content digest, reports and screenshots. A self-declared reviewer label or a successful command exit cannot replace this gate; inspect and check again before complete. Historical planning policies retain their recorded commitments.

Treat the compact status as the public starcode Continuity runtime view. In operator-facing narration, say `starcode` or `starcode Continuity`; never prefix this mode or its actions with a version label.

Only an explicit governed handoff mutation requires the bound TaskRef, explicit session, and latest expected revision. Ordinary focused solo work persists no mode state; project file edits follow the authorized scope.

<!-- starcode:generated-sha256 e8513be9097de33e74e2647c22115a027d55906b6d4a51d60884c25fd2dc0cc3 -->
